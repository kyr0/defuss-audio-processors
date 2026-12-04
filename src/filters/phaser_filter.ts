// VERIFIED: tests/runtime.test.ts checks this spec's params, defaults, ranges and channels against the Wasm module.
import { defineProcessor } from '../processor.ts';

/** Vital's phaser filter: 4, 8 or 12 first-order allpass stages at one cutoff mixed with the dry signal, giving one,
 * three or five peaks between notches (`blend` 0, 1, 2), with resonant feedback. `cutoff` is a MIDI note
 * (Hz = 8.1758 * 2^(note / 12)); `drive` is in dB. Changes apply every 64 samples and ramp in over 64 samples. */
export const phaserFilter = defineProcessor({
  name: 'phaser_filter',
  wasm: new URL('../../wasm/filters/phaser_filter.wasm', import.meta.url),
  params: [
    { name: 'cutoff', default: 60, min: 8, max: 136, unit: 'note' },
    { name: 'resonance', default: 0.5, min: 0, max: 1 },
    { name: 'drive', default: 0, min: 0, max: 36, unit: 'dB' },
    { name: 'blend', default: 0, min: 0, max: 2 },
    { name: 'style', default: 0, min: 0, max: 1, values: ['positive', 'negative'] },
    { name: 'clean', default: 0, min: 0, max: 1, values: ['off', 'on'] },
  ],
});
export const { spec, load, render, live } = phaserFilter;
