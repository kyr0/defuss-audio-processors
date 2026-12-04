// VERIFIED: tests/runtime.test.ts checks this spec's params, defaults, ranges and channels against the Wasm module.
import { defineProcessor } from '../processor.ts';

/** Legato retrigger filter ported from Vital, a generator: each `trigger` event (a Vital voice-event code, 2 = note
 * on, 5 = note off) comes out as that code on its sample, except that with `legato` on a note-on after a note-on is
 * dropped. `legato` applies every 64 samples. */
export const legatoFilter = defineProcessor({
  name: 'legato_filter',
  wasm: new URL('../../wasm/utilities/legato_filter.wasm', import.meta.url),
  inputs: 0,
  outputs: 1,
  params: [
    { name: 'legato', default: 0, min: 0, max: 1, values: ['off', 'on'] },
    { name: 'trigger', default: 0, min: 0, max: 6, values: ['none', 'idle', 'on', 'hold', 'decay', 'off', 'kill'] },
  ],
});
export const { spec, load, render, live } = legatoFilter;
