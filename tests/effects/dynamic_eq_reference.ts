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

/** Parameter jumps at frame `at`: gain then glides in dB, frequency and q in octaves, through c/lib/smooth.h's
 * two-stage glide over 10 ms, threshold in dB and the slope 1 - 1/ratio over 30 ms; detectorFrequency and detectorQ
 * glide in octaves over 10 ms, and a detector that follows the band (detectorFrequency below 20 Hz) takes the band's
 * new frequency at once; the follower's attack and release coefficients glide over 10 ms (c/lib/dynamics.h). A range
 * change applies at once, and the band gain glides from its value onto the new range's curve: the difference of the
 * two curves at the follower's value glides to 0 over 10 ms. */
export interface Jump { at: number; to: Partial<Settings> }

const f = Math.fround;
/** c/lib/smooth.h's two-stage glide in float, as the module computes it: m = t + a (m - t), then v = m + a (v - m);
 * both take t once both are within `snap`, or once a step no longer changes either (a float step stalls near t). */
class Glide {
  mid: number;
  constructor(public value: number, public target: number, readonly seconds: number, readonly snap: number) { this.mid = value; }
  next(): number {
    const t = this.target;
    if (this.value === t && this.mid === t) return this.value;
    const a = f(Math.exp(f(-1 / f(f(0.5 * this.seconds) * SR))));
    const m = f(t + f(a * f(this.mid - t))), v = f(m + f(a * f(this.value - m)));
    const end = (Math.abs(v - t) <= this.snap && Math.abs(m - t) <= this.snap) || (v === this.value && m === this.mid);
    this.value = end ? t : v;
    this.mid = end ? t : m;
    return this.value;
  }
  moving() { return this.value !== this.target || this.mid !== this.target; }
}

/** The dynamic EQ as c/effects/dynamic_eq.h documents it, in double: the output channels. The detector hears `key`
 * when given (the sidechain EQ's external source), else the input. */
export function reference(input: Float32Array[], s: Settings, jump?: Jump, key?: Float32Array[]): Float64Array[] {
  const target = { ...s, ...jump?.to };
  const df = (p: Settings) => (p.detectorFrequency >= 20 ? p.detectorFrequency : p.frequency);
  const glide = (from: number, to: number, seconds: number, snap: number) => new Glide(f(from), f(to), seconds, snap);
  const gain = glide(s.gain, target.gain, 0.01, 1e-4), octave = glide(Math.log2(s.frequency), Math.log2(target.frequency), 0.01, 1e-5);
  const lq = glide(Math.log2(s.q), Math.log2(target.q), 0.01, 1e-5), threshold = glide(s.threshold, target.threshold, 0.03, 1e-4);
  const slope = glide(1 - 1 / s.ratio, 1 - 1 / target.ratio, 0.03, 1e-6), offset = glide(0, 0, 0.01, 1e-4);
  // a band frequency set while the detector follows the band moves the detector at once
  const follows = jump !== undefined && 'frequency' in jump.to && s.detectorFrequency < 20 && target.detectorFrequency < 20;
  const detOctave = glide(Math.log2(follows ? df(target) : df(s)), Math.log2(df(target)), 0.01, 1e-5);
  const detLq = glide(Math.log2(s.detectorQ), Math.log2(target.detectorQ), 0.01, 1e-5);
  const curve = (y: number, range: number) => (range < 0 ? -1 : 1) * Math.min(y, Math.abs(range));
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
  let det = svf(df(s), s.detectorQ);
  const ds = detect.map(() => [0, 0]), bs = input.map(() => [0, 0]);
  const attack = glide(coefficient(s.attack, SR), coefficient(target.attack, SR), 0.01, 1e-7);
  const release = glide(coefficient(s.release, SR), coefficient(target.release, SR), 0.01, 1e-7);
  const out = input.map((x) => new Float64Array(x.length));
  let y = 0;
  for (let n = 0; n < input[0]!.length; n++) {
    const before = !jump || n < jump.at;
    if (!before) {
      for (const g of [gain, octave, lq, threshold, slope, offset, attack, release]) g.next();
      // the detector at the glides' point; at their targets the targets' own coefficients
      const [o, q] = [detOctave.next(), detLq.next()];
      det = detOctave.moving() || detLq.moving() ? svf(f(2 ** o), f(2 ** q)) : svf(df(target), target.detectorQ);
    }
    // at their targets frequency and q give the band the targets' own coefficients, while they glide 2^octave
    const g0 = Math.tan((Math.PI * (before ? s.frequency : octave.moving() ? f(2 ** octave.value) : target.frequency)) / SR);
    const k0 = before ? 1 / s.q : lq.moving() ? f(2 ** -lq.value) : 1 / target.q;
    const bp = detect.map((x, c) => det.k * tick(det, ds[c]!, x[n]!)[0]);
    const level = toDb(Math.max(1e-6, ...bp.map(Math.abs)));
    const r = slope.value * Math.max(0, level - threshold.value);
    y = r + (r > y ? attack.value : release.value) * (y - r);
    if (jump && n === jump.at && target.range !== s.range) {
      const d = f(curve(y, s.range) - curve(y, target.range));
      offset.value = f(offset.value + d);
      offset.mid = f(offset.mid + d);
    }
    const G = gain.value + curve(y, before ? s.range : target.range) + offset.value, A = 10 ** (G / 40);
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
