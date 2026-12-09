/** What the analysis tools' views share (plans/2026-12-09_16-30_rig-analyzers.md, moved from site/tool-card.ts on
 * 2026-12-09, so a patch window runs a tool as the docs card does): the host a tool's live analysis runs in, and the
 * tables, panels and helpers their live and offline readouts use.
 * Why a host interface rather than the card itself: the docs card and a patch node feed a tool from different graphs,
 * a recording or the microphone through the page's master, or a node's cables. Both give it the same mono blocks.
 * VERIFIED: e2e/docs.ts runs every tool card live and offline, and tools in the hero's patch. */
import { df$ } from 'defuss-query';
import type { ChromaEngine, KeyChoice, KeyProfile, KeyResult } from '../../analysis/key_detect.ts';
import type { FFT } from '../../analysis/fft.ts';
import { measureRoom, type RoomProfile } from '../../analysis/tapping.ts';
import type { Tempo } from '../../analysis/tempo_detect.ts';

/** Where a tool's live analysis runs: its input, its view, and the host's status line. */
export interface ToolHost {
  /** The input's sample rate. */
  rate: number;
  /** The mono input's samples since the last call. */
  read(): Float32Array;
  /** An analyser on the input, for a spectrum. */
  tap: AnalyserNode;
  /** The tool's view: its options, tachos and screen. */
  root: HTMLElement;
  canvas: HTMLCanvasElement;
  /** The panel under the screen that the tool fills (data-result). */
  result: HTMLElement;
  /** One status line. */
  say(text: string): void;
  /** The screen's label. */
  label(text: string): void;
  /** Reports the time the tool spends in its detector, for a host that meters its load. */
  load?(read: () => { ms: number; frames: number }): void;
}

/** A tool's live run: `tick` on every screen frame (ui/draw animate, 20 a second), `stop` once. */
export interface ToolRun {
  tick(): void;
  stop(): void;
}

export const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
export const NAMES = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];
export const noteName = (m: number) => `${NAMES[((m % 12) + 12) % 12]}${Math.floor(m / 12) - 1}`;

/** Option `name` of a tool's view: a select's or a knob's value, '1' or '' for a switch, '' when the view lacks it. */
export function option(root: ParentNode, name: string): string {
  const input = root.querySelector<HTMLInputElement | HTMLSelectElement>(`[data-option="${name}"]`);
  return input instanceof HTMLInputElement && input.type === 'checkbox' ? (input.checked ? '1' : '') : input?.value ?? '';
}

/** Shows `html` in the result panel. */
export function show(result: HTMLElement, html: string): void {
  result.hidden = false;
  df$.morph(result, html);
}

/** The key detector's options from the view's selects. */
export const keyOptions = (root: ParentNode): { profile: KeyProfile; chroma: ChromaEngine } =>
  ({ profile: option(root, 'profile') as KeyProfile, chroma: option(root, 'chroma') as ChromaEngine });

/** The tempo detector's options: the range select and the prior knob. */
export function tempoOptions(root: ParentNode): { min: number; max: number; prior: number } {
  const [min, max] = option(root, 'range').split('-').map(Number) as [number, number];
  return { min, max, prior: Math.min(max, Math.max(min, Number(option(root, 'prior')))) };
}

/** The chord detection's progress over its ranking (requested 2026-12-07): offline the windows ranked so far, live
 * how much of the current window has been heard. VERIFIED: e2e/docs.ts reads the live bar. */
export function progressMarkup(label: string, value: number, max: number): string {
  return `<div class="progress-field dap-progress"><div class="progress-header"><span class="progress-label">${esc(label)}</span></div><progress class="progress" data-progress value="${value}" max="${max}"></progress></div>`;
}

/** The band the chord ranking hears: Basic Pitch's 88 notes, A0 (27.5 Hz) to C8 (4186 Hz). */
export const CHORD_BAND = [[27.5, 4186]] as const;

/** A ranking as a table with score bars. */
export function rankingTable(choices: { chord: string; score: number }[], status?: string, minLevel?: number): string {
  if (!choices.length) return status === 'silence' && minLevel !== undefined ? `<p>No chord: the input stays below ${minLevel} dBFS.</p>` : '<p>No chord: silence or no pitch evidence.</p>';
  const top = Math.max(...choices.map((c) => Math.abs(c.score)), 1e-9);
  return `<table><thead><tr><th>#</th><th>chord</th><th>score</th><th></th></tr></thead><tbody>${choices.map((c, i) => `<tr><td>${i + 1}</td><td><b>${esc(c.chord)}</b></td><td>${c.score.toFixed(3)}</td><td><span class="dap-bar" style="width:${Math.max(4, (Math.abs(c.score) / top) * 100).toFixed(0)}px"></span></td></tr>`).join('')}</tbody></table>`;
}

