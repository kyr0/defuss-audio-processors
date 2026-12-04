// VERIFIED: tests/runtime.test.ts checks this spec's params, defaults, ranges and channels against the Wasm module.
import { defineProcessor } from '../processor.ts';

/** Loudness match for honest A/B listening: inputs reference left, right and signal left, right; out the signal times
 * a gain that makes its K-weighted loudness (ITU-R BS.1770-4) over the last `window` seconds equal the reference's.
 * The gain stays within +-`maxGain` dB, follows its target with time constant `smoothing` (s), holds while `freeze`
 * is on, and holds whenever either input is at or below -70 LUFS, so silence never raises it. No latency. */
export const loudnessMatch = defineProcessor({
  name: 'loudness_match',
  wasm: new URL('../../wasm/utilities/loudness_match.wasm', import.meta.url),
  inputs: 4,
  outputs: 2,
  params: [
    { name: 'window', default: 3, min: 0.01, max: 30, unit: 's' },
    { name: 'maxGain', default: 24, min: 0, max: 60, unit: 'dB' },
    { name: 'smoothing', default: 0.5, min: 0, max: 10, unit: 's' },
    { name: 'freeze', default: 0, min: 0, max: 1, values: ['off', 'on'] },
  ],
});
export const { spec, load, render, live } = loudnessMatch;
