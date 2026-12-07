// VERIFIED: tests/runtime.test.ts checks this spec's params, defaults, ranges and channels against the Wasm module.
import { defineProcessor } from '../processor.ts';

/** Upsampler ported from Vital, with its sample repetition (a zero-order hold) replaced by interpolation: reads every
 * 2^oversampling-th input sample as the low-rate signal and interpolates 2^oversampling samples from each through IIR
 * half-band stages, without images. `oversampling` applies every 64 samples; 0 passes the input. */
export const upsampler = defineProcessor({
  name: 'upsampler',
  wasm: new URL('../../wasm/filters/upsampler.wasm', import.meta.url),
  params: [{ name: 'oversampling', default: 1, min: 0, max: 3, values: ['1x', '2x', '4x', '8x'] }],
});
export const { spec, load, render, live } = upsampler;
