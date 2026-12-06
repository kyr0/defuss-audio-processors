import { describe, expect, test } from 'bun:test';
import { copyFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { delay } from '../../src/effects/delay.ts';
import { defineProcessor } from '../../src/processor.ts';
import { compileWasm } from '../cc.ts';
import { clickScore } from '../click.ts';
import { impulse, noise, same, SR } from '../dsp.ts';
import { expectFixture, fixture } from '../vital.ts';

/** The module with time changes gliding as in Vital's recordings (DAP_DELAY_VITAL_CHANGES), copied to its own file,
 * as render() caches modules by URL. */
const vitalBuild = (() => {
  const { wasm, stderr } = compileWasm('wasm/effects/delay.c', ['-msimd128', '-fno-slp-vectorize', '-DNDEBUG',
    '-DDAP_DELAY_VITAL_CHANGES=1']);
  const file = wasm.replace(/delay\.wasm$/, 'delay-vital.wasm');
  copyFileSync(wasm, file);
  return { stderr, processor: defineProcessor({ ...delay.spec, wasm: pathToFileURL(file) }) };
})();

/** A recorded case through the build with Vital's time changes, and through the shipped module when no time changes. */
const replay = async (name: string) => {
  const f = fixture('effects/delay', name);
  const tail = (f.json.frames - f.input![0]!.length) / SR;
  const options = { sampleRate: SR, input: f.input!, params: f.json.params, events: f.json.events, tail };
  const timed = f.json.events.some((e) => e.param.startsWith('frequency') || e.param === 'style');
  return { f, out: await vitalBuild.processor.render(options), shipped: timed ? null : await delay.render(options) };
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
  test('the test build compiles without warnings', () => expect(vitalBuild.stderr).toBe(''));

  for (const name of ['noise', 'burst', 'sine'])
    test(`${name}: equals Vital's output`, async () => {
      const { f, out } = await replay(name);
      await expectFixture(out, f, 0);
    });

  test("impulse: equals Vital's output down to flushed echoes, through the shipped module too", async () => {
    // The port writes values below 1e-20 to the memory as 0 (Wasm has no flush-to-zero mode); Vital keeps them.
    // Measured: equal up to frame 6835, then at most 6.7e-22 apart. The case glides from Vital's initial 2 Hz without
    // a parameter change, which the shipped module glides as Vital does.
    const { f, out, shipped } = await replay('impulse');
    await expectFixture(out, f, 1e-20);
    await expectFixture(shipped!, f, 1e-20);
  });

  test("reset: a reset keeps the control state Vital's hardReset keeps (through the build with Vital's changes)", async () => {
    // tests/runtime.test.ts replays this case for the phaser and reverb ports through the shipped modules; its frequency
    // change at frame 1024 glides in Vital's recording and crossfades in the shipped delay, so it runs here.
    const f = fixture('effects/delay', 'reset');
    const events = f.json.events.map((e) => (e.param === 'reset' ? { frame: e.frame, reset: true as const } : e));
    const tail = (f.json.frames - f.input![0]!.length) / SR;
    await expectFixture(await vitalBuild.processor.render({ sampleRate: SR, input: f.input!, params: f.json.params, events, tail }), f, 0);
  });

  test('a time change crossfades the old read into the new one over 10 ms, with a smoothstep', async () => {
    // Fully wet, unclamped, unfiltered, no feedback: the output is the read. At 2 Hz, Vital's initial frequency, the
    // period is 24,000 exactly; at frame 25,600 (a block boundary) the frequency goes to 4 Hz: y[n] = a + g (b - a),
    // a = x[n - 24001], b = x[n - 12001], g = 3 t^2 - 2 t^3, t = (n - 25600 + 1) / 480, then b exactly. Vital glides
    // instead (the build that replays its recordings).
    const x = noise(40000, 7, 0.8), at = 25600;
    const params = { wet: 1, feedback: 0, style: 6, frequency: 2, frequencyAux: 2 };
    const [y] = await delay.render({ sampleRate: SR, input: [x, x], params, events: [{ frame: at, param: 'frequency', value: 4 }] });
    for (let n = 24001; n < at; n++) expect(y![n]).toBe(x[n - 24001]);
    let worst = 0;
    for (let n = at; n < at + 480; n++) {
      const t = (n - at + 1) / 480, g = t * t * (3 - 2 * t), a = x[n - 24001]!, b = x[n - 12001]!;
      worst = Math.max(worst, Math.abs(y![n]! - (a + g * (b - a))));
    }
    expect(worst).toBeLessThan(1e-6);
    expect(same(y!.subarray(at + 480), x.subarray(at + 480 - 12001, 40000 - 12001))).toBe(true);
  });

  test('a change in the first block after a crossfade starts its own crossfade at once', async () => {
    // To 4 Hz at frame 25,600 (that crossfade ends at 26,080), to 8 Hz at 26,176, the second block after it: the
    // output leaves the render without the second change at 26,176. A build that kept the old period as its target
    // after a crossfade ran a second, silent crossfade from 26,112 and made this change wait for the first block after
    // its end (measured on 2026-12-06: 26,624).
    const x = noise(40000, 7, 0.8), params = { wet: 1, feedback: 0, style: 6, frequency: 2, frequencyAux: 2 };
    const first = { frame: 25600, param: 'frequency', value: 4 };
    const [one] = await delay.render({ sampleRate: SR, input: [x, x], params, events: [first] });
    const [two] = await delay.render({ sampleRate: SR, input: [x, x], params, events: [first, { frame: 26176, param: 'frequency', value: 8 }] });
    expect(two!.findIndex((v, n) => v !== one![n])).toBe(26176);
  });

  test('time changes reach the output smoothly: click scores below 3', async () => {
    // tests/click.ts: frequency to 25% and 75% of its range (5000 and 15000 Hz) and to both ends, frequencyAux in the
    // stereo style, and style changes, which move the right channel's time. Vital's glide scored the frequency at
    // 2008.9 and 1876.4: it read the line at up to 95 times its speed.
    const jumps: [string, number, Record<string, number>][] = [
      ['frequency', 5000.0075, {}], ['frequency', 15000.0025, {}], ['frequency', 0.01, {}], ['frequency', 20000, {}],
      ['frequencyAux', 5000, { style: 1 }], ['frequencyAux', 0.5, { style: 2 }], ['style', 1, { frequencyAux: 7 }],
      ['style', 3, { frequencyAux: 7 }],
    ];
    for (const [name, target, params] of jumps)
      expect({ name, target, ok: (await clickScore(delay, name, target, params)) < 3 }).toEqual({ name, target, ok: true });
  });

  test('without time changes the module computes what the build with Vital\'s changes computes', async () => {
    const input = [noise(30000, 1, 0.5), noise(30000, 2, 0.5)];
    for (const style of [0, 1, 2, 3, 4, 5, 6]) {
      const options = { sampleRate: SR, input, params: { style, frequency: 30, frequencyAux: 45, feedback: 0.7 },
        events: [{ frame: 9000, param: 'feedback', value: -0.4 }, { frame: 15000, reset: true as const }] };
      const a = await delay.render(options), b = await vitalBuild.processor.render(options);
      expect({ style, same: a.every((y, c) => same(y, b[c]!)) }).toEqual({ style, same: true });
    }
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
