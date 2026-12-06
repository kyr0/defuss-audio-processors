// The parameters the four oscillators (sine, saw, triangle, square) share, in the order of c/producers/oscillator.h;
// each module's spec lists these, and all but the sine add their shape. Not an export path of the package.
// VERIFIED: tests/runtime.test.ts checks every oscillator spec's params, defaults and ranges against its Wasm module.
import type { ParamSpec } from '../spec.ts';

export const OSCILLATOR_PARAMS: ParamSpec[] = [
  { name: 'note', default: 69, min: -48, max: 135, unit: 'note' },
  { name: 'cents', default: 0, min: -100, max: 100, unit: 'cents' },
  { name: 'level', default: -12, min: -120, max: 0, unit: 'dB' },
  { name: 'phase', default: 0, min: 0, max: 1 },
  { name: 'polarity', default: 0, min: 0, max: 1, values: ['bipolar', 'unipolar'] },
  { name: 'antialias', default: 1, min: 0, max: 1, values: ['off', 'on'] },
];
