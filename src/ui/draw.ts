/** The screens of the module views: canvases in the theme's neon colours, shared by the cards, the rig's windows and the
 * analysis tools (in src/ui since 2026-12-08 so the library exports them for reuse; plans/2026-12-08_21-49_hero-rig-workflow.md). Every function draws one whole frame, so a screen holds no
 * state between frames. VERIFIED: the docs e2e screenshots and runs show each card's screen while it plays. */

/** How often screens redraw: 20 frames a second shows a meter's or a chart's motion smoothly, and each frame's work
 * (reading rings, analysing, drawing) is main-thread time an app shares with everything else (requested 2026-12-09). */
export const CHART_FPS = 20;

/** Calls `draw` on animation frames, at most `fps` times a second; returns a stop function. A frame is due 5 ms early,
 * so a 60 Hz display draws every third frame (50 ms) rather than drifting to every fourth. */
export function animate(draw: (now: number) => void, fps = CHART_FPS): () => void {
  let last = -Infinity, id = 0;
  const frame = (now: number) => {
    if (now - last >= 1000 / fps - 5) { last = now; draw(now); }
    id = requestAnimationFrame(frame);
  };
  id = requestAnimationFrame(frame);
  return () => cancelAnimationFrame(id);
}

export interface Palette {
  primary: string;
  magenta: string;
  green: string;
  amber: string;
  grid: string;
  text: string;
}

let palette: Palette | null = null;
/** The theme's colours, read once per theme (resetPalette() after a mode change). */
export function colors(): Palette {
  if (palette) return palette;
  const css = getComputedStyle(document.documentElement);
  const v = (name: string) => css.getPropertyValue(name).trim() || '#0ff';
  palette = { primary: 'oklch(0.84 0.14 200)', magenta: v('--dap-magenta'), green: 'oklch(0.84 0.19 145)', amber: 'oklch(0.85 0.15 85)', grid: 'oklch(0.84 0.14 200 / 0.12)', text: 'oklch(0.9 0.04 220 / 0.85)' };
  return palette;
}
export const resetPalette = () => (palette = null);

/** The canvas's 2D context, its backing store sized to its box and the device pixel ratio. */
export function surface(canvas: HTMLCanvasElement): { g: CanvasRenderingContext2D; w: number; h: number } {
  const dpr = Math.min(2, globalThis.devicePixelRatio || 1);
  const w = Math.max(1, Math.round(canvas.clientWidth * dpr)), h = Math.max(1, Math.round(canvas.clientHeight * dpr));
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  const g = canvas.getContext('2d')!;
  g.clearRect(0, 0, w, h);
  return { g, w, h };
}

function glow(g: CanvasRenderingContext2D, color: string, blur = 10) {
  g.shadowColor = color;
  g.shadowBlur = blur;
  g.strokeStyle = color;
}

