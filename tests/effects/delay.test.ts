import { describe, expect, test } from 'bun:test';
import { delay } from '../../src/effects/delay.ts';
import { impulse, SR } from '../dsp.ts';
import { expectFixture, fixture } from '../vital.ts';

const replay = async (name: string) => {
  const f = fixture('effects/delay', name);
  const tail = (f.json.frames - f.input![0]!.length) / SR;
  return { f, out: await delay.render({ sampleRate: SR, input: f.input!, params: f.json.params, events: f.json.events, tail }) };
};

/** Indices and values of the samples with |y| above `floor`. */
const spikes = (y: Float32Array, floor = 1e-6) => {
  const at: [number, number][] = [];
  y.forEach((v, i) => Math.abs(v) > floor && at.push([i, v]));
  return at;
};

describe('delay (Vital port)', () => {
  // Vital's arithmetic in Vital's order, libm only in the filter coefficients (powf, tanf), which agree here: equal
  // bit for bit, every style included.
  for (const name of ['noise', 'burst', 'sine'])
    test(`${name}: equals Vital's output`, async () => {
      const { f, out } = await replay(name);
      await expectFixture(out, f, 0);
    });

  test("impulse: equals Vital's output down to flushed echoes", async () => {
    // The port writes values below 1e-20 to the memory as 0 (Wasm has no flush-to-zero mode); Vital keeps them.
    // Measured: equal up to frame 6835, then at most 6.7e-22 apart.
    const { f, out } = await replay('impulse');
    await expectFixture(out, f, 1e-20);
  });

  // An impulse after the period has settled, fully wet (the dry gain is 0), unclamped and unfiltered.
  const echoes = async (params: Record<string, number>, at: number, frames: number, capacity?: number) => {
    const x = impulse(frames, at);
    return delay.render({ sampleRate: SR, input: [x, x], params: { wet: 1, feedback: 0, style: 6, ...params }, capacity });
  };

  test('an echo arrives sampleRate / frequency + 1 samples after its input', async () => {
    // 2 Hz is Vital's initial frequency, so nothing glides; the period halves its distance to 24,000 per block and
    // reaches it exactly, where Catmull-Rom reads a stored sample unchanged.
    const [l, r] = await echoes({ frequency: 2, frequencyAux: 2 }, 4096, 4096 + 24001 + 100);
    expect(spikes(l!)).toEqual([[4096 + 24001, 1]]);
    expect(spikes(r!)).toEqual([[4096 + 24001, 1]]);
  });

  test('after the 20 ms glide, a frequency of 8 Hz delays by 6000 + 1 samples', async () => {
    // From 2 Hz the frequency closes 1 - 2^(-64 / 960) of the gap per block; a second later it sits within one float
    // step of 8 Hz, so the read lies within 1e-3 of a whole sample.
    const [l] = await echoes({ frequency: 8 }, SR, SR + 6200);
    const peak = spikes(l!, 0.01);
    expect(peak.length).toBe(1);
    expect(peak[0]![0]).toBe(SR + 6001);
    expect(peak[0]![1]).toBeGreaterThan(0.999);
  });

  test('feedback repeats the echo every period + 1 samples, scaled by the feedback each time', async () => {
    const [l] = await echoes({ frequency: 2, feedback: -0.5 }, 4096, 4096 + 3 * 24001 + 100);
    expect(spikes(l!)).toEqual([[4096 + 24001, 1], [4096 + 2 * 24001, -0.5], [4096 + 3 * 24001, 0.25]]);
  });

  // The filtered styles' band (1 Hz to 21.8 kHz at spread 1) spreads an echo: its lowpass, whose pole is negative at
  // that cutoff, splits an impulse into about 0.67, 0.44, -0.15, ... from the arrival on, and its 1 Hz highpass
  // leaves a long tail of about -1e-4 per sample. The largest sample marks the arrival; levels are sums over 17
  // samples around it.
  const argmax = (y: Float32Array) => y.reduce((best, v, i) => (v > y[best]! ? i : best), 0);
  const sum = (y: Float32Array, arrival: number) => y.subarray(arrival - 8, arrival + 9).reduce((a, v) => a + v, 0);

  test('stereo style delays the right channel by frequencyAux', async () => {
    const [l, r] = await echoes({ frequency: 2, frequencyAux: 2, style: 1, filterSpread: 1 }, 4096, 4096 + 24101);
    const [l2, r2] = await echoes({ frequency: 2, frequencyAux: 8, style: 1, filterSpread: 1 }, SR, SR + 6200);
    expect([argmax(l!), argmax(r!), argmax(r2!)]).toEqual([4096 + 24001, 4096 + 24001, SR + 6001]);
    expect(l2!.every((v) => v === 0)).toBe(true); // the left echo is 24,001 samples away
  });

  test('the memory is the capacity rounded up to a power of two of samples, and the period stops 3 short of it', async () => {
    // 0.1 s at 48 kHz asks for 4,800 samples and gets 8,192, so the longest period is 8,189: a frequency of 0.01 Hz
    // (4.8 million samples) delays by 8,190.
    const [l] = await echoes({ frequency: 0.01 }, 4096, 4096 + 8290, 0.1);
    expect(spikes(l!)).toEqual([[4096 + 8190, 1]]);
  });

  test('ping-pong sums the input to mono and alternates the echo right, left, right at the feedback per round trip', async () => {
    const x = impulse(4096 + 3 * 24001 + 200, 4096);
    const silent = new Float32Array(x.length);
    const [l, r] = await delay.render({
      sampleRate: SR, input: [x, silent], params: { wet: 1, frequency: 2, frequencyAux: 2, feedback: 0.5, style: 2 },
    });
    const echo = (y: Float32Array, k: number) => sum(y, 4096 + k * 24001);
    // The mono sum is (L + R) / sqrt 2; the band passes it with unity gain within the highpass leakage. The left line
    // is silent until the first echo crosses over; the right one then holds only that echo's highpass tail.
    expect(Math.abs(echo(r!, 1) - Math.SQRT1_2)).toBeLessThan(2e-3);
    expect(echo(l!, 1)).toBe(0);
    expect(Math.abs(echo(l!, 2) - Math.SQRT1_2)).toBeLessThan(2e-3);
    expect(Math.abs(echo(r!, 2))).toBeLessThan(1e-3);
    expect(Math.abs(echo(r!, 3) - 0.5 * Math.SQRT1_2)).toBeLessThan(2e-3);
  });
});
