import { describe, expect, test } from 'bun:test';
import { combFilter } from '../../src/filters/comb_filter.ts';
import { noise, response, same, sine, SR } from '../dsp.ts';
import { expectFixture, fixture, type Fixture } from '../vital.ts';
import { clickTests } from './clicks.ts';

/** Renders a fixture case; its "reset" events become render() reset events. */
const renderCase = (f: Fixture) => renderWithResets(f.input!, f.json.params,
  f.json.events.filter((e) => e.param === 'reset').map((e) => e.frame), f.json.events.filter((e) => e.param !== 'reset'));

const renderWithResets = (input: Float32Array[], params: Record<string, number>, resets: number[],
  events: { frame: number; param: string; value: number }[] = []) =>
  combFilter.render({ sampleRate: SR, input, params, events: [...events, ...resets.map((frame) => ({ frame, reset: true as const }))] });

describe('comb_filter (Vital port)', () => {
  // Vital's arithmetic in Vital's order. Where a case differs, the cause is libm: musl's tanf rounds the band-spread
  // feedback filter's coefficient 1 ULP away from Apple's (at 800 Hz and 2 kHz in these cases; a probe compared every
  // libm-derived setup value), and the measured error stays at the rounding level of the output.
  const tolerance: Record<string, number> = {
    band_spread_comb: 5e-7, // measured 2.8e-7
    band_spread_positive_flange: 5e-7, // measured 2.4e-7
  };
  for (const name of ['comb_noise', 'comb_negative', 'positive_flange', 'negative_flange', 'band_spread_comb',
    'band_spread_positive_flange', 'band_spread_negative_flange', 'changes', 'reset'])
    test(`${name}: equals Vital's output${tolerance[name] ? ` within ${tolerance[name]}` : ''}`, async () => {
      const f = fixture('filters/comb_filter', name);
      await expectFixture(await renderCase(f), f, tolerance[name] ?? 0);
    });

  test('the response is scale HP / (1 - feedback HP z^-(P + 1)), P = rate / cutoff: the peak sits below the cutoff', async () => {
    // Low/high comb with blend 1: the lowpass and its complement add back to their input, so the loop holds only the
    // one-pole highpass four octaves below the cutoff (Vital's coefficient tan(w / (w + 1))). A quiet tone keeps the
    // loop's hardTanh linear.
    const cutoff = 1000, resonance = 0.9;
    const feedback = (2 * resonance - 1) / Math.sqrt(Math.abs(2 * resonance - 1) + 0.00001);
    const scale = 1 - (feedback * feedback) / 2;
    const w2 = (Math.PI * cutoff) / 16 / SR;
    const c = Math.tan(w2 / (w2 + 1));
    const expected = (hz: number) => {
      const w = (2 * Math.PI * hz) / SR;
      type C = [number, number];
      const mul = (a: C, b: C): C => [a[0] * b[0] - a[1] * b[1], a[0] * b[1] + a[1] * b[0]];
      const div = (a: C, b: C): C => { const d = b[0] ** 2 + b[1] ** 2; return [(a[0] * b[0] + a[1] * b[1]) / d, (a[1] * b[0] - a[0] * b[1]) / d]; };
      const z1: C = [Math.cos(w), -Math.sin(w)];
      const lowpass = div([c * (1 + z1[0]), c * z1[1]], [1 - (1 - 2 * c) * z1[0], -(1 - 2 * c) * z1[1]]);
      const highpass: C = [1 - lowpass[0], -lowpass[1]];
      const delay: C = [Math.cos(w * (SR / cutoff + 1)), -Math.sin(w * (SR / cutoff + 1))];
      const loop = mul([feedback * highpass[0], feedback * highpass[1]], delay);
      const h = div([scale * highpass[0], scale * highpass[1]], [1 - loop[0], -loop[1]]);
      return 20 * Math.log10(Math.hypot(h[0], h[1]));
    };
    const measured = async (hz: number) => {
      const [y] = await combFilter.render({ sampleRate: SR, input: [sine(2 * SR, hz, 0.02)], params: { cutoff, resonance, blend: 1, transpose: 0 } });
      const tail = y!.subarray(SR);
      const [re, im] = response(tail, hz, SR);
      return 20 * Math.log10((2 * Math.hypot(re, im)) / tail.length / 0.02);
    };
    for (const hz of [500, 900, 979.5, 989.5, 1000, 1250, 1500, 2000])
      expect({ hz, delta: Math.abs((await measured(hz)) - expected(hz)) < 0.05 }).toEqual({ hz, delta: true });
    expect(expected(989.5)).toBeGreaterThan(expected(1000) + 1); // the loop is 49 samples, not 48, plus the highpass lead
  });

  test('a reset silences the ring from its own sample, also off the 64-sample grid, and the ring does not come back', async () => {
    const input = [fixture('filters/comb_filter', 'reset').input![0]!];
    const params = fixture('filters/comb_filter', 'reset').json.params; // a low/high comb at 220 Hz, resonance 0.98
    const [ringing] = await combFilter.render({ sampleRate: SR, input, params });
    const [cut] = await renderWithResets(input, params, [1536]);
    const [early] = await renderWithResets(input, params, [1500]);
    expect(ringing!.subarray(1500).some((v) => Math.abs(v) > 0.01)).toBe(true);
    expect(cut!.subarray(1536).every((v) => v === 0)).toBe(true);
    expect(early!.subarray(1500).every((v) => v === 0)).toBe(true);
    expect(same(early!.subarray(0, 1500), ringing!.subarray(0, 1500))).toBe(true);
  });

  // Vital's CombFilter::reset clears only the newest max_period + 1 samples (28 here, at 2 kHz), so the 30 Hz period
  // set after it reads input from before the reset. The port clears the whole delay line: a deliberate deviation.
  // Before the reset the difference is libm's: musl's tanf against Apple's in the 2 kHz feedback filter's coefficient
  // (measured 3.0e-7; the same core compiled natively with Apple's libm equals the recording bit for bit).
  test("reset_period: Vital's reset leaves old input that a longer period reads; the port's leaves none", async () => {
    const f = fixture('filters/comb_filter', 'reset_period');
    const out = await renderCase(f);
    out.forEach((y, c) => {
      const vital = f.output[c]!;
      let before = 0;
      for (let i = 0; i < 1536; i++) before = Math.max(before, Math.abs(y[i]! - vital[i]!));
      expect({ c, before: before <= 5e-7 }).toEqual({ c, before: true });
      expect(vital.subarray(1536, 2048).every((v) => v === 0)).toBe(true);
      expect(vital.subarray(2048).some((v) => Math.abs(v) > 0.5)).toBe(true); // measured 0.96 and 0.98
      expect(y.subarray(1536).every((v) => v === 0)).toBe(true);
    });
  });

  test('a parameter event takes effect at the next 64-sample boundary', async () => {
    const input = [noise(512, 3, 0.5)];
    const [plain] = await combFilter.render({ sampleRate: SR, input });
    const [late] = await combFilter.render({ sampleRate: SR, input, events: [{ frame: 100, param: 'cutoff', value: 3000 }] });
    expect(same(late!.subarray(0, 128), plain!.subarray(0, 128))).toBe(true);
    expect(late![128]).not.toBe(plain![128]!);
  });
});

// Unchanged on 5c848f2: Vital creates the comb's resonance unsmoothed and glides it over each 64-sample call (bounded
// by its score then); the cutoff, blend and transpose jumps already score below 3 (2.07, 2.10, 1.03, measured
// 2026-12-06).
describe('comb_filter: parameter jumps', () => clickTests(combFilter, ['cutoff', 'blend', 'transpose'], { resonance: 3.12 }));
