import { describe, expect, test } from 'bun:test';
import { linkwitzRileyFilter } from '../../src/filters/linkwitz_riley_filter.ts';
import { biquadResponse, impulse, noise, response, same, SR } from '../dsp.ts';
import { expectFixture, fixture } from '../vital.ts';
import { jumpScores } from '../click.ts';
import { clickTests } from './clicks.ts';

type Complex = [number, number];
const mul = ([a, b]: Complex, [c, d]: Complex): Complex => [a * c - b * d, a * d + b * c];
const abs = ([a, b]: Complex) => Math.hypot(a, b);

/** The values of c/lib/smooth.h's two-stage glide (dap_smooth2) after a jump from `from` to `to`, in its float
 * arithmetic: per stage a = expf(-1 / (seconds / 2 * rate)), then m = t + a (m - t) and v = m + a (v - m) each sample,
 * both snapped to t together once within `snap` or once a step no longer changes them. */
function glide2(from: number, to: number, seconds: number, snap: number, frames: number, rate = SR): Float64Array {
  const f = Math.fround, a = f(Math.exp(f(-1 / f(f(0.5 * f(seconds)) * rate)))), t = f(to), s = f(snap);
  const out = new Float64Array(frames);
  let m = f(from), v = f(from);
  for (let i = 0; i < frames; i++) {
    if (v !== t || m !== t) {
      const m2 = f(t + f(a * f(m - t))), v2 = f(m2 + f(a * f(v - m2)));
      const land = (Math.abs(f(v2 - t)) <= s && Math.abs(f(m2 - t)) <= s) || (v2 === v && m2 === m);
      [m, v] = land ? [t, t] : [m2, v2];
    }
    out[i] = v;
  }
  return out;
}

/** The bilinear transform of the second-order Butterworth low- and highpass at `hz`, in double: [b, a] each. */
function butterworth(hz: number): { low: [number[], number[]]; high: [number[], number[]] } {
  const w = 1 / Math.tan((Math.PI * hz) / SR);
  const a = [1 + Math.SQRT2 * w + w * w, 2 * (1 - w * w), 1 - Math.SQRT2 * w + w * w];
  return { low: [[1, 2, 1], a], high: [[w * w, -2 * w * w, w * w], a] };
}

