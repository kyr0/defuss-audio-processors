// VERIFIED: tests/runtime.test.ts checks this spec's params, defaults, ranges and channels against the Wasm module.
import { defineProcessor } from '../processor.ts';

/** Decimator ported from Vital: 2^oversampling to 1 through chained IIR half-band stages (the last one sharp). With
 * F = 2^oversampling, each output sample is held for F frames from the frame that completes its group of F inputs, so
 * frame F m + F - 1 carries the m-th decimated sample. `oversampling` applies every 64 samples; 0 passes the input. */
export const decimator = defineProcessor({
  name: 'decimator',
  wasm: new URL('../../wasm/filters/decimator.wasm', import.meta.url),
  params: [{ name: 'oversampling', default: 1, min: 0, max: 3, values: ['1x', '2x', '4x', '8x'] }],
});
export const { spec, load, render, live } = decimator;
