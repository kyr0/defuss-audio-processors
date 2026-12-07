import { describe, expect, test } from 'bun:test';
import { tapeStop } from '../../src/effects/tape_stop.ts';
import { noise, same, sine, SR } from '../dsp.ts';

interface Settings { stopTime: number; startTime: number; curve: number }
const DEFAULTS: Settings = { stopTime: 0.5, startTime: 0.25, curve: 0 };
const f = Math.fround;

/** Lengths and the curve's exponent as the header computes them from float parameters. */
const slowLength = (s: Settings) => Math.max(1, Math.floor(f(s.stopTime) * SR + 0.5));
const spinLength = (s: Settings, rate = 0) => Math.floor(f(s.startTime) * SR * (1 - rate) + 0.5);
const X = Math.max(1, Math.floor(0.02 * SR + 0.5)); // the crossfade: 960 samples
const exponent = (s: Settings) => 4 ** f(s.curve);
/** The ramps' shape at a curve: f(u) = u^p from curve 0 up, 1 - (1 - u)^q with q = 4^-curve below it; returns f, 1 - f
 * and u minus the integral of f from 0 to u, which drives the lag. */
const shape = (curve: number, u: number): [number, number, number] => {
  const e = 4 ** Math.abs(f(curve)), h = (1 - u) ** e;
  return f(curve) < 0 ? [1 - h, h, (1 - (1 - u) * h) / (e + 1)] : [u ** e, 1 - u ** e, u - (u * u ** e) / (e + 1)];
};

/** The tape stop of c/effects/tape_stop.h in double: output, plus the lag and rate of every slowdown and spin-up
 * sample and the head gain of every crossfade sample (NaN elsewhere). `events` are [frame, stop] pairs; `stop0` is
 * the stop value before the first sample. */
function model(x: Float32Array, events: [number, number][], s: Settings, stop0 = 0) {
  const n0 = x.length, y = new Float64Array(n0);
  const lags = new Float64Array(n0).fill(NaN), rates = new Float64Array(n0).fill(NaN), heads = new Float64Array(n0).fill(NaN);
  let stop = stop0, state = stop0 ? 'stopped' : 'play', pending = false, k = 0, n = 0, lag0 = 0, rate0 = 0, curve = 0;
  const at = (kk: number): [number, number] => {
    if (state === 'fade') return [lag0 + kk * (1 - rate0), rate0];
    const u = kk / n, [fu, h, g] = shape(curve, u);
    if (state === 'slow') return [lag0 + n * (u - rate0 * g), rate0 * h];
    return [lag0 + n * (1 - rate0) * g, rate0 + (1 - rate0) * fu];
  };
  const begin = (next: string, lag: number, rate: number) => {
    [state, k, lag0, rate0, pending, curve] = [next, 0, lag, rate, false, s.curve];
    if (next === 'slow') n = slowLength(s);
    if (next === 'spin' && !(n = spinLength(s, rate))) state = 'fade';
    if (state === 'fade') n = X;
  };
  const X_ = (i: number) => (i >= 0 ? x[i]! : 0);
  const read = (i: number, lag: number) => {
    const ii = Math.floor(lag), t = lag - ii, r = i - ii;
    const [x0, x1, x2] = [X_(r), X_(r - 1), X_(r - 2)];
    const xm1 = ii ? X_(r + 1) : 2 * x0 - x1;
    const c1 = 0.5 * (x1 - xm1), c2 = xm1 - 2.5 * x0 + 2 * x1 - 0.5 * x2, c3 = 0.5 * (x2 - xm1) + 1.5 * (x0 - x1);
    return ((c3 * t + c2) * t + c1) * t + x0;
  };
  let e = 0;
  for (let i = 0; i < n0; i++) {
    for (; e < events.length && events[e]![0] === i; e++) {
      const next = events[e]![1];
      if (next === stop) continue;
      stop = next;
      if (i === 0) state = stop ? 'stopped' : 'play';
      else if (state === 'fade') pending = !!stop;
      else if (stop && state === 'play') begin('slow', 0, 1);
      else if (stop && state === 'spin') begin('slow', ...at(k));
      else if (!stop && state === 'stopped') begin('spin', 0, 0);
      else if (!stop && state === 'slow') begin('spin', ...at(k));
    }
    if (state === 'play') y[i] = x[i]!;
    else if (state !== 'stopped') {
      const fade = state === 'fade', v = (0.5 * Math.PI * (k + 0.5)) / n;
      const [head, live] = fade ? [Math.cos(v), Math.sin(v)] : [1, 0];
      const [l, rate] = at(k++), lag = Math.max(0, l);
      if (fade) heads[i] = head * rate;
      else [lags[i], rates[i]] = [lag, rate];
      y[i] = head * rate * read(i, lag) + live * x[i]!;
      if (k === n) {
        if (state === 'slow') state = 'stopped';
        else if (state === 'spin') begin('fade', at(n)[0], 1);
        else if (pending) begin('slow', 0, 1);
        else state = 'play';
      }
    }
  }
  return { y, lags, rates, heads };
}

