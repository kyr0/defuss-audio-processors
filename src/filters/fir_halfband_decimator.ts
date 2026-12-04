// VERIFIED: tests/runtime.test.ts checks this spec's params, defaults, ranges and channels against the Wasm module.
import { defineProcessor } from '../processor.ts';

/** Decimator by 2 ported from Vital with a 32-tap linear-phase FIR. Each output sample is held for two frames from the
 * frame that completes its input pair, so frame 2m + 1 carries the m-th decimated sample. */
export const firHalfbandDecimator = defineProcessor({
  name: 'fir_halfband_decimator',
  wasm: new URL('../../wasm/filters/fir_halfband_decimator.wasm', import.meta.url),
  params: [],
});
export const { spec, load, render, live } = firHalfbandDecimator;
