import { describe, expect, test } from 'bun:test';
import { stereoImager } from '../../src/effects/stereo_imager.ts';
import { noise, same, sine, SR } from '../dsp.ts';

const f = Math.fround;

interface Settings { width: number; monoBelow: number; output: number }

/** The Butterworth state-variable stage of c/effects/stereo_imager.h in double (A. Simper's linear trapezoidal SVF). */
function stage(fc: number, sampleRate: number) {
  const g = Math.tan((Math.PI * fc) / sampleRate), k = Math.SQRT2;
  const a1 = 1 / (1 + g * (g + k)), a2 = g * a1, a3 = g * a2;
  let ic1 = 0, ic2 = 0;
  return (x: number): [band: number, low: number] => {
    const v3 = x - ic2, v1 = a1 * ic1 + a2 * v3, v2 = ic2 + a2 * ic1 + a3 * v3;
    ic1 = 2 * v1 - ic1;
    ic2 = 2 * v2 - ic2;
    return [v1, v2];
  };
}

/** The imager as its header documents it, in double: [left, right]. */
function reference(l: Float32Array, r: Float32Array, s: Settings, sampleRate = SR): [Float64Array, Float64Array] {
  const on = s.monoBelow >= 20, fc = Math.min(f(s.monoBelow), f(0.49 * sampleRate));
  const mid = stage(fc, sampleRate), side1 = stage(fc, sampleRate), side2 = stage(fc, sampleRate), k = Math.SQRT2;
  const L = new Float64Array(l.length), R = new Float64Array(l.length);
  for (let i = 0; i < l.length; i++) {
    let m = (l[i]! + r[i]!) / 2, d = (l[i]! - r[i]!) / 2;
    if (on) {
      m -= 2 * k * mid(m)[0];
      let [band, low] = side1(d);
      d = d - k * band - low;
      [band, low] = side2(d);
      d = d - k * band - low;
    }
    d *= f(s.width);
    [L[i], R[i]] = s.output === 0 ? [m + d, m - d] : s.output === 1 ? [m, m] : [d, d];
  }
  return [L, R];
}

const peak = (x: Float32Array) => x.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
const maxError = (a: ArrayLike<number>, b: ArrayLike<number>) => {
  let e = 0;
  for (let i = 0; i < a.length; i++) e = Math.max(e, Math.abs(a[i]! - b[i]!));
  return e;
};
/** Amplitude of the `hz` component of x[from, from + n), n a whole number of periods. */
function amplitude(x: Float32Array, hz: number, from: number, n: number): number {
  let c = 0, s = 0;
  for (let i = from; i < from + n; i++) {
    const a = (2 * Math.PI * hz * i) / SR;
    c += x[i]! * Math.cos(a);
    s += x[i]! * Math.sin(a);
  }
  return (2 * Math.hypot(c, s)) / n;
}

