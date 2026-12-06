// VERIFIED: tests/runtime.test.ts checks this spec's params, defaults, ranges and channels against the Wasm module.
import { defineProcessor } from '../processor.ts';

/** First-order lowpass or highpass (6 dB/octave), exact bilinear response up to Nyquist. A highpass at 5 to 20 Hz is a
 * DC blocker. A `cutoff` change glides in octaves (10 ms one-pole), the coefficient per sample. */
export const onepoleFilter = defineProcessor({
  name: 'onepole_filter',
  wasm: new URL('../../wasm/filters/onepole_filter.wasm', import.meta.url),
  params: [
    { name: 'mode', default: 0, min: 0, max: 1, values: ['lowpass', 'highpass'] },
    { name: 'cutoff', default: 1000, min: 1, max: 20000, unit: 'Hz' },
  ],
});
export const { spec, load, render, live } = onepoleFilter;
