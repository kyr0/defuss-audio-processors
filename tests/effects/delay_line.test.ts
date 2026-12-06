import { describe, expect, test } from 'bun:test';
import { delayLine } from '../../src/effects/delay_line.ts';
import { clickScore } from '../click.ts';
import { noise, response, same, sine, SR } from '../dsp.ts';

describe('delay', () => {
  test('a time of a whole number of samples delays the input exactly', async () => {
    const x = noise(4096);
    // 2^-7 s is exact in float32 and 375 samples at 48 kHz; most decimal times are not whole samples in float32.
    const [y] = await delayLine.render({ sampleRate: SR, input: [x], params: { time: 2 ** -7 } });
    expect(same(y!.subarray(375), x.subarray(0, 4096 - 375))).toBe(true);
    expect(y!.subarray(0, 375).every((v) => v === 0)).toBe(true);
  });

  test('a fractional time delays a 1 kHz tone by that fraction', async () => {
    const x = sine(SR / 2, 1000);
    const [y] = await delayLine.render({ sampleRate: SR, input: [x], params: { time: 10.37 / SR } });
    const [yr, yi] = response(y!.subarray(SR / 4), 1000);
    const [xr, xi] = response(x.subarray(SR / 4), 1000);
    const lag = ((Math.atan2(xi, xr) - Math.atan2(yi, yr)) * SR) / (2 * Math.PI * 1000);
    expect(lag).toBeCloseTo(10.37, 2);
    expect(Math.hypot(yr, yi) / Math.hypot(xr, xi)).toBeCloseTo(1, 3);
  });

  test('a time change crossfades the old read into the new one over 10 ms, with a smoothstep', async () => {
    // From 2^-7 s (375 samples) to 2^-6 s (750) at frame 4000: y[n] = a + g (b - a) with a = x[n - 375], b = x[n - 750]
    // and g = 3 t^2 - 2 t^3, t = (n - 4000 + 1) / 480, then x[n - 750] exactly. A second change during the crossfade
    // starts its own crossfade when the first ends, at 4480.
    const x = noise(8000, 3, 0.8), at = 4000;
    const events = [{ frame: at, param: 'time', value: 2 ** -6 }, { frame: at + 100, param: 'time', value: 2 ** -8 }];
    const [y] = await delayLine.render({ sampleRate: SR, input: [x], params: { time: 2 ** -7 }, events: events.slice(0, 1) });
    expect(same(y!.subarray(375, at), x.subarray(0, at - 375))).toBe(true);
    let worst = 0;
    for (let n = at; n < at + 480; n++) {
      const t = (n - at + 1) / 480, g = t * t * (3 - 2 * t), a = x[n - 375]!, b = x[n - 750]!;
      worst = Math.max(worst, Math.abs(y![n]! - (a + g * (b - a))));
    }
    expect(worst).toBeLessThan(1e-6);
    expect(same(y!.subarray(at + 480), x.subarray(at + 480 - 750, 8000 - 750))).toBe(true);
    const [z] = await delayLine.render({ sampleRate: SR, input: [x], params: { time: 2 ** -7 }, events });
    expect(same(z!.subarray(0, at + 480), y!.subarray(0, at + 480))).toBe(true);
    expect(z![at + 480]).not.toBe(y![at + 480]);
    const [fixed] = await delayLine.render({ sampleRate: SR, input: [x], params: { time: 2 ** -8 } });
    expect(same(z!.subarray(at + 960), fixed!.subarray(at + 960))).toBe(true); // reads at 187.5 samples from there
    expect(z![at + 959]).not.toBe(fixed![at + 959]);
  });

  test('a time change reaches the output smoothly: click scores below 3, a jump across the whole line too', async () => {
    // tests/click.ts: from 0.25 s to 15 and 45 s (25% and 75% of the range; the default capacity of 2 s holds them at
    // 2.73 s). The 50 ms glide before the crossfade scored 1979.9 for both: it read the line at up to 50 times its speed.
    for (const target of [15, 45, 0.001, 0.26])
      expect({ target, ok: (await clickScore(delayLine, 'time', target)) < 3 }).toEqual({ target, ok: true });
  });

  test('capacity bounds the time', async () => {
    const x = noise(SR);
    const [y] = await delayLine.render({ sampleRate: SR, input: [x], params: { time: 5 }, capacity: 0.01 });
    const [z] = await delayLine.render({ sampleRate: SR, input: [x], params: { time: 0.01 }, capacity: 0.01 });
    expect(same(y!, z!)).toBe(false); // capacity is rounded up to a power of two, so 5 s clamps beyond 10 ms
    expect(y!.subarray(0, 480).every((v) => v === 0)).toBe(true);
    await expect(delayLine.render({ sampleRate: SR, input: [x], capacity: 61 })).rejects.toThrow(/maxTime/);
  });
});
