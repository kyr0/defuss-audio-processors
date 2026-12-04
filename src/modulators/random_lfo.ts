// VERIFIED: tests/runtime.test.ts checks this spec's params, defaults, ranges and channels against the Wasm module.
import { defineProcessor } from '../processor.ts';
import { TEMPO_NOTES } from './tempo.ts';

/** Random LFO ported from Vital, a generator with two outputs (left, right) in [0, 1]: a new random value per cycle,
 * joined by `style`. The rate is `frequency` in Hz, a `tempo` note value at `bpm` (straight, dotted, triplet), or the
 * frequency of MIDI `note` (`sync`). `stereo` gives each channel its own values; `noteOn` events restart the cycle;
 * `clockSync` locks the cycle to the stream's sample clock instead. Changes apply every 64 samples. */
export const randomLfo = defineProcessor({
  name: 'random_lfo',
  wasm: new URL('../../wasm/modulators/random_lfo.wasm', import.meta.url),
  inputs: 0,
  outputs: 2,
  params: [
    { name: 'frequency', default: 2, min: 0, max: 1000, unit: 'Hz' },
    { name: 'sync', default: 1, min: 0, max: 4, values: ['time', 'tempo', 'dotted', 'triplet', 'keytrack'] },
    { name: 'tempo', default: 8, min: 0, max: 12, values: TEMPO_NOTES },
    { name: 'bpm', default: 120, min: 1, max: 999, unit: 'bpm' },
    { name: 'note', default: 60, min: 0, max: 127, unit: 'note' },
    { name: 'style', default: 0, min: 0, max: 3, values: ['perlin', 'sampleAndHold', 'sinInterpolate', 'lorenz'] },
    { name: 'stereo', default: 0, min: 0, max: 1, values: ['off', 'on'] },
    { name: 'clockSync', default: 0, min: 0, max: 1, values: ['off', 'on'] },
    { name: 'seed', default: 0, min: 0, max: 16777215 },
    { name: 'noteOn', default: 0, min: 0, max: 1 },
  ],
});
export const { spec, load, render, live } = randomLfo;
