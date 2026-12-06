// VERIFIED: tests/runtime.test.ts checks this spec's params, defaults, ranges and channels against the Wasm module.
import { defineProcessor } from '../processor.ts';
import type { ParamEvent } from '../spec.ts';
import type { ShapePoint } from '../modulators/synth_lfo.ts';

export type { ShapePoint } from '../modulators/synth_lfo.ts';

/** Volume shaper, one output per input channel, one gain for all: a curve repeated every `division` at `bpm` pulls
 * the level down by `depth` where it is low, the sidechain duck of a kick without a key input, or a pump, ramp or gate.
 * `shape` picks a ready curve or the custom one that `customShape` events draw; `phase` shifts the curve, `edge` (s)
 * softens every vertical step into a raised cosine, and a `position` event puts the grid on the host's beat (beats
 * from a bar line, 0 to 16). Cycles start on whole samples rounded from the grid, without drift; jumps of the curve
 * and of `depth` glide over 10 ms. Depth 0 passes the input bit for bit. No latency. */
export const volumeShaper = defineProcessor({
  name: 'volume_shaper',
  wasm: new URL('../../wasm/effects/volume_shaper.wasm', import.meta.url),
  params: [
    { name: 'bpm', default: 128, min: 20, max: 999, unit: 'bpm' },
    {
      name: 'division', default: 2, min: 0, max: 9,
      values: ['1/16', '1/8', '1/4', '1/2', '1/1', '2/1', '4/1', '1/16T', '1/8T', '1/4T'],
    },
    { name: 'depth', default: 1, min: 0, max: 1 },
    { name: 'shape', default: 0, min: 0, max: 5, values: ['duck', 'pump', 'rampUp', 'rampDown', 'gate', 'custom'] },
    { name: 'phase', default: 0, min: 0, max: 1 },
    { name: 'edge', default: 0.002, min: 0.0005, max: 0.05, unit: 's' },
    { name: 'customPoints', default: 3, min: 1, max: 100 },
    { name: 'customIndex', default: 0, min: 0, max: 99 },
    { name: 'customX', default: 0, min: 0, max: 1 },
    { name: 'customY', default: 0, min: 0, max: 1 },
    { name: 'customPower', default: 0, min: -20, max: 20 },
    { name: 'customSmooth', default: 1, min: 0, max: 1, values: ['off', 'on'] },
    { name: 'position', default: 0, min: 0, max: 16, unit: 'beats' },
  ],
});
export const { spec, load, render, live } = volumeShaper;

/** Events at `frame` that draw a custom curve and select it: up to 100 points in x order, x the position in the
 * cycle and y the level there (1 full volume, 0 the floor 1 - depth), both in [0, 1], and the curve to the next point
 * (power 0 is straight, -20 to 20, as synth_lfo's). The last point joins the first across the cycle's end. */
export function customShape(points: readonly ShapePoint[], frame = 0, smooth = false): ParamEvent[] {
  if (points.length < 1 || points.length > 100) throw new RangeError('customShape: 1 to 100 points');
  const events: ParamEvent[] = [{ frame, param: 'customPoints', value: points.length }];
  points.forEach((p, i) => {
    events.push({ frame, param: 'customIndex', value: i }, { frame, param: 'customX', value: p.x },
      { frame, param: 'customY', value: p.y }, { frame, param: 'customPower', value: p.power ?? 0 });
  });
  events.push({ frame, param: 'customSmooth', value: smooth ? 1 : 0 }, { frame, param: 'shape', value: 5 });
  return events;
}
