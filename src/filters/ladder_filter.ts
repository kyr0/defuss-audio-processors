// VERIFIED: tests/runtime.test.ts checks this spec's params, defaults, ranges and channels against the Wasm module.
import { defineProcessor } from '../processor.ts';

/** Vital's ladder filter: four saturating one-pole stages with tanh feedback, whose input and stage outputs are mixed
 * per style and pass blend (`blend` 0 low, 1 band, 2 high) into 12 and 24 dB passes and notches. `cutoff` is in Hz
 * (Vital takes the MIDI note of the same frequency, 8.1757989156 * 2^(note / 12) Hz), `drive` in dB. Parameter changes
 * apply at the next 64-sample boundary and glide across that block, as in Vital. */
export const ladderFilter = defineProcessor({
  name: 'ladder_filter',
  wasm: new URL('../../wasm/filters/ladder_filter.wasm', import.meta.url),
  params: [
    // Vital's filter cutoff: MIDI notes 8 to 136, default 60, in Hz as utils::midiNoteToFrequency computes them.
    { name: 'cutoff', default: 261.62557983398438, min: 12.978272438049316, max: 21096.16015625, unit: 'Hz' },
    { name: 'resonance', default: 0.5, min: 0, max: 1 },
    { name: 'drive', default: 0, min: 0, max: 36, unit: 'dB' },
    { name: 'blend', default: 0, min: 0, max: 2 },
    { name: 'style', default: 0, min: 0, max: 4, values: ['12db', '24db', 'notch swap', 'dual notch band', 'band peak notch'] },
  ],
});
export const { spec, load, render, live } = ladderFilter;
