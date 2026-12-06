// VERIFIED: tests/runtime.test.ts checks this spec's params, defaults, ranges and channels against the Wasm module.
import { defineProcessor } from '../processor.ts';

/** Vital's chorus, stereo in and out: `voices` pairs of modulated delays, each delayed by `delay1` (first voice) or
 * `delay2` (second voice, half an LFO cycle later), spread toward their mean across the pairs, plus modDepth * 30 ms
 * times 0.5 to 1.5 of a sine LFO at `frequency`; the right lanes run a quarter cycle behind. The delays' feedback is
 * saturated and band-filtered around `filterCutoff` (a MIDI note) by +-96 `filterSpread` notes; `wet` is an
 * equal-power crossfade. Changes start every 64 samples; all but `frequency` and `voices` glide over 10 ms. */
export const chorus = defineProcessor({
  name: 'chorus',
  wasm: new URL('../../wasm/effects/chorus.wasm', import.meta.url),
  inputs: 2,
  outputs: 2,
  params: [
    { name: 'wet', default: 0.5, min: 0, max: 1 },
    { name: 'frequency', default: 0.125, min: 0.015625, max: 8, unit: 'Hz' },
    { name: 'feedback', default: 0.4, min: -0.95, max: 0.95 },
    { name: 'filterCutoff', default: 60, min: 8, max: 136, unit: 'note' },
    { name: 'filterSpread', default: 1, min: 0, max: 1 },
    { name: 'voices', default: 4, min: 1, max: 4 },
    { name: 'modDepth', default: 0.5, min: 0, max: 1 },
    { name: 'delay1', default: 0.001953125, min: 0.0009765625, max: 0.02, unit: 's' },
    { name: 'delay2', default: 0.0078125, min: 0.0009765625, max: 0.02, unit: 's' },
  ],
});
export const { spec, load, render, live } = chorus;
