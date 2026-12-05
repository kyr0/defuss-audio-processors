import { describe, expect, test } from 'bun:test';
import { stutter } from '../../src/effects/stutter.ts';
import { noise, same, sine, SR } from '../dsp.ts';

interface Settings { bpm: number; division: number; gate: number; decay: number; fade: number }
const DEFAULTS: Settings = { bpm: 128, division: 3, gate: 1, decay: 0, fade: 0.002 };
const BEATS = [2, 1, 1 / 2, 1 / 4, 1 / 8, 1 / 16, 1 / 3, 1 / 6, 1 / 12];
const f = Math.fround;
const sliceLength = (s: Settings) => Math.floor(SR * 60 / f(s.bpm) * f(BEATS[s.division]!) + 0.5);
const fadeLength = (s: Settings) => Math.max(1, Math.floor(f(s.fade) * SR + 0.5));
const h = (v: number) => 0.5 - 0.5 * Math.cos(Math.PI * v);

type Ev = [number, keyof Settings | 'active', number];

/** The stutter of c/effects/stutter.h in double: every channel's output for `events` ([frame, param, value]). */
function model(xs: Float32Array[], events: Ev[], initial: Partial<Settings> = {}): Float64Array[] {
  const p: Settings = { ...DEFAULTS, ...initial };
  const ys = xs.map((x) => new Float64Array(x.length));
  const buf = xs.map(() => new Float64Array(6 * SR));
  let active = 0, running = false, leaving = false, pending = false;
  let len = 0, k = 0, r = 0, sound = 0, edge = 0, gain = 1, xf = 1, j = 0;
  const repeat = () => {
    sound = Math.max(1, Math.floor(f(p.gate) * len + 0.5));
    edge = Math.min(fadeLength(p), Math.floor(sound / 2));
    gain = 10 ** (-f(p.decay) * r / 20);
  };
  const begin = () => {
    len = sliceLength(p);
    [running, leaving, pending, k, r, j, xf] = [true, false, false, 0, 0, 0, fadeLength(p)];
    repeat();
  };
  const window = () => {
    if (r && k < edge) return h((k + 0.5) / edge);
    if (k < sound - edge) return 1;
    if (k < sound) return h((sound - k - 0.5) / edge);
    return 0;
  };
  let e = 0;
  for (let i = 0; i < xs[0]!.length; i++) {
    for (; e < events.length && events[e]![0] === i; e++) {
      const [, name, value] = events[e]!;
      if (name !== 'active') { p[name] = value; continue; }
      if (value === active) continue;
      active = value;
      if (value) {
        if (!running) begin();
        else pending = true;
      } else {
        pending = false;
        if (running && !leaving) {
          if (!j) {
            running = false;
            continue;
          }
          leaving = true;
          if (j === xf) xf = j = fadeLength(p);
        }
      }
    }
    if (!running) {
      xs.forEach((x, c) => (ys[c]![i] = x[i]!));
      continue;
    }
    if (leaving) j--;
    else if (j < xf) j++;
    const steady = !leaving && j === xf, c = h(j / xf), wg = window() * gain;
    xs.forEach((x, ch) => {
      const v = r ? buf[ch]![k]! : (buf[ch]![k] = x[i]!);
      ys[ch]![i] = steady ? v * wg : x[i]! + c * (v * wg - x[i]!);
    });
    if (++k === len) {
      [k, r] = [0, r + 1];
      repeat();
    }
    if (leaving && !j) {
      running = leaving = false;
      if (pending) begin();
    }
  }
  return ys;
}

const toEvents = (ev: Ev[]) => ev.map(([frame, param, value]) => ({ frame, param, value }));
const maxError = (a: ArrayLike<number>, b: ArrayLike<number>) => {
  let m = 0;
  for (let i = 0; i < a.length; i++) m = Math.max(m, Math.abs(a[i]! - b[i]!));
  return m;
};

