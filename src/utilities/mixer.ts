// VERIFIED: tests/runtime.test.ts checks this spec's params, defaults, ranges and channels against the Wasm module.
import { defineProcessor } from '../processor.ts';

/** Slot k's parameter: off, mono or stereo; slot 1 is stereo by default, the others off. */
const slot = (k: number) =>
  ({ name: `in${k}`, default: k === 1 ? 2 : 0, min: 0, max: 2, values: ['off', 'mono', 'stereo'] });

/** Mixer: eight input slots summed at unity, no normalization. Slot k reads channels 2k - 2 and 2k - 1 (`in<k>`
 * stereo) or 2k - 2 alone (mono), or nothing (off). Stereo output: left = the stereo slots' lefts + the mono slots,
 * right likewise. Mono output, on both channels: the mono slots + each stereo slot's downmix, (L + R) / 2 while its
 * channels agree in phase, with its low end turned back where they cancel (one channel through a first-order allpass
 * flip around 200 Hz, chosen by the energy it keeps; no latency). `mode` auto gives mono only when no slot is stereo.
 * Every switch of `mode` or a slot crossfades over about 10 ms. */
export const mixer = defineProcessor({
  name: 'mixer',
  wasm: new URL('../../wasm/utilities/mixer.wasm', import.meta.url),
  inputs: 16,
  outputs: 2,
  params: [
    { name: 'mode', default: 0, min: 0, max: 2, values: ['auto', 'mono', 'stereo'] },
    ...[1, 2, 3, 4, 5, 6, 7, 8].map(slot),
  ],
});
export const { spec, load, render, live } = mixer;
