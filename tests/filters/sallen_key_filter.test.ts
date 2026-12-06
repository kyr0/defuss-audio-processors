import { describe, expect, test } from 'bun:test';
import { sallenKeyFilter } from '../../src/filters/sallen_key_filter.ts';
import { impulse, response, SR } from '../dsp.ts';
import { expectFixture, fixture, runCase } from '../vital.ts';
import { jumpTests } from './clicks.ts';
import { at1x, coreBuild, glides } from './vital_filter.ts';

const { spec } = sallenKeyFilter;
/** Absolute tolerance per recorded case, against the shipped module (see the comment at the tests). */
const TOLERANCE: Record<string, number> = { styles: 0, resonance: 0, modulation: 4e-7 };

/** A test build of the module that exports its coefficient table and steps its cutoff as Vital's oracle does
 * (tests/filters/vital_filter.ts). */
const testBuild = coreBuild('sallen_key_filter');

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

/** Transfer function of one linearized Sallen-Key pair, from its difference equations: each one-pole stage
 * (delta = c (x - s), y = s + delta, s += 2 delta) has state S = 2c / (z - 1 + 2c) u and output
 * H1 = c (1 + z^-1) / (1 - (1 - 2c) z^-1); the input is u = t n (x - k fb) with fb = -(1 - c)^2 S1 + (1 - c) S2 and
 * n = 1 / (k (c^2 - c) + 1). So y2 / x = t n H1^2 / (1 + t n k P (-(1 - c)^2 + (1 - c) H1)), P = 2c / (z - 1 + 2c).
 * t is the slope of the input tanh (1 where there is none). With t = 1 this is the bilinear transform of
 * 1 / (s^2 + (2 - k) s + 1); the tanh's slope inside the loop moves the resonance slightly off that. */
function pair(c: number, k: number, t: number, hz: number): Complex {
  const w = (2 * Math.PI * hz) / SR, z: Complex = [Math.cos(w), Math.sin(w)], zi: Complex = [Math.cos(w), -Math.sin(w)];
  const p = div([2 * c, 0], lin(z, 1, [-1 + 2 * c, 0]));
  const h1 = div(lin(zi, c, [c, 0]), lin(zi, -(1 - 2 * c), [1, 0]));
  const n = 1 / (k * (c * c - c) + 1);
  const loop = lin(mul(p, lin(h1, 1 - c, [-((1 - c) ** 2), 0])), t * n * k, [1, 0]);
  return div(lin(mul(h1, h1), t * n), loop);
}

/** Small-signal slope of Vital's rational tanh at 0 (futils::tanh): 2.45550750702956 / 2.44506634652299. */
const TANH_SLOPE = 2.45550750702956 / 2.44506634652299;

/** The response to a 1e-3 impulse at frame 128 (two control blocks in), scaled to a unit impulse; at 1x, the core
 * alone. */
async function impulseResponse(params: Record<string, number>): Promise<Float32Array> {
  const input = [impulse(16384, 128).map((v) => v * 1e-3)];
  const [y] = await sallenKeyFilter.render({ sampleRate: SR, input, params: { ...params, oversampling: 0 } });
  return y!.subarray(128).map((v) => v * 1e3);
}

/** Largest relative error of `ir`'s response against `expected` at `frequencies`. */
function worst(ir: Float32Array, expected: (hz: number) => Complex, frequencies: number[]): number {
  return Math.max(...frequencies.map((hz) => {
    const [re, im] = response(ir, hz), [er, ei] = expected(hz);
    return Math.hypot(re - er, im - ei) / Math.hypot(er, ei);
  }));
}

describe('sallen_key_filter (Vital port)', () => {
  test('the test build compiles', () => expect(testBuild.stderr).toBe(''));

  // Vital's arithmetic in Vital's order. Its coefficient table is filled with tanf, musl's here and Apple's in the
  // recording; they differ by 1 ULP on 258 of its 2,052 entries (tests/lib/helpers.test.ts). The modulation case's
  // cutoff of MIDI 82.55 leans on one of them (entry 42): measured 2.7e-7 at worst (frame 3101); 0 elsewhere.
  for (const [name, tolerance] of Object.entries(TOLERANCE))
    test(`${name}: matches Vital's output within ${tolerance}`, async () => {
      // At 1x, the recordings' rate; a case that moves the cutoff through the core build, which steps it as Vital's
      // oracle does, where the shipped module glides it (c/lib/vital_filter.h).
      const f = at1x(fixture('filters/sallen_key_filter', name));
      const module = glides(f) ? await testBuild.module() : await sallenKeyFilter.load();
      await expectFixture(runCase(spec, module, f), f, tolerance);
    });

  test("with Vital's recorded coefficient table, every case equals Vital's output bit for bit", async () => {
    const table = fixture('lib/one_pole_filter_coefficient', 'grid').output[1]!;
    const module = await testBuild.module();
    for (const name of Object.keys(TOLERANCE)) {
      const f = at1x(fixture('filters/sallen_key_filter', name));
      await expectFixture(runCase(spec, module, f, table), f, 0);
    }
  });

  // At a 1e-3 impulse the input tanh is linear (slope 1.0043). The 12 dB lowpass is one pair with feedback
  // k = 2.15 sqrt(resonance) (no Nyquist tuning at this cutoff) and input drive 1 / (1 + 2 resonance); the output gain
  // 1 / sqrt((1 + 2 resonance) drive) is 1. Measured: 3.1e-6 at worst. (Above 2 kHz the 24 dB response falls below
  // float32 resolution of the impulse response, so the checks stop there.)
  test('12 dB lowpass: the transfer function of the linearized resonant pair', async () => {
    const resonance = 0.5, k = 2.15 * Math.sqrt(resonance), drive = 1 / (1 + 2 * resonance);
    const ir = await impulseResponse({ cutoff: 500, resonance });
    const expected = (hz: number) => lin(pair(coefficient(500), k, TANH_SLOPE, hz), drive);
    expect(worst(ir, expected, [10, 50, 300, 500, 700, 2000, 8000])).toBeLessThan(1e-5);
  });

  // 24 dB: an unresonant pair (k = 1, Q 1, no tanh) in front of the resonant one. Measured: 1.6e-5 at worst.
  test('24 dB lowpass: the k = 1 pair, then the resonant pair', async () => {
    const resonance = 0.5, k = 2.15 * Math.sqrt(resonance), drive = 1 / (1 + 2 * resonance);
    const ir = await impulseResponse({ cutoff: 500, resonance, style: 1 });
    const c = coefficient(500);
    const expected = (hz: number) => lin(mul(pair(c, 1, 1, hz), pair(c, k, TANH_SLOPE, hz)), drive);
    expect(worst(ir, expected, [10, 50, 300, 500, 700, 2000])).toBeLessThan(1e-4);
  });
});

// tests/click.ts' jumpScores at 2x (the default), 1x and 4x. The cutoff glides as Vital's audio-rate SmoothValue; Vital
// glides resonance, drive and blend (and the svf's gain) linearly over each 64-sample call, and the port puts a
// two-stage glide in front of that (c/lib/vital_filter.h), at every factor over the same audio time. A turn of the
// cutoff across its range sweeps a resonance across the test tone, loud either way: for it the jump alone must stay
// below 3.
describe('sallen_key_filter: parameter jumps', () =>
  jumpTests(sallenKeyFilter, ['resonance', 'drive', 'blend'], ['cutoff'], [{}, { oversampling: 0 }, { oversampling: 2 }]));
