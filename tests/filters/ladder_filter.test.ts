import { describe, expect, test } from 'bun:test';
import { ladderFilter } from '../../src/filters/ladder_filter.ts';
import { impulse, response, SR } from '../dsp.ts';
import { expectFixture, fixture, runCase } from '../vital.ts';
import { jumpTests } from './clicks.ts';
import { at1x, coreBuild, glides } from './vital_filter.ts';

const { spec } = ladderFilter;
/** Absolute tolerance per recorded case, against the shipped module (see the comment at the tests). */
const TOLERANCE: Record<string, number> = { styles: 0, resonance: 0, modulation: 3e-7 };

/** A test build of the module that exports its coefficient table and steps its cutoff as Vital's oracle does
 * (tests/filters/vital_filter.ts). */
const testBuild = coreBuild('ladder_filter');

/** Vital's one-pole coefficient at `hz`: c = tan(w / (w + 1)), w = pi hz / fs, read by a table lookup that evaluates
 * its function at ratio * 2048 / 2047 (lookup_table.h). */
const coefficient = (hz: number) => {
  const w = (Math.PI * hz * 2048) / 2047 / SR;
  return Math.tan(w / (w + 1));
};

type Complex = [number, number];
const mul = (a: Complex, b: Complex): Complex => [a[0] * b[0] - a[1] * b[1], a[0] * b[1] + a[1] * b[0]];
const div = (a: Complex, b: Complex): Complex => {
  const d = b[0] ** 2 + b[1] ** 2;
  return [(a[0] * b[0] + a[1] * b[1]) / d, (a[1] * b[0] - a[0] * b[1]) / d];
};
const lin = (a: Complex, s: number, b: Complex = [0, 0]): Complex => [a[0] * s + b[0], a[1] * s + b[1]];

/** Transfer function of the linearized ladder, from its difference equations. Each stage (c/lib/one_pole.h; the
 * algebraic saturation has slope 1 at 0) has state S = P u and output H1 u, P = 2c / (z - 1 + 2c),
 * H1 = c (1 + z^-1) / (1 - (1 - 2c) z^-1). The input is u = t (d x - r (S3 + g S2 + g^2 S1 + g^3 S0)), g = 1.66 c,
 * so u / x = t d / (1 + t r P (H1^3 + g H1^2 + g^2 H1 + g^3)); stage k's output is H1^(k + 1) u. */
function ladder(c: number, r: number, d: number, stages: number, hz: number): Complex {
  const w = (2 * Math.PI * hz) / SR, z: Complex = [Math.cos(w), Math.sin(w)], zi: Complex = [Math.cos(w), -Math.sin(w)];
  const p = div([2 * c, 0], lin(z, 1, [-1 + 2 * c, 0]));
  const h1 = div(lin(zi, c, [c, 0]), lin(zi, -(1 - 2 * c), [1, 0]));
  const g = 1.66 * c;
  const h2 = mul(h1, h1), h3 = mul(h2, h1);
  const sum = lin(h3, 1, lin(h2, g, lin(h1, g * g, [g ** 3, 0])));
  const u = div([TANH_SLOPE * d, 0], lin(mul(p, sum), TANH_SLOPE * r, [1, 0]));
  let y = u;
  for (let k = 0; k < stages; k++) y = mul(y, h1);
  return y;
}

/** Small-signal slope of Vital's rational tanh at 0 (futils::tanh): 2.45550750702956 / 2.44506634652299. */
const TANH_SLOPE = 2.45550750702956 / 2.44506634652299;

/** The response to a 1e-3 impulse at frame 128 (two control blocks in), scaled to a unit impulse; at 1x, the core
 * alone. */
async function impulseResponse(params: Record<string, number>): Promise<Float32Array> {
  const input = [impulse(16384, 128).map((v) => v * 1e-3)];
  const [y] = await ladderFilter.render({ sampleRate: SR, input, params: { ...params, oversampling: 0 } });
  return y!.subarray(128).map((v) => v * 1e3);
}

