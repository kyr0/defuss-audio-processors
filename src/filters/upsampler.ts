// VERIFIED: tests/runtime.test.ts checks this spec's params, defaults, ranges and channels against the Wasm module.
import { defineProcessor } from '../processor.ts';

/** Upsampler ported from Vital: repeats every 2^oversampling-th input sample 2^oversampling times (a zero-order hold,
 * which at one sample rate is sample and hold). `oversampling` applies every 64 samples; 0 passes the input. */
export const upsampler = defineProcessor({
  name: 'upsampler',
  wasm: new URL('../../wasm/filters/upsampler.wasm', import.meta.url),
  params: [{ name: 'oversampling', default: 1, min: 0, max: 3, values: ['1x', '2x', '4x', '8x'] }],
});
export const { spec, load, render, live } = upsampler;