describe('linkwitz_riley_filter (Vital port)', () => {
  // Vital's arithmetic in Vital's order, and musl's tanf gives the same coefficients as Apple's at these cutoffs: equal
  // bit for bit. The impulse responses decay below 1e-20 within the recording, where the port flushes its state to
  // zero and Vital keeps computing subnormal values: there they differ by at most 2.4e-19 (measured).
  const cases: [string, number][] = [['impulse_120', 1e-18], ['impulse_2500', 1e-18], ['sweep_1000', 0], ['noise_120', 0]];
  for (const [name, tolerance] of cases)
    test(`${name}: equals Vital's low and high outputs`, async () => {
      const f = fixture('filters/linkwitz_riley_filter', name);
      const y = await linkwitzRileyFilter.render({ sampleRate: SR, input: f.input!, params: f.json.params });
      await expectFixture(y, f, tolerance);
    });

  // Vital's direct-form biquads in float32 lose accuracy at low cutoffs, where the poles sit close to z = 1: the
  // rounding of the coefficients alone moves |low + high| by up to 9.8e-4 at 120 Hz, and the state's rounding adds
  // about 1.3e-4 (measured: worst complex error 1.03e-3, allpass deviation 1.12e-3, 0.01 dB). At 1 kHz the worst
  // error measured 9.7e-6, at 2.5 kHz 3.4e-7.
  const accuracy: [number, number][] = [[120, 2e-3], [1000, 2e-5], [2500, 2e-5]];
  for (const [cutoff, tolerance] of accuracy)
    test(`at ${cutoff} Hz each band is the Butterworth biquad squared, and the bands sum to an allpass`, async () => {
      const x = impulse(8192);
      const [low, , high] = await linkwitzRileyFilter.render({ sampleRate: SR, input: [x, x], params: { cutoff } });
      const { low: lb, high: hb } = butterworth(cutoff);
      for (let hz = 20; hz <= 20000; hz *= 1.05) {
        const l = biquadResponse(lb[0], lb[1], hz), h = biquadResponse(hb[0], hb[1], hz);
        const L = response(low!, hz), H = response(high!, hz);
        const [ll, hh] = [mul(l, l), mul(h, h)];
        expect(abs([L[0] - ll[0], L[1] - ll[1]])).toBeLessThan(tolerance);
        expect(abs([H[0] - hh[0], H[1] - hh[1]])).toBeLessThan(tolerance);
        expect(Math.abs(abs([L[0] + H[0], L[1] + H[1]]) - 1)).toBeLessThan(tolerance);
      }
      // Both bands are half the amplitude (-6.02 dB) at the cutoff.
      expect(Math.abs(abs(response(low!, cutoff)) - 0.5)).toBeLessThan(tolerance);
      expect(Math.abs(abs(response(high!, cutoff)) - 0.5)).toBeLessThan(tolerance);
    });

  test('a cutoff event starts its glide at the next 64-sample boundary', async () => {
    const x = noise(512, 3, 0.5);
    const base = await linkwitzRileyFilter.render({ sampleRate: SR, input: [x, x] });
    const moved = await linkwitzRileyFilter.render({
      sampleRate: SR, input: [x, x], events: [{ frame: 100, param: 'cutoff', value: 5000 }],
    });
    expect(same(moved[0]!.subarray(0, 128), base[0]!.subarray(0, 128))).toBe(true);
    expect(moved[0]![128]).not.toBe(base[0]![128]);
  });

  // From the boundary the cutoff glides in octaves, two one-poles of 5 ms in series (c/lib/smooth.h's dap_smooth2 over
  // 10 ms, c/filters/linkwitz_riley_filter.h), and both bands get Vital's coefficients of the gliding cutoff per sample.
  // Vital's direct-form biquads in double precision, with the values of that float glide, follow both bands within 1e-4
  // of their peak (measured 2.2e-6 on 2026-12-07).
  test('a cutoff jump glides in octaves over 10 ms in two stages, both bands per sample', async () => {
    const x = noise(8192, 8, 0.5), at = 1024, from = 1000, to = 4000;
    const [low, , high] = await linkwitzRileyFilter.render({ sampleRate: SR, input: [x, x], params: { cutoff: from },
      events: [{ frame: 1000, param: 'cutoff', value: to }] });
    const octaves = glide2(Math.log2(from), Math.log2(to), 0.01, 1e-4, x.length - at);
    const state = () => ({ x1: 0, x2: 0, y1: 0, y2: 0 });
    const stages = [state(), state(), state(), state()];
    const tick = (s: ReturnType<typeof state>, v: number, b: number[], a: number[]) => {
      const y = b[0]! * v + b[1]! * s.x1 + b[2]! * s.x2 + a[0]! * s.y1 + a[1]! * s.y2;
      s.x2 = s.x1;
      s.x1 = v;
      s.y2 = s.y1;
      s.y1 = y;
      return y;
    };
    let worst = 0, peak = 0;
    for (let i = 0; i < x.length; i++) {
      const hz = i < at ? from : 2 ** octaves[i - at]!;
      const w = 1 / Math.tan((Math.PI * hz) / SR), m = 1 / (1 + Math.SQRT2 * w + w * w);
      const a = [-2 * (1 - w * w) * m, -(1 - Math.SQRT2 * w + w * w) * m];
      const l = tick(stages[1]!, tick(stages[0]!, x[i]!, [m, 2 * m, m], a), [m, 2 * m, m], a);
      const h = tick(stages[3]!, tick(stages[2]!, x[i]!, [w * w * m, -2 * w * w * m, w * w * m], a), [w * w * m, -2 * w * w * m, w * w * m], a);
      worst = Math.max(worst, Math.abs(low![i]! - l), Math.abs(high![i]! - h));
      peak = Math.max(peak, Math.abs(l), Math.abs(h));
    }
    expect(worst / peak).toBeLessThan(1e-4);
  });

  // The one-pole glide this replaced started at its steepest slope, which stepped the high band: a jump from the default
  // to 20 kHz scored 7.45 on output 2 (tests/clicks.test.ts, 2026-12-06); the two-stage glide starts flat (1.69 measured
  // 2026-12-07). Every case of tests/clicks.test.ts, as jumpScores scores them.
  test('cutoff jumps and 100 ms turns score below 3 on all four outputs (jumpScores)', async () => {
    const at = (u: number) => 20 + u * (20000 - 20);
    for (const [from, to] of [[1000, at(0)], [1000, at(0.25)], [1000, at(0.75)], [1000, at(1)], [at(0), at(1)], [at(1), at(0)]]) {
      const { jump, turn } = await jumpScores(linkwitzRileyFilter, 'cutoff', from!, to!);
      expect({ from, to, jump: jump < 3, turn: turn < 3 }).toEqual({ from, to, jump: true, turn: true });
    }
  });
});

describe('linkwitz_riley_filter: parameter jumps', () => clickTests(linkwitzRileyFilter, ['cutoff']));
