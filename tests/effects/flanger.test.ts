import { describe, expect, test } from 'bun:test';
import { flanger } from '../../src/effects/flanger.ts';
import { response, SR } from '../dsp.ts';
import { expectFixture, fixture, runCase } from '../vital.ts';

const { spec } = flanger;

const replay = async (name: string) => {
  const f = fixture('effects/flanger', name);
  const tail = (f.json.frames - f.input![0]!.length) / SR;
  return { f, out: await flanger.render({ sampleRate: SR, input: f.input!, params: f.json.params, events: f.json.events, tail }) };
};

/** Vital's utils::midiNoteToFrequency in double. */
const hz = (note: number) => 8.1757989156 * 2 ** (note / 12);

describe('flanger (Vital port)', () => {
  // Vital's arithmetic in Vital's order on Vital's StereoDelay; libm only in powf (the center note's frequency), which
  // agrees on these cases: equal bit for bit, including feedback 1 into the hard tanh.
  for (const name of ['noise', 'sweep'])
    test(`${name}: equals Vital's output`, async () => {
      const { f, out } = await replay(name);
      await expectFixture(out, f, 0);
    });

  test("burst: equals Vital's output through a reset", async () => {
    // render() takes no reset event, so the case runs on the module's exports in the oracle's 64-sample blocks.
    const f = fixture('effects/flanger', 'burst');
    const input = f.input!.map((c) => Float32Array.from({ length: f.json.frames }, (_, i) => c[i] ?? 0));
    await expectFixture(runCase(spec, await flanger.load(), { ...f, input }), f, 0);
  });

  // Depth 0 holds the delay at 1 / f(center): at note 64, 3.0337 ms, a period of P = 145.62 samples, and the echo
  // arrives P + 1 samples after its input. An equal mix without feedback is 1 + z^-(P + 1) up to the interpolation,
  // so it nulls the odd multiples of rate / (2 (P + 1)): 163.69, 491.06 and 818.43 Hz. A delay of P samples alone would
  // put them 0.69% higher. The impulse comes a second in, after the period's glide from Vital's initial 2 Hz.
  const settled = async (params: Record<string, number>) => {
    const x = new Float32Array(SR + 4096);
    x[SR] = 0.5; // inside hardTanh's linear range (+-0.66)
    const [l] = await flanger.render({ sampleRate: SR, input: [x, x], params: { modDepth: 0, wet: 0.5, ...params } });
    return l!.subarray(SR).map((v) => v / 0.5);
  };
  const magnitude = (ir: Float32Array, f: number) => Math.hypot(...response(ir, f));

  test('a fixed delay nulls the odd multiples of rate / (2 (period + 1))', async () => {
    const ir = await settled({ feedback: 0 });
    const period = SR / hz(64);
    for (const k of [0, 1, 2]) {
      const notch = ((2 * k + 1) * SR) / (2 * (period + 1));
      let best = notch, least = Infinity;
      for (let f = notch * 0.99; f <= notch * 1.01; f += notch * 1e-4) {
        const m = magnitude(ir, f);
        if (m < least) [least, best] = [m, f];
      }
      // Measured: on the prediction to the 1e-4 search grid, depths 2.0e-6, 7.5e-6 and 1.8e-5.
      expect(Math.abs(best / notch - 1)).toBeLessThan(2e-4);
      expect(least).toBeLessThan(1e-4); // against 1.416 between the notches
      expect(Math.abs(magnitude(ir, (k * SR) / (period + 1) + (k ? 0 : 1)) - 1.416)).toBeLessThan(0.01);
    }
  });

  test('positive feedback puts resonant peaks at the multiples of rate / (period + 1)', async () => {
    // (g + (g - 0.5 g) z^-D) / (1 - 0.5 z^-D) with g = 0.708: 2 g (1 - 0.25) / 0.5 = 2.12 at the peaks.
    const ir = await settled({ feedback: 0.5 });
    const period = SR / hz(64);
    for (const k of [1, 2, 3]) {
      const peak = (k * SR) / (period + 1);
      let best = peak, most = 0;
      for (let f = peak * 0.99; f <= peak * 1.01; f += peak * 1e-4) {
        const m = magnitude(ir, f);
        if (m > most) [most, best] = [m, f];
      }
      expect(Math.abs(best / peak - 1)).toBeLessThan(2e-4);
      expect(Math.abs(most - 2.12)).toBeLessThan(0.01); // measured 2.1240
    }
  });

  test('the triangle LFO sweeps the delay from 0.5 ms to 0.5 ms + (1 / f(center) - 0.5 ms) (1 + modDepth)', async () => {
    // Full depth at 1/32 Hz, channels in phase: phase 1/4 (8 s) is the longest delay, 2 * 3.0337 - 0.5 = 5.5674 ms
    // (267.2 samples), phase 3/4 (24 s) the shortest, 0.5 ms (24 samples). Clicks every 1024 samples; the slow sweep
    // keeps the period's 20 ms glide from rounding the triangle's corners.
    const spacing = 1024, frames = 25 * SR;
    const x = new Float32Array(frames);
    for (let t = SR; t < frames - spacing; t += spacing) x[t] = 0.5;
    const [l] = await flanger.render({
      sampleRate: SR, input: [x, x], params: { modDepth: 1, frequency: 1 / 32, feedback: 0, phaseOffset: 0 },
    });
    const arrivals: [number, number][] = [];
    for (let t = SR; t < frames - spacing; t += spacing) {
      let best = t + 10;
      for (let i = t + 10; i < t + 300; i++) if (l![i]! > l![best]!) best = i;
      arrivals.push([t / SR, best - t]);
    }
    const longest = arrivals.reduce((a, b) => (b[1] > a[1] ? b : a));
    const shortest = arrivals.reduce((a, b) => (b[1] < a[1] ? b : a));
    const max = SR * (2 / hz(64) - 0.0005) + 1, min = SR * 0.0005 + 1;
    expect(Math.abs(longest[1] - max)).toBeLessThan(1);
    expect(Math.abs(shortest[1] - min)).toBeLessThan(1);
    expect(Math.abs(longest[0] - 8)).toBeLessThan(0.2);
    expect(Math.abs(shortest[0] - 24)).toBeLessThan(0.2);
  });
});
