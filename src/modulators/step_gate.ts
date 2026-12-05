// VERIFIED: tests/runtime.test.ts checks this spec's params, defaults, ranges and channels against the Wasm module.
import { defineProcessor } from '../processor.ts';
import type { ParamEvent } from '../spec.ts';

/** The default pattern: 1 0 1 1  0 1 1 0  1 0 1 1  0 1 0 1, repeated for steps 17 to 32. */
const PATTERN = [1, 0, 1, 1, 0, 1, 1, 0, 1, 0, 1, 1, 0, 1, 0, 1];

/** Step gate (trance gate), a generator with two outputs (left, right) in [0, 1], meant as a gain. A pattern of
 * `steps` levels (step1 to step32) runs at `bpm` in `division` steps, every second one delayed by `swing` of a step;
 * each step holds its level for `length` of the step, then falls to 1 - `depth`. Edges follow `attack` and `release`
 * (s). The right channel plays the pattern `stereo` steps ahead. A `restart` event of 1 starts step 1 on its sample.
 * Step starts fall on whole samples, rounded from the grid without drift. */
export const stepGate = defineProcessor({
  name: 'step_gate',
  wasm: new URL('../../wasm/modulators/step_gate.wasm', import.meta.url),
  inputs: 0,
  outputs: 2,
  params: [
    { name: 'bpm', default: 128, min: 20, max: 999, unit: 'bpm' },
    { name: 'division', default: 2, min: 0, max: 6, values: ['1/4', '1/8', '1/16', '1/32', '1/8T', '1/16T', '1/32T'] },
    { name: 'steps', default: 16, min: 1, max: 32 },
    { name: 'length', default: 0.5, min: 0.05, max: 1 },
    { name: 'swing', default: 0, min: 0, max: 0.75 },
    { name: 'attack', default: 0.002, min: 0, max: 0.05, unit: 's' },
    { name: 'release', default: 0.01, min: 0, max: 0.2, unit: 's' },
    { name: 'depth', default: 1, min: 0, max: 1 },
    { name: 'stereo', default: 0, min: 0, max: 31 },
    ...Array.from({ length: 32 }, (_, i) => ({ name: `step${i + 1}`, default: PATTERN[i % 16]!, min: 0, max: 1 })),
    { name: 'restart', default: 0, min: 0, max: 1 },
  ],
});
export const { spec, load, render, live } = stepGate;

/** Events at `frame` that set the pattern to `levels` (1 to 32 values in [0, 1]) and the step count to its length. */
export function stepPattern(levels: readonly number[], frame = 0): ParamEvent[] {
  if (levels.length < 1 || levels.length > 32) throw new RangeError('stepPattern: 1 to 32 levels');
  return [{ frame, param: 'steps', value: levels.length }, ...levels.map((value, i) => ({ frame, param: `step${i + 1}`, value }))];
}
