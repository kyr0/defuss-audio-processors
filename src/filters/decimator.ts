// VERIFIED: tests/runtime.test.ts checks this spec's params, defaults, ranges and channels against the Wasm module.
import { defineProcessor } from '../processor.ts';

/** Decimator ported from Vital: 2^oversampling to 1 through chained IIR half-band stages (the last one sharp). With
 * F = 2^oversampling, the m-th decimated sample is complete on frame F m + F - 1, and from there IIR half-band stages
 * interpolate it back to the input rate over F frames: the input with everything above the decimated band removed,
 * without the images a hold would leave. `oversampling` applies every 64 samples; 0 passes the input. */
export const decimator = defineProcessor({
  name: 'decimator',
  wasm: new URL('../../wasm/filters/decimator.wasm', import.meta.url),
  params: [{ name: 'oversampling', default: 1, min: 0, max: 3, values: ['1x', '2x', '4x', '8x'] }],
});
export const { spec, load, render, live } = decimator;
