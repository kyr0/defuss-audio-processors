/** A recorder's charts (plans/2026-12-09_17-05_recorders.md R3, R4, R10, D5): a waveform drawn from the store's peak
 * pyramid at any zoom (below one sample a pixel, the samples themselves as a line, with dots once they stand apart),
 * and a piano roll with one row per note, the highest at the top, named C4 and so on in a gutter at the left; both
 * under an optional ruler, with the playhead and the loop region over them. Each call draws one whole frame.
 * Why a ruler of our own rather than defuss-shadcn's media-timeline: the media-timeline zooms to 400 px/s at most,
 * 120 samples a pixel at 48 kHz, and single samples need about 1M px/s (the plan's probe P1). Its look is kept: a
 * white playhead and a translucent amber loop region.
 * VERIFIED: e2e/docs.ts reads the charts' pixels while recording, zoomed to samples and zoomed out. */
import type { MidiNote } from '../../recorders/midi.ts';
import type { PcmStore } from '../../recorders/pcm.ts';
import { noteName } from '../patch/midi.ts';
import { colors, surface } from '../draw.ts';
import { label, ticks, xOf, type TimeView } from './timeline.ts';

/** The ruler's height and the piano roll's name gutter, in CSS pixels. */
export const RULER = 18, GUTTER = 34;

/** The playhead and the loop region, in seconds. */
export interface Marks {
  playhead: number | null;
  region: { start: number; end: number } | null;
}

/** The piano roll's rows: the note at the top edge (fractional while panned) and a row's height in CSS pixels. */
export interface Rows {
  top: number;
  height: number;
}

const ratio = (canvas: HTMLCanvasElement) => canvas.width / Math.max(1, canvas.clientWidth);

function ruler(g: CanvasRenderingContext2D, v: TimeView, x0: number, width: number, dpr: number): void {
  const c = colors(), h = RULER * dpr, { step, at } = ticks(v, width);
  g.fillStyle = 'oklch(0.84 0.14 200 / 0.06)';
  g.fillRect(x0 * dpr, 0, width * dpr, h);
  g.fillStyle = c.grid;
  g.fillRect(x0 * dpr, h - dpr, width * dpr, dpr);
  g.font = `${Math.round(10 * dpr)}px ui-monospace, monospace`;
  g.textBaseline = 'middle';
  for (const t of at) {
    const x = (x0 + xOf(v, t)) * dpr;
    g.fillStyle = c.grid;
    g.fillRect(Math.round(x), h * 0.45, dpr, h * 0.55);
    g.fillStyle = c.text;
    g.fillText(label(t, step), x + 3 * dpr, h * 0.42);
  }
}

function marks(g: CanvasRenderingContext2D, v: TimeView, m: Marks, x0: number, width: number, top: number, dpr: number, h: number): void {
  const c = colors(), clip = (x: number) => Math.min(x0 + width, Math.max(x0, x));
  if (m.region) {
    const a = clip(x0 + xOf(v, m.region.start)), b = clip(x0 + xOf(v, m.region.end));
    g.fillStyle = 'oklch(0.85 0.15 85 / 0.16)';
    g.fillRect(a * dpr, 0, (b - a) * dpr, h);
    g.fillStyle = c.amber;
    for (const x of [a, b]) if (x > x0 && x < x0 + width) g.fillRect(x * dpr - dpr / 2, 0, dpr, h);
    g.fillRect(a * dpr, 0, (b - a) * dpr, Math.min(3 * dpr, top));
  }
  if (m.playhead !== null) {
    const x = x0 + xOf(v, m.playhead);
    if (x >= x0 && x <= x0 + width) {
      g.fillStyle = 'oklch(1 0 0 / 0.92)';
      g.fillRect(Math.round(x * dpr - dpr / 2), 0, Math.max(1, Math.round(1.5 * dpr)), h);
    }
  }
}

