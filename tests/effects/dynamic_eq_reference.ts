/** The dynamic EQ of c/effects/dynamic_eq.h as a double-precision model, for its tests and the sidechain EQ's. */
import { SR } from '../dsp.ts';
import { coefficient } from '../lib/dynamics_reference.ts';

const toDb = (g: number) => 20 * Math.log10(g);

export interface Settings {
  type: number; frequency: number; q: number; gain: number; threshold: number; ratio: number; range: number;
  attack: number; release: number; detectorFrequency: number; detectorQ: number; listen: number;
}
export const DEFAULTS: Settings = {
  type: 0, frequency: 7000, q: 1, gain: 0, threshold: -30, ratio: 4, range: -12, attack: 0.002, release: 0.08,
  detectorFrequency: 0, detectorQ: 2, listen: 0,
};

/** Parameter jumps at frame `at`: gain, range and threshold then glide in dB, frequency and q in octaves and the
 * slope 1 - 1/ratio linearly, each with a 10 ms time constant (c/lib/smooth.h); the detector takes a new frequency at
 * once. */
export interface Jump { at: number; to: Partial<Settings> }

const f = Math.fround;
/** One step of c/lib/smooth.h's glide in float, as the module computes it: v = t + a (v - t), then t once within
 * `snap` or once a step no longer changes v (near t a float step stalls, 1.1e-4 octaves short of 13 at 48 kHz). */
function glideStep(v: number, t: number, snap: number): number {
  if (v === t) return v;
  const a = f(Math.exp(f(-1 / (0.01 * SR))));
  const w = f(t + f(a * f(v - t)));
  return Math.abs(w - t) <= snap || w === v ? t : w;
}
const SNAPS = { gain: 1e-4, range: 1e-4, octave: 1e-5, lq: 1e-5, threshold: 1e-4, slope: 1e-6 };

/** The dynamic EQ as c/effects/dynamic_eq.h documents it, in double: the output channels. The detector hears `key`
 * when given (the sidechain EQ's external source), else the input. */
export function reference(input: Float32Array[], s: Settings, jump?: Jump, key?: Float32Array[]): Float64Array[] {
  const glides = (p: Settings) => ({ gain: f(p.gain), range: f(p.range), octave: f(Math.log2(p.frequency)), lq: f(Math.log2(p.q)),
    threshold: f(p.threshold), slope: f(1 - 1 / p.ratio) });
  const target = { ...s, ...jump?.to };
  const now = glides(s), goal = glides(target);
  const detect = key ?? input;
  const svf = (hz: number, q: number) => {
    const g = Math.tan((Math.PI * hz) / SR), k = 1 / q, a1 = 1 / (1 + g * (g + k));
    return { k, a1, a2: g * a1, a3: g * g * a1 };
  };
  const tick = (c: { a1: number; a2: number; a3: number }, st: number[], x: number) => {
    const v3 = x - st[1]!, v1 = c.a1 * st[0]! + c.a2 * v3, v2 = st[1]! + c.a2 * st[0]! + c.a3 * v3;
    st[0] = 2 * v1 - st[0]!;
    st[1] = 2 * v2 - st[1]!;
    return [v1, v2] as const;
  };
  const detector = (p: Settings) => svf(p.detectorFrequency >= 20 ? p.detectorFrequency : p.frequency, p.detectorQ);
  let det = detector(s);
  const ds = detect.map(() => [0, 0]), bs = input.map(() => [0, 0]);
  const attack = coefficient(s.attack, SR), release = coefficient(s.release, SR);
  const out = input.map((x) => new Float64Array(x.length));
  let y = 0;
  for (let n = 0; n < input[0]!.length; n++) {
    if (jump && n === jump.at) det = detector(target);
    if (jump && n >= jump.at)
      for (const q of Object.keys(now) as (keyof typeof now)[]) now[q] = glideStep(now[q], goal[q], SNAPS[q]);
    // at their targets frequency and q give the band the targets' own coefficients, while they glide 2^octave
    const before = !jump || n < jump.at;
    const g0 = Math.tan((Math.PI * (before ? s.frequency : now.octave === goal.octave ? target.frequency : f(2 ** now.octave))) / SR);
    const k0 = before ? 1 / s.q : now.lq === goal.lq ? 1 / target.q : f(2 ** -now.lq);
    const bp = detect.map((x, c) => det.k * tick(det, ds[c]!, x[n]!)[0]);
    const level = toDb(Math.max(1e-6, ...bp.map(Math.abs)));
    const r = now.slope * Math.max(0, level - now.threshold);
    y = r + (r > y ? attack : release) * (y - r);
    const G = now.gain + (now.range < 0 ? -1 : 1) * Math.min(y, Math.abs(now.range)), A = 10 ** (G / 40);
    let g = g0, k = k0, m0 = 1, m1: number, m2 = 0;
    if (s.type === 0) [k, m1] = [k0 / A, (k0 / A) * (A * A - 1)];
    else if (s.type === 1) [g, m1, m2] = [g0 / Math.sqrt(A), k0 * (A - 1), A * A - 1];
    else [g, m0, m1, m2] = [g0 * Math.sqrt(A), A * A, k0 * (1 - A) * A, 1 - A * A];
    const a1 = 1 / (1 + g * (g + k)), band = { a1, a2: g * a1, a3: g * g * a1 };
    input.forEach((x, c) => {
      const [v1, v2] = tick(band, bs[c]!, x[n]!);
      out[c]![n] = s.listen ? bp[c]! : Math.abs(G) > 1e-9 ? m0 * x[n]! + m1 * v1 + m2 * v2 : x[n]!;
    });
  }
  return out;
}
