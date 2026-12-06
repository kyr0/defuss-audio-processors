// VERIFIED: tests/runtime.test.ts checks this spec's params, defaults, ranges and channels against the Wasm module.
import { defineProcessor } from '../processor.ts';

/** Vital's flanger, stereo in and out: a delay of 1 / f(center) (a MIDI note, f = 8.1758 * 2^(note / 12) Hz), swept
 * by a triangle LFO at `frequency` to (1 +- modDepth) times its length above 0.5 ms, the channels' LFOs `phaseOffset`
 * of a cycle apart, with hard-clipped feedback; `wet` is an equal-power crossfade, 0.5 an equal mix. Changes start
 * every 64 samples: `wet` and `feedback` glide over 10 ms, and a `center` or `phaseOffset` change crossfades the delay
 * over 10 ms. */
export const flanger = defineProcessor({
  name: 'flanger',
  wasm: new URL('../../wasm/effects/flanger.wasm', import.meta.url),
  inputs: 2,
  outputs: 2,
  params: [
    { name: 'wet', default: 0.5, min: 0, max: 0.5 },
    { name: 'frequency', default: 4, min: 0.03125, max: 4, unit: 'Hz' },
    { name: 'feedback', default: 0.5, min: -1, max: 1 },
    { name: 'center', default: 64, min: 8, max: 136, unit: 'note' },
    { name: 'modDepth', default: 0.5, min: 0, max: 1 },
    { name: 'phaseOffset', default: 0.33333333, min: 0, max: 1 },
  ],
});
export const { spec, load, render, live } = flanger;