describe('stereo_imager', () => {
  const l = noise(SR / 2, 11, 0.5), r = noise(SR / 2, 12, 0.5);

  test('width 1 with monoBelow off and output stereo passes the input bit for bit', async () => {
    const [yl, yr] = await stereoImager.render({ sampleRate: SR, input: [l, r] });
    expect(same(yl!, l) && same(yr!, r)).toBe(true);
    const [zl, zr] = await stereoImager.render({ sampleRate: SR, input: [l, r], params: { monoBelow: 19.9 } });
    expect(same(zl!, l) && same(zr!, r)).toBe(true); // below 20 Hz the crossover is off
  });

  test('widths give M + w S and M - w S, computed in float, bit for bit; width 0 makes both outputs equal', async () => {
    for (const width of [0, 0.3, 1.5, 2]) {
      const [yl, yr] = await stereoImager.render({ sampleRate: SR, input: [l, r], params: { width } });
      const m = l.map((v, i) => f(f(v + r[i]!) * 0.5)), s = l.map((v, i) => f(f(f(v - r[i]!) * 0.5) * f(width)));
      expect(same(yl!, m.map((v, i) => v + s[i]!))).toBe(true);
      expect(same(yr!, m.map((v, i) => v - s[i]!))).toBe(true);
      if (width === 0) expect(yl!.every((v, i) => v === yr![i])).toBe(true);
    }
  });

  test('the module follows the documented crossover within 1e-6 of the input peak, for every output', async () => {
    for (const monoBelow of [40, 120, 500])
      for (const [width, output] of [[1, 0], [1.6, 0], [0.4, 1], [2, 2]] as const) {
        const settings = { width, monoBelow, output };
        const out = await stereoImager.render({ sampleRate: SR, input: [l, r], params: settings });
        const ref = reference(l, r, settings);
        out.forEach((y, c) => expect({ settings, c, error: maxError(y, ref[c]!) / 0.5 < 1e-6 }).toEqual({ settings, c, error: true }));
      }
  });

  test('below the crossover the side falls as the Linkwitz-Riley highpass: -6.02 dB at it, 24 dB per octave far below', async () => {
    const fc = 120, settle = SR / 2, n = 2 * SR; // every test frequency has a whole number of periods in n samples
    const g = Math.tan((Math.PI * fc) / SR);
    const lr4 = (hz: number) => { const r4 = (Math.tan((Math.PI * hz) / SR) / g) ** 4; return 20 * Math.log10(r4 / (1 + r4)); };
    const measured: number[] = [];
    for (const hz of [7.5, 15, 30, 60, 120, 240]) {
      const x = sine(settle + n, hz, 0.5);
      const [yl, yr] = await stereoImager.render({ sampleRate: SR, input: [x, x.map((v) => -v)], params: { monoBelow: fc } });
      const db = 20 * Math.log10(amplitude(yl!, hz, settle, n) / amplitude(x, hz, settle, n));
      expect(Math.abs(db - lr4(hz))).toBeLessThan(0.05);
      expect(yr!.every((v, i) => v === -yl![i]!)).toBe(true); // pure side stays pure side
      measured.push(db);
    }
    expect(measured[4]).toBeCloseTo(-6.02, 2);
    // Two and three octaves below the crossover the slope is the asymptote's 24 dB per octave.
    for (const i of [0, 1]) expect(Math.abs(measured[i + 1]! - measured[i]! - 24)).toBeLessThan(0.1);
  });

  test('the mono sum of the output is the allpassed mono sum of the input, at every width', async () => {
    const monoBelow = 80;
    const mid = stage(monoBelow, SR);
    const allpassed = Float64Array.from(l, (v, i) => { const m = (v + r[i]!) / 2; return m - 2 * Math.SQRT2 * mid(m)[0]; });
    for (const width of [0, 1, 2]) {
      const [yl, yr] = await stereoImager.render({ sampleRate: SR, input: [l, r], params: { width, monoBelow } });
      expect(maxError(yl!.map((v, i) => (v + yr![i]!) / 2), allpassed)).toBeLessThan(1e-6);
    }
    // and the allpass is not the identity: the low end moved in phase
    expect(maxError(allpassed, l.map((v, i) => (v + r[i]!) / 2))).toBeGreaterThan(0.01);
  });

  test('output mid and side put one signal on both channels; their sum and difference are the stereo output', async () => {
    const params = { width: 1.4, monoBelow: 150 };
    const [sl, sr] = await stereoImager.render({ sampleRate: SR, input: [l, r], params: { ...params, output: 0 } });
    const [ml, mr] = await stereoImager.render({ sampleRate: SR, input: [l, r], params: { ...params, output: 1 } });
    const [dl, dr] = await stereoImager.render({ sampleRate: SR, input: [l, r], params: { ...params, output: 2 } });
    expect(same(ml!, mr!) && same(dl!, dr!)).toBe(true);
    expect(same(sl!, ml!.map((v, i) => v + dl![i]!))).toBe(true);
    expect(same(sr!, ml!.map((v, i) => v - dl![i]!))).toBe(true);
    expect(peak(dl!)).toBeGreaterThan(0.1);
  });

  test('turning the crossover off clears it: on again, it starts as a fresh one', async () => {
    const params = { monoBelow: 200 };
    const events = [{ frame: 6000, param: 'monoBelow', value: 0 }, { frame: 7000, param: 'monoBelow', value: 200 }];
    const out = await stereoImager.render({ sampleRate: SR, input: [l, r], params, events });
    const fresh = await stereoImager.render({ sampleRate: SR, input: [l.subarray(7000), r.subarray(7000)], params });
    out.forEach((y, c) => {
      expect(same(y.subarray(6000, 7000), [l, r][c]!.subarray(6000, 7000))).toBe(true);
      expect(same(y.subarray(7000), fresh[c]!)).toBe(true);
    });
  });
});
