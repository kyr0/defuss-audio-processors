// VERIFIED: tests/runtime.test.ts checks this spec's params, defaults, ranges and channels against the Wasm module.
import { defineProcessor } from '../processor.ts';

/** Envelope follower: the level of a stereo input as a control signal in [0, 1]. The louder channel's peak, or its
 * mean square for `detector` rms, is followed with the time constants `attack` and `release` (s), and its level is
 * mapped linearly in dB from `low` (0) to `high` (1); `invert` gives 1 minus that, a control that falls when the
 * input gets loud (ducking). Inputs left and right, one output. No latency. */
export const envelopeFollower = defineProcessor({
  name: 'envelope_follower',
  wasm: new URL('../../wasm/modulators/envelope_follower.wasm', import.meta.url),
  inputs: 2,
  outputs: 1,
  params: [
    { name: 'attack', default: 0.005, min: 0, max: 1, unit: 's' },
    { name: 'release', default: 0.1, min: 0, max: 5, unit: 's' },
    { name: 'detector', default: 0, min: 0, max: 1, values: ['peak', 'rms'] },
    { name: 'low', default: -60, min: -100, max: 0, unit: 'dB' },
    { name: 'high', default: 0, min: -60, max: 12, unit: 'dB' },
    { name: 'invert', default: 0, min: 0, max: 1, values: ['off', 'on'] },
  ],
});
export const { spec, load, render, live } = envelopeFollower;