/** The store (or a take) as a waveform, its channels stacked, over the view; a ruler and marks when given. */
export function waveChart(canvas: HTMLCanvasElement, store: PcmStore, v: TimeView, o: { ruler?: boolean; marks?: Marks } = {}): void {
  const { g, w, h } = surface(canvas), c = colors(), dpr = ratio(canvas), width = w / dpr, top = o.ruler ? RULER * dpr : 0;
  if (o.ruler) ruler(g, v, 0, width, dpr);
  const rows = store.channels, rowH = (h - top) / rows, rate = store.sampleRate, perDev = (v.perPx / dpr) * rate;
  const first = v.start * rate;
  g.lineWidth = Math.max(1, dpr * 0.75);
  for (let ch = 0; ch < rows; ch++) {
    const mid = top + rowH * ch + rowH / 2, amp = rowH * 0.46, color = ch ? c.magenta : c.primary;
    g.fillStyle = c.grid;
    g.fillRect(0, Math.round(mid), w, 1);
    g.strokeStyle = color;
    g.shadowColor = color;
    g.shadowBlur = 4;
    g.beginPath();
    if (perDev >= 1) {
      const columns = Math.min(w, Math.ceil((store.length - first) / perDev));
      if (columns > 0) {
        const { min, max } = store.peaks(ch, first, first + columns * perDev, columns);
        for (let x = 0; x < columns; x++) {
          g.moveTo(x + 0.5, mid - max[x]! * amp);
          g.lineTo(x + 0.5, mid - Math.min(min[x]!, max[x]! - 1 / amp) * amp);
        }
      }
      g.stroke();
    } else {
      const a = Math.max(0, Math.floor(first)), b = Math.min(store.length, Math.ceil(first + w * perDev) + 1), [s] = store.read(a, b - a).slice(ch, ch + 1) as [Float32Array];
      const xAt = (i: number) => (i - first) / perDev;
      s.forEach((y, k) => (k ? g.lineTo(xAt(a + k), mid - y * amp) : g.moveTo(xAt(a + k), mid - y * amp)));
      g.stroke();
      // apart by 6 px or more, each sample is a dot
      if (1 / perDev >= 6 * dpr) {
        g.fillStyle = color;
        s.forEach((y, k) => { g.beginPath(); g.arc(xAt(a + k), mid - y * amp, 2 * dpr, 0, Math.PI * 2); g.fill(); });
      }
    }
    g.shadowBlur = 0;
  }
  if (o.marks) marks(g, v, o.marks, 0, width, top, dpr, h);
}

const BLACK = new Set([1, 3, 6, 8, 10]);

/** Notes as a piano roll over the view: a row per note from `rows.top` down, named in the gutter (every row once they
 * are 9 px high, else the Cs); a ruler and marks when given. */
export function rollChart(canvas: HTMLCanvasElement, notes: readonly MidiNote[], v: TimeView, rows: Rows, o: { ruler?: boolean; marks?: Marks; end?: number; ghost?: readonly MidiNote[] } = {}): void {
  const { g, w, h } = surface(canvas), c = colors(), dpr = ratio(canvas), width = w / dpr - GUTTER, top = o.ruler ? RULER * dpr : 0;
  const rowH = rows.height * dpr, yOf = (n: number) => top + (rows.top - n) * rowH, x = (t: number) => (GUTTER + xOf(v, t)) * dpr;
  g.save();
  g.beginPath();
  g.rect(0, top, w, h - top);
  g.clip();
  g.font = `${Math.round(Math.min(10, rows.height - 1) * dpr)}px ui-monospace, monospace`;
  g.textBaseline = 'middle';
  for (let n = Math.ceil(rows.top); yOf(n) < h && n >= 0; n--) {
    if (n > 127) continue;
    const y = yOf(n);
    if (BLACK.has(n % 12)) { g.fillStyle = 'oklch(0.84 0.14 200 / 0.07)'; g.fillRect(GUTTER * dpr, y, w, rowH); }
    if (n % 12 === 0) { g.fillStyle = c.grid; g.fillRect(0, y + rowH - dpr, w, dpr); }
    if (rows.height >= 9 || n % 12 === 0) { g.fillStyle = n % 12 === 0 ? c.text : 'oklch(0.9 0.04 220 / 0.55)'; g.fillText(noteName(n), 3 * dpr, y + rowH / 2); }
  }
  g.beginPath();
  g.rect(GUTTER * dpr, top, w, h - top);
  g.clip();
  // notes drawn under the others in grey (the MIDI transformer's input under its output)
  g.fillStyle = 'oklch(0.8 0.02 250 / 0.38)';
  for (const note of o.ghost ?? []) {
    const a = x(note.start), b = Math.max(a + 2 * dpr, x(note.end)), y = yOf(note.note);
    if (b >= GUTTER * dpr && a <= w && y + rowH >= top && y <= h) g.fillRect(a, y + 1, b - a, Math.max(2, rowH - 2));
  }
  for (const note of notes) {
    const a = x(note.start), b = Math.max(a + 2 * dpr, x(note.end)), y = yOf(note.note);
    if (b < GUTTER * dpr || a > w || y + rowH < top || y > h) continue;
    g.fillStyle = `oklch(0.7 0.25 340 / ${0.45 + (0.55 * note.velocity) / 127})`;
    g.shadowColor = c.magenta;
    g.shadowBlur = 6;
    g.fillRect(a, y + 1, b - a, Math.max(2, rowH - 2));
  }
  g.restore();
  g.fillStyle = c.grid;
  g.fillRect(GUTTER * dpr - dpr, top, dpr, h - top);
  if (o.ruler) ruler(g, v, GUTTER, width, dpr);
  if (o.marks) marks(g, v, o.marks, GUTTER, width, top, dpr, h);
}

/** The rows that show notes `low` to `high` (with a margin of 2) at `height` px a row in a chart `px` high: the top row
 * so the range sits in the middle, or the highest note at the top when it does not fit (the rest scrolls). */
export function rowsFor(low: number, high: number, px: number, height: number): Rows {
  const shown = px / height, span = high - low + 5;
  return { height, top: span <= shown ? Math.min(127.99, high + 2 + (shown - span) / 2) : high + 2 };
}
