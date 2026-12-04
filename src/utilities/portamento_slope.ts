// VERIFIED: tests/runtime.test.ts checks this spec's params, defaults, ranges and channels against the Wasm module.
import { defineProcessor } from '../processor.ts';

/** Portamento ported from Vital, a generator: outputs a pitch in MIDI notes that glides from `source` to `target` in
 * `time` seconds after each `noteOn` event (value 1). `slope` bends the curve, `scale` makes `time` per octave, and
 * without `force` a note-on with one key held (`notesHeld` 1) jumps. Changes apply every 64 samples. */
export const portamentoSlope = defineProcessor({
  name: 'portamento_slope',
  wasm: new URL('../../wasm/utilities/portamento_slope.wasm', import.meta.url),
  inputs: 0,
  outputs: 1,
  params: [
    { name: 'target', default: 60, min: 0, max: 127, unit: 'note' },
    { name: 'source', default: 60, min: 0, max: 127, unit: 'note' },
    { name: 'time', default: 0.0009765625, min: 0, max: 16, unit: 's' }, // Vital's 2^-10 s: no glide below 1 ms
    { name: 'slope', default: 0, min: -8, max: 8 },
    { name: 'scale', default: 0, min: 0, max: 1, values: ['off', 'on'] },
    { name: 'force', default: 0, min: 0, max: 1, values: ['off', 'on'] },
    { name: 'notesHeld', default: 1, min: 0, max: 128 },
    { name: 'noteOn', default: 0, min: 0, max: 1 },
  ],
});
export const { spec, load, render, live } = portamentoSlope;
