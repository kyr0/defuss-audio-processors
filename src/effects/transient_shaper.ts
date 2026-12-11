// VERIFIED: tests/runtime.test.ts checks this spec's params, defaults, ranges and channels against the Wasm module.
import { defineProcessor } from '../processor.ts';

/** Transient shaper: raises or lowers the attack and the sustain of every sound independently of its level, one
 * output per input channel with the detection linked. `attack` (-1 to 1) scales how far a fast envelope runs ahead
 * of one that rises with time constant `speed` (s); `sustain` (-1 to 1) scales how far an envelope that falls with
 * time constant `length` (s) stays above the fast one; both differences are in dB, their sum is held within +-24 dB.
 * `mix` (0 to 1) blends the shaped signal with the dry one (parallel shaping: a cut can take at most 6 dB off at mix
 * 0.5), and `output` (dB) sets the level of both. Steady sounds pass unchanged. No latency. */
export const transientShaper = defineProcessor({
  name: 'transient_shaper',
  wasm: new URL('../../wasm/effects/transient_shaper.wasm', import.meta.url),
  // wasm/effects/transient_shaper.c: E - A and R - E (dB, capped at 24), at the end of each process call
  telemetry: [{ name: 'attackDifference', unit: 'dB' }, { name: 'sustainDifference', unit: 'dB' }],
  params: [
    { name: 'attack', default: 0, min: -1, max: 1 },
    { name: 'sustain', default: 0, min: -1, max: 1 },
    { name: 'speed', default: 0.02, min: 0.001, max: 0.1, unit: 's' },
    { name: 'length', default: 0.2, min: 0.02, max: 2, unit: 's' },
    { name: 'output', default: 0, min: -24, max: 24, unit: 'dB' },
    { name: 'mix', default: 1, min: 0, max: 1 },
  ],
});
export const { spec, load, render, live } = transientShaper;
