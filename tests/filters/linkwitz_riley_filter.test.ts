import { describe, expect, test } from 'bun:test';
import { linkwitzRileyFilter } from '../../src/filters/linkwitz_riley_filter.ts';
import { biquadResponse, impulse, noise, response, same, SR } from '../dsp.ts';
import { expectFixture, fixture } from '../vital.ts';

type Complex = [number, number];
const mul = ([a, b]: Complex, [c, d]: Complex): Complex => [a * c - b * d, a * d + b * c];
const abs = ([a, b]: Complex) => Math.hypot(a, b);

/** The bilinear transform of the second-order Butterworth low- and highpass at `hz`, in double: [b, a] each. */
function butterworth(hz: number): { low: [number[], number[]]; high: [number[], number[]] } {
  const w = 1 / Math.tan((Math.PI * hz) / SR);
  const a = [1 + Math.SQRT2 * w + w * w, 2 * (1 - w * w), 1 - Math.SQRT2 * w + w * w];
  return { low: [[1, 2, 1], a], high: [[w * w, -2 * w * w, w * w], a] };
}

describe('linkwitz_riley_filter (Vital port)', () => {
  // Vital's arithmetic in Vital's order, and musl's tanf gives the same coefficients as Apple's at these cutoffs: equal
  // bit for bit. The impulse responses decay below 1e-20 within the recording, where the port flushes its state to
  // zero and Vital keeps computing subnormal values: there they differ by at most 2.4e-19 (measured).
  const cases: [string, number][] = [['impulse_120', 1e-18], ['impulse_2500', 1e-18], ['sweep_1000', 0], ['noise_120', 0]];
  for (const [name, tolerance] of cases)
    test(`${name}: equals Vital's low and high outputs`, async () => {
      const f = fixture('filters/linkwitz_riley_filter', name);
      const y = await linkwitzRileyFilter.render({ sampleRate: SR, input: f.input!, params: f.json.params });
      await expectFixture(y, f, tolerance);
    });

  // Vital's direct-form biquads in float32 lose accuracy at low cutoffs, where the poles sit close to z = 1: the
  // rounding of the coefficients alone moves |low + high| by up to 9.8e-4 at 120 Hz, and the state's rounding adds
  // about 1.3e-4 (measured: worst complex error 1.03e-3, allpass deviation 1.12e-3, 0.01 dB). At 1 kHz the worst
  // error measured 9.7e-6, at 2.5 kHz 3.4e-7.
  const accuracy: [number, number][] = [[120, 2e-3], [1000, 2e-5], [2500, 2e-5]];
  for (const [cutoff, tolerance] of accuracy)
    test(`at ${cutoff} Hz each band is the Butterworth biquad squared, and the bands sum to an allpass`, async () => {
      const x = impulse(8192);
      const [low, , high] = await linkwitzRileyFilter.render({ sampleRate: SR, input: [x, x], params: { cutoff } });
      const { low: lb, high: hb } = butterworth(cutoff);
      for (let hz = 20; hz <= 20000; hz *= 1.05) {
        const l = biquadResponse(lb[0], lb[1], hz), h = biquadResponse(hb[0], hb[1], hz);
        const L = response(low!, hz), H = response(high!, hz);
        const [ll, hh] = [mul(l, l), mul(h, h)];
        expect(abs([L[0] - ll[0], L[1] - ll[1]])).toBeLessThan(tolerance);
        expect(abs([H[0] - hh[0], H[1] - hh[1]])).toBeLessThan(tolerance);
        expect(Math.abs(abs([L[0] + H[0], L[1] + H[1]]) - 1)).toBeLessThan(tolerance);
      }
      // Both bands are half the amplitude (-6.02 dB) at the cutoff.
      expect(Math.abs(abs(response(low!, cutoff)) - 0.5)).toBeLessThan(tolerance);
      expect(Math.abs(abs(response(high!, cutoff)) - 0.5)).toBeLessThan(tolerance);
    });

  test('a cutoff event takes effect at the next 64-sample boundary', async () => {
    const x = noise(512, 3, 0.5);
    const base = await linkwitzRileyFilter.render({ sampleRate: SR, input: [x, x] });
    const moved = await linkwitzRileyFilter.render({
      sampleRate: SR, input: [x, x], events: [{ frame: 100, param: 'cutoff', value: 5000 }],
    });
    expect(same(moved[0]!.subarray(0, 128), base[0]!.subarray(0, 128))).toBe(true);
    expect(moved[0]![128]).not.toBe(base[0]![128]);
  });
});
