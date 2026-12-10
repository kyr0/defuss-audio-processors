// VERIFIED: tests/runtime.test.ts checks this spec's params, defaults, ranges and channels against the Wasm module.
import { defineProcessor } from '../processor.ts';

/** Sidechain EQ: the dynamic EQ with a key input. Inputs audio left, right and key left, right; out the audio, whose
 * band (a bell, low shelf or high shelf at `frequency` with `q`, static `gain` in dB) moves by up to `range` dB while
 * a bandpass detector at `detectorFrequency` (0: the band's frequency) with `detectorQ` hears the key above
 * `threshold` (dB), by the gain reduction a compressor with `ratio` would apply, with the time constants `attack` and
 * `release` (s). `source` picks what the detector hears: the key (external) or the audio itself (internal, which is
 * the dynamic EQ). Carving a bass's low band only while the kick plays: a bell at the bass's fundamentals with a
 * negative range and the kick on the key. `listen` outputs the detector band. No latency. `mode` split (0, the default) moves the band; wideband (1) keeps the band at its static gain and multiplies the whole
 * program by the dynamic gain instead (plans/01-existing-processors-20261210-bfd26955.md A5: wideband de-essing, which
 * turns the whole voice down during an "s" rather than only its top). A mode change applies from the next sample
 * and clicks while a cut is held, as a type change does. */
export const sidechainEq = defineProcessor({
  name: 'sidechain_eq',
  wasm: new URL('../../wasm/effects/sidechain_eq.wasm', import.meta.url),
  inputs: 4,
  outputs: 2,
  params: [
    { name: 'type', default: 0, min: 0, max: 2, values: ['bell', 'lowShelf', 'highShelf'] },
    { name: 'frequency', default: 100, min: 20, max: 20000, unit: 'Hz' },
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
    { name: 'source', default: 0, min: 0, max: 1, values: ['external', 'internal'] },
    { name: 'mode', default: 0, min: 0, max: 1, values: ['split', 'wideband'] },
  ],
});
export const { spec, load, render, live } = sidechainEq;
