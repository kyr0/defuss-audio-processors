import { describe, expect, test } from 'bun:test';
import { createEngine } from '../../src/offline.ts';
import { RESET } from '../../src/spec.ts';
import { svfFilter } from '../../src/filters/svf_filter.ts';
import { biquadResponse, cookbook, impulse, noise, response, SR } from '../dsp.ts';
import { expectFixture, fixture, runCase, type Exports } from '../vital.ts';
import { jumpTests } from './clicks.ts';
import { glide, VITAL_SECONDS } from './glide.ts';
import { at1x, coreBuild, glides } from './vital_filter.ts';

const { spec } = svfFilter;
/** Absolute tolerance per recorded case, against the shipped module (see the comment at the tests). */
const TOLERANCE: Record<string, number> = { styles: 0, modulation: 1e-6, shelving: 0, resonance: 0 };
/** Vital's table lookups evaluate their function at ratio * 2048 / 2047. */
const SHARP = 2048 / 2047;

/** A test build of the module that exports its coefficient table and steps its cutoff as Vital's oracle does
 * (tests/filters/vital_filter.ts). */
const testBuild = coreBuild('svf_filter');

const ulps = (a: number, b: number) => {
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat32(0, a);
  view.setFloat32(4, b);
  return Math.abs(view.getInt32(0) - view.getInt32(4));
};

