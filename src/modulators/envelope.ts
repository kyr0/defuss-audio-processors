// VERIFIED: tests/runtime.test.ts checks this spec's params, defaults, ranges and channels against the Wasm module.
import { defineProcessor } from '../processor.ts';

/** DAHDSR envelope ported from Vital, a generator with one output in [0, 1]. A `gate` event of 1 is a note-on, 0 a
 * note-off, on its own sample; a `kill` event of 1 fades out in 50 ms. Times in seconds; the powers bend each stage
 * (0 linear). Times, sustain and powers apply every 64 samples; unlike Vital, a `sustain` change glides over 10 ms
 * (two stages) and a power change mid-stage fades the jump it makes over 10 ms, so neither clicks. */
export const envelope = defineProcessor({
  name: 'envelope',
  wasm: new URL('../../wasm/modulators/envelope.wasm', import.meta.url),
  inputs: 0,
  outputs: 1,
  params: [
    // Vital's quartic times: the stored defaults 0.1495 and 0.5476 to the fourth power.
    { name: 'delay', default: 0, min: 0, max: 4, unit: 's' },
    { name: 'attack', default: 0.00049953366, min: 0, max: 32, unit: 's' },
    { name: 'hold', default: 0, min: 0, max: 4, unit: 's' },
    { name: 'decay', default: 1, min: 0, max: 32, unit: 's' },
    { name: 'sustain', default: 1, min: 0, max: 1 },
    { name: 'release', default: 0.08991945, min: 0, max: 32, unit: 's' },
    { name: 'attackPower', default: 0, min: -20, max: 20 },
    { name: 'decayPower', default: -2, min: -20, max: 20 },
    { name: 'releasePower', default: -2, min: -20, max: 20 },
    { name: 'kill', default: 0, min: 0, max: 1 },
    { name: 'gate', default: 0, min: 0, max: 1, values: ['off', 'on'] },
  ],
});
export const { spec, load, render, live } = envelope;
