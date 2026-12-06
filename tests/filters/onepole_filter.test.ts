import { describe, expect, test } from 'bun:test';
import { pathToFileURL } from 'node:url';
import { onepoleFilter } from '../../src/filters/onepole_filter.ts';
import { defineProcessor } from '../../src/processor.ts';
import { compileWasm } from '../cc.ts';
import { impulse, noise, SR } from '../dsp.ts';
import { expectFixture, fixture } from '../vital.ts';
import { clickTests } from './clicks.ts';
import { glide } from './glide.ts';

/** A test build whose cutoff steps on every change (DAP_TEST_UNSMOOTHED_CUTOFF), as the recording of a modulated cutoff
 * feeds Vital's stage; the shipped module glides it over 10 ms (c/filters/onepole_filter.h). */
const testBuild = compileWasm('wasm/filters/onepole_filter.c', ['-msimd128', '-fno-slp-vectorize', '-DNDEBUG', '-DDAP_TEST_UNSMOOTHED_CUTOFF']);
const stepped = defineProcessor({ ...onepoleFilter.spec, wasm: pathToFileURL(testBuild.wasm) });

/** The cutoff in cents relative to `hz` that a one-pole lowpass with integrator gain G has: the -3 dB point of the
 * bilinear transform, tan(pi fc / fs) = G / (1 - G). */
const centsOff = (G: number, hz: number, sampleRate: number) =>
  1200 * Math.log2((Math.atan(G / (1 - G)) * sampleRate) / Math.PI / hz);

describe('onepole_filter: Vital one-pole stage with the exact coefficient', () => {
  // Vital's tickBasic and this module run the same float operations; the oracle computes the coefficient with the
  // module's formula in Apple's tanf, which agrees with musl's tanf at these cutoffs: equal bit for bit.
  for (const name of ['lowpass', 'highpass'])
    test(`${name}: equals Vital's tickBasic driven with the module's coefficient`, async () => {
      const f = fixture('filters/onepole_filter', name);
      await expectFixture(await onepoleFilter.render({ sampleRate: SR, input: f.input!, params: f.json.params }), f, 0);
    });

  // The oracle's tanf (Apple) and the module's (musl) round some of these 4,096 coefficients 1 ULP apart (the shared
  // helper tests bound that at 1 ULP); measured: 716 of 4,096 samples differ, by at most 7.5e-8, and the difference
  // does not grow, because the one-pole forgets it.
  test('the test build compiles', () => expect(testBuild.stderr).toBe(''));

  test("the cutoff changed on every sample: equals Vital's tickBasic with the same coefficients within 1e-7", async () => {
    const f = fixture('filters/onepole_filter', 'modulated');
    const events = Array.from({ length: f.output[0]!.length }, (_, n) => ({
      frame: n, param: 'cutoff', value: Math.fround(100 + 2.4 * n),
    }));
    await expectFixture(await stepped.render({ sampleRate: SR, input: f.input!, params: f.json.params, events }), f, 1e-7);
  });

  test('the -3 dB point lies within 0.001 cents of the cutoff from 1 Hz to 20 kHz at 44.1 to 192 kHz', async () => {
    // The first output sample of the lowpass impulse response is G itself.
    for (const sampleRate of [44100, 48000, 96000, 192000])
      for (let hz = 1; hz <= 20000; hz *= 1.07) {
        const [ir] = await onepoleFilter.render({ sampleRate, input: [impulse(1)], params: { cutoff: hz } });
        const cutoff = Math.min(Math.fround(hz), Math.fround(0.49 * sampleRate));
        expect({ sampleRate, hz, cents: Math.abs(centsOff(ir![0]!, cutoff, sampleRate)) < 1e-3 }).toMatchObject({ cents: true });
      }
  });

  test("Vital's own coefficient, tan(w / (w + 1)), detunes the cutoff: 1, 15, 88 and 378 cents low near 2, 5, 10 and 20 kHz", () => {
    // Vital's computeCoefficient recorded on a grid of cutoffs at 48 kHz (tests/fixtures/lib/one_pole_coefficient).
    const [hz, coefficient] = fixture('lib/one_pole_coefficient', 'grid').output;
    const at = (target: number) => {
      let best = 0;
      for (let i = 0; i < hz!.length; i++) if (Math.abs(hz![i]! - target) < Math.abs(hz![best]! - target)) best = i;
      return centsOff(coefficient![best]!, hz![best]!, SR);
    };
    expect([at(2000), at(5000), at(10000), at(20000)].map(Math.round)).toEqual([-1, -15, -88, -378]);
  });

  // The module's own glide (c/filters/onepole_filter.h): log2 of the cutoff, a one-pole of 10 ms, the coefficient
  // G = t / (1 + t), t = tan(pi f / fs), per sample. The lowpass in double precision with the notes of c/lib/smooth.h's
  // float glide follows the module within 1e-4 of its peak (measured 2.5e-7).
  test('a cutoff jump glides in octaves with a 10 ms time constant, the coefficient per sample', async () => {
    const x = noise(8192, 4, 0.5), at = 1000, from = 1000, to = 15000;
    const [y] = await onepoleFilter.render({ sampleRate: SR, input: [x], params: { cutoff: from }, events: [{ frame: at, param: 'cutoff', value: to }] });
    const octaves = glide(Math.log2(from), Math.log2(to), 0.01, 1e-4, x.length - at);
    let s = 0, worst = 0, peak = 0;
    for (let i = 0; i < x.length; i++) {
      const t = Math.tan((Math.PI * (i < at ? from : 2 ** octaves[i - at]!)) / SR), g = t / (1 + t);
      const delta = g * (x[i]! - s), lp = s + delta;
      s += 2 * delta;
      worst = Math.max(worst, Math.abs(y![i]! - lp));
      peak = Math.max(peak, Math.abs(lp));
    }
    expect(worst / peak).toBeLessThan(1e-4);
  });
});

describe('onepole_filter: parameter jumps', () => clickTests(onepoleFilter, ['cutoff']));
