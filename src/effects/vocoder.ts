// VERIFIED: tests/runtime.test.ts checks this spec's params, defaults, ranges and channels against the Wasm module.
import { defineProcessor } from '../processor.ts';

/** Channel vocoder: inputs carrier left, right and modulator left, right (the modulator summed to mono); out the
 * carrier through `bands` log-spaced fourth-order bandpasses from `lowFrequency` to `highFrequency`, each weighted by
 * the envelope (`attack`, `release`) of the modulator's same band, shifted by `formantShift` semitones, plus the
 * modulator's highpassed sibilance (`unvoiced`). `flatten` 1 divides each carrier band by the largest envelope of it and
 * its two neighbours, raising a band by 30 dB at most, so the output level follows the modulator for any carrier; 0
 * multiplies plainly. `q` 1 makes adjacent bands cross at
 * -3 dB. `lowFrequency`, `highFrequency` and `q` glide to a new value over about 10 ms in octaves, `formantShift` in
 * semitones, `gain` in dB, `flatten`, `unvoiced` and `mix` linearly. No latency. */
export const vocoder = defineProcessor({
  name: 'vocoder',
  wasm: new URL('../../wasm/effects/vocoder.wasm', import.meta.url),
  inputs: 4,
  outputs: 2,
  params: [
    { name: 'bands', default: 16, min: 8, max: 32 },
    { name: 'lowFrequency', default: 100, min: 50, max: 1000, unit: 'Hz' },
    { name: 'highFrequency', default: 8000, min: 1000, max: 16000, unit: 'Hz' },
    { name: 'q', default: 1, min: 0.25, max: 4 },
    { name: 'attack', default: 0.005, min: 0.0005, max: 0.1, unit: 's' },
    { name: 'release', default: 0.05, min: 0.005, max: 0.5, unit: 's' },
    { name: 'formantShift', default: 0, min: -12, max: 12, unit: 'semitones' },
    { name: 'flatten', default: 1, min: 0, max: 1 },
    { name: 'unvoiced', default: 0.2, min: 0, max: 1 },
    { name: 'mix', default: 1, min: 0, max: 1 },
    { name: 'gain', default: 0, min: -24, max: 24, unit: 'dB' },
  ],
});
export const { spec, load, render, live } = vocoder;
