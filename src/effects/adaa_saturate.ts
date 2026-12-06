// VERIFIED: tests/runtime.test.ts checks this spec's params, defaults, ranges and channels against the Wasm module.
import { defineProcessor } from '../processor.ts';

/** Waveshaping saturation with first-order antiderivative antialiasing; adds half a sample of delay.
 * `output` trims the saturated signal (drive raises its level) and `mix` blends it with the input for parallel
 * saturation: out = mix * output * saturated + (1 - mix) * input; drive, output and mix glide over about 10 ms. At 1x
 * (default) the input path is not delayed: the half sample the curve adds lags 90 degrees at most, at Nyquist, so the
 * two never cancel (c/effects/adaa_saturate.h). `oversampling` 2x or 4x runs the curve between IIR halfbands, which
 * cuts a hot 5 kHz tone's aliasing by 29 to 61 dB and delays by 3.4 or 4.5 samples of phase; the input path then takes
 * the same filters. At mix 1 and output 0 dB the output is the curve's alone; mix 0 at 1x passes the input bit for
 * bit. */
export const adaaSaturate = defineProcessor({
  name: 'adaa_saturate',
  wasm: new URL('../../wasm/effects/adaa_saturate.wasm', import.meta.url),
  params: [
    { name: 'shape', default: 0, min: 0, max: 2, values: ['tanh', 'hard', 'cubic'] },
    { name: 'drive', default: 0, min: -24, max: 48, unit: 'dB' },
    { name: 'output', default: 0, min: -24, max: 24, unit: 'dB' },
    { name: 'mix', default: 1, min: 0, max: 1 },
    { name: 'oversampling', default: 0, min: 0, max: 2, values: ['1x', '2x', '4x'] },
  ],
});
export const { spec, load, render, live } = adaaSaturate;