const events = (...pairs: [number, number][]) => pairs.map(([frame, value]) => ({ frame, param: 'stop', value }));
const maxError = (a: ArrayLike<number>, b: ArrayLike<number>) => {
  let m = 0;
  for (let i = 0; i < a.length; i++) m = Math.max(m, Math.abs(a[i]! - b[i]!));
  return m;
};
const allZero = (y: Float32Array, from: number, to: number) => y.subarray(from, to).every((v) => v === 0);
/** True when y equals x bit for bit from `from` on, and not from `from - 1` on. */
const backFrom = (y: Float32Array, x: Float32Array, from: number) => same(y.subarray(from), x.subarray(from)) && !same(y.subarray(from - 1), x.subarray(from - 1));

describe('tape_stop', () => {
  test('play passes the input bit for bit, before a stop and from M + X samples after a start', async () => {
    const x = noise(SR, 3, 0.5);
    const [plain] = await tapeStop.render({ sampleRate: SR, input: [x] });
    expect(same(plain!, x)).toBe(true);
    const s = { ...DEFAULTS, stopTime: 0.1, startTime: 0.05 };
    const [y] = await tapeStop.render({ sampleRate: SR, input: [x], params: { ...s }, events: events([10000, 1], [20000, 0]) });
    expect(same(y!.subarray(0, 10000), x.subarray(0, 10000))).toBe(true);
    expect(backFrom(y!, x, 20000 + spinLength(s) + X)).toBe(true);
  });

  test('a stop follows the model and is silent from N samples after the event on, not before', async () => {
    const x = noise(2 * SR, 5, 0.5);
    for (const curve of [-1, 0, 1])
      for (const stopTime of [0.05, 0.5, 1.3]) {
        const s = { ...DEFAULTS, stopTime, curve };
        const at = 4321, N = slowLength(s);
        const [y] = await tapeStop.render({ sampleRate: SR, input: [x], params: { ...s }, events: events([at, 1]) });
        const ref = model(x, [[at, 1]], s);
        expect({ curve, stopTime, error: maxError(y!, ref.y) < 1e-6 }).toEqual({ curve, stopTime, error: true });
        expect(same(y!.subarray(0, at), x.subarray(0, at))).toBe(true);
        expect(y![at]).toBe(x[at]!); // lag 0, rate 1 on the event's sample
        expect(allZero(y!, at + N, y!.length)).toBe(true);
        expect(y![at + N - 1]).not.toBe(0);
      }
  });

  test('a start from stopped follows the model, rises to rate 1 without exceeding it, and crossfades onto the input', async () => {
    const x = noise(3 * SR, 7, 0.5);
    for (const curve of [-1, 0, 1])
      for (const startTime of [0.01, 0.25, 2]) {
        const s = { ...DEFAULTS, startTime, curve };
        const at = 3000, M = spinLength(s);
        const [y] = await tapeStop.render({ sampleRate: SR, input: [x], params: { ...s, stop: 1 }, events: events([at, 0]) });
        const ref = model(x, [[at, 0]], s, 1);
        expect(allZero(y!, 0, at + 1)).toBe(true); // stopped, then rate 0 on the event's sample
        expect({ curve, startTime, error: maxError(y!, ref.y) < 1e-6 }).toEqual({ curve, startTime, error: true });
        expect({ curve, startTime, back: backFrom(y!, x, at + M + X) }).toEqual({ curve, startTime, back: true });
        const rates = ref.rates.subarray(at, at + M);
        expect(rates.every((r, k) => r <= 1 && (k === 0 || r >= rates[k - 1]!))).toBe(true); // rises, never above 1
      }
  });

  test('a linear ramp reads back as rate * (n - lag); the crossfade skips L = M p / (p + 1) samples', async () => {
    const x = Float32Array.from({ length: 3 * SR }, (_, n) => n / 65536);
    for (const curve of [-1, 0.5]) {
      const s = { stopTime: 0.4, startTime: 0.3, curve };
      const ev: [number, number][] = [[20000, 1], [60000, 0], [65000, 1], [100000, 0]];
      const [y] = await tapeStop.render({ sampleRate: SR, input: [x], params: { ...s }, events: events(...ev) });
      const ref = model(x, ev, s);
      let worst = 0, ramps = 0;
      for (let i = 0; i < x.length; i++) {
        const g = ref.rates[i]!;
        if (!(g > 0.05)) continue; // a ramp sample with enough level to divide by
        ramps++;
        worst = Math.max(worst, Math.abs(i - (y![i]! * 65536) / g - ref.lags[i]!));
      }
      expect(ramps).toBeGreaterThan(30000);
      expect({ curve, worst: worst < 0.05 }).toEqual({ curve, worst: true }); // samples of position
      // The first crossfade sample of the last start: y = cos (n - L) + sin n, in units of 2^-16.
      const i = 100000 + spinLength(s), p = exponent(s), v = (0.5 * Math.PI * 0.5) / X;
      const L = ((Math.cos(v) + Math.sin(v)) * i - y![i]! * 65536) / Math.cos(v);
      expect(Math.abs(L - (spinLength(s) * p) / (p + 1))).toBeLessThan(0.05);
    }
  });

  test('during a spin-up the pitch of a sine never rises above the original; a slowdown follows rate * f0', async () => {
    const x = sine(3 * SR, 1000, 0.5);
    for (const curve of [-1, 0, 1]) {
      const s = { stopTime: 1, startTime: 0.5, curve };
      const ev: [number, number][] = [[4800, 1], [4800 + SR, 0]];
      const [y] = await tapeStop.render({ sampleRate: SR, input: [x], params: { ...s }, events: events(...ev) });
      const ref = model(x, ev, s);
      const ups: number[] = [];
      for (let i = 4801; i < 4800 + SR + spinLength(s); i++) if (y![i - 1]! < 0 && y![i]! >= 0) ups.push(i - 1 + y![i - 1]! / (y![i - 1]! - y![i]!));
      let slow = 0, spin = 0;
      for (let j = 1; j < ups.length; j++) {
        const mid = Math.round((ups[j]! + ups[j - 1]!) / 2), hz = SR / (ups[j]! - ups[j - 1]!);
        if (mid < 4800 + 0.6 * SR) {
          expect(Math.abs(hz / (ref.rates[mid]! * 1000) - 1)).toBeLessThan(0.01);
          slow++;
        } else if (mid > 4800 + SR && ref.rates[mid]! > 0.05) { // a head creeping over a zero crossing has no pitch
          expect(hz).toBeLessThan(1000 * 1.001);
          spin++;
        }
      }
      // curve -1 falls early (197 periods in the first 0.6 s), curve 1 rises late (50 periods in the 0.5 s spin-up).
      expect([slow > 100, spin > 40]).toEqual([true, true]);
    }
  });

  test('interruptions: a start during a slowdown, a stop during its spin-up, a stop during the crossfade', async () => {
    const x = noise(4 * SR, 9, 0.5);
    const s = { stopTime: 0.6, startTime: 0.3, curve: 0.3 };
    const N = slowLength(s), p = exponent(s);
    const r0 = 1 - 0.5 ** p, M1 = spinLength(s, r0); // the rate halfway through the slowdown, and that spin-up's length
    const ev: [number, number][] = [[1000, 1], [1000 + N / 2, 0], [1000 + N / 2 + Math.round(M1 / 2), 1]];
    const [y] = await tapeStop.render({ sampleRate: SR, input: [x], params: { ...s }, events: events(...ev) });
    const ref = model(x, ev, s);
    expect(maxError(y!, ref.y)).toBeLessThan(1e-6);
    const end = 1000 + N / 2 + Math.round(M1 / 2) + N;
    expect(allZero(y!, end, y!.length)).toBe(true);
    expect(y![end - 1]).not.toBe(0);
    // A start during a slowdown alone: the rate rises from r0 over M1 samples, then the crossfade.
    const ev2: [number, number][] = [[1000, 1], [1000 + N / 2, 0]];
    const [y2] = await tapeStop.render({ sampleRate: SR, input: [x], params: { ...s }, events: events(...ev2) });
    const ref2 = model(x, ev2, s);
    expect(maxError(y2!, ref2.y)).toBeLessThan(1e-6);
    expect(backFrom(y2!, x, 1000 + N / 2 + M1 + X)).toBe(true);
    // A stop 300 samples into the crossfade waits for its end, then slows down from play.
    const M = spinLength(s), fade = 1000 + N + 5000 + M;
    const ev3: [number, number][] = [[1000, 1], [1000 + N + 5000, 0], [fade + 300, 1]];
    const [y3] = await tapeStop.render({ sampleRate: SR, input: [x], params: { ...s }, events: events(...ev3) });
    expect(maxError(y3!, model(x, ev3, s).y)).toBeLessThan(1e-6);
    expect(y3![fade + X]).toBe(x[fade + X]!); // the slowdown's first sample is the input itself
    expect(allZero(y3!, fade + X + N, y3!.length)).toBe(true);
    expect(y3![fade + X + N - 1]).not.toBe(0);
  });

  test('no ramp steps the rate at any curve: a stop, a start and a start during a slowdown do not click', async () => {
    // A 220 Hz sine at 0.5, events on its peaks (frame 24,055 is 110.25 cycles), the card's stopTime 1 and startTime
    // 0.5. Slowed, the sine's second difference stays below its own 0.5 w^2, and the equal-power crossfade sums two
    // copies (up to sqrt 2 times that); the bound is 3 times it. A step of the rate, and of the level that follows it,
    // exceeds it. Regression: shaped u^(1/4), curve -1 stepped the rate by (1/N)^(1/4) on a ramp's first sample (0.068
    // at N = 48,000); the 7981963 build reached 0.040 here at curve -1 (32 times the bound) and 0.0032 at -0.5 (2.6).
    const x = sine(3 * SR, 220, 0.5), bound = 3 * 0.5 * ((2 * Math.PI * 220) / SR) ** 2;
    for (const curve of [-1, -0.5, 0, 1])
      for (const ev of [[[24055, 1], [96055, 0]], [[24055, 1], [48055, 0]]] as [number, number][][]) {
        const [y] = await tapeStop.render({ sampleRate: SR, input: [x], params: { stopTime: 1, startTime: 0.5, curve }, events: events(...ev) });
        let worst = 0;
        for (let i = 2; i < y!.length; i++) worst = Math.max(worst, Math.abs(y![i]! - 2 * y![i - 1]! + y![i - 2]!));
        expect({ curve, start: ev[1]![0], click: worst >= bound }).toEqual({ curve, start: ev[1]![0], click: false });
      }
  });

  test('startTime 0 fades the input in over X samples; channels share one transport', async () => {
    const x = [noise(SR, 11, 0.5), noise(SR, 12, 0.5)];
    const s = { ...DEFAULTS, startTime: 0, stopTime: 0.1 };
    const ev: [number, number][] = [[5000, 1], [20000, 0]];
    const [l, r] = await tapeStop.render({ sampleRate: SR, input: x, params: { ...s }, events: events(...ev) });
    expect(allZero(l!, 5000 + slowLength(s), 20000)).toBe(true);
    for (let j = 0; j < X; j++) expect(Math.abs(l![20000 + j]! - Math.sin((0.5 * Math.PI * (j + 0.5)) / X) * x[0]![20000 + j]!)).toBeLessThan(1e-7);
    expect(backFrom(l!, x[0]!, 20000 + X)).toBe(true);
    for (const [k, y] of [l!, r!].entries()) expect(maxError(y, model(x[k]!, ev, s).y)).toBeLessThan(1e-6);
  });
});
