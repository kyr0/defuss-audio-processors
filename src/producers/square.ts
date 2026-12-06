// VERIFIED: tests/runtime.test.ts checks this spec's params, defaults, ranges and channels against the Wasm module.
import { defineProcessor } from '../processor.ts';
import { OSCILLATOR_PARAMS } from './oscillator.ts';

/** Square and pulse oscillator, band-limited by a 96-tap windowed-sinc correction of each jump, so its aliases stay
 * more than 100 dB below the fundamental; `width` is the fraction of the cycle at +level (0.5 a square). One voice,
 * mono, at a MIDI `note` (-48 to 135) plus `cents` (440 Hz at note 69), from 0.5 Hz to 20 kHz, for test signals and
 * as a carrier or modulation source; `level` is the peak in dBFS, `phase` the offset in cycles where the wave starts,
 * `polarity` bipolar or unipolar (0 to level). Every change, and a reset (hard sync: the phase restarts at the
 * offset), takes effect 48 samples after its frame, band-limited like the wave; a `level` or `phase` change glides
 * there over 10 ms (two stages, 99% in 33 ms; the phase the shorter way round), so it does not click; `antialias` off
 * outputs the exact wave at its phase instead (c/producers/oscillator.h). */
export const square = defineProcessor({
  name: 'square',
  wasm: new URL('../../wasm/producers/square.wasm', import.meta.url),
  inputs: 0,
  outputs: 1,
  params: [...OSCILLATOR_PARAMS, { name: 'width', default: 0.5, min: 0.01, max: 0.99 }],
});
export const { spec, load, render, live } = square;