const freqBuffer = new Map<AnalyserNode, { f: Float32Array<ArrayBuffer>; t: Float32Array<ArrayBuffer> }>();
/** A live analyser: the spectrum on a log axis from 20 Hz to 20 kHz (filled) and the waveform over it. */
export function spectrum(canvas: HTMLCanvasElement, analyser: AnalyserNode, bands: readonly (readonly [number, number])[] = []): void {
  const { g, w, h } = surface(canvas), c = colors();
  let bufs = freqBuffer.get(analyser);
  if (!bufs) freqBuffer.set(analyser, (bufs = { f: new Float32Array(analyser.frequencyBinCount), t: new Float32Array(analyser.fftSize) }));
  analyser.getFloatFrequencyData(bufs.f);
  analyser.getFloatTimeDomainData(bufs.t);
  const nyquist = analyser.context.sampleRate / 2, bins = bufs.f.length;
  const x = (f: number) => (Math.log(f / 20) / Math.log(1000)) * w;
  const y = (db: number) => h - ((Math.max(-100, Math.min(0, db)) + 100) / 100) * h;
  // where the module acts (site/bands.ts): translucent cyan columns under the spectrum, overlaps adding up
  g.fillStyle = 'oklch(0.84 0.14 200 / 0.13)';
  for (const [lo, hi] of bands) {
    const a = Math.max(0, x(Math.max(lo, 1))), b = Math.min(w, x(hi));
    if (b > a) g.fillRect(a, 0, b - a, h);
  }
  g.beginPath();
  g.moveTo(0, h);
  for (let px = 0; px <= w; px += 2) {
    const f = 20 * 1000 ** (px / w), bin = Math.min(bins - 1, Math.round((f / nyquist) * bins));
    g.lineTo(px, y(bufs.f[bin]!));
  }
  g.lineTo(w, h);
  const grad = g.createLinearGradient(0, 0, 0, h);
  grad.addColorStop(0, 'oklch(0.72 0.24 340 / 0.55)');
  grad.addColorStop(1, 'oklch(0.84 0.14 200 / 0.05)');
  g.fillStyle = grad;
  g.fill();
  glow(g, c.primary, 8);
  g.lineWidth = 1.5 * (w / canvas.clientWidth);
  g.stroke();
  // the waveform, centred
  g.beginPath();
  const t = bufs.t, step = t.length / w;
  for (let px = 0; px < w; px++) {
    const v = t[Math.floor(px * step)]!;
    if (px) g.lineTo(px, h / 2 - v * h * 0.45);
    else g.moveTo(px, h / 2 - v * h * 0.45);
  }
  glow(g, c.magenta, 6);
  g.globalAlpha = 0.8;
  g.stroke();
  g.globalAlpha = 1;
  g.shadowBlur = 0;
  label(g, ['100', '1k', '10k'].map((s, i) => [x([100, 1000, 10000][i]!), s] as [number, string]), h);
}

function label(g: CanvasRenderingContext2D, ticks: [number, string][], h: number) {
  const c = colors();
  g.fillStyle = c.text;
  g.font = `${Math.round(h / 12)}px ui-monospace, monospace`;
  for (const [px, s] of ticks) g.fillText(s, px + 3, h - 4);
}

/** A whole recording's waveform (min and max per pixel column) with a playhead at `position` (0-1, or none). */
export function waveform(canvas: HTMLCanvasElement, channels: readonly Float32Array[], position: number | null, marks: number[] = []): void {
  const { g, w, h } = surface(canvas), c = colors();
  const n = channels[0]?.length ?? 0;
  if (!n) return;
  const rows = channels.length, rowH = h / rows;
  channels.forEach((x, k) => {
    const mid = rowH * k + rowH / 2, per = n / w;
    g.beginPath();
    for (let px = 0; px < w; px++) {
      let lo = 1, hi = -1;
      const a = Math.floor(px * per), b = Math.min(n, Math.floor((px + 1) * per) + 1);
      for (let i = a; i < b; i++) { const v = x[i]!; if (v < lo) lo = v; if (v > hi) hi = v; }
      if (lo > hi) continue;
      g.moveTo(px + 0.5, mid - hi * rowH * 0.46);
      g.lineTo(px + 0.5, mid - lo * rowH * 0.46);
    }
    glow(g, k ? c.magenta : c.primary, 4);
    g.lineWidth = 1;
    g.stroke();
  });
  g.shadowBlur = 0;
  g.fillStyle = c.amber;
  for (const m of marks) g.fillRect(m * w - 1, 0, 2, h);
  if (position !== null) {
    g.fillStyle = 'oklch(1 0 0 / 0.9)';
    g.fillRect(position * w, 0, Math.max(1, w / 400), h);
  }
}

