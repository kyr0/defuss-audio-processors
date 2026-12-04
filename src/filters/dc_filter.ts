// VERIFIED: tests/runtime.test.ts checks this spec's params, defaults, ranges and channels against the Wasm module.
import { defineProcessor } from '../processor.ts';

/** DC blocker ported from Vital: a fixed first-order highpass with a one-second time constant (about 0.16 Hz). */
export const dcFilter = defineProcessor({
  name: 'dc_filter',
  wasm: new URL('../../wasm/filters/dc_filter.wasm', import.meta.url),
  params: [],
});
export const { spec, load, render, live } = dcFilter;
