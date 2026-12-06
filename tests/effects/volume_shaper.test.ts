import { describe, expect, test } from 'bun:test';
import { customShape, volumeShaper } from '../../src/effects/volume_shaper.ts';
import type { ShapePoint } from '../../src/modulators/synth_lfo.ts';
import { clickScore, jumpScores } from '../click.ts';
import { noise, same, sine, SR } from '../dsp.ts';

const f = Math.fround;
const BEATS = [0.25, 0.5, 1, 2, 4, 8, 16, 1 / 6, 1 / 3, 2 / 3];
const SNAP = f(1e-6);

interface Point { x: number; y: number; power: number }
interface Curve { points: Point[]; smooth: boolean }
const pt = (x: number, y: number, power = 0): Point => ({ x: f(x), y: f(y), power: f(power) });
/** The ready curves of c/effects/volume_shaper.h: duck, pump, rampUp, rampDown, gate. */
const PRESETS: Curve[] = [
  { points: [pt(0, 0), pt(0.75, 1), pt(1, 1)], smooth: true },
  { points: [pt(0, 0, 3), pt(1, 1)], smooth: false },
  { points: [pt(0, 0), pt(1, 1)], smooth: false },
  { points: [pt(0, 1), pt(1, 0)], smooth: false },
  { points: [pt(0, 1), pt(0.5, 1), pt(0.5, 0), pt(1, 0)], smooth: false },
];
const h = (t: number) => (1 - Math.cos(Math.PI * t)) / 2;
const clamp01 = (x: number) => Math.min(1, Math.max(0, x));

/** The curve of the header at v in [0, 1) of its own loop (the phase already added), with the edge's window `w` (a
 * fraction of the cycle) before every step, in double. */
function curveAt({ points, smooth }: Curve, w: number, v: number): number {
  const n = points.length, xs: number[] = [];
  points.forEach((p, i) => xs.push(Math.max(clamp01(p.x), i ? xs[i - 1]! : 0)));
  const x = (i: number) => (i < n ? xs[i]! : xs[0]! + 1), y = (i: number) => points[i % n]!.y;
  const vv = v < xs[0]! ? v + 1 : v;
  let c = NaN;
  for (let i = 0; i < n; i++)
    if (x(i + 1) > x(i) && vv >= x(i) && vv < x(i + 1)) {
      const t = (vv - x(i)) / (x(i + 1) - x(i)), p = points[i]!.power, s = smooth ? h(t) : t;
      c = y(i) + (y(i + 1) - y(i)) * (Math.abs(p) < 0.01 ? s : Math.expm1(p * s) / Math.expm1(p));
      break;
    }
  const steps: [number, number][] = [];
  for (let i = 0; i < n; i++)
    if (x(i + 1) === x(i) && y(i + 1) !== y(i)) steps.push([x(i) === 0 ? 1 : x(i) - Math.floor(x(i)) || 1, y(i + 1) - y(i)]);
  steps.sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const [p, d] of steps) {
    if (merged.length && merged.at(-1)![0] === p) merged.at(-1)![1] += d;
    else merged.push([p, d]);
    if (merged.at(-1)![1] === 0) merged.pop();
  }
  merged.forEach(([p, d], j) => {
    const gap = p - (j ? merged[j - 1]![0] : merged.at(-1)![0] - 1), wj = Math.min(w, gap);
    let dist = p - v;
    if (dist <= 0) dist += 1;
    if (dist <= wj) c += d * h((wj - dist) / wj);
  });
  return clamp01(c);
}

/** dap_smooth2 of c/lib/smooth.h (two one-poles in series, each with half the time constant) in float, as the module
 * runs it: m = t + a (m - t), then v = m + a (v - m); both take t once both are within the snap or once a step changes
 * neither. */
