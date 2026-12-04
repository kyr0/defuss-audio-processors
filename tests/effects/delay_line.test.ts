import { describe, expect, test } from 'bun:test';
import { delayLine } from '../../src/effects/delay_line.ts';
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

  test('a time change glides: the output of a tone never jumps', async () => {
    const x = sine(SR, 440);
    const [y] = await delayLine.render({
      sampleRate: SR, input: [x], params: { time: 0.1 }, events: [{ frame: SR / 2, param: 'time', value: 0.2 }],
    });
    // A glide plays the tone at most 3x faster (the one-pole's initial slope is 2 samples per sample); a jump in the read
    // position would show a full-scale step.
    let step = 0;
    for (let i = SR / 2; i < SR; i++) step = Math.max(step, Math.abs(y![i]! - y![i - 1]!));
    expect(step).toBeLessThan(3.1 * 2 * Math.sin((Math.PI * 440) / SR));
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
