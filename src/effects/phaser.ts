// VERIFIED: tests/runtime.test.ts checks this spec's params, defaults, ranges and channels against the Wasm module.
import { defineProcessor } from '../processor.ts';

/** Vital's phaser effect, stereo in and out: its phaser filter swept by an internal triangle LFO around `center` (a
 * MIDI note, Hz = 8.1758 * 2^(note / 12)) by +-`modDepth` semitones at `rate` Hz, the channels' LFOs `phaseOffset`
 * of a cycle apart, crossfaded with the dry signal by `mix`. Changes apply every 64 samples; `center` glides as Vital
 * smooths it (a 5 Hz one-pole in notes), `mix`, `phaseOffset`, `feedback` and `modDepth` with a 10 ms two-stage glide
 * that starts and ends without a corner, `blend` with 20 ms. */
export const phaser = defineProcessor({
  name: 'phaser',
  wasm: new URL('../../wasm/effects/phaser.wasm', import.meta.url),
  inputs: 2,
  outputs: 2,
  params: [
    { name: 'mix', default: 1, min: 0, max: 1 },
    { name: 'rate', default: 0.125, min: 0, max: 20, unit: 'Hz' },
    { name: 'feedback', default: 0.5, min: 0, max: 1 },
    { name: 'center', default: 80, min: 8, max: 136, unit: 'note' },
    { name: 'modDepth', default: 24, min: 0, max: 48, unit: 'semitones' },
    { name: 'phaseOffset', default: 0.33333333, min: 0, max: 1 },
    { name: 'blend', default: 1, min: 0, max: 2 },
  ],
});
export const { spec, load, render, live } = phaser;
