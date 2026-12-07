// VERIFIED: tests/runtime.test.ts checks this spec's params, defaults, ranges and channels against the Wasm module.
import { defineProcessor } from '../processor.ts';

/** Interpolator for automation: one output that glides from where it is to each new `value` over `time` seconds,
 * shaped by `curve` (0 straight, above 0 fast first, below slow first: (1 - e^(-8 curve u)) / (1 - e^(-8 curve))). A
 * change during a glide starts the next one from where the output is, so it never steps. The first value set is where
 * it starts. `time` and `curve` apply to the next glide. With `source` input, the target is the input channel instead,
 * so a parameter_producer's output glides sample for sample; with `source` value the input is ignored. */
export const interpolator = defineProcessor({
  name: 'interpolator',
  wasm: new URL('../../wasm/modulators/interpolator.wasm', import.meta.url),
  inputs: 1,
  outputs: 1,
  params: [
    { name: 'value', default: 0, min: -1000000, max: 1000000 },
    { name: 'time', default: 0.25, min: 0, max: 10, unit: 's' },
    { name: 'curve', default: 0, min: -1, max: 1 },
    { name: 'source', default: 0, min: 0, max: 1, values: ['value', 'input'] },
  ],
});
export const { spec, load, render, live } = interpolator;
