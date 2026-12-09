/** The modulation scales (src/modulation.ts, requested 2026-12-09): a cable's amount is a part of the knob's turn. */
import { describe, expect, test } from 'bun:test';
import { fromTurn, modulated, toTurn, type ParamRange } from '../src/modulation.ts';
import { paramRange } from '../src/ui/knob.tsx';

const hz: ParamRange = { min: 20, max: 20000, scale: { kind: 'exponential' } };
const lin: ParamRange = { min: -12, max: 12, scale: { kind: 'linear' } };
const cube: ParamRange = { min: 0, max: 10, scale: { kind: 'power', exponent: 3 } };

describe('modulation', () => {
  test('turn and value invert each other in every scale', () => {
    for (const r of [hz, lin, cube]) for (const t of [0, 0.1, 0.5, 0.9, 1]) expect(toTurn(r, fromTurn(r, t))).toBeCloseTo(t, 12);
  });

  test('an exponential knob moves by ratios: half a turn from 20 Hz is the geometric middle', () => {
    expect(fromTurn(hz, 0.5)).toBeCloseTo(Math.sqrt(20 * 20000), 9);
    // a tenth of the turn up is the same ratio from any base
    expect(modulated(hz, 200, 0.1) / 200).toBeCloseTo(modulated(hz, 2000, 0.1) / 2000, 9);
  });

  test('a power knob turns as its exponent says', () => {
    expect(fromTurn(cube, 0.5)).toBeCloseTo(10 * 0.125, 12);
  });

  test('modulation stays in the range and 0 leaves the base', () => {
    expect(modulated(lin, 6, 0)).toBeCloseTo(6, 12);
    expect(modulated(lin, 6, 1)).toBe(12);
    expect(modulated(lin, 6, -2)).toBe(-12);
    expect(modulated(hz, 1000, 5)).toBeCloseTo(20000, 6);
  });

  test("a parameter's range takes its knob's scale", () => {
    expect(paramRange({ name: 'cutoff', default: 1000, min: 20, max: 20000, unit: 'Hz' }).scale).toEqual({ kind: 'exponential' });
    expect(paramRange({ name: 'mix', default: 0.5, min: 0, max: 1 }).scale).toEqual({ kind: 'linear' });
    expect(paramRange({ name: 'decay', default: 1, min: 0, max: 10, unit: 's' }).scale).toEqual({ kind: 'power', exponent: 3 });
  });
});
