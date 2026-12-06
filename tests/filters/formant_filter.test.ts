import { describe, expect, test } from 'bun:test';
import { formantFilter } from '../../src/filters/formant_filter.ts';
import { db, impulse, noise, response, SR } from '../dsp.ts';
import { expectFixture, fixture, runCase } from '../vital.ts';
import { jumpTests } from './clicks.ts';
import { coreBuild, glides } from './vital_filter.ts';

const { spec } = formantFilter;
/** Absolute tolerance per recorded case, against the shipped module (see the comment at the tests). */
const TOLERANCE: Record<string, number> = { vowels: 1e-6, style1: 0, spread: 3e-7 };

/** A test build of the module that exports its coefficient table (DAP_TEST_TABLE) and takes every change as Vital's
 * oracle feeds it: x, y and transpose step per block instead of gliding as Vital's SmoothValues, resonance and spread
 * reach Vital's per-call glides without the two-stage glide in front (tests/filters/vital_filter.ts). */
const testBuild = coreBuild('formant_filter');

/** Hz of a MIDI note, as Vital computes it: 8.1757989156 * 2^(note / 12). */
const hz = (note: number) => 8.1757989156 * 2 ** (note / 12);

/** The response to an impulse at frame 128: the settings reach the SVFs one block late, so the first block runs with
 * all of them 0 (see the header of c/filters/formant_filter.h). */
async function impulseResponse(params: Record<string, number>): Promise<Float32Array> {
  const [y] = await formantFilter.render({ sampleRate: SR, input: [impulse(16384, 128)], params });
  return y!.subarray(128);
}

/** Frequency of the largest gain of `ir` within 5% of `center`, in 1 Hz steps. */
function peak(ir: Float32Array, center: number): number {
  let best = 0, at = 0;
  for (let f = Math.ceil(center * 0.95); f <= center * 1.05; f++) {
    const g = db(...response(ir, f));
    if (g > best || at === 0) [best, at] = [g, f];
  }
  return at;
}