describe('stutter', () => {
  test('inactive passes the input bit for bit', async () => {
    const x = [noise(30000, 1, 0.5), noise(30000, 2, 0.5)];
    const y = await stutter.render({ sampleRate: SR, input: x, params: { gate: 0.3, decay: 6 } });
    y.forEach((c, k) => expect(same(c, x[k]!)).toBe(true));
  });

  // Regression: on and off at the same frame used to wrap the fade counter below zero and stutter for 2^32 samples.
  test('on and off at the same frame leave the input untouched, bit for bit', async () => {
    const x = [noise(48000, 1, 0.5), noise(48000, 2, 0.5)];
    const events = [{ frame: 1000, param: 'active', value: 1 }, { frame: 1000, param: 'active', value: 0 }];
    const y = await stutter.render({ sampleRate: SR, input: x, events });
    y.forEach((c, k) => expect(same(c, x[k]!)).toBe(true));
  });

  test('repeats equal their slice bit for bit at the period of the division, and the input returns after the off fade', async () => {
    for (const [bpm, division, L] of [[128, 3, 5625], [120, 6, 8000], [20, 0, 288000]] as const) {
      const s = { ...DEFAULTS, bpm, division };
      expect(sliceLength(s)).toBe(L);
      const n0 = 1111, repeats = 3, off = n0 + repeats * L + 100, F = fadeLength(s);
      const x = noise(off + 5000, 4, 0.5);
      const [y] = await stutter.render({ sampleRate: SR, input: [x], params: { bpm, division }, events: toEvents([[n0, 'active', 1], [off, 'active', 0]]) });
      expect(same(y!.subarray(0, n0), x.subarray(0, n0))).toBe(true);
      expect(same(y!.subarray(n0, n0 + L - F), x.subarray(n0, n0 + L - F))).toBe(true); // the first pass
      for (let r = 1; r < repeats; r++)
        expect({ L, r, same: same(y!.subarray(n0 + r * L + F, n0 + (r + 1) * L - F), x.subarray(n0 + F, n0 + L - F)) }).toEqual({ L, r, same: true });
      expect(same(y!.subarray(off + F - 1), x.subarray(off + F - 1))).toBe(true);
      expect(y![off + F - 2]).not.toBe(x[off + F - 2]!);
    }
  });

  test('gate, decay, triplets, a retrigger during the leaving fade and two channels follow the model', async () => {
    const x = [noise(60000, 5, 0.5), noise(60000, 6, 0.5)];
    const params = { bpm: 140, division: 7, gate: 0.6, decay: 4, fade: 0.003 };
    const F = fadeLength({ ...DEFAULTS, ...params });
    const ev: Ev[] = [[1234, 'active', 1], [20000, 'active', 0], [20000 + F / 2, 'active', 1], [27000, 'gate', 0.25],
      [33000, 'fade', 0.0007], [41000, 'active', 0], [41000 + 3, 'active', 1], [41010, 'active', 0], [50000, 'active', 1],
      [50000 + 20, 'active', 0]];
    const y = await stutter.render({ sampleRate: SR, input: x, params, events: toEvents(ev) });
    const ref = model(x, ev, params);
    y.forEach((c, k) => expect(maxError(c, ref[k]!)).toBeLessThan(1e-6));
    // The retrigger starts its slice where the leaving fade ends: the output then is the input again.
    expect(same(y[0]!.subarray(20000 + F, 20000 + F + 1000), x[0]!.subarray(20000 + F, 20000 + F + 1000))).toBe(true);
    // Decay: repeat 2 of the first slice is 8 dB below the slice.
    const L = sliceLength({ ...DEFAULTS, ...params });
    const at = 1234 + 2 * L + 2 * F;
    expect(y[0]![at]! / x[0]![1234 + 2 * F]!).toBeCloseTo(10 ** (-8 / 20), 6);
  });

  // The click measure of e2e/docs.ts is the second difference d2[n] = y[n] - 2y[n-1] + y[n-2]. A sine A sin(wn)
  // under a window with |w'| <= pi / (2E) and |w''| <= pi^2 / (2E^2) per sample has |d2| <= A (w^2 + 2 w pi / (2E) +
  // pi^2 / (2E^2)); a crossfade between two such signals at most twice that plus the dry sine's A w^2.
  test('no step at the loop seams or the switches: the second difference stays within its sine-window bound', async () => {
    const A = 0.5, hz = 220, w = (2 * Math.PI * hz) / SR;
    const x = sine(60000, hz, A);
    const s = { ...DEFAULTS, bpm: 133, division: 4 };
    const L = sliceLength(s), F = fadeLength(s);
    const n0 = Math.round(SR / hz / 4) + 5 * Math.round(SR / hz); // near a peak, so a hard seam would jump
    const off = n0 + 4 * L + L / 3;
    const [y] = await stutter.render({ sampleRate: SR, input: [x], params: { bpm: 133, division: 4 }, events: toEvents([[n0, 'active', 1], [Math.round(off), 'active', 0]]) });
    const d2 = (i: number) => Math.abs(y![i]! - 2 * y![i - 1]! + y![i - 2]!);
    const window = A * (w * w + (w * Math.PI) / F + Math.PI ** 2 / (2 * F * F));
    for (let r = 1; r <= 4; r++) {
      const seam = n0 + r * L;
      expect(Math.abs(x[seam - 1]! - x[n0]!)).toBeGreaterThan(0.3); // the slice's ends differ
      let most = 0;
      for (let i = seam - F - 2; i < seam + F + 2; i++) most = Math.max(most, d2(i));
      expect({ r, most: most <= window }).toEqual({ r, most: true });
    }
    let most = 0;
    for (let i = Math.round(off) - 2; i < Math.round(off) + F + 2; i++) most = Math.max(most, d2(i));
    expect(most).toBeLessThanOrEqual(2 * window + A * w * w);
    for (let i = n0 - 2; i < n0 + F + 2; i++) expect(d2(i)).toBeLessThanOrEqual(A * w * w * 1.0001); // on: the input itself
  });
});
