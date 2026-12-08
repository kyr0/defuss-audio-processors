/** The stereo imager's stereo field (requested 2026-12-06): where the energy sits between left and right, as a violin
 * per signal, the input above the output. Each sample pair (l, r), or its negation if l + r < 0, lies at the angle
 * atan2(r - l, l + r) of a polar vectorscope: 0 is the centre (mono), -45 and 45 degrees hard left and right, beyond them out of phase (side without
 * mid), the edges of the axis at -90 and 90 degrees; the pair adds its power l^2 + r^2 there. Why the angle and not
 * the level balance per frequency: widening raises the side signal, which shows in phase, not level; measured on
 * keys.wav through stereo_imager (2026-12-06), the level balance looked the same at widths 1 and 1.8, the angle
 * spread visibly. VERIFIED: tests/site/stereo-field.test.ts places mono, left-only and out-of-phase pairs. */
import { colors, surface } from 'defuss-audio-processors/ui/draw';

export const BINS = 41;

/** The power-weighted angle histogram of two channels' samples, its largest bin scaled to 1; zeros for silence. */
export function field(left: Float32Array, right: Float32Array): Float32Array {
  const out = new Float32Array(BINS);
  for (let i = 0; i < left.length; i++) {
    // a pair and its negation point the same way: turn the pair into the upper half plane (l + r >= 0)
    const l = left[i]!, r = right[i]!, p = l * l + r * r, s = l + r < 0 ? -1 : 1;
    if (p > 0) out[Math.round((Math.atan2(s * (r - l), s * (l + r)) / Math.PI + 0.5) * (BINS - 1))]! += p;
  }
  const peak = Math.max(...out);
  return peak > 1e-12 ? out.map((v) => v / peak) : out;
}

/** A stereo node's field on every call, from its last 4096 samples, smoothed over frames (each keeps 85% of the last,
 * about a fifth of a second at 60 frames per second). */
export function tap(ctx: AudioContext, node: AudioNode): () => Float32Array {
  const split = new ChannelSplitterNode(ctx, { numberOfOutputs: 2 });
  const [a, b] = [0, 1].map((k) => { const x = new AnalyserNode(ctx, { fftSize: 4096 }); split.connect(x, k); return x; }) as [AnalyserNode, AnalyserNode];
  node.connect(split);
  const l = new Float32Array(a.fftSize), r = new Float32Array(b.fftSize), smooth = new Float32Array(BINS);
  return () => {
    a.getFloatTimeDomainData(l);
    b.getFloatTimeDomainData(r);
    const now = field(l, r);
    for (let i = 0; i < BINS; i++) smooth[i] = 0.85 * smooth[i]! + 0.15 * now[i]!;
    return smooth;
  };
}

/** Horizontal violins, one row per signal, across the angle axis: out of phase at both ends, hard left and right a
 * quarter in, the centre in the middle. */
export function violins(canvas: HTMLCanvasElement, rows: readonly { name: string; density: Float32Array }[]): void {
  const { g, w, h } = surface(canvas), c = colors(), pad = w * 0.06, row = h / rows.length;
  // the centre, and hard left and right a quarter of the axis in from its ends (out of phase beyond them)
  const at = (share: number) => pad + share * (w - 2 * pad);
  g.strokeStyle = c.grid;
  g.lineWidth = 1;
  g.beginPath();
  for (const share of [0.25, 0.5, 0.75]) { g.moveTo(at(share), 0); g.lineTo(at(share), h); }
  g.stroke();
  g.font = `${Math.round(h / 12)}px ui-monospace, monospace`;
  g.fillStyle = c.text;
  for (const [label, share] of [['L', 0.25], ['C', 0.5], ['R', 0.75]] as const) g.fillText(label, at(share) - g.measureText(label).width / 2, h - 4);
  rows.forEach(({ name, density }, k) => {
    const color = k ? c.magenta : c.primary, mid = row * (k + 0.5), half = row * 0.42;
    const x = (i: number) => at(i / (BINS - 1));
    g.beginPath();
    density.forEach((v, i) => (i ? g.lineTo(x(i), mid - v * half) : g.moveTo(x(i), mid - v * half)));
    for (let i = BINS - 1; i >= 0; i--) g.lineTo(x(i), mid + density[i]! * half);
    g.closePath();
    g.fillStyle = color.replace(')', ' / 0.35)');
    g.fill();
    g.strokeStyle = color;
    g.lineWidth = 1.5;
    g.stroke();
    g.fillStyle = color;
    g.fillText(name, 4, mid - half + h / 14);
  });
}
