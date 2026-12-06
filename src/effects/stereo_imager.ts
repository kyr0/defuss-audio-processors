// VERIFIED: tests/runtime.test.ts checks this spec's params, defaults, ranges and channels against the Wasm module.
import { defineProcessor } from '../processor.ts';

/** Stereo imager: inputs left and right; out the mid M = (L + R) / 2 plus and minus `width` times the side
 * S = (L - R) / 2, so width 0 is mono, 1 the input and 2 doubles the side, while the mono sum stays as it was. With
 * `monoBelow` at 20 Hz or more, the side passes a Linkwitz-Riley 24 dB/octave highpass at that frequency and the mid
 * the matching allpass, which makes the low end mono without smearing the image above it. `lowWidth` and `highWidth`
 * multiply the width of the side below `lowCrossover` and above `highCrossover` (Linkwitz-Riley bands, the mid through
 * the matching allpasses), for a narrow low-mid under wide highs; at 1 they change nothing. `output` mid or side puts
 * that signal on both channels. Every continuous parameter glides over about 10 ms. Width 1 with monoBelow 0 passes
 * the input bit for bit. No latency. */
export const stereoImager = defineProcessor({
  name: 'stereo_imager',
  wasm: new URL('../../wasm/effects/stereo_imager.wasm', import.meta.url),
  inputs: 2,
  outputs: 2,
  params: [
    { name: 'width', default: 1, min: 0, max: 2 },
    { name: 'monoBelow', default: 0, min: 0, max: 500, unit: 'Hz' },
    { name: 'output', default: 0, min: 0, max: 2, values: ['stereo', 'mid', 'side'] },
    { name: 'lowWidth', default: 1, min: 0, max: 2 },
    { name: 'highWidth', default: 1, min: 0, max: 2 },
    { name: 'lowCrossover', default: 200, min: 20, max: 1000, unit: 'Hz' },
    { name: 'highCrossover', default: 4000, min: 1000, max: 20000, unit: 'Hz' },
  ],
});
export const { spec, load, render, live } = stereoImager;
