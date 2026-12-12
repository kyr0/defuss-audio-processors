// VERIFIED: tests/runtime.test.ts checks this spec's params, defaults, ranges and channels against the Wasm module.
import { defineProcessor } from '../processor.ts';

/** Noise generator with a stereo output whose channels are independent: white (PCG32), pink (Paul Kellet's refined
 * filter, -3.01 dB/octave), brown (leaky integrator, -6.02 dB/octave above about 20 Hz), blue (+3.01 dB/octave) and
 * violet (+6.02 dB/octave) through a differentiator, or velvet (one +-1 impulse at a random spot per period, `density`
 * impulses per second, a flat spectrum). `level` is the RMS of each channel in dBFS. `seed` picks the sequence: the
 * same seed renders the same samples, and a change restarts the sequence on its sample. `correlation` (-1 to 1) sets
 * the correlation of the two channels at the same level: the right channel becomes correlation x left + sqrt(1 -
 * correlation^2) x its own stream, so 0 keeps them independent (and the samples as before), 1 plays the left channel on
 * both and -1 its inverse. */
export const noise = defineProcessor({
  name: 'noise',
  wasm: new URL('../../wasm/producers/noise.wasm', import.meta.url),
  inputs: 0,
  outputs: 2,
  params: [
    { name: 'color', default: 0, min: 0, max: 5, values: ['white', 'pink', 'brown', 'blue', 'violet', 'velvet'] },
    { name: 'level', default: -20, min: -120, max: 0, unit: 'dB' },
    { name: 'seed', default: 0, min: 0, max: 16777215 },
    { name: 'density', default: 2000, min: 1, max: 96000, unit: 'Hz' },
    { name: 'correlation', default: 0, min: -1, max: 1 },
  ],
});
export const { spec, load, render, live } = noise;

/** Audition presets (plans/01 A7): a quiet pink bed, a brown rumble, blue air, a mono white wash (correlation 1) and
 * sparse velvet crackle, each `level` the RMS of each channel in dBFS. */
export const NOISE_PRESETS: Readonly<Record<string, Readonly<Record<string, number>>>> = {
  'pink bed': { color: 1, level: -40, correlation: 0 },
  rumble: { color: 2, level: -30, correlation: 0.5 },
  air: { color: 3, level: -48, correlation: 0 },
  'mono wash': { color: 0, level: -30, correlation: 1 },
  crackle: { color: 5, level: -36, density: 300, correlation: 0 },
};
