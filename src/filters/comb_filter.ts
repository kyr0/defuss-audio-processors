// VERIFIED: tests/runtime.test.ts checks this spec's params, defaults, ranges and channels against the Wasm module.
import { defineProcessor } from '../processor.ts';

/** Comb and flanger filter ported from Vital: a delay of one period of `cutoff` (Hz) fed back through a lowpass/highpass
 * blend or a band around the cutoff. `style` picks feedback (comb, positive or negative flange) and filter shape;
 * `resonance` sets the feedback (for the comb styles 0.5 is none), `blend` (0 to 2) the filter mix or band width and
 * `transpose` (semitones) shifts the filters against the cutoff. Changes start every 64 samples and glide: `cutoff`
 * over 31.8 ms, as Vital smooths a filter cutoff, `resonance`, `blend` and `transpose` over 10 ms. */
export const combFilter = defineProcessor({
  name: 'comb_filter',
  wasm: new URL('../../wasm/filters/comb_filter.wasm', import.meta.url),
  params: [
    {
      name: 'style', default: 0, min: 0, max: 5,
      values: ['lowHighComb', 'lowHighPositiveFlange', 'lowHighNegativeFlange', 'bandSpreadComb', 'bandSpreadPositiveFlange', 'bandSpreadNegativeFlange'],
    },
    // Vital's filter cutoff: MIDI notes 8 to 136, default 60, in Hz as utils::midiNoteToFrequency computes them.
    { name: 'cutoff', default: 261.62557983398438, min: 12.978272438049316, max: 21096.16015625, unit: 'Hz' },
    { name: 'resonance', default: 0.5, min: 0, max: 1 },
    { name: 'blend', default: 0, min: 0, max: 2 },
    // Vital's comb blend offset (0 to 84, default 42); -48 to 0 kept from this port, see c/filters/comb_filter.h.
    { name: 'transpose', default: 42, min: -48, max: 84, unit: 'st' },
  ],
});
export const { spec, load, render, live } = combFilter;
