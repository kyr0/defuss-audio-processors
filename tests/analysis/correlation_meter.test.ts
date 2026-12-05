import { describe, expect, test } from 'bun:test';
import { correlationMeter } from '../../src/analysis/correlation_meter.ts';
import { noise, SR } from '../dsp.ts';

const f = Math.fround;
const coefficient = (time: number, sampleRate = SR) => -Math.expm1(-1 / (f(time) * sampleRate));

/** The meter as c/analysis/correlation_meter.h documents it, in double: the mid and side rounded to float as the
 * header forms them, so a silent channel crosses the floor on the same sample. */
function reference(l: Float32Array, r: Float32Array, time: number): [Float64Array, Float64Array, Float64Array] {
  const b = coefficient(time), e = [0, 0, 0, 0];
  const out: [Float64Array, Float64Array, Float64Array] = [0, 1, 2].map(() => new Float64Array(l.length)) as never;
  const db = (ratio: number) => 10 * Math.log10(Math.min(1e6, ratio >= 1e-6 ? ratio : 1e-6));
  for (let n = 0; n < l.length; n++) {
    const x = l[n]!, y = r[n]!;
    [x, y, f(f(x + y) * 0.5), f(f(x - y) * 0.5)].forEach((v, k) => {
      const next = e[k]! + b * (v * v - e[k]!);
      e[k] = Math.abs(next) < 1e-20 ? 0 : next;
    });
    const [el, er, em, es] = e as [number, number, number, number];
    const quietL = el < 1e-10, quietR = er < 1e-10;
    out[0][n] = quietL || quietR ? 0 : Math.max(-1, Math.min(1, (em - es) / Math.sqrt(el * er)));
    out[1][n] = quietL && quietR ? 0 : db(el / er);
    out[2][n] = quietL && quietR ? -60 : db(es / em);
  }
  return out;
}

const maxError = (a: ArrayLike<number>, b: ArrayLike<number>, from = 0) => {
  let e = 0;
  for (let i = from; i < a.length; i++) e = Math.max(e, Math.abs(a[i]! - b[i]!));
  return e;
};
const all = (x: Float32Array, v: number) => x.every((y) => y === v);
const concat = (...parts: Float32Array[]) => {
  const x = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) x.set(p, (at += p.length) - p.length);
  return x;
};

describe('correlation_meter', () => {
  const x = noise(SR, 21, 0.5);

  test('equal channels read 1, 0 dB and -60 dB; an inverted channel -1, 0 dB and +60 dB, on every sample', async () => {
    const [c1, b1, s1] = await correlationMeter.render({ sampleRate: SR, input: [x, x] });
    expect(all(c1!, 1) && all(b1!, 0) && all(s1!, -60)).toBe(true);
    const [c2, b2, s2] = await correlationMeter.render({ sampleRate: SR, input: [x, x.map((v) => -v)] });
    expect(all(c2!, -1) && all(b2!, 0) && all(s2!, 60)).toBe(true);
  });

  test('independent noise reads a correlation within 0.05 of 0; a left channel twice the right reads +6.02 dB', async () => {
    const long = noise(4 * SR, 31, 0.5), other = noise(4 * SR, 32, 0.5);
    const [c, b, s] = await correlationMeter.render({ sampleRate: SR, input: [long, other] });
    for (let n = 3 * SR; n < 4 * SR; n++) {
      expect(Math.abs(c![n]!)).toBeLessThan(0.05);
      expect(Math.abs(b![n]!)).toBeLessThan(0.2); // equal levels
      expect(Math.abs(s![n]!)).toBeLessThan(0.5); // side and mid carry the same energy
    }
    const [c2, b2, s2] = await correlationMeter.render({ sampleRate: SR, input: [x.map((v) => 2 * v), x] });
    expect(Math.abs(c2!.at(-1)! - 1)).toBeLessThan(1e-5);
    expect(b2!.at(-1)!).toBeCloseTo(20 * Math.log10(2), 4);
    expect(s2!.at(-1)!).toBeCloseTo(10 * Math.log10(0.25 / 2.25), 4); // S = x / 2, M = 3x / 2
  });

  test('every reading follows the documented meter through level steps, a silent channel and silence', async () => {
    const quiet = new Float32Array(SR / 4);
    const l = concat(noise(SR / 2, 41, 0.5), noise(SR / 2, 42, 0.05), noise(SR / 2, 43, 0.3), quiet, quiet, quiet, quiet);
    const mixed = noise(l.length, 44, 0.2).map((v, i) => 0.6 * l[i]! + v);
    const r = concat(mixed.subarray(0, SR), quiet, mixed.subarray(SR + quiet.length));
    for (const time of [0.05, 0.6, 3]) {
      const out = await correlationMeter.render({ sampleRate: SR, input: [l, r], params: { time } });
      const ref = reference(l, r, time);
      expect({ time, correlation: maxError(out[0]!, ref[0]) < 1e-6 }).toEqual({ time, correlation: true });
      expect({ time, balance: maxError(out[1]!, ref[1]) < 1e-5 }).toEqual({ time, balance: true });
      expect({ time, sideMid: maxError(out[2]!, ref[2]) < 1e-5 }).toEqual({ time, sideMid: true });
    }
  });

  test('the averages have the time constant `time`: a right channel switched on reads 1.99 dB one constant later', async () => {
    const sampleRate = 8000;
    for (const time of [0.05, 0.6, 3]) {
      const n0 = Math.round(10 * time * sampleRate), tau = Math.round(f(time) * sampleRate), length = n0 + 2 * tau;
      const l = new Float32Array(length).fill(0.5), r = new Float32Array(length).fill(0.5, n0);
      const [, balance] = await correlationMeter.render({ sampleRate, input: [l, r], params: { time } });
      const a = 1 - coefficient(time, sampleRate);
      // E[L^2] = 0.25 (1 - a^(n + 1)) since sample 0, E[R^2] = 0.25 (1 - a^(j + 1)) since n0.
      const expected = (j: number) => 10 * Math.log10((1 - a ** (n0 + j + 1)) / (1 - a ** (j + 1)));
      for (const j of [0, 10, tau - 1, 2 * tau - 1]) expect(Math.abs(balance![n0 + j]! - expected(j))).toBeLessThan(1e-5);
      expect(balance![n0 + tau - 1]!).toBeCloseTo(10 * Math.log10(1 / (1 - Math.exp(-1))), 2);
    }
  });

  test('silence reads 0, 0 and -60; one silent channel reads correlation 0 and balance +-60', async () => {
    const zero = new Float32Array(SR / 10);
    const [c, b, s] = await correlationMeter.render({ sampleRate: SR, input: [zero, zero] });
    expect(all(c!, 0) && all(b!, 0) && all(s!, -60)).toBe(true);
    const [c1, b1, s1] = await correlationMeter.render({ sampleRate: SR, input: [x, new Float32Array(x.length)] });
    expect(all(c1!, 0) && all(b1!, 60)).toBe(true);
    expect(maxError(s1!, new Float32Array(x.length))).toBeLessThan(1e-5); // S = M = L / 2
    const [c2, b2] = await correlationMeter.render({ sampleRate: SR, input: [new Float32Array(x.length), x] });
    expect(all(c2!, 0) && all(b2!, -60)).toBe(true);
  });
});
