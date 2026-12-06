import { describe, expect, test } from 'bun:test';
import { create as createFFT } from '../../src/analysis/fft.ts';
import { stutter } from '../../src/effects/stutter.ts';
import { noise, same, sine, SR } from '../dsp.ts';

interface Settings { bpm: number; division: number; gate: number; decay: number; fade: number; pitch: number; reverse: number }
const DEFAULTS: Settings = { bpm: 128, division: 3, gate: 1, decay: 0, fade: 0.002, pitch: 0, reverse: 0 };
const BEATS = [2, 1, 1 / 2, 1 / 4, 1 / 8, 1 / 16, 1 / 3, 1 / 6, 1 / 12];
const f = Math.fround;
const sliceLength = (s: Settings) => Math.floor(SR * 60 / f(s.bpm) * f(BEATS[s.division]!) + 0.5);
const fadeLength = (s: Settings) => Math.max(1, Math.floor(f(s.fade) * SR + 0.5));
const h = (v: number) => 0.5 - 0.5 * Math.cos(Math.PI * v);
/** 4-point, 3rd-order Hermite between x0 and x1 at t (c/dap.h), in double. */
const hermite = (xm1: number, x0: number, x1: number, x2: number, t: number) =>
  ((((0.5 * (x2 - xm1) + 1.5 * (x0 - x1)) * t + (xm1 - 2.5 * x0 + 2 * x1 - 0.5 * x2)) * t + 0.5 * (x1 - xm1)) * t + x0);

type Ev = [number, keyof Settings | 'active', number];