class Smooth {
  fresh = true;
  mid: number;
  constructor(public value: number, public target: number, readonly a: number) { this.mid = value; }
  set(t: number) {
    this.target = t;
    if (this.fresh) this.value = this.mid = t;
  }
  next(): number {
    this.fresh = false;
    const t = this.target;
    if (this.value === t && this.mid === t) return this.value;
    const m = f(t + f(this.a * f(this.mid - t))), v = f(m + f(this.a * f(this.value - m)));
    const done = (Math.abs(f(v - t)) <= SNAP && Math.abs(f(m - t)) <= SNAP) || (v === this.value && m === this.mid);
    [this.value, this.mid] = done ? [t, t] : [v, m];
    return this.value;
  }
}

type Settings = Record<string, number>;
/** The volume shaper of c/effects/volume_shaper.h in double (its smoothers in float), sample by sample. */
class Model {
  bpm = f(128); division = 2; shape = 0; phase = 0; edge = f(0.002);
  custom = { x: [0, 0.75, 1], y: [0, 1, 1], power: [0, 0, 0], count: 3, index: 0, smooth: true };
  beat = (SR * 60) / f(128); cycle = 1;
  anchorP = 0; anchorB = 0; n = 0; k = 0; q = 0; uq = 0; du = 0; e = 0;
  readonly a = f(Math.exp(f(-1 / f(f(0.5 * f(0.01)) * SR))));
  depth = new Smooth(1, 1, this.a);
  offset = new Smooth(0, 0, this.a);
  fresh = true; pending = false; before = 0;

  constructor() {
    for (const a of [this.custom.x, this.custom.y, this.custom.power]) a.push(...Array.from({ length: 97 }, () => 0));
    this.resync(0);
  }
  curve(): Curve {
    if (this.shape < 5) return PRESETS[this.shape]!;
    const c = this.custom;
    return { points: Array.from({ length: c.count }, (_, i) => ({ x: c.x[i]!, y: c.y[i]!, power: c.power[i]! })), smooth: c.smooth };
  }
  end() { return Math.floor(this.anchorP + ((this.k + 1) * this.cycle - this.anchorB) * this.beat + 0.5); }
  nextCycle() {
    this.k++;
    [this.q, this.uq] = [this.e, 0];
    this.e = this.end();
    this.du = 1 / (this.e - this.q);
  }
  resync(b: number) {
    [this.anchorP, this.q, this.anchorB] = [this.n, this.n, b];
    const c = b / this.cycle;
    this.k = Math.floor(c);
    this.uq = c - this.k;
    this.e = this.end();
    this.du = this.e > this.n ? (1 - this.uq) / (this.e - this.n) : 0;
  }
  now(): number {
    while (this.n >= this.e) this.nextCycle();
    let v = this.uq + (this.n - this.q) * this.du + this.phase;
    if (v >= 1) v -= 1;
    return curveAt(this.curve(), (this.edge * SR) / (this.cycle * this.beat), v);
  }
  begin() {
    if (this.pending) return;
    this.pending = true;
    if (!this.fresh) this.before = this.now();
  }
  set(name: string, raw: number) {
    const value = f(raw), clamp = (lo: number, hi: number) => f(Math.min(f(hi), Math.max(f(lo), value)));
    const round = (lo: number, hi: number) => Math.floor(Math.min(hi, Math.max(lo, f(value + 0.5))));
    switch (name) {
      case 'bpm': {
        const bpm = clamp(20, 999);
        if (bpm === this.bpm) return;
        this.begin();
        while (this.n >= this.e) this.nextCycle();
        const u = this.uq + (this.n - this.q) * this.du;
        this.anchorB += (this.n - this.anchorP) / this.beat;
        this.anchorP = this.q = this.n;
        this.bpm = bpm;
        this.beat = (SR * 60) / bpm;
        this.uq = u;
        this.e = this.end();
        this.du = this.e > this.n ? (1 - u) / (this.e - this.n) : 0;
        return;
      }
      case 'division': {
        const d = round(0, 9);
        if (d === this.division) return;
        this.begin();
        const b = this.anchorB + (this.n - this.anchorP) / this.beat;
        this.division = d;
        this.cycle = BEATS[d]!;
        return this.resync(b);
      }
      case 'depth': return this.depth.set(clamp(0, 1));
      case 'shape': case 'phase': case 'edge': {
        const v = name === 'shape' ? round(0, 5) : name === 'phase' ? clamp(0, 1) : clamp(0.0005, 0.05);
        if (v === this[name]) return;
        this.begin();
        this[name] = v;
        return;
      }
      case 'position': this.begin(); return this.resync(clamp(0, 16));
      case 'customIndex': this.custom.index = round(0, 99); return;
    }
    if (this.shape === 5) this.begin();
    const c = this.custom, i = c.index;
    if (name === 'customPoints') c.count = round(1, 100);
    else if (name === 'customX') c.x[i] = clamp(0, 1);
    else if (name === 'customY') c.y[i] = clamp(0, 1);
    else if (name === 'customPower') c.power[i] = clamp(-20, 20);
    else if (name === 'customSmooth') c.smooth = clamp(0, 1) >= 0.5;
    else throw new Error(name);
  }
  /** The gain of the next sample. */
  gain(): number {
    if (this.pending && !this.fresh) {
      const jump = f(this.before - this.now());
      [this.offset.value, this.offset.mid] = [f(this.offset.value + jump), f(this.offset.mid + jump)];
    }
    this.pending = this.fresh = false;
    const c = this.now();
    this.n++;
    const d = this.depth.next(), o = this.offset.next();
    return f(1 - d * (1 - clamp01(c + o)));
  }
}

