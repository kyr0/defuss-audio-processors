// VERIFIED: tests/runtime.test.ts checks this spec's params, defaults, ranges and channels against the Wasm module.
import { defineProcessor } from '../processor.ts';

/** Stereo imager: inputs left and right; out the mid M = (L + R) / 2 plus and minus `width` times the side
 * S = (L - R) / 2, so width 0 is mono, 1 the input and 2 doubles the side, while the mono sum stays as it was. With
 * `monoBelow` at 20 Hz or more, the side passes a Linkwitz-Riley 24 dB/octave highpass at that frequency and the mid
 * the matching allpass, which makes the low end mono without smearing the image above it. `output` mid or side puts
 * that signal on both channels. Width 1 with monoBelow 0 passes the input bit for bit. No latency. */
export const stereoImager = defineProcessor({
  name: 'stereo_imager',
  wasm: new URL('../../wasm/effects/stereo_imager.wasm', import.meta.url),
  inputs: 2,
  outputs: 2,
  params: [
    { name: 'width', default: 1, min: 0, max: 2 },
    { name: 'monoBelow', default: 0, min: 0, max: 500, unit: 'Hz' },
    { name: 'output', default: 0, min: 0, max: 2, values: ['stereo', 'mid', 'side'] },
  ],
});
export const { spec, load, render, live } = stereoImager;
