import { expect, test } from 'bun:test';
import { clampView, fit, follow, label, ticks, timeAt, xOf, zoomAt } from '../../src/ui/recorders/timeline.ts';

// requested 2026-12-09 (plans/2026-12-09_17-05_recorders.md R3, R4): zoom from single samples to the whole take
const audio = { min: 1 / (48000 * 20), duration: 10 };

test('fit shows the whole take; zooming in stops at 20 px a sample; zooming out stops at the whole take', () => {
  const v = fit(audio, 500);
  expect(v).toEqual({ start: 0, perPx: 10 / 500 });
  let z = v;
  for (let k = 0; k < 60; k++) z = zoomAt(z, 0.5, 250, audio, 500);
  expect(z.perPx).toBe(audio.min);
  expect(1 / 48000 / z.perPx).toBeCloseTo(20, 9);
  for (let k = 0; k < 60; k++) z = zoomAt(z, 2, 250, audio, 500);
  expect(z).toEqual(v);
});

test('a zoom keeps the time under the pointer; a pan stays inside the take', () => {
  const v = fit(audio, 500), z = zoomAt(v, 0.25, 100, audio, 500);
  expect(timeAt(z, 100)).toBeCloseTo(timeAt(v, 100), 12);
  expect(xOf(z, timeAt(z, 321))).toBeCloseTo(321, 9);
  expect(clampView({ start: -3, perPx: z.perPx }, audio, 500).start).toBe(0);
  expect(clampView({ start: 99, perPx: z.perPx }, audio, 500).start).toBeCloseTo(10 - 500 * z.perPx, 12);
});

test('following a growing take puts its newest second at the right edge', () => {
  const v = follow({ start: 0, perPx: 0.001 }, { min: audio.min, duration: 3 }, 500);
  expect(v.start).toBeCloseTo(2.5, 12);
  // shorter than the chart: from 0
  expect(follow({ start: 1, perPx: 0.001 }, { min: audio.min, duration: 0.2 }, 500).start).toBe(0);
});

test('ticks keep their labels apart and read in the step\'s unit', () => {
  const { step, at } = ticks({ start: 0, perPx: 10 / 500 }, 500);
  expect(step).toBe(2);
  expect(at).toEqual([0, 2, 4, 6, 8, 10]);
  expect(ticks({ start: 1, perPx: 1 / (48000 * 20) }, 500).step).toBe(1e-4);
  expect([label(65, 5), label(4, 2), label(0.25, 0.05), label(0.0125, 5e-3), label(4e-5, 1e-5), label(1.6592, 1e-4), label(2.5, 0.5), label(0, 0.5)]).toEqual(['1:05', '4 s', '250 ms', '12.5 ms', '40 µs', '1.6592 s', '2.5 s', '0.0 s']);
});
