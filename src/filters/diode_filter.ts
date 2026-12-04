// VERIFIED: tests/runtime.test.ts checks this spec's params, defaults, ranges and channels against the Wasm module.
import { defineProcessor } from '../processor.ts';

/** Vital's diode ladder: a 24 dB lowpass of four coupled one-pole stages with tanh feedback and a highpass in front.
 * Style 0 fades a highpass at half the cutoff in by `blend`; style 1 keeps it on and moves its cutoff from 1/512 to 1/2
 * of the filter's as `blend` goes from 0 to 2. `cutoff` is in Hz (Vital takes the MIDI note of the same frequency,
 * 8.1757989156 * 2^(note / 12) Hz), `drive` in dB. Parameter changes apply at the next 64-sample boundary and glide
 * across that block, as in Vital. */
export const diodeFilter = defineProcessor({
  name: 'diode_filter',
  wasm: new URL('../../wasm/filters/diode_filter.wasm', import.meta.url),
  params: [
    // Vital's filter cutoff: MIDI notes 8 to 136, default 60, in Hz as utils::midiNoteToFrequency computes them.
    { name: 'cutoff', default: 261.62557983398438, min: 12.978272438049316, max: 21096.16015625, unit: 'Hz' },
    { name: 'resonance', default: 0.5, min: 0, max: 1 },
    { name: 'drive', default: 0, min: 0, max: 36, unit: 'dB' },
    { name: 'blend', default: 0, min: 0, max: 2 },
    { name: 'style', default: 0, min: 0, max: 1, values: ['highpass fade', 'highpass sweep'] },
  ],
});
export const { spec, load, render, live } = diodeFilter;
