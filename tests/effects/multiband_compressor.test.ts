import { describe, expect, test } from 'bun:test';
import { copyFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { multibandCompressor as compressor } from '../../src/effects/multiband_compressor.ts';
import { linkwitzRileyFilter as glidingLr } from '../../src/filters/linkwitz_riley_filter.ts';
import { defineProcessor } from '../../src/processor.ts';
import { compileWasm } from '../cc.ts';
import { clickScore, jumpScores } from '../click.ts';
import { impulse, noise, response, same, sine, SR } from '../dsp.ts';
import { expectFixture, fixture } from '../vital.ts';

import { compressorCurve as staticCurve, type BandCurve as Curve } from '../../src/ui/curves.ts';

const db = (x: number) => 20 * Math.log10(x);

/** The module without its glides (both 0 s): a change applies at the next 64-sample boundary as a step, as Vital's
 * recordings feed the compressor. Copied to its own file, as render() caches modules by URL. */
const unsmoothedBuild = (() => {
  const { wasm, stderr } = compileWasm('wasm/effects/multiband_compressor.c', ['-msimd128', '-fno-slp-vectorize',
    '-DNDEBUG', '-DDAP_COMPRESSOR_GLIDE=0', '-DDAP_COMPRESSOR_LONG_GLIDE=0']);
  const file = wasm.replace(/multiband_compressor\.wasm$/, 'multiband_compressor-unsmoothed.wasm');
  copyFileSync(wasm, file);
  return { stderr, processor: defineProcessor({ ...compressor.spec, wasm: pathToFileURL(file) }) };
})();
const unsmoothed = unsmoothedBuild.processor;
/** The linkwitz_riley_filter module without its cutoff glide: its cutoff steps at the 64-sample boundary as the
 * unsmoothed compressor's crossovers do; this build renders bit for bit what 5c848f2's module rendered
 * (c/filters/linkwitz_riley_filter.h). */
const linkwitzRileyFilter = (() => {
  const { wasm } = compileWasm('wasm/filters/linkwitz_riley_filter.c', ['-msimd128', '-fno-slp-vectorize', '-DNDEBUG', '-DDAP_TEST_UNSMOOTHED_CUTOFF']);
  const file = wasm.replace(/linkwitz_riley_filter\.wasm$/, 'linkwitz_riley_filter-stepped.wasm');
  copyFileSync(wasm, file);
  return defineProcessor({ ...glidingLr.spec, wasm: pathToFileURL(file) });
})();

describe('multiband_compressor (Vital port)', () => {
  // Vital's arithmetic in Vital's order with the futils polynomials, and the crossovers' tanf coefficients equal
  // Apple's at 120 and 2500 Hz: equal bit for bit. On the impulse the crossovers' tails decay below 1e-20, where the
  // port flushes their state and Vital keeps subnormal values; the lower thresholds lift that difference by up to
  // 32 times the band gain: measured 8.0e-18.
  const cases: [string, number][] = [
    ['multiband_noise', 0], ['multiband_sweep', 0], ['multiband_impulse', 1e-16], ['low_band_sweep', 0],
    ['high_band_sweep', 0], ['single_band_step', 0], ['single_band_lower', 0], ['events_noise', 0],
  ];
  // The recordings run through the build without the module's glides; the cases without events also through the
  // shipped module.
  test('the test build compiles without warnings', () => expect(unsmoothedBuild.stderr).toBe(''));
  for (const [name, tolerance] of cases)
    test(`${name}: equals Vital's output`, async () => {
      const f = fixture('effects/compressor', name);
      const options = { sampleRate: SR, input: f.input!, params: f.json.params, events: f.json.events };
      await expectFixture(await unsmoothed.render(options), f, tolerance);
      if (f.json.events.length === 0) await expectFixture(await compressor.render(options), f, tolerance);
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

  test('unsmoothed, a gain change ramps linearly over the 64 samples from the next boundary; mix 0 passes the input', async () => {
    const x = noise(512, 5, 0.5);
    const neutral = { enabledBands: 3, bandUpperRatio: 0, bandLowerRatio: 0, bandGain: 0 };
    const [y] = await unsmoothed.render({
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

  test('a gain glides in dB through the two-stage 30 ms glide, one step per block, each block ramping to its step', async () => {
    // From the boundary after the event, block k ramps the magnitude linearly from block k - 1's point to its own,
    // point k = 2^(d_k / 6.02) with d_k = 6 + (0 - 6) a^n (1 + n (1 - a)), n = k + 1, a = exp(-64 / (0.015 s 48 kHz)):
    // one step per block of c/lib/smooth.h's two one-poles in series, each with half of the 30 ms. Measured within
    // 3e-6 relative of that model (Vital's exp2 polynomial, the float32 glide).
    const x = noise(8192, 5, 0.5);
    const neutral = { enabledBands: 3, bandUpperRatio: 0, bandLowerRatio: 0, bandGain: 0 };
    const [y] = await compressor.render({
      sampleRate: SR, input: [x], params: neutral, events: [{ frame: 100, param: 'bandGain', value: 6 }],
    });
    expect(same(y!.subarray(64, 128), x.subarray(64, 128))).toBe(true);
    const a = Math.exp(-64 / (0.015 * SR)), remains = (n: number) => a ** n * (1 + n * (1 - a));
    const point = (k: number) => (k < 0 ? 1 : 10 ** ((6 - 6 * remains(k + 1)) / 20));
    let worst = 0;
    for (let n = 128; n < x.length; n++) {
      const k = Math.floor((n - 128) / 64), j = (n - 128) % 64;
      const model = point(k - 1) + ((point(k) - point(k - 1)) * (j + 1)) / 64;
      worst = Math.max(worst, Math.abs(y![n]! / x[n]! / model - 1));
    }
    expect(worst).toBeLessThan(1e-5);
  });

  test('every continuous parameter changes smoothly: click scores below 3 for jumps to 25% and 75% of its range', async () => {
    // tests/click.ts. Unsmoothed, highCrossover scored 171.5 and 1348.1, lowCrossover 262.1 and 720.7, lowLowerThreshold
    // 1185.8 (75%), bandLowerThreshold 1030.1 (75%), bandUpperThreshold 574.5 and 474.9, lowUpperThreshold 490.3 (25%),
    // bandUpperRatio 651.1 and 126.8, highLowerRatio 11.3 (25%), bandGain 9.6, lowGain 8.5 (25%).
    for (const q of compressor.spec.params) {
      if (q.values) continue;
      for (const target of [q.min + 0.25 * (q.max - q.min), q.min + 0.75 * (q.max - q.min)]) {
        const score = await clickScore(compressor, q.name, target);
        expect({ name: q.name, target, ok: score < 3 }).toEqual({ name: q.name, target, ok: true });
      }
    }
  });

  test('without events, the module computes what the build without glides computes', async () => {
    const input = [noise(9000, 8, 0.6), noise(9000, 9, 0.6)];
    for (const params of [{}, { enabledBands: 1, lowCrossover: 300, bandUpperThreshold: -40, mix: 0.6, highGain: -4 }] as Record<string, number>[]) {
      const a = await compressor.render({ sampleRate: SR, input, params }), b = await unsmoothed.render({ sampleRate: SR, input, params });
      expect(a.every((y, c) => same(y, b[c]!))).toBe(true);
    }
  });
});

describe("multiband_compressor crossovers (lowCrossover, highCrossover: this port's parameters)", () => {
  // Ratios 0 and gains 0 dB make every band's gain exactly 1 once the first block's ramp-in is over (frame 64), so
  // the output is the crossovers' bands summed.
  const neutral = {
    lowUpperRatio: 0, bandUpperRatio: 0, highUpperRatio: 0, lowLowerRatio: 0, bandLowerRatio: 0, highLowerRatio: 0,
    lowGain: 0, bandGain: 0, highGain: 0,
  };
  /** The documented rule: the high crossover applied is at least an octave above the low one. */
  const appliedHigh = (low: number, high: number) => Math.max(high, 2 * low);

  test("unsmoothed, a change applies at the next 64-sample boundary as the crossover filters' own cutoff change, bit for bit", async () => {
    // The multiband path at neutral band settings computes ((low_low + low_high) + band) + band_high from three
    // Linkwitz-Riley splits: the low crossover on the input, the high one on each of its outputs. The same splits
    // through the linkwitz_riley_filter module, whose cutoff also applies at the next 64-sample boundary counted from
    // the stream start, with the coefficients recomputed and the state kept, must give the same numbers. The last
    // step exercises the rule: a 900 Hz low crossover pushes the high one from 1500 to 1800 Hz.
    const x = noise(16000, 11, 0.7);
    const steps = [
      { frame: 3000, low: 400, high: 2500 }, { frame: 5000, low: 400, high: 6000 },
      { frame: 7001, low: 60, high: 6000 }, { frame: 9000, low: 60, high: 1500 }, { frame: 12345, low: 900, high: 1500 },
    ];
    const events = steps.flatMap(({ frame, low, high }) => [
      { frame, param: 'lowCrossover', value: low }, { frame, param: 'highCrossover', value: high },
    ]);
    const [y] = await unsmoothed.render({ sampleRate: SR, input: [x], params: neutral, events });
    const lowEvents = steps.map(({ frame, low }) => ({ frame, param: 'cutoff', value: low }));
    const highEvents = steps.map(({ frame, low, high }) => ({ frame, param: 'cutoff', value: appliedHigh(low, high) }));
    const [low, , high] = await linkwitzRileyFilter.render({ sampleRate: SR, input: [x, x], params: { cutoff: 120 }, events: lowEvents });
    const [lowLow, band, lowHigh, bandHigh] = await linkwitzRileyFilter.render({
      sampleRate: SR, input: [low!, high!], params: { cutoff: 2500 }, events: highEvents,
    });
    const f = Math.fround;
    let first = -1;
    for (let n = 64; n < x.length && first < 0; n++)
      if (y![n] !== f(f(f(lowLow![n]! + lowHigh![n]!) + band![n]!) + bandHigh![n]!)) first = n;
    expect(first).toBe(-1);
    // The changes reach the output: against a render without events, the first difference is at the first boundary
    // after frame 3000.
    const [still] = await compressor.render({ sampleRate: SR, input: [x], params: neutral });
    expect(y!.findIndex((v, n) => v !== still![n])).toBe(3008);
    // The shipped module glides from there.
    const [glided] = await compressor.render({ sampleRate: SR, input: [x], params: neutral, events });
    expect(glided!.findIndex((v, n) => v !== still![n])).toBe(3008);
  });

  test('a crossover glides in octaves: a sine through neutral bands keeps its level within 2 dB while both sweep', async () => {
    // The coefficients step per sample between the glide's points (30 ms). A time-varying split is no longer exactly
    // an allpass, but its error stays small: the level per period (windows a quarter period apart) of 1 kHz and 200 Hz
    // sines, while both crossovers sweep (60 to 900 Hz and 1.5 to 12 kHz and back), measured within -1.6 and +1.1 dB
    // of the input's (200 Hz, as the low crossover passes it; 3.1 dB with a 10 ms glide); the same events as steps,
    // without the glides, measured up to +23.5 dB (1 kHz) and +9.6 dB (200 Hz).
    const events = [
      { frame: 4800, param: 'lowCrossover', value: 900 }, { frame: 4800, param: 'highCrossover', value: 12000 },
      { frame: 19200, param: 'lowCrossover', value: 60 }, { frame: 19200, param: 'highCrossover', value: 1500 },
    ];
    const swing = (y: Float32Array, period: number) => {
      let worst = 0;
      for (let n = 2400; n + period <= y.length; n += period / 4) {
        let e = 0;
        for (let i = n; i < n + period; i++) e += y[i]! ** 2;
        worst = Math.max(worst, Math.abs(10 * Math.log10(e / period / 0.125)));
      }
      return worst;
    };
    for (const hz of [1000, 200]) {
      const x = sine(48000, hz, 0.5), options = { sampleRate: SR, input: [x], params: neutral, events };
      expect({ hz, glide: swing((await compressor.render(options))[0]!, SR / hz) < 2 }).toEqual({ hz, glide: true });
      expect({ hz, step: swing((await unsmoothed.render(options))[0]!, SR / hz) > 8 }).toEqual({ hz, step: true });
    }
  });

  test('the bands sum to an allpass at any crossovers: |H| from 20 Hz to 20 kHz stays within 4e-3 of 1', async () => {
    // An impulse at frame 128, after the ramp-in, through neutral bands; |H| on its DTFT. The float32 direct form loses
    // accuracy at low cutoffs (filters/linkwitz_riley_filter): measured |H| - 1 at most 3.69e-3 (0.032 dB, at 20 Hz)
    // with the low crossover at 40 Hz, 1.12e-3 at 120 Hz (Vital's), 8.2e-5 at 300 Hz and 3.4e-6 at 1 kHz.
    const length = 65536, at = 128;
    const pairs = [[40, 16000, 4e-3], [120, 2500, 1.2e-3], [300, 3000, 1e-4], [1000, 1000, 1e-5]] as const;
    for (const [lowCrossover, highCrossover, bound] of pairs) {
      const [y] = await compressor.render({
        sampleRate: SR, input: [impulse(length, at)], params: { ...neutral, lowCrossover, highCrossover },
      });
      const ir = y!.subarray(at);
      let worst = 0;
      for (let k = 0; k <= 60; k++) {
        const [re, im] = response(ir, 20 * 1000 ** (k / 60));
        worst = Math.max(worst, Math.abs(Math.hypot(re, im) - 1));
      }
      expect({ lowCrossover, highCrossover, ok: worst < bound }).toEqual({ lowCrossover, highCrossover, ok: true });
    }
  });

  // The Linkwitz-Riley bands are in phase at every frequency, so a sine's output amplitude is the sum of each band's
  // magnitude times its gain: low |L(fL)|, band |H(fL)| |L(fH)|, high |H(fL)| |H(fH)|, with the bilinear transform's
  // |L| = 1 / (1 + W^4), |H| = W^4 / (1 + W^4), W = tan(pi f / rate) / tan(pi fc / rate).
  const W = (f: number, fc: number) => Math.tan((Math.PI * f) / SR) / Math.tan((Math.PI * fc) / SR);
  const L = (f: number, fc: number) => 1 / (1 + W(f, fc) ** 4);
  const predicted = (f: number, fL: number, fH: number, [gl, gm, gh]: number[]) =>
    gl! * L(f, fL) + gm! * (1 - L(f, fL)) * L(f, fH) + gh! * (1 - L(f, fL)) * (1 - L(f, fH));
  /** Amplitude of the hz component over the last `span` samples (a whole number of periods). */
  const amplitude = (y: Float32Array, hz: number, span: number) => {
    let s = 0, c = 0;
    for (let n = y.length - span; n < y.length; n++) {
      s += y[n]! * Math.sin((2 * Math.PI * hz * n) / SR);
      c += y[n]! * Math.cos((2 * Math.PI * hz * n) / SR);
    }
    return (2 * Math.hypot(s, c)) / span;
  };
  const cases = [
    // 300 Hz is in the band at the defaults and in the low band with the low crossover at 500 Hz: the band at -20 dB.
    { hz: 300, lowCrossover: 120, highCrossover: 2500, gains: [0, -20, 0] },
    { hz: 300, lowCrossover: 500, highCrossover: 2500, gains: [0, -20, 0] },
    // 4 kHz is in the high band at the defaults and in the band with the high crossover at 8 kHz: the high band at -20 dB.
    { hz: 4000, lowCrossover: 120, highCrossover: 2500, gains: [0, 0, -20] },
    { hz: 4000, lowCrossover: 120, highCrossover: 8000, gains: [0, 0, -20] },
    // The rule: low 800 Hz pushes a 1000 Hz high crossover to 1600 Hz; 1200 Hz lies between them, the band alone at 0 dB.
    { hz: 1200, lowCrossover: 800, highCrossover: 1000, gains: [-30, 0, -30] },
  ];
  test('a sine lands in the band its frequency falls in: its level is the in-phase band sum within 0.01 dB', async () => {
    const length = 48000, span = 24000; // a whole number of periods of 300, 1200 and 4000 Hz
    for (const { hz, lowCrossover, highCrossover, gains } of cases) {
      const [lowGain, bandGain, highGain] = gains as [number, number, number];
      const params = { ...neutral, lowCrossover, highCrossover, lowGain, bandGain, highGain };
      const [y] = await compressor.render({ sampleRate: SR, input: [sine(length, hz, 0.5)], params });
      const expected = predicted(hz, lowCrossover, appliedHigh(lowCrossover, highCrossover), gains.map((g) => 10 ** (g / 20)));
      const error = db(amplitude(y!, hz, span) / 0.5) - db(expected);
      expect({ hz, lowCrossover, highCrossover, ok: Math.abs(error) < 0.01 }).toEqual({ hz, lowCrossover, highCrossover, ok: true });
    }
  });

  test('the high crossover applied is at least twice the low one, in every layout that uses it', async () => {
    const x = noise(8192, 3, 0.5);
    for (const enabledBands of [0, 2]) {
      const at = async (lowCrossover: number, highCrossover: number) =>
        (await compressor.render({ sampleRate: SR, input: [x], params: { enabledBands, lowCrossover, highCrossover } }))[0]!;
      const octave = await at(800, 1600);
      expect(same(await at(800, 1000), octave)).toBe(true); // pushed up to 1600 Hz
      expect(same(await at(800, 1700), octave)).toBe(false); // above the octave: applied as set
      // 1000 Hz is exactly an octave above 500 Hz, so only the low crossover differs, which the high band layout skips.
      expect(same(await at(500, 1000), await at(120, 1000))).toBe(enabledBands === 2);
    }
  });
});

// Requested 2026-12-06 (plans/2026-12-06_22-30_clicks-everywhere.md): no parameter jump or slow turn clicks. Before,
// tests/click.ts' jumpScores measured lowLowerThreshold 7.89 / 1.16 (jump / turn), bandUpperThreshold 4.92 / 1.03 and bandLowerThreshold 3.95 / 1.00
// (2026-12-06): the one-pole glide started at its steepest, where the lower threshold's lift leaves its clamp at 32.
describe('compressor: jumps and slow turns', () => {
  test('the parameters that clicked jump and turn below 3', async () => {
    for (const [param, from, to] of [['lowLowerThreshold', 12, -100], ['bandUpperThreshold', 12, -100], ['bandLowerThreshold', 12, -100], ['lowGain', 30, -30]] as const) {
      const { jump, turn } = await jumpScores(compressor, param, from, to);
      expect({ param, from, to, jump: jump < 3, turn: turn < 3 }).toEqual({ param, from, to, jump: true, turn: true });
    }
  });
});
