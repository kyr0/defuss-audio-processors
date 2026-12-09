import { expect, test } from 'bun:test';
import type { Playback } from '../../src/recorders/passes.ts';
import { Transport } from '../../src/recorders/transport.ts';

// requested 2026-12-09 (plans/2026-12-09_17-05_recorders.md R2, R7 to R9, D2): passes cut into pieces that join
// without a gap, and the playhead at any time for an overdub
const plan = (o: Partial<Playback> = {}): Playback => ({ length: 1000, region: null, loop: false, reverse: false, ...o });

test('a single pass from the playhead: pieces join end to start in time and in the store, then it ends', () => {
  const t = new Transport(300);
  expect(t.start(5000, plan(), 100)).toBe(true);
  const pieces = t.schedule(Infinity, plan());
  expect(pieces).toEqual([
    { when: 5000, from: 100, to: 400, reverse: false },
    { when: 5300, from: 400, to: 700, reverse: false },
    { when: 5600, from: 700, to: 1000, reverse: false },
  ]);
  expect(t.at(5450)).toBe(550);
  expect(t.at(5900)).toBeNull();
  expect(t.ended(5899)).toBe(false);
  expect(t.ended(5900)).toBe(true);
});

test('scheduling stops at the horizon and goes on from there', () => {
  const t = new Transport(300);
  t.start(0, plan(), 0);
  expect(t.schedule(250, plan()).map((p) => p.when)).toEqual([0]);
  expect(t.schedule(250, plan())).toEqual([]);
  expect(t.schedule(301, plan()).map((p) => p.when)).toEqual([300]);
});

test('a loop in a region wraps the playhead inside it; positional playback moves each pass; reverse runs down', () => {
  const p = plan({ loop: true, region: { start: 200, end: 400 } });
  const t = new Transport(1000);
  t.start(0, p, 300);
  const shares = [0.5, 0];
  const pieces = t.schedule(700, p, () => shares.shift() ?? null);
  expect(pieces).toEqual([
    { when: 0, from: 300, to: 400, reverse: false },
    { when: 100, from: 300, to: 400, reverse: false },
    { when: 200, from: 200, to: 400, reverse: false },
    { when: 400, from: 200, to: 400, reverse: false },
    { when: 600, from: 200, to: 400, reverse: false },
  ]);
  // an overdub at 150 lands at 350, inside the region
  expect(t.at(150)).toBe(350);
  t.prune(400);
  expect(t.at(150)).toBeNull();
  const r = plan({ loop: true, reverse: true, region: { start: 200, end: 400 } });
  t.start(0, r, 0);
  expect(t.schedule(300, r)).toEqual([{ when: 0, from: 400, to: 200, reverse: true }, { when: 200, from: 400, to: 200, reverse: true }]);
  expect(t.at(50)).toBe(350);
  t.stop();
  expect([t.playing, t.at(50)]).toEqual([false, null]);
});

test('nothing to play: an empty store does not start', () => {
  const t = new Transport(100);
  expect(t.start(0, plan({ length: 0 }), 0)).toBe(false);
  expect(t.schedule(1e9, plan({ length: 0 }))).toEqual([]);
});
