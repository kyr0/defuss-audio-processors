import { describe, expect, test } from 'bun:test';
import { adaaSaturate } from '../../src/effects/adaa_saturate.ts';
import { impulse, noise, response, same, sine, SR } from '../dsp.ts';

const curves: [string, (x: number) => number][] = [
  ['tanh', Math.tanh],
  ['hard', (x) => Math.max(-1, Math.min(1, x))],
  ['cubic', (x) => (x < -1 ? -1 : x > 1 ? 1 : x * (1.5 - 0.5 * x * x))],
];

/** Power at `hz` of a window whose length is a whole number of periods of every aliased component. */
function power(y: Float32Array, hz: number): number {
  const w = (2 * Math.PI * hz) / SR;
  const c = 2 * Math.cos(w);
  let s1 = 0;
  let s2 = 0;
  for (let n = 0; n < y.length; n++) [s1, s2] = [y[n]! + c * s1 - s2, s1];
  return (s1 * s1 + s2 * s2 - c * s1 * s2) / ((y.length * y.length) / 4);
}

describe('saturate', () => {
  for (const [shape, [name, f]] of curves.entries()) {
    test(`${name}: a held input settles on the static curve`, async () => {
      for (const level of [-3, -0.6, 0.2, 0.9, 2.5]) {
        const [y] = await adaaSaturate.render({ sampleRate: SR, input: [new Float32Array(8).fill(level)], params: { shape, drive: 6 } });
        expect(y![7]!).toBeCloseTo(f(level * 10 ** (6 / 20)), 6);
      }
    });

    test(`${name}: antialiasing cuts aliases below the fundamental by over 20 dB at +18 dB drive`, async () => {
      // A 4988 Hz tone: its harmonics above Nyquist fold back to inharmonic tones, the audible kind of aliasing.
      const window = SR / 4;
      const x = sine(2 * window, 4988);
      const g = 10 ** (18 / 20);
      const [y] = await adaaSaturate.render({ sampleRate: SR, input: [x], params: { shape, drive: 18 } });
      const naive = Float32Array.from(x, (v) => f(g * v));
      const aliases = (s: Float32Array) => {
        let e = 0;
        for (let hz = 20; hz < 4000; hz += 4) e += power(s, hz);
        return 10 * Math.log10(e / power(s, 4988));
      };
      // Observed 27 to 29 dB less (shapes tanh, hard, cubic).
      expect(aliases(naive.subarray(window)) - aliases(y!.subarray(window))).toBeGreaterThan(20);
    });
  }

  test('small signals pass through (1 + z^-1) / 2 times drive: half a sample late, cos(pi f / fs) at f', async () => {
    for (const hz of [1000, 10000]) {
      const [y] = await adaaSaturate.render({ sampleRate: SR, input: [sine(SR / 10, hz, 1e-3)], params: { drive: 12 } });
      const [x] = [sine(SR / 10, hz, 1e-3)];
      const [yr, yi] = response(y!, hz);
      const [xr, xi] = response(x!, hz);
      const gain = Math.hypot(yr, yi) / Math.hypot(xr, xi);
      expect(20 * Math.log10(gain / (10 ** (12 / 20) * Math.cos((Math.PI * hz) / SR)))).toBeCloseTo(0, 2);
    }
  });
});

/** Largest absolute difference between two equally long signals. */
const maxDiff = (a: Float32Array, b: ArrayLike<number>) => a.reduce((m, v, i) => Math.max(m, Math.abs(v - b[i]!)), 0);

describe('saturate: output and mix', () => {
  const x = noise(4803, 3, 0.8);

  test('mix 0 passes the input bit for bit, whatever the shape, drive and output', async () => {
    for (const shape of [0, 1, 2]) {
      const [y] = await adaaSaturate.render({ sampleRate: SR, input: [x], params: { shape, drive: 18, output: -12, mix: 0 } });
      expect(same(y!, x)).toBe(true);
    }
  });

  test('mix 0.5 is the average of the input and the saturated signal', async () => {
    for (const shape of [0, 1, 2]) {
      const [wet] = await adaaSaturate.render({ sampleRate: SR, input: [x], params: { shape, drive: 12 } });
      const [y] = await adaaSaturate.render({ sampleRate: SR, input: [x], params: { shape, drive: 12, mix: 0.5 } });
      // Observed 0: the same float operations.
      expect(maxDiff(y!, Float32Array.from(x, (v, i) => 0.5 * wet![i]! + 0.5 * v))).toBeLessThan(1e-6);
    }
  });

  test('output scales the saturated signal: +6 dB at mix 1, and -9 dB before a 0.3 blend', async () => {
    const [wet] = await adaaSaturate.render({ sampleRate: SR, input: [x], params: { drive: 12 } });
    const [up] = await adaaSaturate.render({ sampleRate: SR, input: [x], params: { drive: 12, output: 6 } });
    const [blend] = await adaaSaturate.render({ sampleRate: SR, input: [x], params: { drive: 12, output: -9, mix: 0.3 } });
    // Observed 1.2e-7 (peak 1.99) and 6.0e-8: float rounding of the gain and the products.
    expect(maxDiff(up!, Float32Array.from(wet!, (w) => 10 ** (6 / 20) * w))).toBeLessThan(1e-6);
    expect(maxDiff(blend!, Float32Array.from(x, (v, i) => 0.3 * 10 ** (-9 / 20) * wet![i]! + 0.7 * v))).toBeLessThan(1e-6);
  });

  test('the input path is not delayed, so mix 0.5 falls toward Nyquist without a notch', async () => {
    // Small signals: the curve gives (x[n] + x[n-1]) / 2, so a 1e-4 impulse at mix 0.5 gives 0.75 then 0.25 of it.
    const a = 1e-4;
    const [y] = await adaaSaturate.render({ sampleRate: SR, input: [impulse(64).map((v) => v * a)], params: { mix: 0.5 } });
    const h = Array.from(y!, (v) => v / a);
    expect(h[0]!).toBeCloseTo(0.75, 6);
    expect(h[1]!).toBeCloseTo(0.25, 6);
    expect(h.slice(2).every((v) => Math.abs(v) < 1e-6)).toBe(true);
    // 0.5 (1 + cos(pi f / fs) e^(-j pi f / fs)): -3.17 dB at 15 kHz, -5.23 dB at 20 kHz, -6.02 dB at Nyquist; a dry
    // path averaged like the curve would give -5.11 and -11.74 dB (c/effects/adaa_saturate.h).
    const db = (hz: number) => 20 * Math.log10(Math.hypot(...response(h, hz)));
    expect(db(15000)).toBeCloseTo(-3.17, 2);
    expect(db(20000)).toBeCloseTo(-5.23, 2);
    let last = Infinity;
    for (let hz = 100; hz < SR / 2; hz += 100) {
      expect(db(hz)).toBeLessThanOrEqual(last + 1e-9);
      expect(db(hz)).toBeGreaterThan(-6.03);
      last = db(hz);
    }
  });

  test('at mix 0 the curve keeps following the input: raising the mix continues without a step', async () => {
    const events = [{ frame: 0, param: 'mix', value: 0 }, { frame: 1001, param: 'mix', value: 1 }];
    const [wet] = await adaaSaturate.render({ sampleRate: SR, input: [x], params: { drive: 12 } });
    const [y] = await adaaSaturate.render({ sampleRate: SR, input: [x], params: { drive: 12 }, events });
    expect(same(y!.subarray(0, 1001), x.subarray(0, 1001))).toBe(true);
    expect(same(y!.subarray(1001), wet!.subarray(1001))).toBe(true);
  });
});
