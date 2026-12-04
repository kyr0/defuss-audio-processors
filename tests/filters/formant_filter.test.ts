import { describe, expect, test } from 'bun:test';
import { formantFilter } from '../../src/filters/formant_filter.ts';
import { compileWasm } from '../cc.ts';
import { db, impulse, noise, response, SR } from '../dsp.ts';
import { expectFixture, fixture, runCase } from '../vital.ts';

const { spec } = formantFilter;
/** Absolute tolerance per recorded case, against the shipped module (see the comment at the tests). */
const TOLERANCE: Record<string, number> = { vowels: 1e-6, style1: 0, spread: 3e-7 };

/** A test build of the module that exports its coefficient table (DAP_TEST_TABLE). */
const testBuild = compileWasm('wasm/filters/formant_filter.c', ['-msimd128', '-fno-slp-vectorize', '-DNDEBUG', '-DDAP_TEST_TABLE']);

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
  // vowels (frame 3517), 1.1e-7 on spread (frame 1428), 0 on style1. powf (Hz of the notes, gains) agrees here.
  for (const [name, tolerance] of Object.entries(TOLERANCE))
    test(`${name}: matches Vital's output within ${tolerance}`, async () => {
      const f = fixture('filters/formant_filter', name);
      await expectFixture(runCase(spec, await formantFilter.load(), f), f, tolerance);
    });

  test("with Vital's recorded SVF coefficient table, every case equals Vital's output bit for bit", async () => {
    const table = fixture('filters/svf_filter', 'coefficient_table').output[1]!;
    const module = new WebAssembly.Module(await Bun.file(testBuild.wasm).arrayBuffer());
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

  test('a setting reaches the filters one 64-sample block after the boundary it lands on', async () => {
    const input = [noise(1024, 9, 0.5)];
    const [base] = await formantFilter.render({ sampleRate: SR, input });
    const [moved] = await formantFilter.render({ sampleRate: SR, input, events: [{ frame: 600, param: 'x', value: 1 }] });
    expect(moved!.subarray(0, 704)).toEqual(base!.subarray(0, 704)); // boundary 640, then one block late
    expect(moved![704]).not.toBe(base![704]);
  });
});