interface Ev { frame: number; param: string; value: number }
/** The model's output for `xs` with initial `params` and `events`. */
function model(xs: Float32Array[], params: Settings, events: readonly Ev[] = []): Float32Array[] {
  const m = new Model();
  for (const [k, v] of Object.entries(params)) m.set(k, v);
  const ys = xs.map((x) => new Float32Array(x.length));
  let e = 0;
  for (let i = 0; i < xs[0]!.length; i++) {
    for (; e < events.length && events[e]!.frame === i; e++) m.set(events[e]!.param, events[e]!.value);
    const g = m.gain();
    xs.forEach((x, c) => (ys[c]![i] = f(x[i]! * g)));
  }
  return ys;
}

const maxError = (a: ArrayLike<number>, b: ArrayLike<number>) => {
  let m = 0;
  for (let i = 0; i < a.length; i++) m = Math.max(m, Math.abs(a[i]! - b[i]!));
  return m;
};
/** The gain itself: the module on a constant input of 1. */
const gainOf = async (frames: number, params: Settings = {}, events: Ev[] = [], sampleRate = SR) =>
  (await volumeShaper.render({ sampleRate, input: [new Float32Array(frames).fill(1)], params, events }))[0]!;
/** Samples where the gain is exactly 0: the duck's bottom, the start of each cycle at depth 1. */
const zeros = (y: Float32Array) => y.reduce<number[]>((z, v, i) => (v === 0 ? [...z, i] : z), []);