describe('svf_filter (Vital port)', () => {
  test('the test build compiles', () => expect(testBuild.stderr).toBe(''));

  // Vital's arithmetic in Vital's order, at oversampling 1x, the rate of the recordings. Its own coefficient table is
  // filled with tanf, musl's here and Apple's in the recording; they differ by 1 ULP on 188 of its 2,052 entries
  // (below). The modulation case's cutoff of MIDI 81.68 leans on one of them (entry 40): measured 7.0e-7 at worst
  // (frame 3202). 0 elsewhere, where powf(10, dB / 20) of the shelving gains agrees too. The shipped module glides a
  // cutoff change (c/lib/vital_filter.h), so a case that moves the cutoff runs through the core build, which steps it.
  for (const [name, tolerance] of Object.entries(TOLERANCE))
    test(`${name}: matches Vital's output within ${tolerance}`, async () => {
      const f = at1x(fixture('filters/svf_filter', name));
      const module = glides(f) ? await testBuild.module() : await svfFilter.load();
      await expectFixture(runCase(spec, module, f), f, tolerance);
    });

  test("with Vital's recorded coefficient table, every case equals Vital's output bit for bit", async () => {
    const table = fixture('filters/svf_filter', 'coefficient_table').output[1]!;
    const module = await testBuild.module();
    for (const name of Object.keys(TOLERANCE)) {
      const f = at1x(fixture('filters/svf_filter', name));
      await expectFixture(runCase(spec, module, f, table), f, 0);
    }
  });

  test("the coefficient table is within 1 ULP of Vital's, entry for entry (188 entries differ)", async () => {
    const [x, recorded] = fixture('filters/svf_filter', 'coefficient_table').output as [Float32Array, Float32Array];
    const ex = new WebAssembly.Instance(await testBuild.module(), {}).exports as Exports;
    ex.dap_init!(SR, 1, 0);
    const ours = new Float32Array(ex.memory.buffer, ex.dap_test_table!(), recorded.length);
    expect(x.length).toBe(2052);
    expect(Math.max(...Array.from(recorded, (v, i) => ulps(v, ours[i]!)))).toBeLessThanOrEqual(1);
    expect(recorded.filter((v, i) => v !== ours[i]).length).toBe(188);
  });

  // The 12 dB style is Simper's trapezoidal SVF with g = tan(pi f / fs) and damping 1 / Q: the bilinear transform of
  // 1 / (s^2 + s / Q + 1) prewarped at the cutoff, which is the RBJ cookbook biquad. Q = 0.5 + 15.5 resonance^3, the
  // input gain at 0 dB drive is 1 / (1 + 2 resonance^3), and a 1e-3 impulse keeps the hard tanh in its linear range.
  // Vital's table lookup reads its function at ratio * 2048 / 2047 (lookup_table.h), so the cutoff sits 0.85 cent sharp.
  for (const [blend, mode, scale] of [[0, 'lowpass', 1], [1, 'bandpass', 0], [2, 'highpass', 1]] as const)
    test(`12 dB, blend ${blend}: the ${mode} response of the bilinear SVF prototype`, async () => {
      const cutoff = 1000, resonance = 0.5, q = 0.5 + 15.5 * resonance ** 3, gain = 1e-3 / (1 + 2 * resonance ** 3);
      const [ir] = await svfFilter.render({
        sampleRate: SR, input: [impulse(8192)].map((x) => x.map((v) => v * 1e-3)), params: { cutoff, resonance, blend, oversampling: 0 },
      });
      const [b, a] = cookbook(mode, SHARP * cutoff, q, 0);
      for (const hz of [50, 300, 1000, 3000, 12000]) {
        const [re, im] = response(ir!, hz);
        const [er, ei] = biquadResponse(b, a, hz);
        const k = gain * (scale || q); // the band output is Q times the 0 dB-peak bandpass
        expect(Math.hypot(re - k * er, im - k * ei) / (k * Math.hypot(er, ei))).toBeLessThan(1e-4);
      }
    });

  test('24 dB lowpass: an unresonant (Q 1) lowpass stage, then the resonant one', async () => {
    const cutoff = 2000, resonance = 0.7, q = 0.5 + 15.5 * resonance ** 3, gain = 1e-3 / (1 + 2 * resonance ** 3);
    const [ir] = await svfFilter.render({
      sampleRate: SR, input: [impulse(8192).map((v) => v * 1e-3)], params: { cutoff, resonance, style: 1, oversampling: 0 },
    });
    const [b1, a1] = cookbook('lowpass', SHARP * cutoff, 1, 0), [b2, a2] = cookbook('lowpass', SHARP * cutoff, q, 0);
    for (const hz of [100, 1000, 2000, 6000]) {
      const [re, im] = response(ir!, hz);
      const [r1, i1] = biquadResponse(b1, a1, hz), [r2, i2] = biquadResponse(b2, a2, hz);
      const [er, ei] = [gain * (r1 * r2 - i1 * i2), gain * (r1 * i2 + i1 * r2)];
      expect(Math.hypot(re - er, im - ei) / Math.hypot(er, ei)).toBeLessThan(1e-4);
    }
  });

  // Vital's FilterModule smooths the cutoff, in MIDI notes, with an audio-rate one-pole of 5 Hz (c/lib/vital_filter.h),
  // and the model reads it per sample: g = tan(pi min(0.499, ratio 2048 / 2047)), ratio = Hz / rate 2^(note offset /
  // 12). The 12 dB lowpass at low level (resonance 0.5: Q 2.4375, input gain 0.8) in double precision, with the notes
  // of c/lib/smooth.h's float glide, follows the module within 1.4e-5 of its peak (measured); the same model with a
  // 10 ms glide misses by 0.71 and with a step by 0.85.
  test("a cutoff jump glides as Vital's SmoothValue: 5 Hz one-pole in MIDI notes, the coefficient per sample", async () => {
    const x = noise(16384, 9, 1e-3), at = 1024, from = 261.62557983398438, to = 1046.5023193359375;
    const [y] = await svfFilter.render({ sampleRate: SR, input: [x], params: { cutoff: from, oversampling: 0 },
      events: [{ frame: at, param: 'cutoff', value: to }] });
    const note = (hz: number) => 12 * Math.log2(hz / 8.1757989156);
    const notes = glide(note(from), note(to), VITAL_SECONDS, 1e-3, x.length - at);
    const k = 1 / (0.5 + 15.5 * 0.125), drive = 1 / (1 + 2 * 0.125);
    let ic1 = 0, ic2 = 0, worst = 0, peak = 0;
    for (let i = 0; i < x.length; i++) {
      const ratio = i < at ? from / SR : (to / SR) * 2 ** ((notes[i - at]! - Math.fround(note(to))) / 12);
      const g = Math.tan(Math.PI * Math.min(0.499, ratio * SHARP));
      const c0 = 1 / (g * g + g * k + 1), c1 = c0 * g, c2 = c0 * g * g;
      const v3 = drive * x[i]! - ic2, v1 = c0 * ic1 + c1 * v3, v2 = ic2 + c1 * ic1 + c2 * v3;
      ic1 = 2 * v1 - ic1;
      ic2 = 2 * v2 - ic2;
      worst = Math.max(worst, Math.abs(y![i]! - v2));
      peak = Math.max(peak, Math.abs(v2));
    }
    expect(worst / peak).toBeLessThan(1e-4);
  });

  // Vital glides the gain (and resonance, drive and blend) linearly across one call; the port puts a two-stage 10 ms
  // glide in front (c/lib/vital_filter.h): two one-poles of 5 ms in series, in dB, sampled every 64 samples, each
  // block's per-call ramp running from one point of it to the next. At 0 dB drive the gain is the output's factor
  // 10^(dB / 20) after the hard tanh, so the jump's output over the output held at 0 dB is that factor per sample. With
  // c = exp(-1 / (0.005 s 48 kHz)), A = c^64 and B = 64 (1 - c) A, block k after the jump ends at
  // 12 - 12 A^k (A + (k + 1) B) dB. Measured: the module follows the model within 1.4e-5 (the per-call ramp adds its
  // step in float 64 times); Vital's own glide, all 12 dB across the first block, misses the model by 2.94.
  test('a gain jump glides along the two-stage 10 ms glide, linearly within each block', async () => {
    const x = noise(8192, 4, 1e-3), at = 1024, params = { oversampling: 0 };
    const [held] = await svfFilter.render({ sampleRate: SR, input: [x], params });
    const [y] = await svfFilter.render({ sampleRate: SR, input: [x], params, events: [{ frame: at, param: 'gain', value: 12 }] });
    const c = Math.exp(-1 / (0.005 * SR)), A = c ** 64, B = 64 * (1 - c) * A;
    const factor = (k: number) => (k < 0 ? 1 : 10 ** ((12 - 12 * A ** k * (A + (k + 1) * B)) / 20));
    let worst = 0, vital = 0;
    for (let n = at; n < x.length; n++) {
      const k = Math.floor((n - at) / 64), t = ((n - at) % 64 + 1) / 64;
      const model = factor(k - 1) + t * (factor(k) - factor(k - 1));
      const ramp = k === 0 ? 1 + t * (10 ** 0.6 - 1) : 10 ** 0.6;
      if (Math.abs(held![n]!) > 1e-5) {
        worst = Math.max(worst, Math.abs(y![n]! / held![n]! - model));
        vital = Math.max(vital, Math.abs(ramp - model));
      }
    }
    expect(worst).toBeLessThan(1e-4);
    expect(vital).toBeGreaterThan(1);
  });

  test('a parameter event takes effect at the next 64-sample boundary', async () => {
    const input = [noise(512, 3, 0.5)];
    const [base] = await svfFilter.render({ sampleRate: SR, input });
    const [moved] = await svfFilter.render({ sampleRate: SR, input, events: [{ frame: 100, param: 'cutoff', value: 5000 }] });
    expect(moved!.subarray(0, 128)).toEqual(base!.subarray(0, 128));
    expect(moved![128]).not.toBe(base![128]);
  });

  test('a reset clears the state at its sample: silence after it stays exactly 0', async () => {
    const engine = createEngine(spec, await svfFilter.load(), SR, 1, { resonance: 1 });
    const x = noise(256, 5, 0.5).fill(0, 100);
    engine.inputs[0]!.set(x);
    engine.schedule(100, RESET, 0);
    engine.process(256);
    expect(engine.outputs[0]![99]).not.toBe(0);
    expect(engine.outputs[0]!.subarray(100).every((v) => v === 0)).toBe(true);
  });
});

// tests/click.ts' jumpScores at 2x (the default), 1x and 4x. The cutoff glides as Vital's audio-rate SmoothValue; Vital
// glides resonance, drive and blend (and the svf's gain) linearly over each 64-sample call, and the port puts a
// two-stage glide in front of that (c/lib/vital_filter.h), at every factor over the same audio time. A turn of the
// cutoff across its range sweeps a resonance across the test tone, loud either way: for it the jump alone must stay
// below 3.
describe('svf_filter: parameter jumps', () =>
  jumpTests(svfFilter, ['resonance', 'drive', 'blend', 'gain'], ['cutoff'], [{}, { oversampling: 0 }, { oversampling: 2 }]));
