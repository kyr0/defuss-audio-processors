// VERIFIED: tests/runtime.test.ts checks this spec's params, defaults, ranges and channels against the Wasm module.
import { defineProcessor } from '../processor.ts';

/** Tape stop, one output per input channel on one transport: turning `stop` on slows a read head on the input's
 * buffer from rate 1 to 0 over `stopTime` seconds along `curve` (0 linear, 1 changes late, -1 early) while the level
 * follows the rate; turning it off starts the head on the live input and raises its rate back to 1 over `startTime`,
 * never above, then crossfades to the live input in 20 ms, which then passes bit for bit. Play passes the input bit
 * for bit. No latency. */
export const tapeStop = defineProcessor({
  name: 'tape_stop',
  wasm: new URL('../../wasm/effects/tape_stop.wasm', import.meta.url),
  params: [
    { name: 'stop', default: 0, min: 0, max: 1, values: ['off', 'on'] },
    { name: 'stopTime', default: 0.5, min: 0.05, max: 4, unit: 's' },
    { name: 'startTime', default: 0.25, min: 0, max: 4, unit: 's' },
    { name: 'curve', default: 0, min: -1, max: 1 },
  ],
});
export const { spec, load, render, live } = tapeStop;
