// The shape views of tape_stop and transient_shaper (site/previews.ts), requested 2026-12-06.
import { describe, expect, test } from 'bun:test';
import { tapeStop } from '../../src/effects/tape_stop.ts';
import { transientShaper } from '../../src/effects/transient_shaper.ts';
import { tapeSpeed, transientHit } from '../../src/ui/previews.ts';
import { SR } from '../dsp.ts';

describe('shape views', () => {
  // The ramp f of the header: u^q at curve >= 0, 1 - (1 - u)^q below, q = 4^|curve| (since 2026-12-07; u^p with p < 1
  // stepped the rate on a ramp's first sample).
  test("tape_stop's view is the rate model of its header: 1 - f(u) through the stop, f(u) through the start", async () => {
    for (const curve of [-1, 0, 1]) {
      const stop = 0.5, start = 0.25, q = 4 ** Math.abs(curve), f = (u: number) => (curve < 0 ? 1 - (1 - u) ** q : u ** q);
      const y = await tapeSpeed(tapeStop, { stopTime: stop, startTime: start, curve }, SR, Infinity);
      const s0 = Math.round(0.1 * SR), e0 = Math.round((0.1 + stop + 0.2) * SR), N = Math.round(stop * SR), M = Math.round(start * SR);
      let worst = 0;
      for (let n = 0; n < N; n += 7) worst = Math.max(worst, Math.abs(y[s0 + n]! - (1 - f(n / N))));
      for (let n = 0; n < M; n += 7) worst = Math.max(worst, Math.abs(y[e0 + n]! - f(n / M)));
      expect(`curve ${curve}: ${worst < 2e-3}`).toBe(`curve ${curve}: true`);
      expect(y[s0 - 1]).toBe(1);
      expect(y[s0 + N + 10]).toBe(0);
      expect(y.length).toBe(e0 + M);
    }
  });

  test("transient_shaper's view: the defaults pass the hit, attack lifts its start, sustain its tail", async () => {
    // 5 ms blocks: block 10 holds the onset (50 ms), block 60 the tail (300 ms)
    const [x, same] = await transientHit(transientShaper, {}, SR);
    expect(Math.max(...x.map((v, i) => Math.abs(v - same[i]!)))).toBeLessThan(0.01);
    const [, punch] = await transientHit(transientShaper, { attack: 1 }, SR);
    const [, tail] = await transientHit(transientShaper, { sustain: 1 }, SR);
    expect(punch[10]! - x[10]!).toBeGreaterThan(3);
    expect(tail[60]! - x[60]!).toBeGreaterThan(3);
  });
});
