/** Parameter modulation (plans/2026-12-09_02-10_patch-components-param-cables.md M3, requested 2026-12-09): a control
 * signal moves a parameter away from its set value, its base, in the parameter's own scale, the one its knob turns in.
 * A modulation of 0.5 moves a cutoff from 200 Hz halfway up its knob's turn, not by half its range in Hz, so a cable's
 * amount means the same on every parameter.
 * Why the knob's scale rather than the value's units: on an exponential range (20 Hz to 20 kHz) a linear move of 0.1
 * is 2 kHz, which is inaudible at the top and an octave jump at the bottom; a synth's modulation moves the knob.
 * VERIFIED: tests/modulation.test.ts. */

/** How a knob maps its turn to a value (src/ui/knob.tsx knobStyle): evenly, by ratio, or by a power of the turn. */
export type Scale = { kind: 'linear' } | { kind: 'exponential' } | { kind: 'power'; exponent: number };

export interface ParamRange {
  min: number;
  max: number;
  scale: Scale;
}

const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);

/** The turn of the knob, 0 to 1, that shows `value`. */
export function toTurn(r: ParamRange, value: number): number {
  const { min, max, scale } = r;
  if (!(max > min)) return 0;
  if (scale.kind === 'exponential' && min > 0) return clamp01(Math.log(Math.max(min, value) / min) / Math.log(max / min));
  const linear = clamp01((value - min) / (max - min));
  return scale.kind === 'power' ? linear ** (1 / scale.exponent) : linear;
}

/** The value a turn of the knob (clamped to 0 to 1) shows. */
export function fromTurn(r: ParamRange, turn: number): number {
  const { min, max, scale } = r, t = clamp01(turn);
  if (scale.kind === 'exponential' && min > 0) return min * (max / min) ** t;
  return min + (max - min) * (scale.kind === 'power' ? t ** scale.exponent : t);
}

/** `base` moved by `amount` of the knob's turn: 1 is the whole turn up, -1 down; the result stays in the range. */
export const modulated = (r: ParamRange, base: number, amount: number): number => fromTurn(r, toTurn(r, base) + amount);

/** Frames between two readings of a modulation signal: a live node reads a cable's ring at most this far apart and
 * offline rendering steps the same way, so both apply the same amounts (1.3 ms at 48 kHz). */
export const MOD_STEP = 64;
