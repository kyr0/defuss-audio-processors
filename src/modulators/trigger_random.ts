// VERIFIED: tests/runtime.test.ts checks this spec's params, defaults, ranges and channels against the Wasm module.
import { defineProcessor } from '../processor.ts';

/** Random value per note ported from Vital, a generator: each `noteOn` event (value 1) draws a value uniform in
 * [0, 1] that holds until the next one (0 before the first), from the next 64-sample boundary. `seed` restarts
 * Vital's generator (mt19937) from that seed. `smooth` glides the output to each new value (two-stage, starting flat),
 * so the value can drive a gain without clicks; 0 holds it as Vital does. VERIFIED: tests/clicks.test.ts scores its
 * jumps as a gain. */
export const triggerRandom = defineProcessor({
  name: 'trigger_random',
  wasm: new URL('../../wasm/modulators/trigger_random.wasm', import.meta.url),
  inputs: 0,
  outputs: 1,
  params: [
    { name: 'seed', default: 0, min: 0, max: 16777215 },
    { name: 'noteOn', default: 0, min: 0, max: 1 },
    { name: 'smooth', default: 0.005, min: 0, max: 1, unit: 's' },
  ],
});
export const { spec, load, render, live } = triggerRandom;
