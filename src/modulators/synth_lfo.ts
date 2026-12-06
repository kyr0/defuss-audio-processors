// VERIFIED: tests/runtime.test.ts checks this spec's params, defaults, ranges and channels against the Wasm module.
import { defineProcessor } from '../processor.ts';
import type { ParamEvent } from '../spec.ts';
import { TEMPO_NOTES } from './tempo.ts';

/** Shape LFO ported from Vital, a generator with two outputs (left, right) in [0, 1]. The rate is `frequency` in Hz,
 * a `tempo` note value at `bpm` (straight, dotted, triplet), or the frequency of MIDI `note` (`sync`). `mode` is
 * Vital's trigger behavior; `gate` events of 1 and 0 are note-on and note-off. `shape` picks a Vital default shape or
 * the custom one that `customShape` events draw. Changes apply every 64 samples; unlike Vital, a `smoothTime` change
 * glides over 10 ms (two stages), so turning the smoothing down or off does not step the output. */
export const synthLfo = defineProcessor({
  name: 'synth_lfo',
  wasm: new URL('../../wasm/modulators/synth_lfo.wasm', import.meta.url),
  inputs: 0,
  outputs: 2,
  params: [
    { name: 'frequency', default: 2, min: 0, max: 1000, unit: 'Hz' },
    { name: 'sync', default: 1, min: 0, max: 4, values: ['time', 'tempo', 'dotted', 'triplet', 'keytrack'] },
    { name: 'tempo', default: 7, min: 0, max: 12, values: TEMPO_NOTES },
    { name: 'bpm', default: 120, min: 1, max: 999, unit: 'bpm' },
    { name: 'note', default: 60, min: 0, max: 127, unit: 'note' },
    { name: 'mode', default: 0, min: 0, max: 5, values: ['trigger', 'sync', 'envelope', 'sustainEnvelope', 'loopPoint', 'loopHold'] },
    { name: 'phase', default: 0, min: 0, max: 1 },
    { name: 'stereo', default: 0, min: -0.5, max: 0.5 },
    { name: 'fade', default: 0, min: 0, max: 8, unit: 's' },
    { name: 'delay', default: 0, min: 0, max: 4, unit: 's' },
    { name: 'smoothMode', default: 1, min: 0, max: 1, values: ['off', 'on'] },
    { name: 'smoothTime', default: 0.0055242717, min: 0, max: 16, unit: 's' }, // Vital's 2^-7.5 s
    { name: 'shape', default: 1, min: 0, max: 6, values: ['linear', 'triangle', 'square', 'sin', 'sawUp', 'sawDown', 'custom'] },
    { name: 'customPoints', default: 2, min: 1, max: 100 },
    { name: 'customIndex', default: 0, min: 0, max: 99 },
    { name: 'customX', default: 0, min: 0, max: 1 },
    { name: 'customY', default: 0, min: 0, max: 1 },
    { name: 'customPower', default: 0, min: -20, max: 20 },
    { name: 'customSmooth', default: 0, min: 0, max: 1, values: ['off', 'on'] },
    { name: 'gate', default: 0, min: 0, max: 1, values: ['off', 'on'] },
  ],
});
export const { spec, load, render, live } = synthLfo;

/** One point of a custom shape: its phase x and the LFO's value y there, both in [0, 1], and the curve to the next
 * point (power 0 is straight, -20 to 20). */
export interface ShapePoint { x: number; y: number; power?: number }

/** Events at `frame` that draw a custom shape (up to 100 points in x order) and select it. */
export function customShape(points: readonly ShapePoint[], frame = 0, smooth = false): ParamEvent[] {
  if (points.length < 1 || points.length > 100) throw new RangeError('customShape: 1 to 100 points');
  const events: ParamEvent[] = [{ frame, param: 'customPoints', value: points.length }];
  points.forEach((p, i) => {
    events.push({ frame, param: 'customIndex', value: i }, { frame, param: 'customX', value: p.x },
      { frame, param: 'customY', value: p.y }, { frame, param: 'customPower', value: p.power ?? 0 });
  });
  events.push({ frame, param: 'customSmooth', value: smooth ? 1 : 0 }, { frame, param: 'shape', value: 6 });
  return events;
}