/** Value series over time (one line each) between `min` and `max`, with a playhead. */
export function series(canvas: HTMLCanvasElement, lines: readonly ArrayLike<number>[], min: number, max: number, position: number | null, names: string[] = []): void {
  const { g, w, h } = surface(canvas), c = colors();
  const palette = [c.primary, c.magenta, c.green, c.amber];
  lines.forEach((line, k) => {
    const n = line.length;
    if (!n) return;
    g.beginPath();
    for (let px = 0; px < w; px++) {
      const v = line[Math.min(n - 1, Math.floor((px / w) * n))]!;
      const y = h - ((Math.max(min, Math.min(max, v)) - min) / (max - min)) * h * 0.9 - h * 0.05;
      if (px) g.lineTo(px, y);
      else g.moveTo(px, y);
    }
    glow(g, palette[k % palette.length]!, 6);
    g.lineWidth = 1.5;
    g.stroke();
  });
  g.shadowBlur = 0;
  // the names at the top right, inside a margin of most of a line, so they clear the screen's border and corner
  const size = Math.round(h / 12), pad = Math.max(8, Math.round(size * 0.8));
  g.font = `${size}px ui-monospace, monospace`;
  g.textBaseline = 'top';
  names.forEach((s, k) => {
    g.fillStyle = palette[k % palette.length]!;
    g.fillText(s, w - pad - g.measureText(s).width, pad + k * Math.round(size * 1.3));
  });
  g.textBaseline = 'alphabetic';
  if (position !== null) {
    g.fillStyle = 'oklch(1 0 0 / 0.9)';
    g.fillRect(position * w, 0, Math.max(1, w / 400), h);
  }
}

/** A heat map of columns (time) by rows (low to high), values 0-1, drawn bottom-up, with a playhead. */
export function heatmap(canvas: HTMLCanvasElement, columns: readonly ArrayLike<number>[], rows: number, position: number | null, lowRow = 0, highRow = rows): void {
  const { g, w, h } = surface(canvas);
  if (!columns.length) return;
  const image = g.createImageData(w, h), span = highRow - lowRow;
  for (let px = 0; px < w; px++) {
    const col = columns[Math.min(columns.length - 1, Math.floor((px / w) * columns.length))]!;
    for (let py = 0; py < h; py++) {
      const row = lowRow + Math.floor(((h - 1 - py) / h) * span);
      const v = Math.max(0, Math.min(1, col[row] ?? 0));
      const at = 4 * (py * w + px);
      // dark violet → cyan → white
      image.data[at] = Math.round(30 + 200 * v * v);
      image.data[at + 1] = Math.round(20 + 235 * v);
      image.data[at + 2] = Math.round(60 + 195 * Math.sqrt(v));
      image.data[at + 3] = Math.round(255 * Math.min(1, 0.15 + 1.2 * v));
    }
  }
  g.putImageData(image, 0, 0);
  if (position !== null) {
    g.fillStyle = 'oklch(1 0 0 / 0.9)';
    g.fillRect(position * w, 0, Math.max(1, w / 400), h);
  }
}

/** Note bars on a pitch axis (MIDI `low` to `high`) over `duration` seconds. */
export function notes(canvas: HTMLCanvasElement, list: { midi: number; start: number; end: number }[], duration: number, low: number, high: number, position: number | null): void {
  const { g, w, h } = surface(canvas), c = colors();
  const row = h / (high - low + 1);
  g.fillStyle = c.grid;
  for (let m = low; m <= high; m++) if ([1, 3, 6, 8, 10].includes(m % 12)) g.fillRect(0, h - (m - low + 1) * row, w, row);
  for (const n of list) {
    const x0 = (n.start / duration) * w, x1 = Math.max(x0 + 3, ((n.end + 0.05) / duration) * w), y = h - (n.midi - low + 1) * row;
    g.shadowColor = c.magenta;
    g.shadowBlur = 10;
    g.fillStyle = c.magenta;
    g.fillRect(x0, y + 1, x1 - x0, Math.max(2, row - 2));
  }
  g.shadowBlur = 0;
  if (position !== null) {
    g.fillStyle = 'oklch(1 0 0 / 0.9)';
    g.fillRect(position * w, 0, Math.max(1, w / 400), h);
  }
}
