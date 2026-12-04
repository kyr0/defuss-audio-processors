import { describe, expect, test } from 'bun:test';
import { dirtyFilter } from '../../src/filters/dirty_filter.ts';
import { compileWasm } from '../cc.ts';
import { db, impulse, response, SR } from '../dsp.ts';
import { expectFixture, fixture, runCase } from '../vital.ts';

const { spec } = dirtyFilter;
/** Absolute tolerance per recorded case, against the shipped module (see the comment at the tests). */
const TOLERANCE: Record<string, number> = { styles: 0, resonance: 0, modulation: 3e-6 };

/** A test build of the module that exports its coefficient table (DAP_TEST_TABLE). */
const testBuild = compileWasm('wasm/filters/dirty_filter.c', ['-msimd128', '-fno-slp-vectorize', '-DNDEBUG', '-DDAP_TEST_TABLE']);

/** The response to a 1e-3 impulse at frame 128 (two control blocks in), scaled to a unit impulse. */
async function impulseResponse(params: Record<string, number>): Promise<Float32Array> {
  const [y] = await dirtyFilter.render({ sampleRate: SR, input: [impulse(16384, 128).map((v) => v * 1e-3)], params });
  return y!.subarray(128).map((v) => v * 1e3);
}

/** Gain of `ir` at `hz`, dB. */
const gainDb = (ir: Float32Array, hz: number) => db(...response(ir, hz));

describe('dirty_filter (Vital port)', () => {
  test('the test build compiles', () => expect(testBuild.stderr).toBe(''));

  // Vital's arithmetic in Vital's order. Its coefficient table is filled with tanf, musl's here and Apple's in the
  // recording; they differ by 1 ULP on 258 of its 2,052 entries (tests/vital/helpers.test.ts). The modulation case's
  // cutoff of MIDI 82.55 leans on one of them (entry 42): measured 1.7e-6 at worst (frame 3148; the saturating loop amplifies
  // the difference most); 0 elsewhere.
  for (const [name, tolerance] of Object.entries(TOLERANCE))
    test(`${name}: matches Vital's output within ${tolerance}`, async () => {
      const f = fixture('filters/dirty_filter', name);
      await expectFixture(runCase(spec, await dirtyFilter.load(), f), f, tolerance);
    });

  test("with Vital's recorded coefficient table, every case equals Vital's output bit for bit", async () => {
    const table = fixture('vital/one_pole_filter_coefficient', 'grid').output[1]!;
    const module = new WebAssembly.Module(await Bun.file(testBuild.wasm).arrayBuffer());
    for (const name of Object.keys(TOLERANCE)) {
      const f = fixture('filters/dirty_filter', name);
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
