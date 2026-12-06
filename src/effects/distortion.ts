// VERIFIED: tests/runtime.test.ts checks this spec's params, defaults, ranges and channels against the Wasm module.
import { defineProcessor } from '../processor.ts';

/** Distortion ported from Vital, per channel: soft clip tanh(g x), hard clip, linear (triangle) fold, sine fold
 * sin(pi g x / 2), bit crush and down sample, with g = 2^(drive / 6.0206), Vital's fast dbToMagnitude (an exp2
 * polynomial; measured 2026-12-04 within a relative 6.5e-6 of 10^(drive / 20)). For bit crush `drive` sets the step
 * ((drive + 30) / 60)^2, for down sample the hold period. `drive` glides to a new value as Vital smooths it (a 5 Hz
 * one-pole in dB); `type` applies every 64 samples of the shapers' rate. `oversampling` runs the shapers at 2x (the
 * default, as Vital's engine) or 4x through IIR halfbands, which cuts their aliasing (soft clip at +18 dB on a 5 kHz
 * sine: -17.9 dB at 1x, -51.9 at 2x, -81.9 at 4x) and adds no latency in whole samples (3.1 or 4.4 samples of phase
 * delay at DC); 1x is Vital's processor as recorded. No filter and no dry/wet mix: those belong to Vital's distortion
 * module, not to this processor. */
export const distortion = defineProcessor({
  name: 'distortion',
  wasm: new URL('../../wasm/effects/distortion.wasm', import.meta.url),
  params: [
    {
      name: 'type', default: 0, min: 0, max: 5,
      values: ['softClip', 'hardClip', 'linearFold', 'sinFold', 'bitCrush', 'downSample'],
    },
    { name: 'drive', default: 0, min: -30, max: 30, unit: 'dB' },
    { name: 'oversampling', default: 1, min: 0, max: 2, values: ['1x', '2x', '4x'] },
  ],
});
export const { spec, load, render, live } = distortion;
