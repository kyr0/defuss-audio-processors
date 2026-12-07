// VERIFIED: tests/runtime.test.ts checks this spec's params, defaults, ranges and channels against the Wasm module.
import { defineProcessor } from '../processor.ts';
import type { ParamEvent, ParamSpec } from '../spec.ts';
import { PATTERN_PARAMS, RANGE_PARAMS } from './arp.ts';

/** One breakpoint of the envelope: a time in beats, a value in [0, 1] mapped onto the range, and the curve of the
 * segment that leaves it (-1 to 1, 0 straight). */
export interface EnvelopePoint { time: number; value: number; curve?: number }

const POINTS = 16;
/** Points 3 to 16 sit on the default loop's end at the first point's value, so raising `points` changes nothing
 * until one moves. */
const DEFAULT_POINTS: EnvelopePoint[] = [{ time: 0, value: 0 }, { time: 2, value: 1 }];
const point = (i: number): ParamSpec[] => {
  const d = DEFAULT_POINTS[i] ?? { time: 4, value: 0 };
  return [
    { name: `point${i + 1}Time`, default: d.time, min: 0, max: 1024, unit: 'beats' },
    { name: `point${i + 1}Value`, default: d.value, min: 0, max: 1 },
    { name: `point${i + 1}Curve`, default: 0, min: -1, max: 1 },
  ];
};

/** Parameter producer, a generator: one output, a value of the range from `from` toward `to` in steps of `step`,
 * changing over time. `modulationType` arp (the default) plays the arp module's patterns, one value per step of
 * `division` at `bpm`; parametric envelope plays a looping curve of `points` breakpoints (time in beats, value 0..1
 * onto the range, a curve per segment, the shape the site's envelope chart draws) over `loop` beats, snapped to the
 * range's values while `quantize` is on. A `restart` event of 1 starts both from the beginning on its sample. It never
 * contains an interpolator: feed one from its output, never back into it (c/producers/parameter_producer.h). */
export const parameterProducer = defineProcessor({
  name: 'parameter_producer',
  wasm: new URL('../../wasm/producers/parameter_producer.wasm', import.meta.url),
  inputs: 0,
  outputs: 1,
  params: [
    { name: 'modulationType', default: 0, min: 0, max: 1, values: ['arp', 'parametric envelope'] },
    ...RANGE_PARAMS,
    ...PATTERN_PARAMS,
    { name: 'quantize', default: 1, min: 0, max: 1, values: ['off', 'on'] },
    { name: 'loop', default: 4, min: 0.0625, max: 1024, unit: 'beats' },
    { name: 'points', default: 2, min: 1, max: POINTS },
    ...Array.from({ length: POINTS }, (_, i) => point(i)).flat(),
    { name: 'restart', default: 0, min: 0, max: 1 },
  ],
});
export const { spec, load, render, live } = parameterProducer;

/** Events at `frame` that set the envelope to `points` (1 to 16, times in beats) and the point count to their number. */
export function envelopePoints(points: readonly EnvelopePoint[], frame = 0): ParamEvent[] {
  if (points.length < 1 || points.length > POINTS) throw new RangeError('envelopePoints: 1 to 16 points');
  return [{ frame, param: 'points', value: points.length }, ...points.flatMap((p, i) => [
    { frame, param: `point${i + 1}Time`, value: p.time },
    { frame, param: `point${i + 1}Value`, value: p.value },
    { frame, param: `point${i + 1}Curve`, value: p.curve ?? 0 },
  ])];
}