/** The stutter of c/effects/stutter.h in double: every channel's output for `events` ([frame, param, value]). */
function model(xs: Float32Array[], events: Ev[], initial: Partial<Settings> = {}): Float64Array[] {
  const p: Settings = { ...DEFAULTS, ...initial };
  const ys = xs.map((x) => new Float64Array(x.length));
  const buf = xs.map(() => new Float64Array(6 * SR));
  let active = 0, running = false, leaving = false, pending = false;
  let len = 0, k = 0, r = 0, sound = 0, edge = 0, gain = 1, xf = 1, j = 0, shift = 0, rate = 1, backward = false;
  const repeat = () => {
    // The transposition grows by `pitch` per repeat, within +-48 semitones; the first pass plays the input.
    shift = r ? Math.min(48, Math.max(-48, f(shift + f(p.pitch)))) : 0;
    rate = 2 ** (shift / 12);
    backward = r > 0 && p.reverse >= 0.5;
    sound = Math.floor(f(p.gate) * len + 0.5);
    if (rate > 1) sound = Math.min(sound, Math.floor((len - 1) / rate) + 1); // a sped-up repeat lasts as its slice does
    sound = Math.max(1, sound);
    edge = Math.min(fadeLength(p), Math.floor(sound / 2));
    gain = 10 ** (-f(p.decay) * r / 20);
  };
  // Sample k of repeat r >= 1: position k rate in the slice, or (S - 1 - k) rate backwards, Hermite between samples.
  const read = (b: Float64Array) => {
    if (k >= sound) return b[k]!;
    const at = (backward ? sound - 1 - k : k) * rate, last = len - 1, i = Math.min(Math.floor(at), last), t = at - i;
    if (t === 0) return b[i]!;
    return hermite(b[Math.max(0, i - 1)]!, b[i]!, b[Math.min(last, i + 1)]!, b[Math.min(last, i + 2)]!, t);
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
      const v = r ? read(buf[ch]!) : (buf[ch]![k] = x[i]!);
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

  test('reverse plays each repeat backwards, bit for bit at pitch 0; pitch +12 plays repeat r 2^r times as fast', async () => {
    const s = { ...DEFAULTS, bpm: 120, division: 3 }, L = sliceLength(s), F = fadeLength(s), n0 = 777;
    const x = noise(n0 + 4 * L, 21, 0.5);
    const at = (r: number, k: number) => n0 + r * L + k;
    const [back] = await stutter.render({ sampleRate: SR, input: [x], params: { bpm: 120, reverse: 1 }, events: toEvents([[n0, 'active', 1]]) });
    const reversed = x.slice(n0, n0 + L).reverse();
    for (let r = 1; r < 4; r++) expect({ r, same: same(back!.subarray(at(r, F), at(r, L - F)), reversed.subarray(F, L - F)) }).toEqual({ r, same: true });
    // Rates 2 and 4 read whole samples: repeat 1 sounds the (L - 1) / 2 + 1 samples its slice lasts, repeat 2 a quarter.
    const [up] = await stutter.render({ sampleRate: SR, input: [x], params: { bpm: 120, pitch: 12 }, events: toEvents([[n0, 'active', 1]]) });
    for (const [r, rate] of [[1, 2], [2, 4]] as const) {
      const S = Math.floor((L - 1) / rate) + 1, fast = Float32Array.from({ length: S }, (_, k) => x[n0 + rate * k]!);
      expect({ r, same: same(up!.subarray(at(r, F), at(r, S - F)), fast.subarray(F, S - F)) }).toEqual({ r, same: true });
      expect({ r, silent: up!.subarray(at(r, S), at(r, L)).every((v) => v === 0) }).toEqual({ r, silent: true });
    }
  });

  test('pitch, reverse, a pitch change, the +-48 semitone limit and a retrigger follow the model', async () => {
    const x = [noise(90000, 22, 0.5), noise(90000, 23, 0.5)];
    const params = { bpm: 140, division: 7, gate: 0.8, decay: 2, fade: 0.003, pitch: 3.5 };
    const ev: Ev[] = [[1234, 'active', 1], [12000, 'reverse', 1], [20000, 'pitch', -7.25], [30000, 'active', 0], [30100, 'active', 1],
      [38000, 'pitch', 24], [38000, 'reverse', 0], [60000, 'gate', 1], [70000, 'pitch', -24], [70000, 'reverse', 1]];
    const y = await stutter.render({ sampleRate: SR, input: x, params, events: toEvents(ev) });
    const ref = model(x, ev, params);
    y.forEach((c, k) => expect(maxError(c, ref[k]!)).toBeLessThan(1e-6));
  });

  // The second difference at the seams (the bound of the seam test above, at the repeat's own frequency w 2^(T / 12)).
  test('pitched and reversed repeats keep their seams within the sine-window bound', async () => {
    const A = 0.5, hz = 220, w0 = (2 * Math.PI * hz) / SR;
    const x = sine(80000, hz, A);
    const s = { ...DEFAULTS, bpm: 133, division: 4 };
    const L = sliceLength(s), F = fadeLength(s), n0 = Math.round(SR / hz / 4) + 5 * Math.round(SR / hz);
    for (const [pitch, reverse] of [[5, 0], [-7, 1], [2, 1]] as const) {
      const [y] = await stutter.render({ sampleRate: SR, input: [x], params: { bpm: 133, division: 4, pitch, reverse }, events: toEvents([[n0, 'active', 1]]) });
      const d2 = (i: number) => Math.abs(y![i]! - 2 * y![i - 1]! + y![i - 2]!);
      // From the seam before repeat r to the seam after it: the fade-out of repeat r - 1, then repeat r with its fades.
      for (let r = 1; r <= 5; r++) {
        const w = w0 * 2 ** (Math.max(0, pitch * (r - 1), pitch * r) / 12);
        const bound = 1.01 * A * (w * w + (w * Math.PI) / F + Math.PI ** 2 / (2 * F * F));
        let most = 0;
        for (let i = n0 + r * L - F - 2; i < n0 + (r + 1) * L - F - 2; i++) most = Math.max(most, d2(i));
        expect({ pitch, reverse, r, most: most <= bound }).toEqual({ pitch, reverse, r, most: true });
      }
    }
  });

  // A bin-exact sine (65,536-point Blackman-Harris spectrum, power outside 8 bins around the moved sine over its power)
  // through a 6 s slice (1/2 at 20 bpm), read in the middle of repeat 1. Measured 2026-12-06: -88.7 to -91.5 dB for
  // 999.8 Hz, -48.9 to -53.6 for 5000.2 Hz, -23.5 to -24.2 for 12000.2 Hz at pitches of -24 to +7; -100 dB and less at
  // 0 and +12 (whole samples).
  test('the Hermite read of a pitched repeat: images of a 1 kHz sine below -85 dB, of 5 kHz below -45 dB', async () => {
    const N = 65536, L = 288000, fft = await createFFT(N);
    const outside = async (hz: number, pitch: number) => {
      const x = Float32Array.from({ length: 2 * L }, (_, i) => 0.5 * Math.sin((2 * Math.PI * hz * i) / SR));
      const [y] = await stutter.render({ sampleRate: SR, input: [x], params: { division: 0, bpm: 20, pitch, active: 1 } });
      for (let i = 0; i < N; i++) {
        const t = (2 * Math.PI * i) / N;
        fft.time[i] = y![L + 20000 + i]! * (0.35875 - 0.48829 * Math.cos(t) + 0.14128 * Math.cos(2 * t) - 0.01168 * Math.cos(3 * t));
      }
      const spectrum = fft.forward(), target = Math.round((hz * 2 ** (pitch / 12) * N) / SR);
      let inside = 0, rest = 0;
      for (let k = 1; k < N / 2; k++) {
        const power = spectrum[2 * k]! ** 2 + spectrum[2 * k + 1]! ** 2;
        if (Math.abs(k - target) <= 8) inside += power;
        else rest += power;
      }
      return 10 * Math.log10(rest / inside);
    };
    for (const pitch of [-7, -1, 5]) {
      expect({ pitch, ok: (await outside(999.8, pitch)) < -85 }).toEqual({ pitch, ok: true });
      expect({ pitch, ok: (await outside(5000.2, pitch)) < -45 }).toEqual({ pitch, ok: true });
    }
  });
});
