import { describe, expect, test } from 'bun:test';
import { compressor } from '../../src/effects/compressor.ts';
import { linkwitzRileyFilter } from '../../src/filters/linkwitz_riley_filter.ts';
import { noise, same, SR } from '../dsp.ts';
import { expectFixture, fixture } from '../vital.ts';

const db = (x: number) => 20 * Math.log10(x);

interface Curve { up: number; rUp: number; low: number; rLow: number; gain: number }

/** The static curve: output level (dB) for a steady input level L (dB) under one band's settings. */
function staticCurve(L: number, s: Curve): number {
  let out = L;
  if (L > s.up) out = s.up + (1 - s.rUp) * (L - s.up);
  else if (L < s.low) out = Math.min(s.low + (1 - s.rLow) * (L - s.low), L + db(32)); // the gain stops at 32
  return out + s.gain;
}

describe('compressor (Vital port)', () => {
  // Vital's arithmetic in Vital's order with the futils polynomials, and the crossovers' tanf coefficients equal
  // Apple's at 120 and 2500 Hz: equal bit for bit. On the impulse the crossovers' tails decay below 1e-20, where the
  // port flushes their state and Vital keeps subnormal values; the lower thresholds lift that difference by up to
  // 32 times the band gain: measured 8.0e-18.
  const cases: [string, number][] = [
    ['multiband_noise', 0], ['multiband_sweep', 0], ['multiband_impulse', 1e-16], ['low_band_sweep', 0],
    ['high_band_sweep', 0], ['single_band_step', 0], ['single_band_lower', 0], ['events_noise', 0],
  ];
  for (const [name, tolerance] of cases)
    test(`${name}: equals Vital's output`, async () => {
      const f = fixture('effects/compressor', name);
      const y = await compressor.render({ sampleRate: SR, input: f.input!, params: f.json.params, events: f.json.events });
      await expectFixture(y, f, tolerance);
    });

  // Each band's settings, through a layout where a steady signal reaches that band alone: DC through the 120 Hz split
  // (low settings), DC without a split (band settings), and the Nyquist tone (-1)^n a through the 2500 Hz split (high
  // settings). Once the step's transient has decayed, a Linkwitz-Riley lowpass cancels the Nyquist tone and a highpass
  // DC exactly, so the other band gets 0. The band's input level is the crossover module's steady output (the same
  // arithmetic), which for the 120 Hz lowpass measured 1.0013 a: the float32 direct form at a low cutoff. 32,768
  // samples let the low band's 40 ms release settle after the lowpass overshoots the step.
  const layouts = [
    { band: 'low', enabledBands: 1, cutoff: 120, output: 0, nyquist: false },
    { band: 'band', enabledBands: 3, cutoff: 0, output: 0, nyquist: false },
    { band: 'high', enabledBands: 2, cutoff: 2500, output: 2, nyquist: true },
  ] as const;
  const curves: Curve[] = [
    { up: -20, rUp: 0.5, low: -40, rLow: 0.5, gain: 0 },
    { up: -12, rUp: 1, low: -50, rLow: -1, gain: 6 },
    { up: -30, rUp: 0.25, low: -45, rLow: 1, gain: -3 },
    { up: -6, rUp: 0.8, low: -60, rLow: 0.3, gain: 12 },
  ];
  for (const { band, enabledBands, cutoff, output, nyquist } of layouts)
    test(`${band}: a steady level follows the static curve of the ${band} settings within 0.002 dB`, async () => {
      const hold = 32768;
      for (const s of curves)
        for (const L of [-80, -70, -60, -55, -50, -45, -40, -35, -30, -24, -18, -12, -6, 0, 6]) {
          const a = 10 ** (L / 20);
          const x = Float32Array.from({ length: hold }, (_, i) => (nyquist && i % 2 ? -a : a));
          const params = {
            enabledBands, [`${band}UpperThreshold`]: s.up, [`${band}UpperRatio`]: s.rUp,
            [`${band}LowerThreshold`]: s.low, [`${band}LowerRatio`]: s.rLow, [`${band}Gain`]: s.gain,
          };
          const [y] = await compressor.render({ sampleRate: SR, input: [x], params });
          const split = cutoff && (await linkwitzRileyFilter.render({ sampleRate: SR, input: [x, x], params: { cutoff } }));
          const level = split ? Math.abs(split[output]![hold - 1]!) : a;
          // Vital's fast pow and dbToMagnitude (exp2 and log2 polynomials): measured at most 0.0013 dB.
          const error = db(Math.abs(y![hold - 1]!)) - staticCurve(db(level), s);
          expect({ s, L, ok: Math.abs(error) < 0.002 }).toEqual({ s, L, ok: true });
        }
    });

  test('attack and release follow env = (x^2 + env N) / (N + 1), N = max(5, base ms e^(8 knob - 4) rate / 1000)', async () => {
    // A limiter (upper ratio 1) at T = 0.1 on 0.5 for 4096 samples, then 0.2: the output is x T / sqrt(env). The band
    // settings' base times are 1.4 ms (attack) and 28 ms (release); the upper envelope never falls below T^2.
    const T = 0.1;
    const x = Float32Array.from({ length: 8192 }, (_, i) => (i < 4096 ? 0.5 : 0.2));
    for (const knob of [0, 0.25, 0.5, 0.75, 1]) {
      const params = { enabledBands: 3, bandUpperThreshold: -20, bandUpperRatio: 1, bandLowerRatio: 0, bandGain: 0,
        attack: knob, release: knob };
      const [y] = await compressor.render({ sampleRate: SR, input: [x], params });
      const length = (ms: number) => Math.max(5, (ms * Math.exp(8 * knob - 4) * SR) / 1000);
      let env = 0, worst = 0;
      for (let n = 0; n < x.length; n++) {
        const squared = x[n]! * x[n]!;
        const N = squared > env ? length(1.4) : length(28);
        env = Math.max((squared + env * N) / (N + 1), T * T);
        // From frame 64 on, after the first block's gain and mix ramp.
        if (n >= 64) worst = Math.max(worst, Math.abs(y![n]! / ((x[n]! * T) / Math.sqrt(env)) - 1));
      }
      // Vital's fast pow: measured at most 1.8e-4 relative; the same model with N 1% off measures 3.8e-3 to 4.3e-3.
      expect({ knob, ok: worst < 3e-4 }).toEqual({ knob, ok: true });
    }
  });

  test('a gain change ramps linearly over the 64 samples from the next boundary; mix 0 passes the input', async () => {
    const x = noise(512, 5, 0.5);
    const neutral = { enabledBands: 3, bandUpperRatio: 0, bandLowerRatio: 0, bandGain: 0 };
    const [y] = await compressor.render({
      sampleRate: SR, input: [x], params: neutral, events: [{ frame: 100, param: 'bandGain', value: 6 }],
    });
    // Ratios 0 make the band's gain exactly 1, so the output is x times the ramping output gain.
    expect(same(y!.subarray(64, 128), x.subarray(64, 128))).toBe(true);
    // The gain 2^(6 / 6.02) comes from Vital's exp2 polynomial: measured within 2.7e-7 of 10^(6 / 20) on the ramp.
    const g = 10 ** (6 / 20);
    for (let j = 0; j < 64; j++) expect(Math.abs(y![128 + j]! / x[128 + j]! - (1 + ((g - 1) * (j + 1)) / 64))).toBeLessThan(1e-6);
    const [dry] = await compressor.render({ sampleRate: SR, input: [x], params: { enabledBands: 3, mix: 0 } });
    expect(same(dry!, x)).toBe(true);
  });
});
