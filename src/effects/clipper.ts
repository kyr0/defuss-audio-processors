// VERIFIED: tests/runtime.test.ts checks this spec's params, defaults, ranges and channels against the Wasm module.
import { defineProcessor } from '../processor.ts';

/** Clipper, one output per input channel: the input times `drive` (dB) through a curve that is linear up to (1 - knee)
 * x ceiling and bends on a cubic to exactly `ceiling` (dBFS) with zero slope; knee 0 clips hard. At oversampling 2x,
 * 4x (default) or 8x, IIR halfbands and antiderivative antialiasing keep the clipping's harmonics from folding back;
 * 1x runs the plain curve and passes everything below the knee bit for bit. With `safety` off (default) the
 * oversampled output can overshoot the ceiling by the halfbands' ringing (measured up to +2.6 dB on a hot 5 kHz sine,
 * +0.07 dB at 110 Hz): follow it with the true-peak limiter (effects/limiter) where the ceiling must hold, or turn
 * `safety` on, which clamps every sample to the ceiling at the cost of part of the antialiasing. No integer latency:
 * the oversampled path delays by 3.4 to 4.9 samples of phase. */
export const clipper = defineProcessor({
  name: 'clipper',
  wasm: new URL('../../wasm/effects/clipper.wasm', import.meta.url),
  params: [
    { name: 'drive', default: 0, min: 0, max: 24, unit: 'dB' },
    { name: 'ceiling', default: 0, min: -24, max: 0, unit: 'dBFS' },
    { name: 'knee', default: 0, min: 0, max: 1 },
    { name: 'oversampling', default: 2, min: 0, max: 3, values: ['1x', '2x', '4x', '8x'] },
    { name: 'safety', default: 0, min: 0, max: 1, values: ['off', 'on'] },
  ],
});
export const { spec, load, render, live } = clipper;
