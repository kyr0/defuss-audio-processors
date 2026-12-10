// VERIFIED: tests/runtime.test.ts checks this spec's params, defaults, ranges and channels against the Wasm module.
import { defineProcessor } from '../processor.ts';

/** Dynamic EQ with one band, and the library's de-esser: a bell, low shelf or high shelf at `frequency` with `q`
 * whose gain is the static `gain` (dB) plus a dynamic gain. A bandpass detector at `detectorFrequency` (0: the band's
 * frequency) with `detectorQ`, linked over all channels, drives it: above `threshold` (dB) the band moves by the gain
 * reduction a compressor with `ratio` would apply, at most `range` dB (negative cuts, positive boosts), with the time
 * constants `attack` and `release` (s). `listen` outputs the detector band. One output per input channel, no latency.
 * De-essing: a bell or high shelf at 6 to 8 kHz with a negative range. `mode` split (0) moves the band; wideband (1) keeps the band at its static gain and multiplies the whole
 * program by the dynamic gain instead (plans/01-existing-processors-20261210-bfd26955.md A5: wideband de-essing, which
 * turns the whole voice down during an "s" rather than only its top). A mode change applies from the next sample
 * and clicks while a cut is held, as a type change does. */
export const dynamicEq = defineProcessor({
  name: 'dynamic_eq',
  wasm: new URL('../../wasm/effects/dynamic_eq.wasm', import.meta.url),
  params: [
    { name: 'type', default: 0, min: 0, max: 2, values: ['bell', 'lowShelf', 'highShelf'] },
    { name: 'frequency', default: 7000, min: 20, max: 20000, unit: 'Hz' },
    { name: 'q', default: 1, min: 0.1, max: 10 },
    { name: 'gain', default: 0, min: -24, max: 24, unit: 'dB' },
    { name: 'threshold', default: -30, min: -60, max: 0, unit: 'dB' },
    { name: 'ratio', default: 4, min: 1, max: 20 },
    { name: 'range', default: -12, min: -24, max: 24, unit: 'dB' },
    { name: 'attack', default: 0.002, min: 0, max: 0.5, unit: 's' },
    { name: 'release', default: 0.08, min: 0, max: 2, unit: 's' },
    { name: 'detectorFrequency', default: 0, min: 0, max: 20000, unit: 'Hz' },
    { name: 'detectorQ', default: 2, min: 0.1, max: 10 },
    { name: 'listen', default: 0, min: 0, max: 1, values: ['off', 'on'] },
    { name: 'mode', default: 0, min: 0, max: 1, values: ['split', 'wideband'] },
  ],
});
export const { spec, load, render, live } = dynamicEq;
