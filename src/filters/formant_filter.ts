// VERIFIED: tests/runtime.test.ts checks this spec's params, defaults, ranges and channels against the Wasm module.
import { defineProcessor } from '../processor.ts';

/** Vital's formant filter: four resonant bandpasses tuned to vowel formants. `x` and `y` move between four vowels
 * (style 0: A, I at x 0, 1 for y 0, U, O for y 1; style 1: A, O, then I, E), `transpose` shifts the formants in
 * semitones, `spread` pulls them toward 831 Hz (MIDI note 80), or below 0 away from it, `resonance` scales their Q.
 * Parameter changes apply at the next 64-sample boundary and glide across that block, as in Vital. */
export const formantFilter = defineProcessor({
  name: 'formant_filter',
  wasm: new URL('../../wasm/filters/formant_filter.wasm', import.meta.url),
  params: [
    { name: 'x', default: 0.5, min: 0, max: 1 },
    { name: 'y', default: 0.5, min: 0, max: 1 },
    { name: 'transpose', default: 0, min: -12, max: 12, unit: 'semitones' },
    { name: 'resonance', default: 0.85, min: 0, max: 1 },
    { name: 'spread', default: 0, min: -1, max: 1 },
    { name: 'style', default: 0, min: 0, max: 1, values: ['aiuo', 'aoie'] },
  ],
});
export const { spec, load, render, live } = formantFilter;
