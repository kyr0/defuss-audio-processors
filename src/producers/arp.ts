// VERIFIED: tests/runtime.test.ts checks this spec's params, defaults, ranges and channels against the Wasm module.
import { defineProcessor } from '../processor.ts';
import type { ParamSpec } from '../spec.ts';

/** The arp's patterns, in the order of `type` (c/producers/arp.h lists each sequence). */
export const ARP_TYPES = ['up', 'down', 'up down', 'down up', 'up down repeat', 'down up repeat', 'converge', 'diverge',
  'converge diverge', 'pinky up', 'pinky up down', 'thumb up', 'thumb up down', 'random', 'random walk'] as const;

/** Note values of a step, longest first (D dotted, T triplet), and their length in beats (a beat is a quarter note). */
export const ARP_DIVISIONS = ['1/1D', '1/1', '1/2D', '1/1T', '1/2', '1/4D', '1/2T', '1/4', '1/8D', '1/4T', '1/8', '1/16D',
  '1/8T', '1/16', '1/32D', '1/16T', '1/32', '1/32T'] as const;
export const ARP_BEATS = [6, 4, 3, 8 / 3, 2, 1.5, 4 / 3, 1, 0.75, 2 / 3, 0.5, 0.375, 1 / 3, 0.25, 0.1875, 1 / 6, 0.125, 1 / 12] as const;

/** The range and the step's pattern and tempo: the arp's parameters, which parameter_producer shares. */
export const RANGE_PARAMS: readonly ParamSpec[] = [
  { name: 'from', default: 0, min: -1000000, max: 1000000 },
  { name: 'to', default: 3, min: -1000000, max: 1000000 },
  { name: 'step', default: 1, min: 0.000001, max: 1000000 },
];
export const PATTERN_PARAMS: readonly ParamSpec[] = [
  { name: 'type', default: 0, min: 0, max: ARP_TYPES.length - 1, values: ARP_TYPES },
  { name: 'bpm', default: 128, min: 20, max: 999, unit: 'bpm' },
  { name: 'division', default: 13, min: 0, max: ARP_DIVISIONS.length - 1, values: ARP_DIVISIONS },
  { name: 'seed', default: 0, min: 0, max: 16777215 },
];

/** Arpeggiator, a generator: one output, the value of the current step, held until the next. The range holds
 * `from`, `from` + `step`, ... up to `to` (or down to it when `to` < `from`): 1..1 plays only 1, 3..4 plays 3 and 4.
 * Each step of `division` at `bpm` plays the next value of the pattern `type` (up, down, up down, converge, pinky,
 * thumb, random, random walk, ...); `seed` fixes the random draws. Changes of range, step, type and seed apply from
 * the next step. A `restart` event of 1 starts the pattern on its sample. Step starts fall on whole samples, rounded
 * from the grid without drift. */
export const arp = defineProcessor({
  name: 'arp',
  wasm: new URL('../../wasm/producers/arp.wasm', import.meta.url),
  inputs: 0,
  outputs: 1,
  params: [...RANGE_PARAMS, ...PATTERN_PARAMS, { name: 'restart', default: 0, min: 0, max: 1 }],
});
export const { spec, load, render, live } = arp;
