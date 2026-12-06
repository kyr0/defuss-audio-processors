// VERIFIED: tests/runtime.test.ts checks this spec's params, defaults, ranges and channels against the Wasm module.
import { defineProcessor } from '../processor.ts';

/** Stutter (beat repeat), one output per input channel, linked: while `active` is on, the slice of one `division`
 * at `bpm` that starts when it turns on plays through and then repeats at sample-exact periods, each repeat sounding
 * for the `gate` fraction of the slice and `decay` dB quieter than the one before, with raised-cosine fades of `fade`
 * seconds at its edges and at the on and off switch. `pitch` plays each repeat that many semitones above the one
 * before (faster and higher, like tape; within 48 semitones of the slice), `reverse` plays the repeats backwards.
 * Inactive passes the input bit for bit. No latency. */
export const stutter = defineProcessor({
  name: 'stutter',
  wasm: new URL('../../wasm/effects/stutter.wasm', import.meta.url),
  params: [
    { name: 'active', default: 0, min: 0, max: 1, values: ['off', 'on'] },
    { name: 'bpm', default: 128, min: 20, max: 999, unit: 'bpm' },
    {
      name: 'division', default: 3, min: 0, max: 8,
      values: ['1/2', '1/4', '1/8', '1/16', '1/32', '1/64', '1/8T', '1/16T', '1/32T'],
    },
    { name: 'gate', default: 1, min: 0.1, max: 1 },
    { name: 'decay', default: 0, min: 0, max: 12, unit: 'dB' },
    { name: 'fade', default: 0.002, min: 0.0005, max: 0.02, unit: 's' },
    { name: 'pitch', default: 0, min: -24, max: 24, unit: 'st' },
    { name: 'reverse', default: 0, min: 0, max: 1, values: ['off', 'on'] },
  ],
});
export const { spec, load, render, live } = stutter;
