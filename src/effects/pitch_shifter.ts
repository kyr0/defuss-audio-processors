// VERIFIED: tests/runtime.test.ts checks this spec's params, defaults, ranges and channels against the Wasm module.
import { defineProcessor } from '../processor.ts';

/** Pitch shifter, one output per input channel: a phase vocoder that moves every spectral peak, with the bins around
 * it, to its frequency times 2^((semitones + cents / 100) / 12), keeping their phase relations (Laroche and Dolson,
 * 1999). Phases restart at onsets; `formant` on keeps the spectral envelope in place, and `formantShift` moves it by
 * that many semitones from there (formant off: from where the pitch carries it). `mix` blends the delayed input (0)
 * with the shifted signal (1) and glides to a new value over about 10 ms. Latency: one FFT frame minus a sample,
 * 2,047 samples at 44.1 and 48 kHz (`pitchShifterLatency`). */
export const pitchShifter = defineProcessor({
  name: 'pitch_shifter',
  latency: (sampleRate) => pitchShifterLatency(sampleRate),
  wasm: new URL('../../wasm/effects/pitch_shifter.wasm', import.meta.url),
  params: [
    { name: 'semitones', default: 0, min: -24, max: 24, unit: 'st' },
    { name: 'cents', default: 0, min: -100, max: 100, unit: 'cents' },
    { name: 'formant', default: 0, min: 0, max: 1, values: ['off', 'on'] },
    { name: 'mix', default: 1, min: 0, max: 1 },
    { name: 'formantShift', default: 0, min: -12, max: 12, unit: 'st' },
  ],
});
export const { spec, load, render, live } = pitchShifter;

/** The shifter's latency in samples at `sampleRate`: its FFT size minus one, the FFT size being the power of two
 * nearest in octaves to 2048 x sampleRate / 48000 (at least 32). As in c/effects/pitch_shifter.h. */
export function pitchShifterLatency(sampleRate: number): number {
  const target = Math.fround(sampleRate) * (2048 / 48000);
  let n = 32;
  while (n * Math.SQRT2 < target) n *= 2;
  return n - 1;
}
