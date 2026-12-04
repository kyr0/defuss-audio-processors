// VERIFIED: tests/runtime.test.ts checks this spec's params, defaults, ranges and channels against the Wasm module.
import { defineProcessor } from '../processor.ts';

/** Comb and flanger filter ported from Vital: a delay of one period of `cutoff` (Hz) fed back through a lowpass/highpass
 * blend or a band around the cutoff. `style` picks feedback (comb, positive or negative flange) and filter shape;
 * `resonance` sets the feedback (for the comb styles 0.5 is none), `blend` (0 to 2) the filter mix or band width and
 * `transpose` (semitones) shifts the filters against the cutoff. Changes apply every 64 samples. */
export const combFilter = defineProcessor({
  name: 'comb_filter',
  wasm: new URL('../../wasm/filters/comb_filter.wasm', import.meta.url),
  params: [
    {
      name: 'style', default: 0, min: 0, max: 5,
      values: ['lowHighComb', 'lowHighPositiveFlange', 'lowHighNegativeFlange', 'bandSpreadComb', 'bandSpreadPositiveFlange', 'bandSpreadNegativeFlange'],
    },
    { name: 'cutoff', default: 440, min: 10, max: 20000, unit: 'Hz' },
    { name: 'resonance', default: 0.75, min: 0, max: 1 },
    { name: 'blend', default: 1, min: 0, max: 2 },
    { name: 'transpose', default: 0, min: -48, max: 48, unit: 'st' },
  ],
});
export const { spec, load, render, live } = combFilter;
