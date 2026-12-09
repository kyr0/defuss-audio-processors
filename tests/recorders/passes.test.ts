import { expect, test } from 'bun:test';
import { nextPass, passFrom, positionIn, span, startAt, type Playback } from '../../src/recorders/passes.ts';

// requested 2026-12-09 (plans/2026-12-09_17-05_recorders.md R2, R7 to R9)
const p = (o: Partial<Playback> = {}): Playback => ({ length: 10, region: null, loop: false, reverse: false, ...o });

test('a pass runs from the playhead to the end; Loop starts the next at the start; without Loop none follows', () => {
  expect(passFrom(p(), startAt(p(), 4))).toEqual({ from: 4, to: 10, reverse: false });
  expect(nextPass(p())).toBeNull();
  expect(nextPass(p({ loop: true }))).toEqual({ from: 0, to: 10, reverse: false });
  // a playhead at the end starts again at the start
  expect(startAt(p(), 10)).toBe(0);
});

test('a loop region bounds every pass, a playhead outside it moves in, and a backward region reads forward', () => {
  const q = p({ region: { start: 6, end: 2 }, loop: true });
  expect(span(q)).toEqual({ start: 2, end: 6 });
  expect(startAt(q, 8)).toBe(2);
  expect(passFrom(q, startAt(q, 3))).toEqual({ from: 3, to: 6, reverse: false });
  expect(nextPass(q)).toEqual({ from: 2, to: 6, reverse: false });
  expect(span(p({ region: { start: 4, end: 4 } }))).toEqual({ start: 0, end: 10 });
});

test('reverse plays down to the span\'s start, looping from its end', () => {
  const q = p({ region: { start: 2, end: 6 }, loop: true, reverse: true });
  expect(passFrom(q, startAt(q, 5))).toEqual({ from: 5, to: 2, reverse: true });
  expect(startAt(q, 2)).toBe(6);
  expect(nextPass(q)).toEqual({ from: 6, to: 2, reverse: true });
  expect(positionIn({ from: 6, to: 2, reverse: true }, 1.5)).toBe(4.5);
  expect(positionIn({ from: 6, to: 2, reverse: true }, 9)).toBe(2);
});

test('positional playback starts each pass at the position input\'s share of the span', () => {
  const q = p({ region: { start: 2, end: 6 }, loop: true });
  expect(startAt(q, 9, 0.25)).toBe(3);
  expect(nextPass(q, 0.5)).toEqual({ from: 4, to: 6, reverse: false });
  expect(nextPass({ ...q, reverse: true }, 0.5)).toEqual({ from: 4, to: 2, reverse: true });
  expect(startAt(q, 0, 2)).toBe(6);
});