/** Largest relative error of `ir`'s response against `expected` at `frequencies`. */
function worst(ir: Float32Array, expected: (hz: number) => Complex, frequencies: number[]): number {
  return Math.max(...frequencies.map((hz) => {
    const [re, im] = response(ir, hz), [er, ei] = expected(hz);
    return Math.hypot(re - er, im - ei) / Math.hypot(er, ei);
  }));
}

describe('ladder_filter (Vital port)', () => {
  test('the test build compiles', () => expect(testBuild.stderr).toBe(''));

  // Vital's arithmetic in Vital's order. Its coefficient table is filled with tanf, musl's here and Apple's in the
  // recording; they differ by 1 ULP on 258 of its 2,052 entries (tests/lib/helpers.test.ts). The modulation case's
  // cutoff of MIDI 82.55 leans on one of them (entry 42): measured 1.7e-7 at worst (frame 3253); 0 elsewhere.
  for (const [name, tolerance] of Object.entries(TOLERANCE))
    test(`${name}: matches Vital's output within ${tolerance}`, async () => {
      // At 1x, the recordings' rate; a case that moves the cutoff through the core build, which steps it as Vital's
      // oracle does, where the shipped module glides it (c/lib/vital_filter.h).
      const f = at1x(fixture('filters/ladder_filter', name));
      const module = glides(f) ? await testBuild.module() : await ladderFilter.load();
      await expectFixture(runCase(spec, module, f), f, tolerance);
    });

  test("with Vital's recorded coefficient table, every case equals Vital's output bit for bit", async () => {
    const table = fixture('lib/one_pole_filter_coefficient', 'grid').output[1]!;
    const module = await testBuild.module();
    for (const name of Object.keys(TOLERANCE)) {
      const f = at1x(fixture('filters/ladder_filter', name));
      await expectFixture(runCase(spec, module, f, table), f, 0);
    }
  });

  // At resonance 0.5: style 0 feeds back r = 0.001 + 4.099 * 0.5 with drive 1.5 and outputs stage 2 (12 dB); style 1
  // uses r = 0.001 + 4.099 sin(pi / 4), drive 1 + sin(0.5), and outputs stage 4 (24 dB). The output gain is 1 at 0 dB
  // drive. Above 2 kHz the 24 dB response falls below float32 resolution of the impulse response.
  test('12 and 24 dB lowpasses: the transfer function of the linearized ladder', async () => {
    const c = coefficient(500);
    const ir12 = await impulseResponse({ cutoff: 500, resonance: 0.5 });
    expect(worst(ir12, (hz) => ladder(c, 0.001 + 4.099 * 0.5, 1.5, 2, hz), [10, 50, 300, 500, 700, 2000, 8000])).toBeLessThan(1e-4);
    const ir24 = await impulseResponse({ cutoff: 500, resonance: 0.5, style: 1 });
    const r24 = 0.001 + 4.099 * Math.sin(Math.PI / 4), d24 = 1 + Math.sin(0.5);
    expect(worst(ir24, (hz) => ladder(c, r24, d24, 4, hz), [10, 50, 300, 500, 700, 2000])).toBeLessThan(1e-4);
  });
});

// tests/click.ts' jumpScores at 2x (the default), 1x and 4x. The cutoff glides as Vital's audio-rate SmoothValue; Vital
// glides resonance, drive and blend (and the svf's gain) linearly over each 64-sample call, and the port puts a
// two-stage glide in front of that (c/lib/vital_filter.h), at every factor over the same audio time. A turn of the
// cutoff across its range sweeps a resonance across the test tone, loud either way: for it the jump alone must stay
// below 3.
describe('ladder_filter: parameter jumps', () =>
  jumpTests(ladderFilter, ['resonance', 'drive', 'blend'], ['cutoff'], [{}, { oversampling: 0 }, { oversampling: 2 }]));
