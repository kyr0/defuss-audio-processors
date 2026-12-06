// VERIFIED: tests/runtime.test.ts checks this spec's params, defaults, ranges and channels against the Wasm module.
import { defineProcessor } from '../processor.ts';

/** Vital's digital state-variable filter: a trapezoidal SVF with Vital's pass blend (`blend` 0 low, 1 band, 2 high),
 * six styles, input drive and a hard-tanh output stage. `cutoff` is in Hz (Vital takes the MIDI note of the same
 * frequency, 8.1757989156 * 2^(note / 12) Hz), `resonance` 0 to 1 maps to Q 0.5 to 16. Parameter changes apply at the
 * next 64-sample boundary: the cutoff glides from there as Vital's FilterModule smooths it (a 5 Hz one-pole in MIDI
 * notes); resonance, drive, blend and gain glide across each block as in Vital, behind a 10 ms two-stage glide (20 ms
 * for blend) that keeps a jump from clicking. `oversampling` (1x, 2x default, 4x, as Vital's
 * engine) runs the filter at 2 or 4 times the rate between IIR halfbands, so a hard drive folds less back: no integer
 * latency, the oversampled path delays by 3.1 (2x) or 4.4 (4x) samples of phase; 1x is the filter alone, as in Vital's
 * recordings, at 0.3 to 0.5 times the cost of 2x. */
export const svfFilter = defineProcessor({
  name: 'svf_filter',
  wasm: new URL('../../wasm/filters/svf_filter.wasm', import.meta.url),
  params: [
    // Vital's filter cutoff: MIDI notes 8 to 136, default 60, in Hz as utils::midiNoteToFrequency computes them.
    { name: 'cutoff', default: 261.62557983398438, min: 12.978272438049316, max: 21096.16015625, unit: 'Hz' },
    { name: 'resonance', default: 0.5, min: 0, max: 1 },
    { name: 'drive', default: 0, min: 0, max: 36, unit: 'dB' },
    { name: 'blend', default: 0, min: 0, max: 2 },
    {
      name: 'style', default: 0, min: 0, max: 5,
      values: ['12db', '24db', 'notch swap', 'dual notch band', 'band peak notch', 'shelving'],
    },
    { name: 'gain', default: 0, min: -15, max: 15, unit: 'dB' },
    { name: 'oversampling', default: 1, min: 0, max: 2, values: ['1x', '2x', '4x'] },
  ],
});
export const { spec, load, render, live } = svfFilter;
