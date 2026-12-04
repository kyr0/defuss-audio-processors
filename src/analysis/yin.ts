// VERIFIED: tests/runtime.test.ts checks this spec's params, defaults, ranges and channels against the Wasm module.
import { defineProcessor } from '../processor.ts';

/** YIN pitch detector: mono in; out 0 is the frequency in Hz (0 for a silent window), out 1 the confidence in [0, 1].
 * Both hold the result of the latest analysis, which runs every `hop` seconds over the last `window` seconds. */
export const yin = defineProcessor({
  name: 'yin',
  wasm: new URL('../../wasm/analysis/yin.wasm', import.meta.url),
  inputs: 1,
  outputs: 2,
  params: [
    { name: 'fmin', default: 60, min: 20, max: 20000, unit: 'Hz' },
    { name: 'fmax', default: 2000, min: 20, max: 20000, unit: 'Hz' },
    { name: 'threshold', default: 0.1, min: 0, max: 1 },
    { name: 'hop', default: 0.01, min: 0.001, max: 1, unit: 's' },
  ],
  capacity: { name: 'window', default: 0.04, max: 0.5 },
});
export const { spec, load, render, live } = yin;
