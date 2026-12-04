// VERIFIED: tests/runtime.test.ts checks this spec's params, defaults, ranges and channels against the Wasm module.
import { defineProcessor } from './processor.ts';

/** Waveshaping saturation with first-order antiderivative antialiasing; adds half a sample of delay. */
export const saturate = defineProcessor({
  name: 'saturate',
  wasm: new URL('../wasm/saturate.wasm', import.meta.url),
  params: [
    { name: 'shape', default: 0, min: 0, max: 2, values: ['tanh', 'hard', 'cubic'] },
    { name: 'drive', default: 0, min: -24, max: 48, unit: 'dB' },
  ],
});
export const { spec, load, render, live } = saturate;
