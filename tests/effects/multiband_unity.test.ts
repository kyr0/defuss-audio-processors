/** The multiband compressor's unity preset, effective crossovers and times (plans/01-existing-processors-20261210-
 * bfd26955.md A5: "unity preset nulls against the matching crossover reference", "explicit effective crossover",
 * "time in ms alongside original dimensionless controls"). */
import { describe, expect, test } from 'bun:test';
import { linkwitzRileyFilter } from '../../src/filters/linkwitz_riley_filter.ts';
import { MULTIBAND_UNITY, multibandCompressor, multibandCrossovers, multibandTimes } from '../../src/effects/multiband_compressor.ts';
import { renderRack, type RackDoc } from '../../src/rack.ts';
import { noise, SR } from '../dsp.ts';

/** The module's split recombined (c/effects/compressor.h: the low band also passes a crossover at the upper
 * frequency): the two crossovers' allpasses in cascade, each crossover's two outputs summed. */
const reference: RackDoc = {
  nodes: [{ id: 'low', kind: 'processor', processor: 'filters/linkwitz_riley_filter', params: { cutoff: 120 } }, { id: 'high', kind: 'processor', processor: 'filters/linkwitz_riley_filter', params: { cutoff: 2500 } }],
  audio: [{ from: 'input', to: 'low' }, { from: 'low', to: 'high' }, { from: 'low', channel: 2, to: 'high' }, { from: 'high', to: 'output' }, { from: 'high', channel: 2, to: 'output' }],
};

describe('multiband_compressor unity', () => {
  test('the unity preset leaves noise as the crossovers recombine it: within 2e-6 of the two allpasses in cascade, after the 64 samples Vital\'s port fades in over', async () => {
    const x = [noise(24000, 4, 0.5), noise(24000, 5, 0.5)];
    const [l, r] = await multibandCompressor.render({ sampleRate: SR, input: x, params: MULTIBAND_UNITY });
    const [a, b] = await renderRack(reference, { sampleRate: SR, processors: { 'filters/linkwitz_riley_filter': linkwitzRileyFilter }, input: x });
    const worst = Math.max(...[[l!, a!], [r!, b!]].map(([y, z]) => y!.reduce((m, v, i) => (i < 64 ? m : Math.max(m, Math.abs(v - z![i]!))), 0)));
    expect(worst).toBeLessThan(2e-6);
  });
  test('the crossovers it applies: the high one at least an octave above the low one, and only where the layout splits', () => {
    expect(multibandCrossovers({ lowCrossover: 800, highCrossover: 1200 })).toEqual({ low: 800, high: 1600 });
    expect(multibandCrossovers({ enabledBands: 1 })).toEqual({ low: 120, high: null });
    expect(multibandCrossovers({ enabledBands: 2 })).toEqual({ low: null, high: 2500 });
    expect(multibandCrossovers({ enabledBands: 3 })).toEqual({ low: null, high: null });
  });
  test('times in ms: the base times at 0.5, e^4 times them at 1, five samples at least', () => {
    expect(multibandTimes({})).toEqual({ attackMs: [2.8, 1.4, 0.7], releaseMs: [40, 28, 15] });
    expect(multibandTimes({ release: 1 }).releaseMs[0]).toBeCloseTo(40 * Math.exp(4), 6);
    expect(multibandTimes({ attack: 0 }, 48000).attackMs[2]).toBeCloseTo(5000 / 48000, 9);
  });
});
