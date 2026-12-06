import { describe, expect, test } from 'bun:test';
import { phaserFilter } from '../../src/filters/phaser_filter.ts';
import { db, impulse, response, SR } from '../dsp.ts';
import { expectFixture, fixture } from '../vital.ts';
import { defineProcessor } from '../../src/processor.ts';
import { pathToFileURL } from 'node:url';
import { jumpTests } from './clicks.ts';
import { at1x, coreBuild, glides } from './vital_filter.ts';

/** The module stepping its cutoff as Vital's oracle does (tests/filters/vital_filter.ts). */
const testBuild = coreBuild('phaser_filter');
const stepped = defineProcessor({ ...phaserFilter.spec, wasm: pathToFileURL(testBuild.wasm) });

/** g of the bilinear one-pole behind Vital's coefficient c = tan(w / (w + 1)), w = pi f / rate: its trapezoidal step
 * delta = c (x - s) is the TPT form with c = g / (1 + g). Vital's coefficient table spaces its points 1 / 2047 apart
 * but reads it at 2048 points per unit ratio (c/lib/lookup_table.h), so a lookup returns c at 2048 / 2047 times
 * the ratio: every notch sits 0.85 cents above the requested cutoff's. */
function stageG(note: number, sampleRate = SR): number {
  const ratio = (Math.min((440 * 2 ** ((note - 69) / 12)) / sampleRate, 1) * 2048) / 2047;
  const w = Math.PI * ratio;
  const c = Math.tan(Math.min(0.499 * Math.PI, w / (w + 1)));
  return c / (1 - c);
}

/** Each stage x - 2 lp(x) is the allpass (a - z^-1) / (1 - a z^-1), a = (1 - g) / (1 + g), whose phase is
 * pi - 2 atan(tan(w / 2) / g). The dry + allpass sum of n stages cancels where n times that is an odd multiple of pi
 * (notches) and doubles where it is an even one (peaks). */
function crossings(n: number, g: number, odd: boolean, sampleRate = SR): number[] {
  const hz: number[] = [];
  for (let k = odd ? 1 : 2; k < n; k += 2) hz.push((sampleRate / Math.PI) * Math.atan(g / Math.tan((k * Math.PI) / (2 * n))));
  return hz.sort((a, b) => a - b);
}

describe('phaser_filter (Vital port)', () => {
  test('the test build compiles', () => expect(testBuild.stderr).toBe(''));

  // Vital's arithmetic in Vital's order, at 1x, the recordings' rate; the coefficient table (musl tanf here, Apple's in
  // the oracle) and powf agree on these cutoffs, so the outputs are equal bit for bit. The shipped module glides a
  // cutoff change (c/lib/vital_filter.h), so a case that moves the cutoff runs through the test build, which steps it.
  for (const name of ['noise', 'sweep'])
    test(`${name}: equals Vital's output`, async () => {
      const f = at1x(fixture('filters/phaser_filter', name));
      const p = glides(f) ? stepped : phaserFilter;
      await expectFixture(await p.render({ sampleRate: SR, input: f.input!, params: f.json.params, events: f.json.events }), f, 0);
    });

  test("impulse: equals Vital's output down to the flushed tail", async () => {
    // The port zeroes recursive state below 1e-20 at each block's end (Wasm has no flush-to-zero mode); Vital keeps
    // it. Measured: the outputs agree exactly up to frame 1222, then differ by at most 1.1e-19.
    const f = at1x(fixture('filters/phaser_filter', 'impulse'));
    await expectFixture(await phaserFilter.render({ sampleRate: SR, input: f.input!, params: f.json.params, events: f.json.events }), f, 1e-18);
  });

  // Linear settings (clean on, no resonance, no drive), an impulse after the first block's ramp, the core at 1x.
  const ir = async (params: Record<string, number>) => {
    const [y] = await phaserFilter.render({ sampleRate: SR, input: [impulse(16384, 256)], params: { clean: 1, resonance: 0, oversampling: 0, ...params } });
    return y!.subarray(256);
  };
  const level = (h: Float32Array, hz: number) => db(...response(h, hz));

  for (const [blend, stages] of [[0, 4], [1, 8], [2, 12]] as const)
    for (const note of [69, 100])
      test(`blend ${blend} (${stages} stages) at note ${note}: ${stages / 2} notches and ${stages / 2 - 1} peaks where the phase predicts`, async () => {
        const g = stageG(note);
        const h = await ir({ cutoff: note, blend });
        const notches = crossings(stages, g, true);
        const peaks = crossings(stages, g, false);
        expect(notches.length).toBe(stages / 2);
        // Measured: the minima lie within 2.3e-7 of the predicted frequencies and are 120 to 137 dB deep there.
        for (const hz of notches) {
          expect(level(h, hz)).toBeLessThan(-100);
          expect(level(h, hz * 1.02)).toBeGreaterThan(-40); // a notch, not a stopband
        }
        for (const hz of peaks) expect(Math.abs(level(h, hz))).toBeLessThan(0.01);
      });

  test('negative style swaps notches and peaks', async () => {
    const g = stageG(69);
    const h = await ir({ cutoff: 69, blend: 1, style: 1 });
    for (const hz of crossings(8, g, false)) expect(level(h, hz)).toBeLessThan(-100);
    for (const hz of crossings(8, g, true)) expect(Math.abs(level(h, hz))).toBeLessThan(0.01);
  });
});

// tests/click.ts' jumpScores at 2x (the default), 1x and 4x. The cutoff glides as Vital's audio-rate SmoothValue; Vital
// glides resonance, drive and blend (and the svf's gain) linearly over each 64-sample call, and the port puts a
// two-stage glide in front of that (c/lib/vital_filter.h), at every factor over the same audio time. A turn of the
// cutoff across its range sweeps a resonance across the test tone, loud either way: for it the jump alone must stay
// below 3.
describe('phaser_filter: parameter jumps', () =>
  jumpTests(phaserFilter, ['resonance', 'drive', 'blend'], ['cutoff'], [{}, { oversampling: 0 }, { oversampling: 2 }]));
