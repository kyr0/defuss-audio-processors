// VERIFIED: tests/runtime.test.ts checks this spec's params, defaults, ranges and channels against the Wasm module.
import { defineProcessor } from '../processor.ts';

/** Clipper, one output per input channel: the input times `drive` (dB) through a curve that is linear up to (1 - knee)
 * x ceiling and bends on a cubic to exactly `ceiling` (dBFS) with zero slope; knee 0 clips hard. At oversampling 2x,
 * 4x (default) or 8x, IIR halfbands and antiderivative antialiasing keep the clipping's harmonics from folding back;
 * 1x runs the plain curve and passes everything below the knee bit for bit. `mix` blends the clipped signal with the
 * driven input taken through the same filters (parallel clipping), `delta` on outputs what the clipping removes (the
 * driven input minus the mixed signal), and `output` (dB) scales the result. `safety` on (default) holds every output
 * sample at or below the ceiling: at 2x and above with a smooth lookahead gain that keeps the antialiasing and adds 1 ms
 * of latency (`clipperLatency`, 48 samples at 48 kHz), at 1x with a clamp. With `safety` off the oversampled output can
 * overshoot the ceiling by the halfbands' ringing (measured up to +2.6 dB on a hot 5 kHz sine, +0.07 dB at 110 Hz) and
 * has no integer latency: the oversampled path delays by 3.4 to 4.9 samples of phase. `drive`, `ceiling`, `knee`,
 * `output` and `mix` glide over about 10 ms, `delta` and `safety` crossfade. */
export const clipper = defineProcessor({
  name: 'clipper',
  latency: (sampleRate, params) => clipperLatency(sampleRate, params),
  // wasm/effects/clipper.c: input samples whose driven value leaves the curve's line, and the sample and true peaks
  telemetry: [{ name: 'clippedSamples', unit: 'samples', fold: 'sum' }, { name: 'inputPeak', unit: 'FS' }, { name: 'outputPeak', unit: 'FS' }, { name: 'outputTruePeak', unit: 'FS' }],
  wasm: new URL('../../wasm/effects/clipper.wasm', import.meta.url),
  params: [
    { name: 'drive', default: 0, min: 0, max: 24, unit: 'dB' },
    { name: 'ceiling', default: 0, min: -24, max: 0, unit: 'dBFS' },
    { name: 'knee', default: 0, min: 0, max: 1 },
    { name: 'oversampling', default: 2, min: 0, max: 3, values: ['1x', '2x', '4x', '8x'] },
    { name: 'safety', default: 1, min: 0, max: 1, values: ['off', 'on'] },
    { name: 'output', default: 0, min: -24, max: 24, unit: 'dB' },
    { name: 'mix', default: 1, min: 0, max: 1 },
    { name: 'delta', default: 0, min: 0, max: 1, values: ['off', 'on'] },
  ],
});
export const { spec, load, render, live } = clipper;

/** The clipper's latency in samples at `sampleRate` for the given parameters (the spec's defaults where left out, so
 * the defaults, safety on at 4x, have it): the safety stage's lookahead, round(0.001 x sampleRate) and at least 1, with
 * `safety` on at 2x and above; 0 otherwise. As in c/effects/clipper.h. A render needs a `tail` of at least this many
 * frames, or the end stays inside it. */
export function clipperLatency(sampleRate: number, params: { safety?: number; oversampling?: number } = {}): number {
  const safety = (params.safety ?? 1) >= 0.5, stages = Math.min(3, Math.max(0, Math.floor((params.oversampling ?? 2) + 0.5)));
  return safety && stages > 0 ? Math.max(1, Math.floor(Math.fround(sampleRate) * 0.001 + 0.5)) : 0;
}
