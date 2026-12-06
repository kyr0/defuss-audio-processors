// VERIFIED: tests/runtime.test.ts checks this spec's params, defaults, ranges and channels against the Wasm module.
import { defineProcessor } from '../processor.ts';

/** Dattorro plate reverb: mono in, stereo out. `decay` is the RT60 in seconds. `mix` blends the wet signal with the
 * input, sent to both channels: out = mix * wet + (1 - mix) * input. The input is not delayed: the plate has no
 * latency, and the gap before its first reflection (8.9 ms, plus `predelay`) is part of its sound. mix 1, the default,
 * is the wet signal alone; mix 0 passes the input to both channels bit for bit. Every change glides over 10 ms without
 * a click: the coefficients through a two-stage glide (damping and bandwidth in octaves), a predelay change as a
 * crossfade of two reads. */
export const plate = defineProcessor({
  name: 'plate',
  wasm: new URL('../../wasm/effects/plate.wasm', import.meta.url),
  inputs: 1,
  outputs: 2,
  params: [
    { name: 'predelay', default: 0.01, min: 0, max: 10, unit: 's' },
    { name: 'decay', default: 2, min: 0.1, max: 100, unit: 's' },
    { name: 'damping', default: 8000, min: 10, max: 20000, unit: 'Hz' },
    { name: 'bandwidth', default: 12000, min: 10, max: 20000, unit: 'Hz' },
    { name: 'modDepth', default: 0.54, min: 0, max: 2, unit: 'ms' },
    { name: 'modRate', default: 1, min: 0, max: 10, unit: 'Hz' },
    { name: 'mix', default: 1, min: 0, max: 1 },
  ],
  capacity: { name: 'maxPredelay', default: 0.5, max: 10 },
});
export const { spec, load, render, live } = plate;
