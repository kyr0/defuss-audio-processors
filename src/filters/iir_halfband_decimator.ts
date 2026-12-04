// VERIFIED: tests/runtime.test.ts checks this spec's params, defaults, ranges and channels against the Wasm module.
import { defineProcessor } from '../processor.ts';

/** Half-band decimator by 2 ported from Vital: two chains of allpasses (order 9, or 25 with `sharp`). Each output
 * sample is held for two frames from the frame that completes its input pair, so frame 2m + 1 carries the m-th
 * decimated sample. `sharp` applies every 64 samples. */
export const iirHalfbandDecimator = defineProcessor({
  name: 'iir_halfband_decimator',
  wasm: new URL('../../wasm/filters/iir_halfband_decimator.wasm', import.meta.url),
  params: [{ name: 'sharp', default: 0, min: 0, max: 1, values: ['off', 'on'] }],
});
export const { spec, load, render, live } = iirHalfbandDecimator;
