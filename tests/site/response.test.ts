// The measured response the views draw (site/response.ts), and the modules whose views draw the browser's own
// biquad curves instead: those must match the cookbook formulas the browser's BiquadFilterNode follows
// (plans/2026-12-05_22-48_card-ux.md, decision 2).
import { describe, expect, test } from 'bun:test';
import { dynamicEq } from '../../src/effects/dynamic_eq.ts';
import { equalizer } from '../../src/effects/equalizer.ts';
import { combFilter } from '../../src/filters/comb_filter.ts';
import { trapezoidalSvf } from '../../src/filters/trapezoidal_svf.ts';
import { FREQUENCIES, measure } from '../../src/ui/response.ts';
import { biquadResponse, cookbook, SR } from '../dsp.ts';

/** The largest difference in dB between a measured response and a cookbook biquad's over FREQUENCIES. */
function worst(measured: Float64Array, mode: string, f0: number, q: number, gain: number): number {
  const [b, a] = cookbook(mode, f0, q, gain);
  let e = 0;
  FREQUENCIES.forEach((f, i) => {
    const [re, im] = biquadResponse(b, a, f);
    e = Math.max(e, Math.abs(measured[i]! - 10 * Math.log10(re * re + im * im)));
  });
  return e;
}

describe('measured responses', () => {
  test('trapezoidal_svf bell and shelves measure as their cookbook biquads (the measurement itself)', async () => {
    for (const [mode, index, f0, q, gain] of [['bell', 5, 1000, 2, 9], ['lowshelf', 6, 200, 0.7071, -6], ['highshelf', 7, 6000, 0.7071, 6]] as const) {
      const r = await measure(trapezoidalSvf, { mode: index, cutoff: f0, q, gain }, SR);
      expect(`${mode} ${worst(r, mode, f0, q, gain) < 0.01}`).toBe(`${mode} true`);
    }
  });

  // VERIFIED defect (2026-12-06): an impulse at the first sample measured the comb filter 73 dB low (Vital's ports
  // drop their first 64 samples) and the equalizer mid-glide from its defaults.
  test('a Vital port measures at its settings: the equalizer peak at its cutoff, the comb filter near 0 dB', async () => {
    const r = await measure(equalizer, { bandCutoff: 95.21, bandGain: 12, bandResonance: 0.6 }, SR); // 2 kHz
    const peak = FREQUENCIES[r.indexOf(Math.max(...r))]!;
    expect(Math.abs(12 * Math.log2(peak / 2000))).toBeLessThan(0.5);
    expect(Math.max(...r)).toBeGreaterThan(11);
    const comb = await measure(combFilter, { transpose: 42, resonance: 0.5 }, SR);
    expect(Math.max(...comb)).toBeGreaterThan(-3);
  });

  test('dynamic_eq at rest is its cookbook band, so its view may draw the browser curve', async () => {
    for (const [mode, type, f0, q, gain] of [['bell', 0, 3000, 1.5, 8], ['lowshelf', 1, 150, 0.7071, -9], ['highshelf', 2, 9000, 0.7071, 6]] as const) {
      // threshold 0 dB and range 0: the dynamics stay out of the impulse's way
      const r = await measure(dynamicEq, { type, frequency: f0, q, gain, threshold: 0, range: 0 }, SR);
      expect(`${mode} ${worst(r, mode, f0, q, gain) < 0.05}`).toBe(`${mode} true`);
    }
  });
});
