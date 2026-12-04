// VERIFIED: tests/runtime.test.ts checks this spec's params, defaults, ranges and channels against the Wasm module.
import { defineProcessor } from '../processor.ts';

/** True-peak lookahead limiter: stereo, one gain for both channels, detection on the true peak (ITU-R BS.1770-4
 * Annex 2). The output is the input delayed by the lookahead, times a gain that keeps its true peak at or below
 * `ceiling` (dBTP); the gain ramps down over the lookahead and returns toward 1 with time constant `release` (s).
 * Below the ceiling the output is the delayed input, bit for bit. The lookahead (s) is the instance's capacity and its
 * latency: round(lookahead x sample rate) samples, at least 11. */
export const limiter = defineProcessor({
  name: 'limiter',
  wasm: new URL('../../wasm/effects/limiter.wasm', import.meta.url),
  inputs: 2,
  outputs: 2,
  params: [
    { name: 'ceiling', default: -1, min: -60, max: 0, unit: 'dBTP' },
    { name: 'release', default: 0.1, min: 0.001, max: 10, unit: 's' },
  ],
  capacity: { name: 'lookahead', default: 0.005, max: 0.5 },
});
export const { spec, load, render, live } = limiter;
