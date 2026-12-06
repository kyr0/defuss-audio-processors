import { describe, expect, test } from 'bun:test';
import { dirtyFilter } from '../../src/filters/dirty_filter.ts';
import { db, impulse, response, SR } from '../dsp.ts';
import { expectFixture, fixture, runCase } from '../vital.ts';
import { jumpTests } from './clicks.ts';
import { at1x, coreBuild, glides } from './vital_filter.ts';

const { spec } = dirtyFilter;
/** Absolute tolerance per recorded case, against the shipped module (see the comment at the tests). */
const TOLERANCE: Record<string, number> = { styles: 0, resonance: 0, modulation: 3e-6 };

/** A test build of the module that exports its coefficient table and steps its cutoff as Vital's oracle does
 * (tests/filters/vital_filter.ts). */
const testBuild = coreBuild('dirty_filter');

/** The response to a 1e-3 impulse at frame 128 (two control blocks in), scaled to a unit impulse; at 1x, the core
 * alone. */
async function impulseResponse(params: Record<string, number>): Promise<Float32Array> {
  const input = [impulse(16384, 128).map((v) => v * 1e-3)];
  const [y] = await dirtyFilter.render({ sampleRate: SR, input, params: { ...params, oversampling: 0 } });
  return y!.subarray(128).map((v) => v * 1e3);
}

/** Gain of `ir` at `hz`, dB. */
const gainDb = (ir: Float32Array, hz: number) => db(...response(ir, hz));

describe('dirty_filter (Vital port)', () => {
  test('the test build compiles', () => expect(testBuild.stderr).toBe(''));

  // Vital's arithmetic in Vital's order. Its coefficient table is filled with tanf, musl's here and Apple's in the
  // recording; they differ by 1 ULP on 258 of its 2,052 entries (tests/lib/helpers.test.ts). The modulation case's
  // cutoff of MIDI 82.55 leans on one of them (entry 42): measured 1.7e-6 at worst (frame 3148; the saturating loop amplifies
  // the difference most); 0 elsewhere.
  for (const [name, tolerance] of Object.entries(TOLERANCE))
    test(`${name}: matches Vital's output within ${tolerance}`, async () => {
      // At 1x, the recordings' rate; a case that moves the cutoff through the core build, which steps it as Vital's
      // oracle does, where the shipped module glides it (c/lib/vital_filter.h).
      const f = at1x(fixture('filters/dirty_filter', name));
      const module = glides(f) ? await testBuild.module() : await dirtyFilter.load();
      await expectFixture(runCase(spec, module, f), f, tolerance);
    });

  test("with Vital's recorded coefficient table, every case equals Vital's output bit for bit", async () => {
    const table = fixture('lib/one_pole_filter_coefficient', 'grid').output[1]!;
    const module = await testBuild.module();
    for (const name of Object.keys(TOLERANCE)) {
      const f = at1x(fixture('filters/dirty_filter', name));
      await expectFixture(runCase(spec, module, f, table), f, 0);
    }
  });
  // Far above the cutoff an n-pole lowpass falls 6n dB per octave; from 2 to 4 kHz at a 500 Hz cutoff (48 kHz) the
  // bilinear warping adds a little. 1e-3 keeps the saturators linear.
  for (const [style, poles] of [[0, 2], [1, 4]] as const)
    test(`style ${style}: a lowpass falling ${6 * poles} dB per octave`, async () => {
      const ir = await impulseResponse({ cutoff: 500, resonance: 0, style });
      expect(Math.abs(gainDb(ir, 4000) - gainDb(ir, 2000) + 6 * poles)).toBeLessThan(1);
    });
});

// tests/click.ts' jumpScores at 2x (the default), 1x and 4x. The cutoff glides as Vital's audio-rate SmoothValue; Vital
// glides resonance, drive and blend (and the svf's gain) linearly over each 64-sample call, and the port puts a
// two-stage glide in front of that (c/lib/vital_filter.h), at every factor over the same audio time. A turn of the
// cutoff across its range sweeps a resonance across the test tone, loud either way: for it the jump alone must stay
// below 3.
describe('dirty_filter: parameter jumps', () =>
  jumpTests(dirtyFilter, ['resonance', 'drive', 'blend'], ['cutoff'], [{}, { oversampling: 0 }, { oversampling: 2 }]));
