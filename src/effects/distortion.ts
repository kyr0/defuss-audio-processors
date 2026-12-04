// VERIFIED: tests/runtime.test.ts checks this spec's params, defaults, ranges and channels against the Wasm module.
import { defineProcessor } from '../processor.ts';

/** Distortion ported from Vital, per channel: soft clip tanh(g x), hard clip, linear (triangle) fold, sine fold
 * sin(pi g x / 2), bit crush and down sample, with g = 2^(drive / 6.0206), Vital's fast dbToMagnitude (an exp2
 * polynomial; measured 2026-12-04 within a relative 6.5e-6 of 10^(drive / 20) over -30 to 30 dB). For bit crush
 * `drive` sets the step ((drive + 30) / 60)^2, for down sample the hold period. `type` and `drive` apply every 64
 * samples. No filter and no dry/wet mix: those belong to Vital's distortion module, not to this processor. */
export const distortion = defineProcessor({
  name: 'distortion',
  wasm: new URL('../../wasm/effects/distortion.wasm', import.meta.url),
  params: [
    {
      name: 'type', default: 0, min: 0, max: 5,
      values: ['softClip', 'hardClip', 'linearFold', 'sinFold', 'bitCrush', 'downSample'],
    },
    { name: 'drive', default: 0, min: -30, max: 30, unit: 'dB' },
  ],
});
export const { spec, load, render, live } = distortion;
