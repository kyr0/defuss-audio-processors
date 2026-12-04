import { describe, expect, test } from 'bun:test';
import {
  anchoredClock, estimatePulse, fitCountIn, groupTaps, kickEvents, quantile, quantizeKicks, refineCountIn, rollModel,
  TapGestureGrouper,
} from '../../src/analysis/tap_rhythm.ts';
import type { Tap } from '../../src/analysis/tapping.ts';

// The original's tests (defuss-drum-machine tests/tapping.test.mjs) on synthetic tap times.
const rate = 24000;
const makeTap = (time: number): Tap => ({
  time, frame: Math.round(time * rate), reportedFrame: Math.round((time + 0.042) * rate), velocity: 90, similarity: 1, lowHighDb: 4, snrDb: 27,
});

describe('tap rhythm', () => {
  test('free tempo keeps half- and double-time candidates, and starts a new phrase after silence', () => {
    expect(estimatePulse([0, 0.5]).state).toBe('insufficient');
    const t = Array.from({ length: 12 }, (_, i) => 0.3 + i * 0.5), e = estimatePulse(t);
    expect(Math.round(e.candidates[0]!.bpm)).toBe(120);
    for (const bpm of [60, 240]) expect(e.candidates.some((p) => Math.abs(p.bpm - bpm) < 0.5)).toBe(true);
    expect(estimatePulse([...t, 20, 20.5]).state).toBe('insufficient');
    expect(() => estimatePulse([0, 0.5, 0.5])).toThrow(/increasing/);
    expect(fitCountIn([0, 0.5, 0.65, 1.5])).toBeNull();
  });

  test('equally spaced contacts stay ambiguous: quarters at 120 BPM and halves at 240 fit them equally well', () => {
    // TAPPING.md: equally spaced 500 ms contacts can mean 120 BPM quarters, 60 BPM eighths or 240 BPM half notes.
    // The original reports this phrase as ambiguous with a margin of 0.048 (probe of its dist/, 2026-12-05).
    const e = estimatePulse(Array.from({ length: 12 }, (_, i) => 0.3 + i * 0.5));
    expect(e.state).toBe('ambiguous');
    expect(e.candidates.slice(0, 2).map((c) => Math.round(c.bpm))).toEqual([120, 240]);
    expect(e.margin).toBeLessThan(0.09);
  });

  test('declared count-in preserves leading rests, offbeat kicks and timing offsets at 88 and 138 BPM', () => {
    for (const bpm of [88, 138]) {
      const p = 60 / bpm, count = [0, 0.011, -0.009, 0.008].map((e, i) => e + i * p), target = [2, 4, 7, 10, 12, 15, 18, 20, 23, 26];
      const taps = target.map((step, i) => makeTap(4 * p + (step * p) / 4 + ((i % 3) - 1) * 0.008));
      const c = refineCountIn(count, taps)!;
      expect(c.source).toBe('count-in');
      expect(Math.abs(c.bpm - bpm)).toBeLessThan(0.5);
      const kicks = quantizeKicks(taps, c);
      expect(kicks.map((k) => k.step)).toEqual(target);
      expect(kicks.every((k, i) => k.tap === taps[i])).toBe(true);
      const events = kickEvents(kicks, 48000, c.downbeat);
      expect(events[0]!.frame).toBeGreaterThan(0);
      expect(Array.from(events[0]!.bytes)).toEqual([153, 36, 90]);
    }
  });

  test('a count-in without enough later taps keeps its own fit; an irregular one is declined', () => {
    const count = [1, 1.5, 2, 2.5];
    expect(refineCountIn(count, [makeTap(3), makeTap(3.25)])).toEqual({ bpm: 120, downbeat: 3, source: 'count-in' });
    expect(refineCountIn([1, 1.5, 1.6, 2.5], [])).toBeNull();
    expect(fitCountIn([1, 1.5, 2])).toBeNull();
    expect(() => refineCountIn(count, [3, 3.5, 3.4, 4].map(makeTap))).toThrow(/increasing/);
  });

  test('grid supports pickups, strength, swing and triplets, preserves flams and off-grid notes', () => {
    const clock = anchoredClock(120, 1), ts = [0.875, 1.002, 1.011, 1.06, 1.126].map(makeTap), k = quantizeKicks(ts, clock);
    expect(k.map((x) => x.status)).toEqual(['snapped', 'collision', 'collision', 'off-grid', 'snapped']);
    expect(k[0]!.step).toBe(-1);
    expect(quantizeKicks([makeTap(0.999)], clock)[0]!.step).toBe(0);
    expect(k[1]!.time).toBe(ts[1]!.time);
    expect(quantizeKicks([makeTap(1.02)], clock, { strength: 0 })[0]!.time).toBe(1.02);
    expect(quantizeKicks([makeTap(1 + 1 / 3)], clock, { division: 2, swing: 2 / 3 })[0]!.step).toBe(1);
    expect(quantizeKicks([makeTap(1 + 1 / 6)], clock, { division: 3 })[0]!.step).toBe(1);
    expect(() => quantizeKicks([], clock, { division: 3, swing: 0.7 })).toThrow(/Invalid/);
    expect(() => anchoredClock(300, 0)).toThrow(/40–240/);
    expect(() => kickEvents(k, 44100.5, 0)).toThrow(/timebase/);
  });

  test('kick events start at the clip start and drop earlier kicks', () => {
    const k = quantizeKicks([0.5, 1, 1.25].map(makeTap), anchoredClock(120, 1));
    expect(kickEvents(k, 48000, 1).map((e) => e.frame)).toEqual([0, 12000]);
  });

  test('a roll model needs three windows and 65% of them with a short cluster of 2-6 contacts', () => {
    const roll = (start: number, gaps: number[]) => gaps.reduce((t, g) => [...t, makeTap(t.at(-1)!.time + g)], [makeTap(start)]);
    const windows = [roll(0, [0.05, 0.04]), roll(1, [0.06]), roll(2, [0.03, 0.05, 0.04]), [makeTap(3)]];
    const model = rollModel(windows)!;
    expect(model.examples).toBe(3);
    // gap: 95th percentile of the gaps + 25 ms; span: 95th percentile of the spans + 40 ms, both clamped.
    expect(model.gapSeconds).toBeCloseTo(quantile([0.05, 0.04, 0.06, 0.03, 0.05, 0.04], 0.95) + 0.025, 12);
    expect(model.spanSeconds).toBeCloseTo(quantile([0.09, 0.06, 0.12], 0.95) + 0.04, 12);
    expect(rollModel([...windows, [makeTap(4)], [makeTap(5)]])).toBeUndefined(); // 3 of 6 windows < 65%
    // A gap above 0.145 s or a span above 0.24 s makes a window two strikes, not a roll: 2 rolls of 4 windows.
    expect(rollModel([roll(0, [0.15]), roll(1, [0.12, 0.13]), roll(2, [0.05]), roll(3, [0.05])])).toBeUndefined();
  });

  test('grouping keeps the first contact of each learned roll and every contact without a model', () => {
    const model = { gapSeconds: 0.08, spanSeconds: 0.2, examples: 3 };
    // A contact continues a roll within 0.08 s of the previous one and 0.2 s of the first: 1.25 follows a 0.09 s gap
    // and 3.21 comes 0.21 s after its roll's first contact, so both start a new one.
    const taps = [1, 1.05, 1.1, 1.16, 1.25, 2, 2.1, 3, 3.07, 3.14, 3.21].map(makeTap);
    expect(groupTaps(taps, model).map((t) => t.time)).toEqual([1, 1.25, 2, 2.1, 3, 3.21]);
    const plain = new TapGestureGrouper();
    expect(taps.map((t) => plain.accept(t)).every(Boolean)).toBe(true);
    expect(() => plain.accept(makeTap(1.5))).toThrow(/ordered/);
  });
});
