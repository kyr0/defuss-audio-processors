// VERIFIED: tests/runtime.test.ts checks this spec's params, defaults, ranges and channels against the Wasm module.
import { defineProcessor } from '../processor.ts';

/** True-peak lookahead limiter: stereo, one gain for both channels, detection on the true peak (ITU-R BS.1770-4
 * Annex 2). `gain` (dB, -12 to +24) scales the input before detection and limiting, so raising it pushes the signal
 * into the ceiling: louder, with the peaks held. The output is that input delayed by the lookahead, times a gain that
 * keeps its true peak at or below `ceiling` (dBTP); the gain ramps down over the lookahead and returns toward 1 with
 * time constant `release` (s). Below the ceiling the output is the delayed input times `gain`, bit for bit the input
 * at 0 dB. The lookahead (s) is the instance's capacity and its latency: round(lookahead x sample rate) samples, at
 * least 11. */
export const limiter = defineProcessor({
  name: 'limiter',
  wasm: new URL('../../wasm/effects/limiter.wasm', import.meta.url),
  inputs: 2,
  outputs: 2,
  params: [
    { name: 'ceiling', default: -1, min: -60, max: 0, unit: 'dBTP' },
    { name: 'release', default: 0.1, min: 0.001, max: 10, unit: 's' },
    { name: 'gain', default: 0, min: -12, max: 24, unit: 'dB' },
  ],
  capacity: { name: 'lookahead', default: 0.005, max: 0.5 },
  latency: (sampleRate, _params, lookahead) => limiterLatency(sampleRate, lookahead),
  /** gainReduction: the largest reduction of the gain it applied to the output since the last read (dB, positive = attenuation). */
  telemetry: [{ name: 'gainReduction', unit: 'dB' }],
});
export const { spec, load, render, live } = limiter;

/** The limiter's latency in samples for `lookahead` seconds (its capacity, clamped to [0, 0.5]): round(lookahead x
 * sampleRate) in float as dap_limiter_latency (c/effects/limiter.h) computes it, at least the true-peak detector's span
 * less one, 11 below 176.4 kHz. */
export function limiterLatency(sampleRate: number, lookahead: number): number {
  const f = Math.fround, frames = Math.floor(f(f(Math.min(0.5, Math.max(0, f(lookahead))) * f(sampleRate)) + 0.5));
  return Math.max(frames, f(sampleRate) >= 176400 ? 0 : 11);
}
