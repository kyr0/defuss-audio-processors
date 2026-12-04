// VERIFIED: tests/runtime.test.ts checks this spec's params, defaults, ranges and channels against the Wasm module.
import { defineProcessor } from '../processor.ts';

/** Noise gate, one output per input channel with the detection linked across all of them. It opens on the first
 * sample whose peak, the largest |x| of any channel, reaches `threshold` (dBFS), and closes `hold` seconds after the
 * peak last reached `threshold - hysteresis`. The gain follows with the time constants `attack` and `release` toward
 * 1 or the closed gain `range` (dB; 0 passes everything). No latency. */
export const gate = defineProcessor({
  name: 'gate',
  wasm: new URL('../../wasm/effects/gate.wasm', import.meta.url),
  params: [
    { name: 'threshold', default: -40, min: -100, max: 0, unit: 'dB' },
    { name: 'hysteresis', default: 6, min: 0, max: 40, unit: 'dB' },
    { name: 'attack', default: 0.001, min: 0, max: 1, unit: 's' },
    { name: 'hold', default: 0.05, min: 0, max: 4, unit: 's' },
    { name: 'release', default: 0.1, min: 0, max: 10, unit: 's' },
    { name: 'range', default: -80, min: -100, max: 0, unit: 'dB' },
  ],
});
export const { spec, load, render, live } = gate;
