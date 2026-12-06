import { describe, expect, test } from 'bun:test';
import { diodeFilter } from '../../src/filters/diode_filter.ts';
import { db, impulse, response, SR } from '../dsp.ts';
import { expectFixture, fixture, runCase } from '../vital.ts';
import { jumpTests } from './clicks.ts';
import { at1x, coreBuild, glides } from './vital_filter.ts';

const { spec } = diodeFilter;
/** Absolute tolerance per recorded case, against the shipped module (see the comment at the tests). The modulation
 * case resets at frame 3584, where Vital leaves the feedback highpass and the port clears it; modulation_cleared is
 * that case recorded with Vital's feedback highpass cleared too, and the modulation recording is compared up to the
 * reset. */
const TOLERANCE: Record<string, number> = { styles: 0, resonance: 0, modulation_cleared: 1e-7 };
const MODULATION_RESET = 3584;

/** Largest absolute difference over frames [0, end) of every channel. */
const maxError = (a: Float32Array[], b: Float32Array[], end: number) =>
  Math.max(...a.map((x, c) => x.subarray(0, end).reduce((m, v, i) => Math.max(m, Math.abs(v - b[c]![i]!)), 0)));

/** A test build of the module that exports its coefficient table and steps its cutoff as Vital's oracle does
 * (tests/filters/vital_filter.ts). */
const testBuild = coreBuild('diode_filter');

/** The response to a 1e-3 impulse at frame 128 (two control blocks in), scaled to a unit impulse; at 1x, the core
 * alone. */
async function impulseResponse(params: Record<string, number>): Promise<Float32Array> {
  const input = [impulse(16384, 128).map((v) => v * 1e-3)];
  const [y] = await diodeFilter.render({ sampleRate: SR, input, params: { ...params, oversampling: 0 } });
  return y!.subarray(128).map((v) => v * 1e3);
}

/** Gain of `ir` at `hz`, dB. */
const gainDb = (ir: Float32Array, hz: number) => db(...response(ir, hz));

describe('diode_filter (Vital port)', () => {
  test('the test build compiles', () => expect(testBuild.stderr).toBe(''));

  // Vital's arithmetic in Vital's order. Its coefficient table is filled with tanf, musl's here and Apple's in the
  // recording; they differ by 1 ULP on 258 of its 2,052 entries (tests/lib/helpers.test.ts). The modulation case's
  // cutoff of MIDI 82.55 leans on one of them (entry 42): measured 3.3e-8 at worst (frame 3093); 0 elsewhere.
  for (const [name, tolerance] of Object.entries(TOLERANCE))
    test(`${name}: matches Vital's output within ${tolerance}`, async () => {
      // At 1x, the recordings' rate; a case that moves the cutoff through the core build, which steps it as Vital's
      // oracle does, where the shipped module glides it (c/lib/vital_filter.h).
      const f = at1x(fixture('filters/diode_filter', name));
      const module = glides(f) ? await testBuild.module() : await diodeFilter.load();
      await expectFixture(runCase(spec, module, f), f, tolerance);
    });

  test("modulation: matches Vital's output within 1e-7 up to the reset", async () => {
    const f = at1x(fixture('filters/diode_filter', 'modulation'));
    expect(f.json.events.at(-1)).toEqual({ frame: MODULATION_RESET, param: 'reset', value: 0 });
    expect(maxError(runCase(spec, await testBuild.module(), f), f.output, MODULATION_RESET)).toBeLessThanOrEqual(1e-7);
  });

  test("with Vital's recorded coefficient table, every case equals Vital's output bit for bit", async () => {
    const table = fixture('lib/one_pole_filter_coefficient', 'grid').output[1]!;
    const module = await testBuild.module();
    for (const name of Object.keys(TOLERANCE)) {
      const f = at1x(fixture('filters/diode_filter', name));
      await expectFixture(runCase(spec, module, f, table), f, 0);
    }
    const f = at1x(fixture('filters/diode_filter', 'modulation'));
    expect(maxError(runCase(spec, module, f, table), f.output, MODULATION_RESET)).toBe(0);
  });

  // Vital's DiodeFilter::reset leaves the 20 Hz feedback highpass, whose state holds the past input; the port clears
  // it, so a reset followed by silence gives a fresh instance's silence (tests/runtime.test.ts) where Vital's filter
  // goes on sounding.
  test("reset_silence: Vital's reset leaves the feedback highpass sounding; the port's output is 0 after it", async () => {
    const f = at1x(fixture('filters/diode_filter', 'reset_silence'));
    const reset = f.json.events[0]!.frame;
    const out = runCase(spec, await diodeFilter.load(), f);
    expect(maxError(out, f.output, reset)).toBe(0);
    out.forEach((y, c) => {
      expect(f.output[c]!.subarray(reset).some((v) => Math.abs(v) > 1e-3)).toBe(true); // measured 8.4e-3 and 2.8e-3
      expect(y.subarray(reset).every((v) => v === 0)).toBe(true);
    });
  });
  // Far above the cutoff an n-pole lowpass falls 6n dB per octave; from 2 to 4 kHz at a 500 Hz cutoff (48 kHz) the
  // bilinear warping adds a little. 1e-3 keeps the saturators linear.
  test('a 24 dB per octave lowpass: four poles', async () => {
    const ir = await impulseResponse({ cutoff: 500, resonance: 0 });
    expect(Math.abs(gainDb(ir, 4000) - gainDb(ir, 2000) + 24)).toBeLessThan(1);
  });

  // Style 0 mixes in a 12 dB highpass at half the cutoff by (blend / 2)^2: at blend 2 a tone two octaves below that
  // highpass loses about 24 dB more than without it.
  test('style 0, blend 2: a 12 dB highpass at half the cutoff in front', async () => {
    const plain = await impulseResponse({ cutoff: 2000, resonance: 0 });
    const cut = await impulseResponse({ cutoff: 2000, resonance: 0, blend: 2 });
    const loss = (hz: number) => gainDb(plain, hz) - gainDb(cut, hz);
    expect(Math.abs(loss(250) - 24)).toBeLessThan(2);
    expect(loss(250) - loss(125)).toBeLessThan(-10); // still rising 12 dB per octave below
  });
});

// tests/click.ts' jumpScores at 2x (the default), 1x and 4x. The cutoff glides as Vital's audio-rate SmoothValue; Vital
// glides resonance, drive and blend (and the svf's gain) linearly over each 64-sample call, and the port puts a
// two-stage glide in front of that (c/lib/vital_filter.h), at every factor over the same audio time. A turn of the
// cutoff across its range sweeps a resonance across the test tone, loud either way: for it the jump alone must stay
// below 3.
describe('diode_filter: parameter jumps', () =>
  jumpTests(diodeFilter, ['resonance', 'drive', 'blend'], ['cutoff'], [{}, { oversampling: 0 }, { oversampling: 2 }]));
