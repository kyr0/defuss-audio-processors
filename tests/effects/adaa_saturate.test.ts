import { describe, expect, test } from 'bun:test';
import { adaaSaturate } from '../../src/effects/adaa_saturate.ts';
import { response, sine, SR } from '../dsp.ts';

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
