// VERIFIED: tests/runtime.test.ts checks this spec's params, defaults, ranges and channels against the Wasm module.
import { defineProcessor } from '../processor.ts';

const band = (name: string, modes: [string, string], cutoff: number, resonance: number) => [
  { name: `${name}Mode`, default: 0, min: 0, max: 1, values: modes },
  { name: `${name}Cutoff`, default: cutoff, min: 8, max: 136, unit: 'note' },
  { name: `${name}Gain`, default: 0, min: -15, max: 15, unit: 'dB' },
  { name: `${name}Resonance`, default: resonance, min: 0, max: 1 },
];

/** Vital's three-band equalizer, one per channel: a low shelf or 12 dB high pass, a peak or notch, and a high shelf
 * or 12 dB low pass, Vital's digital SVFs in series. Cutoffs are MIDI notes (Hz = 8.1758 * 2^(note / 12)) that glide
 * to a new value with a 5 Hz one-pole; gains in dB apply to the shelves and the peak and glide with a 10 ms one-pole;
 * resonance sets the slope and width (Q = 0.5 + 15.5 resonance^3). Changes apply every 64 samples. */
export const equalizer = defineProcessor({
  name: 'equalizer',
  wasm: new URL('../../wasm/effects/equalizer.wasm', import.meta.url),
  params: [
    ...band('low', ['shelf', 'highPass'], 40, 0.1),
    ...band('band', ['peak', 'notch'], 80, 0.2),
    ...band('high', ['shelf', 'lowPass'], 100, 0.1),
  ],
});
export const { spec, load, render, live } = equalizer;
