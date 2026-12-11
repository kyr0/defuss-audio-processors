// VERIFIED: tests/runtime.test.ts checks this spec's params, defaults, ranges and channels against the Wasm module.
import { defineProcessor } from '../processor.ts';

/** Sidechain compressor for ducking: inputs audio left, right and key left, right; out the audio, compressed by a
 * gain that the key's level drives (`source` external), or the audio's own (`source` internal). The key passes a
 * highpass at `keyHighpass` (Hz) on the detector path only; its peak, linked over both channels, goes through a
 * soft-knee gain computer (`threshold` dB, `ratio`, `knee` dB) whose gain reduction follows the key with the time
 * constants `attack` and `release` (s). `makeup` (dB) lifts the compressed part, `mix` blends it with the dry audio.
 * `lookahead` (s, 0 to 0.01) delays the audio but not the detector, so the duck is in place before a kick's first
 * cycle: it is the latency, round(lookahead x sample rate) samples, which a render needs as its `tail`; a change
 * crossfades over 10 ms. `detector` rms reads the root of each channel's 10 ms mean square instead of its peak (a
 * steady sine 3.01 dB under its peak); `listen` on puts the detector's highpassed signal on the outputs, to set
 * keyHighpass by ear. */
export const sidechainCompressor = defineProcessor({
  name: 'sidechain_compressor',
  latency: (sampleRate, params) => sidechainLatency(sampleRate, params.lookahead ?? 0),
  wasm: new URL('../../wasm/effects/sidechain_compressor.wasm', import.meta.url),
  inputs: 4,
  outputs: 2,
  params: [
    { name: 'threshold', default: -24, min: -60, max: 0, unit: 'dB' },
    { name: 'ratio', default: 4, min: 1, max: 100 },
    { name: 'knee', default: 6, min: 0, max: 24, unit: 'dB' },
    { name: 'attack', default: 0.002, min: 0, max: 0.5, unit: 's' },
    { name: 'release', default: 0.15, min: 0, max: 2, unit: 's' },
    { name: 'keyHighpass', default: 20, min: 20, max: 2000, unit: 'Hz' },
    { name: 'source', default: 0, min: 0, max: 1, values: ['external', 'internal'] },
    { name: 'makeup', default: 0, min: 0, max: 24, unit: 'dB' },
    { name: 'mix', default: 1, min: 0, max: 1 },
    { name: 'lookahead', default: 0, min: 0, max: 0.01, unit: 's' },
    { name: 'detector', default: 0, min: 0, max: 1, values: ['peak', 'rms'] },
    { name: 'listen', default: 0, min: 0, max: 1, values: ['off', 'on'] },
  ],
  /** gainReduction: the largest reduction the detector asked for since the last read (dB, positive = attenuation), before
   * makeup and mix, after attack and release. */
  telemetry: [{ name: 'gainReduction', unit: 'dB' }],
});
export const { spec, load, render, live } = sidechainCompressor;

/** The compressor's latency in samples for `lookahead` seconds: round(lookahead x sampleRate) in float, the lookahead
 * clamped to [0, 0.01], as c/effects/sidechain_compressor.h computes its delay. */
export function sidechainLatency(sampleRate: number, lookahead: number): number {
  const f = Math.fround;
  return Math.floor(f(f(Math.min(0.01, Math.max(0, f(lookahead))) * f(sampleRate)) + 0.5));
}
