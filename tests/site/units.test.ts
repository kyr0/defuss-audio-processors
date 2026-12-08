// The unit conversions between the modules' parameters and the envelope views (site/units.ts), requested with the
// interactive views on 2026-12-05 (plans/2026-12-05_22-48_card-ux.md, Contracts).
import { describe, expect, test } from 'bun:test';
import { db, eqQ, eqResonance, hzNote, noteHz, undb } from '../../src/ui/units.ts';

describe('site units', () => {
  test('MIDI notes and Hz: A4 is 440 Hz, an octave doubles, and the pair round trips', () => {
    expect(noteHz(69)).toBe(440);
    expect(noteHz(81)).toBeCloseTo(880, 9);
    for (const n of [0, 21.5, 60, 69, 127, 135]) expect(hzNote(noteHz(n))).toBeCloseTo(n, 9);
  });

  test('a quality factor and the browser resonance in dB round trip; Q 1 is 0 dB', () => {
    expect(db(1)).toBe(0);
    for (const q of [0.1, 0.7071, 1, 4, 18]) expect(undb(db(q))).toBeCloseTo(q, 9);
  });

  test('Vital EQ resonance and Q round trip over the knob range: 0.5 at 0, 16 at 1', () => {
    expect([eqQ(0), eqQ(1)]).toEqual([0.5, 16]);
    for (const r of [0, 0.1, 0.5, 0.9, 1]) expect(eqResonance(eqQ(r))).toBeCloseTo(r, 9);
  });
});