describe('formant_filter (Vital port)', () => {
  test('the test build compiles', () => expect(testBuild.stderr).toBe(''));

  // Vital's arithmetic in Vital's order, including the one-block lag of the settings. The SVF table is filled with
  // tanf, musl's here and Apple's in the recording; they differ by 1 ULP on 188 of its 2,052 entries
  // (tests/filters/svf_filter.test.ts), and the formants' cutoffs read some of them. Measured: 4.5e-7 at worst on
  // vowels (frame 3517), 1.1e-7 on spread (frame 1428), 0 on style1. powf (Hz of the notes, gains) agrees here. Each
  // case changes a control the shipped module glides, so it runs through the test build, which steps it as Vital's
  // oracle does.
  for (const [name, tolerance] of Object.entries(TOLERANCE))
    test(`${name}: matches Vital's output within ${tolerance}`, async () => {
      const f = fixture('filters/formant_filter', name);
      await expectFixture(runCase(spec, glides(f) ? await testBuild.module() : await formantFilter.load(), f), f, tolerance);
    });

  test("with Vital's recorded SVF coefficient table, every case equals Vital's output bit for bit", async () => {
    const table = fixture('filters/svf_filter', 'coefficient_table').output[1]!;
    const module = await testBuild.module();
    for (const name of Object.keys(TOLERANCE)) {
      const f = fixture('filters/formant_filter', name);
      await expectFixture(runCase(spec, module, f, table), f, 0);
    }
  });

  // The spectral peaks sit at the vowel table's formant notes (formant_filter.cpp): A at x, y = 0, 0 and I at 1, 0 in
  // style 0. Four Q-5 bandpasses overlap, which pulls each peak by up to 2%; the bound is 3%.
  for (const [vowel, x, notes] of [
    ['A', 0, [75.7552343327, 84.5454706023, 100.08500317, 101.645729657]],
    ['I', 1, [61.7825925179, 94.049554095, 101.03821678, 103.618371471]],
  ] as const)
    test(`vowel ${vowel}: peaks at its four formants`, async () => {
      const ir = await impulseResponse({ x, y: 0, resonance: 0.5 });
      for (const note of notes) expect(Math.abs(peak(ir, hz(note)) / hz(note) - 1)).toBeLessThan(0.03);
    });

  test('spread 1 puts every formant on MIDI note 80 (831 Hz): one peak there', async () => {
    const ir = await impulseResponse({ x: 0, y: 0, resonance: 0.5, spread: 1 });
    expect(Math.abs(peak(ir, hz(80)) / hz(80) - 1)).toBeLessThan(0.005);
    expect(db(...response(ir, hz(80)))).toBeGreaterThan(db(...response(ir, 400)) + 10);
  });

  // Vital's spread runs -1 to 1 and its Interpolate takes the fraction unclamped, so -1 mirrors each note around 80.
  test('spread -1 moves the formants of vowel A away from note 80, to 2 note - 80', async () => {
    const ir = await impulseResponse({ x: 0, y: 0, resonance: 0.5, spread: -1 });
    // Measured on 2026-12-04: within 1.1% of each mirrored note.
    for (const note of [75.7552343327, 84.5454706023, 100.08500317, 101.645729657])
      expect(Math.abs(peak(ir, hz(2 * note - 80)) / hz(2 * note - 80) - 1)).toBeLessThan(0.03);
  });

  // Vital's FormantModule smooths x, y and transpose as audio-rate SmoothValues (formant_module.cpp:33-35): a one-pole
  // of 5 Hz per sample, in notes for transpose (c/lib/smooth.h, DAP_SMOOTH_VITAL), which the SVFs read one block late,
  // as they read every operator output. A model of the four 12 dB bandpasses in double precision (vowel A at resonance
  // 0.5: Q 4 + 26 (0.5 r)^3, input gain 1 / (1 + 2 (0.5 r)^3), output 10^(dB / 20), the coefficient
  // tan(pi min(0.499, ratio 2048 / 2047)) per sample), with transpose t + (t0 - t) a^(n + 1) on the n-th sample of the
  // block after the one the jump lands in, a = exp(-1 / (s 48 kHz)) and s = 1 / (2 pi 5 Hz), follows the module within
  // 1e-4 of its peak (measured 2.8e-5); the same model misses by 0.88 of the peak with the transpose stepping there,
  // as before the glide, and by 0.075 with the glide starting a block early. The input starts after the first blocks,
  // which run with the operators' initial outputs.
  test("a transpose jump glides as Vital's SmoothValue: 5 Hz one-pole in notes, one block late", async () => {
    const start = 512, at = 2048, x = noise(12288, 7, 1e-3).fill(0, 0, start);
    const params = { x: 0, y: 0, resonance: 0.5 };
    const [y] = await formantFilter.render({ sampleRate: SR, input: [x], params, events: [{ frame: at, param: 'transpose', value: 7 }] });
    const a = Math.exp(-1 / ((1 / (2 * Math.PI * 5)) * SR));
    const A = [[-2, 0.66, 75.7552343327], [-8, 0.75, 84.5454706023], [-9, 1, 100.08500317], [-10, 1, 101.645729657]];
    const model = (glide: boolean) => {
      const state = A.map(() => [0, 0]), out = new Float64Array(x.length);
      for (let n = 0; n < x.length; n++) {
        const k = n - (at + 64); // the SVFs take the change one block after its boundary
        const t = k < 0 ? 0 : glide ? 7 - 7 * a ** (k + 1) : 7;
        A.forEach(([db, r, note], f) => {
          const adjust = (0.5 * r!) ** 3, q = 4 + 26 * adjust, drive = 1 / (1 + 2 * adjust);
          const ratio = (8.1757989156 * 2 ** ((note! + t) / 12)) / SR;
          const g = Math.tan(Math.PI * Math.min(0.499, (ratio * 2048) / 2047));
          const c0 = 1 / (g * g + g / q + 1), c1 = c0 * g, c2 = c0 * g * g, s = state[f]!;
          const v3 = drive * x[n]! - s[1]!, v1 = c0 * s[0]! + c1 * v3, v2 = s[1]! + c1 * s[0]! + c2 * v3;
          s[0] = 2 * v1 - s[0]!;
          s[1] = 2 * v2 - s[1]!;
          out[n] = out[n]! + 10 ** (db! / 20) * v1;
        });
      }
      return out;
    };
    const miss = (m: Float64Array) => {
      let worst = 0, peak = 0;
      for (let n = at; n < x.length; n++) [worst, peak] = [Math.max(worst, Math.abs(y![n]! - m[n]!)), Math.max(peak, Math.abs(m[n]!))];
      return worst / peak;
    };
    expect(miss(model(true))).toBeLessThan(1e-4);
    expect(miss(model(false))).toBeGreaterThan(0.05);
  });

  test('a setting reaches the filters one 64-sample block after the boundary it lands on', async () => {
    const input = [noise(1024, 9, 0.5)];
    const [base] = await formantFilter.render({ sampleRate: SR, input });
    const [moved] = await formantFilter.render({ sampleRate: SR, input, events: [{ frame: 600, param: 'x', value: 1 }] });
    expect(moved!.subarray(0, 704)).toEqual(base!.subarray(0, 704)); // boundary 640, then one block late
    expect(moved![704]).not.toBe(base![704]);
  });
});

// tests/click.ts' jumpScores at the defaults. x, y and transpose glide as Vital's 5 Hz SmoothValues, resonance and
// spread through the two-stage glide in front of their per-call glides (c/filters/formant_filter.h). A change of
// transpose or spread sweeps the first formant (Q up to 30) across the test tone, which grows from 0.26 to 0.93 whether
// the knob jumps or turns (c/filters/formant_filter.h): for them the jump alone must stay below 3.
describe('formant_filter: parameter jumps', () => jumpTests(formantFilter, ['x', 'y', 'resonance'], ['transpose', 'spread']));
