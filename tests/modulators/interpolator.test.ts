import { describe, expect, test } from 'bun:test';
import { interpolator } from '../../src/modulators/interpolator.ts';
import { parameterProducer } from '../../src/producers/parameter_producer.ts';
import { SR } from '../dsp.ts';

/** The header's glide in double: f(u) = (1 - e^(-k u)) / (1 - e^(-k)), k = 8 curve, straight below |k| 1e-4. */
const shape = (u: number, curve: number) => { const k = 8 * curve; return Math.abs(k) < 1e-4 ? u : (1 - Math.exp(-k * u)) / (1 - Math.exp(-k)); };
// with source value the input is ignored: silence
const render = (params: Record<string, number>, events: { frame: number; param: string; value: number }[] = [], frames = SR) =>
  interpolator.render({ sampleRate: SR, input: [new Float32Array(frames)], params, events }).then(([y]) => y!);
/** The input as the target (source 1). */
const follow = (input: Float32Array, params: Record<string, number> = {}, events: { frame: number; param: string; value: number }[] = []) =>
  interpolator.render({ sampleRate: SR, input: [input], params: { source: 1, ...params }, events }).then(([y]) => y!);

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
    const run = (events: { frame: number; param?: string; value?: number; reset?: boolean }[]) => interpolator.render({ sampleRate: SR, input: [new Float32Array(400)], params: { value: 0, time: 1 }, events: [{ frame: 100, param: 'value', value: 50 }, ...events] as never }).then(([y]) => y!);
    const ended = await run([{ frame: 200, reset: true }]);
    expect(ended[150]! > 0 && ended[150]! < 50).toBe(true);
    expect([ended[199]! < 50, ended[200], ended[399]]).toEqual([true, 50, 50]);
    const jumped = await run([{ frame: 200, reset: true }, { frame: 200, param: 'value', value: 7 }]);
    expect([jumped[200], jumped[399]]).toEqual([7, 7]);
    const glides = await run([{ frame: 200, reset: true }, { frame: 300, param: 'value', value: 7 }]);
    expect(glides[300]! < 50 && glides[300]! > 7).toBe(true);
  });

  // Requested 2026-12-07: a parameter_producer feeds the interpolator ("steady input"), one way, through its input.
  test('source input: the first sample is the start, each change glides as a value would, the value waits', async () => {
    const x = new Float32Array(SR).fill(33);
    x.fill(80, 1000);
    const y = await follow(x, { time: 0.25, curve: 0.5, value: -7 });
    const ref = await render({ value: 33, time: 0.25, curve: 0.5 }, [{ frame: 1000, param: 'value', value: 80 }]);
    expect(y[0]).toBe(33);
    expect(Array.from(y)).toEqual(Array.from(ref)); // the same glide as the value parameter's, sample for sample
    // NaN in the input changes nothing
    const z = x.slice();
    z[5000] = NaN;
    expect(Array.from(await follow(z, { time: 0.25, curve: 0.5 }))).toEqual(Array.from(ref));
  });

  test('a parameter_producer\'s steps glide through it without a step, and source value glides back to the value', async () => {
    const [steps] = await parameterProducer.render({ sampleRate: SR, frames: SR * 2, params: { from: 3, to: 4, bpm: 120, division: 13 } });
    const changes = steps!.reduce((n, v, i) => n + (i > 0 && v !== steps![i - 1] ? 1 : 0), 0);
    expect(changes).toBeGreaterThan(4);
    const time = 0.05, y = await follow(steps!, { time });
    let jump = 0;
    for (let i = 1; i < y.length; i++) jump = Math.max(jump, Math.abs(y[i]! - y[i - 1]!));
    expect(jump).toBeLessThan(1 / (time * SR) + 1e-6); // one straight step of a glide by 1 (plus float32 rounding near 4), never the 1 itself
    expect(y.some((v) => v > 3.4 && v < 3.6)).toBe(true);
    const back = await follow(steps!, { time, value: 10 }, [{ frame: SR, param: 'source', value: 0 }]);
    expect([back[SR]! < 10, back.at(-1)]).toEqual([true, 10]);
  });
});