/** A Hann-windowed magnitude spectrum in dB, `bins` log-spaced bands from 30 Hz to Nyquist, 0-1 for -100 to 0 dB. */
export function bands(fft: FFT, frame: Float32Array, rate: number, bins: number, window: Float32Array): Float32Array {
  for (let i = 0; i < fft.size; i++) fft.time[i] = frame[i]! * window[i]!;
  const s = fft.forward(), out = new Float32Array(bins), n = fft.size;
  for (let b = 0; b < bins; b++) {
    const f0 = 30 * (rate / 2 / 30) ** (b / bins), f1 = 30 * (rate / 2 / 30) ** ((b + 1) / bins);
    let k0 = Math.max(1, Math.floor((f0 / rate) * n)), k1 = Math.min(n / 2 - 1, Math.ceil((f1 / rate) * n));
    if (k1 < k0) k1 = k0;
    let peak = 0;
    for (let k = k0; k <= k1; k++) peak = Math.max(peak, s[2 * k]! ** 2 + s[2 * k + 1]! ** 2);
    out[b] = Math.max(0, Math.min(1, (10 * Math.log10(peak / (n * n) + 1e-20) + 100) / 100));
  }
  return out;
}

/** A key ranking: the best key large with its Camelot code, the chroma as bars, the first five keys with score bars. */
export function keyView(r: KeyResult, segments: string): string {
  const best = r.keys[0];
  if (!best) return '<p>No key: silence.</p>';
  const top = Math.max(...r.keys.slice(0, 5).map((k) => Math.abs(k.score)), 1e-9);
  const row = (k: KeyChoice, i: number) => `<tr><td>${i + 1}</td><td><b>${esc(k.key)}</b></td><td>${k.camelot}</td><td>${k.score.toFixed(3)}</td><td><span class="dap-bar" style="width:${Math.max(4, (Math.abs(k.score) / top) * 100).toFixed(0)}px"></span></td></tr>`;
  const chroma = r.chroma.map((v, i) => `<span class="badge" data-variant="outline" title="${v.toFixed(2)}">${NAMES[i]} <span class="dap-bar" style="width:${Math.max(2, v * 40).toFixed(0)}px"></span></span>`).join('');
  return `<p data-key="${esc(best.key)}" data-camelot="${best.camelot}"><b>${esc(best.key)} (${best.camelot})</b> (${segments})</p><div class="dap-pills">${chroma}</div><table><thead><tr><th>#</th><th>key</th><th>Camelot</th><th>score</th><th></th></tr></thead><tbody>${r.keys.slice(0, 5).map(row).join('')}</tbody></table>`;
}

/** A tempo estimate: BPM, confidence, first beat and the tempi compared. */
export function tempoView(t: Tempo): string {
  if (!t.bpm) return '<p>No tempo: silence, a constant or less than two beats.</p>';
  const rows = t.candidates.slice(0, 5).map((c, i) => `<tr><td>${i + 1}</td><td>${c.bpm.toFixed(2)}</td><td>${c.score.toFixed(2)}</td><td><span class="dap-bar" style="width:${Math.max(4, c.score * 100).toFixed(0)}px"></span></td></tr>`).join('');
  return `<p data-bpm="${t.bpm.toFixed(3)}"><b>${t.bpm.toFixed(2)} BPM</b>, confidence ${t.confidence.toFixed(2)}, first beat at ${(t.beatOffset * 1000).toFixed(1)} ms</p><table><thead><tr><th>#</th><th>BPM</th><th>score</th><th></th></tr></thead><tbody>${rows}</tbody></table>`;
}

export const hann = (n: number) => Float32Array.from({ length: n }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n));

/** One second and a fifth of quiet pink-ish noise at -60 dBFS: the room tone a tap profile needs, synthesized. */
const rooms = new Map<number, Promise<RoomProfile>>();
export function roomProfile(rate: number): Promise<RoomProfile> {
  let room = rooms.get(rate);
  if (!room) {
    let s = 9, b = 0;
    const tone = Float32Array.from({ length: Math.round(1.2 * rate) }, () => {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      b = 0.97 * b + 0.03 * (s / 2 ** 31 - 1);
      return 0.0035 * b + 0.0006 * (s / 2 ** 31 - 1);
    });
    room = measureRoom(tone, rate);
    rooms.set(rate, room);
  }
  return room;
}