describe('volume_shaper', () => {
  // 128 bpm in 1/4: a cycle of T = 22,500 samples; the edge of 2 ms is 96 samples.
  test('the duck at depth 1: silence on the beat, 1/4 at 1/4 of it, 3/4 at half, unity from 3/4 on; the edge before the beat', async () => {
    const y = await gainOf(3 * 22500);
    for (const k of [0, 1, 2]) {
      const at = (u: number) => y[Math.round(k * 22500 + u * 22500)]!;
      expect(at(0)).toBe(0);
      expect(Math.abs(at(1 / 4) - 0.25)).toBeLessThan(1e-6); // h(1/3)
      expect(Math.abs(at(1 / 2) - 0.75)).toBeLessThan(1e-6); // h(2/3)
      expect(at(3 / 4)).toBe(1);
      expect(at(3 / 4 - 0.01)).toBeLessThan(1); // 1 - 3.5e-4: one sample earlier still rounds to 1 in float
      expect(at(0.9)).toBe(1);
      if (k < 2) {
        expect(Math.abs(at(1 - 48 / 22500) - 0.5)).toBeLessThan(1e-6); // the window's middle, 1 ms before the beat
        expect(at(1 - 96 / 22500)).toBe(1); // its start
      }
    }
  });

  test('depth sets the floor 1 - depth; depth 0 passes the input bit for bit, NaN, infinities and -0 included', async () => {
    for (const depth of [0.25, 0.5, 0.8]) {
      const y = await gainOf(22600, { depth });
      expect([y[0], y[22500], y[16875]]).toEqual([f(1 - f(depth)), f(1 - f(depth)), 1]);
    }
    const x = [noise(40000, 3, 0.5), noise(40000, 4, 0.5)];
    x[0]!.set([Number.NaN, Number.POSITIVE_INFINITY], 10);
    x[1]!.set([-0, Number.NEGATIVE_INFINITY], 12);
    const events = [{ frame: 5000, param: 'shape', value: 4 }, { frame: 9000, param: 'position', value: 3 },
      { frame: 20000, param: 'phase', value: 0.4 }, { frame: 30000, param: 'bpm', value: 90 }];
    const y = await volumeShaper.render({ sampleRate: SR, input: x, params: { depth: 0 }, events });
    y.forEach((c, k) => expect(same(c, x[k]!)).toBe(true));
  });

  test('every ready curve follows the double-precision model within 1e-6, with phase, edge and depth set', async () => {
    const x = [noise(3 * SR, 5, 0.5), noise(3 * SR, 6, 0.5)];
    for (let shape = 0; shape < 5; shape++)
      for (const params of <Settings[]>[{ shape }, { shape, bpm: 140, division: 8, phase: 0.3, edge: 0.005, depth: 0.8 },
        { shape, bpm: 97, division: 0, phase: 0.85, edge: 0.0007 },
        { shape, bpm: 600, division: 0, phase: 0.6, edge: 0.03 }]) { // the edge outlasts the gate's half cycle
        const y = await volumeShaper.render({ sampleRate: SR, input: x, params });
        const ref = model(x, params);
        y.forEach((c, k) => expect({ params, k, error: maxError(c, ref[k]!) < 1e-6 }).toEqual({ params, k, error: true }));
      }
  });

  test('changes follow the model: shapes, phase, depth, tempo, division, edge, position and drawn curves, two channels', async () => {
    const A: ShapePoint[] = [{ x: 0, y: 0.2, power: -4 }, { x: 0.3, y: 1 }, { x: 0.5, y: 1, power: 2 }, { x: 0.5, y: 0.1 },
      { x: 0.8, y: 0.6, power: 5 }, { x: 1, y: 0.6 }];
    const B: ShapePoint[] = [{ x: 0.1, y: 0, power: 3 }, { x: 0.4, y: 0.9, power: -2 }, { x: 0.4, y: 0.3 }, { x: 0.7, y: 0.7 }];
    const events: Ev[] = [
      { frame: 10000, param: 'shape', value: 4 }, { frame: 20000, param: 'phase', value: 0.3 },
      { frame: 30000, param: 'depth', value: 0.5 }, { frame: 37000, param: 'bpm', value: 100 },
      { frame: 45000, param: 'division', value: 8 }, { frame: 52000, param: 'edge', value: 0.0007 },
      { frame: 60000, param: 'bpm', value: 133 }, { frame: 60000, param: 'position', value: 2.75 },
      ...customShape(A, 70000), { frame: 90000, param: 'customIndex', value: 3 }, { frame: 90000, param: 'customY', value: 0.4 },
      { frame: 100000, param: 'shape', value: 1 }, { frame: 110000, param: 'division', value: 4 },
      ...customShape(B, 120000, true), { frame: 140000, param: 'phase', value: 0.9 }, { frame: 150000, param: 'bpm', value: 175.5 },
      { frame: 160000, param: 'depth', value: 1 }, { frame: 160000, param: 'shape', value: 3 }, { frame: 170000, param: 'division', value: 9 },
      { frame: 175000, param: 'position', value: 15.9 },
    ];
    const x = [noise(4 * SR, 7, 0.5), noise(4 * SR, 8, 0.5)];
    const params = { bpm: 140, division: 1, depth: 0.9, edge: 0.004 };
    const y = await volumeShaper.render({ sampleRate: SR, input: x, params, events });
    const ref = model(x, params, events);
    y.forEach((c, k) => expect(maxError(c, ref[k]!)).toBeLessThan(1e-6));
  });

  test('custom before any drawing is the duck, bit for bit', async () => {
    const x = [noise(2 * SR, 9, 0.5)];
    const [duck] = await volumeShaper.render({ sampleRate: SR, input: x, params: { phase: 0.2 } });
    const [custom] = await volumeShaper.render({ sampleRate: SR, input: x, params: { phase: 0.2, shape: 5 } });
    expect(same(custom!, duck!)).toBe(true);
  });

  test('cycles start on sample round(k cb S) of their index: 10,000 cycles at 140 bpm in 1/16T at 8 kHz without drift', async () => {
    const sampleRate = 8000, S = (sampleRate * 60) / 140, cb = 1 / 6, frames = Math.floor(10000.5 * cb * S);
    const z = zeros(await gainOf(frames, { bpm: 140, division: 7 }, [], sampleRate));
    expect(z.length).toBe(10001);
    expect(z.every((n, k) => n === Math.floor(k * cb * S + 0.5))).toBe(true);
    expect(z[10000]).toBe(Math.round(10000 * cb * S));
  });

  test('each division lasts its beats: 1/16 to 4 bars and the triplets, at 128 bpm', async () => {
    const S = (SR * 60) / 128;
    for (let division = 0; division < 10; division++) {
      const cb = BEATS[division]!, frames = Math.floor(2.5 * cb * S);
      const z = zeros(await gainOf(frames, { division }));
      expect({ division, z }).toEqual({ division, z: [0, Math.floor(cb * S + 0.5), Math.floor(2 * cb * S + 0.5)] });
    }
  });

  test('a bpm change keeps the position: the next cycles follow from it at the new tempo', async () => {
    // 128 bpm in 1/16: T = 5625; at sample 13251 (u = 0.356 of the cycle from 11250) the tempo becomes 192 bpm, so the
    // rest takes 3624 x 3750 / 5625 = 2416 samples: the next cycles start on 15667, 19417 and 23167.
    const z = zeros(await gainOf(24000, { division: 0 }, [{ frame: 13251, param: 'bpm', value: 192 }]));
    expect(z).toEqual([0, 5625, 11250, 15667, 19417, 23167]);
  });

  test('a division change keeps the beat: switching to bars mid-beat continues the bar from beat 0', async () => {
    // At sample 50000 (beat 2.22 at 128 bpm), 1/4 becomes 1/1: the bar that began on sample 0 ends on 4 beats, 90000.
    const z = zeros(await gainOf(100000, {}, [{ frame: 50000, param: 'division', value: 4 }]));
    expect(z).toEqual([0, 22500, 45000, 90000]);
  });

  test('a position event puts beat P on its sample; once the glide ends, the output is a fresh render with that position', async () => {
    const x = [noise(100000, 10, 0.5)], at = 31111;
    for (const [P, division] of [[0, 2], [2.5, 4], [7.25, 0]] as const) {
      const [y] = await volumeShaper.render({ sampleRate: SR, input: x, params: { division }, events: [{ frame: at, param: 'position', value: P }] });
      const [fresh] = await volumeShaper.render({ sampleRate: SR, input: [x[0]!.subarray(at)], params: { division, position: P } });
      const glide = 8000; // the two-stage 10 ms glide of a jump of at most 1 snaps to 0 within 1e-6 after 4,005 samples
      expect({ P, same: same(y!.subarray(at + glide), fresh!.subarray(glide)) }).toEqual({ P, same: true });
    }
    // Beat 2.5 of a bar on sample 31111: the next bar starts 1.5 beats later.
    const z = zeros(await gainOf(80000, { division: 4 }, [{ frame: 31111, param: 'position', value: 2.5 }]));
    expect(z).toEqual([0, 31111 + 1.5 * 22500]);
  });

  test('phase starts each cycle further into the curve: the duck\'s bottom moves to (1 - phase) of the cycle', async () => {
    const y = await gainOf(2 * 22500, { phase: 0.25 });
    expect(y[16875]).toBeLessThan(1e-9);
    expect(y[0]).toBeCloseTo(h(0.25 / 0.75), 6);
    expect(Math.abs(y[16875 + 5625]! - 0.25)).toBeLessThan(1e-6);
  });

  test('edge is the raised cosine before each step: the gate closes over its length, half-way at its middle', async () => {
    // 128 bpm in 1/8: T = 11,250, the gate closes on 5625 and opens on 11,250; an edge of 5 ms is 240 samples.
    const y = await gainOf(11250, { shape: 4, division: 1, edge: 0.005 });
    expect([y[5625 - 241], y[5625 - 240], y[5625], y[11249 - 239]]).toEqual([1, 1, 0, 0]);
    expect(Math.abs(y[5625 - 120]! - 0.5)).toBeLessThan(1e-6);
    expect(Math.abs(y[11250 - 120]! - 0.5)).toBeLessThan(1e-6);
    expect(Math.abs(y[5625 - 60]! - (1 - h(0.75)))).toBeLessThan(1e-6);
  });

  // The click measure of e2e/docs.ts is the second difference d2 y[n] = y[n] - 2 y[n-1] + y[n-2]. For y = g x with x a
  // sine of amplitude A and w radians per sample, d2 y = g[n-1] d2 x + d2 g (x[n] + x[n-2]) / 2 + (g[n] - g[n-2])
  // (x[n] - x[n-2]) / 2, so |d2 y| <= A (w^2 + max |d2 g| + 2 w max |dg|). A raised cosine over E samples has
  // |dg| <= pi / (2E) and |d2 g| <= pi^2 / (2E^2), stutter's window bound; the curves add their own slope, at most 3.2
  // per cycle of T samples (the pump's end), and a corner of at most 4 / T where a segment meets a window's end or the
  // clamp to [0, 1].
  test('no step anywhere: the gain moves at most as a raised cosine over the edge, and a sine keeps stutter\'s second-difference bound', async () => {
    const A = 0.5, hz = 220, w = (2 * Math.PI * hz) / SR, T = 22500, E = 0.002 * SR;
    const G1 = Math.PI / (2 * E) + 3.2 / T, G2 = Math.PI ** 2 / (2 * E * E) + 4 / T;
    const x = sine(4 * T, hz, A);
    for (let shape = 0; shape < 5; shape++)
      for (const phase of [0, 0.3]) {
        const g = await gainOf(4 * T, { shape, phase });
        let dg = 0, d2g = 0;
        for (let i = 2; i < g.length; i++) {
          dg = Math.max(dg, Math.abs(g[i]! - g[i - 1]!));
          d2g = Math.max(d2g, Math.abs(g[i]! - 2 * g[i - 1]! + g[i - 2]!));
        }
        expect({ shape, phase, dg: dg <= G1, d2g: d2g <= G2 }).toEqual({ shape, phase, dg: true, d2g: true });
        const [y] = await volumeShaper.render({ sampleRate: SR, input: [x], params: { shape, phase } });
        let most = 0;
        for (let i = 2; i < y!.length; i++) most = Math.max(most, Math.abs(y![i]! - 2 * y![i - 1]! + y![i - 2]!));
        expect({ shape, phase, most: most <= A * (w * w + G2 + 2 * w * G1) }).toEqual({ shape, phase, most: true });
      }
  });

  // At the defaults the jump at frame 24,000 meets the duck near its floor (gain 0.02); with phase 0.4 it meets the
  // gain at 0.68, and no edge falls in the score's steady stretches. Without the glide, phase, position, shape and
  // division jumps there score 3.3 to 26.8 (probe of 2026-12-06).
  test('a parameter jump glides: click score below 3 from the default to 25% and 75% of each range, shapes and divisions too', async () => {
    const { params } = volumeShaper.spec;
    for (const base of [{}, { phase: 0.4 }] as Settings[]) {
      for (const q of params.filter((p) => !p.values && p.name !== 'customPoints' && p.name !== 'customIndex'))
        for (const u of [0.25, 0.75]) {
          const score = await clickScore(volumeShaper, q.name, q.min + u * (q.max - q.min), base);
          expect({ base, param: q.name, u, score: score < 3 }).toEqual({ base, param: q.name, u, score: true });
        }
      for (const [param, values] of [['shape', [1, 2, 3, 4]], ['division', [0, 4, 9]]] as const)
        for (const value of values) {
          const score = await clickScore(volumeShaper, param, value, base);
          expect({ base, param, value, score: score < 3 }).toEqual({ base, param, value, score: true });
        }
    }
    // Out of the depth-0 pass-through, whose process calls must still clear the smoother's fresh flag, depth glides.
    for (const base of [{ depth: 0 }, { depth: 0, phase: 0.4 }] as Settings[])
      expect({ base, score: (await clickScore(volumeShaper, 'depth', 0.75, base)) < 3 }).toEqual({ base, score: true });
    // A drawn curve replacing the duck mid-cycle, with the shape already custom.
    const y = await volumeShaper.render({ sampleRate: SR, input: [sine(48000, 220, 0.5)], params: { shape: 5 },
      events: customShape([{ x: 0, y: 1 }, { x: 0.5, y: 0 }], 24000) });
    const d2 = (i: number) => Math.abs(y[0]![i]! - 2 * y[0]![i - 1]! + y[0]![i - 2]!);
    let jump = 0, steady = 0;
    for (let i = 23999; i < 24064; i++) jump = Math.max(jump, d2(i));
    for (let i = 20000; i < 23998; i++) steady = Math.max(steady, d2(i));
    expect(jump / steady).toBeLessThan(3);
  });

  // plans/2026-12-06_22-30_clicks-everywhere.md: the one-poles of depth and of the carried level jump started at their
  // steepest slope, a corner in the gain (tests/click.ts' jumpScores: depth 0 -> 1 jumped 3.37, position 0 -> 12 beats
  // turned 3.52, every 48 samples a jump whose carry cornered). Both now glide in two stages; a jump enters both.
  test('depth and position: jumps and slow turns score below 3', async () => {
    const cases: [string, number, number, Settings][] = [['depth', 0, 1, {}], ['depth', 1, 0, {}], ['position', 0, 12, {}], ['position', 0, 4, {}], ['phase', 1, 0, {}]];
    for (const [param, from, to, params] of cases) {
      const s = await jumpScores(volumeShaper, param, from, to, { params });
      expect({ param, from, to, params, jump: s.jump < 3, turn: s.turn < 3 }).toEqual({ param, from, to, params, jump: true, turn: true });
    }
  });

  test('a reset restarts the curve: from the reset on, the output is a fresh render of the rest', async () => {
    const x = [noise(60000, 11, 0.5), noise(60000, 12, 0.5)], n = 20001;
    const params = { shape: 4, division: 8, phase: 0.1, depth: 0.7 };
    const y = await volumeShaper.render({ sampleRate: SR, input: x, params, events: [{ frame: 9000, param: 'shape', value: 1 }, { frame: n, reset: true }] });
    const fresh = await volumeShaper.render({ sampleRate: SR, input: x.map((c) => c.subarray(n)), params: { ...params, shape: 1 } });
    y.forEach((c, k) => expect(same(c.subarray(n), fresh[k]!)).toBe(true));
  });
});
