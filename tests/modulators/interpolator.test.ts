import { describe, expect, test } from 'bun:test';
import { interpolator } from '../../src/modulators/interpolator.ts';
import { SR } from '../dsp.ts';

/** The header's glide in double: f(u) = (1 - e^(-k u)) / (1 - e^(-k)), k = 8 curve, straight below |k| 1e-4. */
const shape = (u: number, curve: number) => { const k = 8 * curve; return Math.abs(k) < 1e-4 ? u : (1 - Math.exp(-k * u)) / (1 - Math.exp(-k)); };
const render = (params: Record<string, number>, events: { frame: number; param: string; value: number }[] = [], frames = SR) =>
  interpolator.render({ sampleRate: SR, frames, params, events }).then(([y]) => y!);

// Requested 2026-12-07: an interpolator for automation, gliding to each new value along a curve the card's chart edits.
describe('interpolator', () => {
  test('the first value is where it starts, without a glide from 0', async () => {
    const y = await render({ value: 33 });
    expect(y.every((v) => v === 33)).toBe(true);
  });

  test('a new value glides along the chart\'s shape over time seconds and then holds it exactly', async () => {
    for (const curve of [0, 0.5, -1, 1]) {
      const at = 1000, time = 0.25, n = Math.round(time * SR);
      const y = await render({ value: 33, time, curve }, [{ frame: at, param: 'value', value: 80 }]);
      let worst = 0;
      for (let k = 1; k < n; k++) worst = Math.max(worst, Math.abs(y[at + k - 1]! - (33 + 47 * shape(k / n, curve))));
      expect({ curve, worst: worst < 1e-4 }).toEqual({ curve, worst: true });
      expect(y[at - 1]).toBe(33);
      expect(y.subarray(at + n - 1).every((v) => v === 80)).toBe(true);
    }
  });

  test('a change during a glide starts the next one from where the output is: no step', async () => {
    const y = await render({ value: 0, time: 0.1 }, [{ frame: 100, param: 'value', value: 100 }, { frame: 2500, param: 'value', value: -50 }]);
    let step = 0;
    for (let i = 1; i < y.length; i++) step = Math.max(step, Math.abs(y[i]! - y[i - 1]!));
    expect(step).toBeLessThan((150 / (0.1 * SR)) * 1.0001); // never more than one straight step of the larger glide
    expect(y[2499]! > 0 && y[2499]! < 100).toBe(true);
    expect(y.at(-1)).toBe(-50);
  });

  test('time 0 jumps; time and curve apply to the next glide; the same value again changes nothing', async () => {
    expect((await render({ value: 1, time: 0 }, [{ frame: 10, param: 'value', value: 2 }]))[10]).toBe(2);
    const y = await render({ value: 0, time: 0.1 }, [{ frame: 10, param: 'value', value: 10 }, { frame: 20, param: 'time', value: 1 }, { frame: 30, param: 'value', value: 10 }]);
    expect(y[10 + 0.1 * SR - 1]).toBe(10); // the running glide kept its 0.1 s, and the repeated value did not restart it
  });

  test('a reset ends a glide at its target; a value on the reset\'s frame is taken at once, a later one glides', async () => {
    const run = (events: { frame: number; param?: string; value?: number; reset?: boolean }[]) => interpolator.render({ sampleRate: SR, frames: 400, params: { value: 0, time: 1 }, events: [{ frame: 100, param: 'value', value: 50 }, ...events] as never }).then(([y]) => y!);
    const ended = await run([{ frame: 200, reset: true }]);
    expect(ended[150]! > 0 && ended[150]! < 50).toBe(true);
    expect([ended[199]! < 50, ended[200], ended[399]]).toEqual([true, 50, 50]);
    const jumped = await run([{ frame: 200, reset: true }, { frame: 200, param: 'value', value: 7 }]);
    expect([jumped[200], jumped[399]]).toEqual([7, 7]);
    const glides = await run([{ frame: 200, reset: true }, { frame: 300, param: 'value', value: 7 }]);
    expect(glides[300]! < 50 && glides[300]! > 7).toBe(true);
  });
});
