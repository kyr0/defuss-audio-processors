// VERIFIED: tests/runtime.test.ts checks this spec's params, defaults, ranges and channels against the Wasm module.
import { defineProcessor } from '../processor.ts';

/** Second-order state-variable filter with the eight RBJ cookbook responses; stable under per-sample modulation.
 * `cutoff` and `q` glide in octaves, `gain` in dB (10 ms one-poles), the coefficients per sample. */
export const trapezoidalSvf = defineProcessor({
  name: 'trapezoidal_svf',
  wasm: new URL('../../wasm/filters/trapezoidal_svf.wasm', import.meta.url),
  params: [
    {
      name: 'mode', default: 0, min: 0, max: 7,
      values: ['lowpass', 'highpass', 'bandpass', 'notch', 'allpass', 'bell', 'lowshelf', 'highshelf'],
    },
    { name: 'cutoff', default: 1000, min: 1, max: 20000, unit: 'Hz' },
    { name: 'q', default: Math.SQRT1_2, min: 0.025, max: 40 },
    { name: 'gain', default: 0, min: -48, max: 48, unit: 'dB' },
  ],
});
export const { spec, load, render, live } = trapezoidalSvf;
