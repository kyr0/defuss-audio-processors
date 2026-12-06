import { describe, expect, test } from 'bun:test';
import { stereoImager } from '../../src/effects/stereo_imager.ts';
import { clickScore } from '../click.ts';
import { noise, same, sine, SR } from '../dsp.ts';

const f = Math.fround;

interface Settings {
  width: number; monoBelow: number; output: number;
  lowWidth?: number; highWidth?: number; lowCrossover?: number; highCrossover?: number;
}

/** The Butterworth state-variable stage of c/effects/stereo_imager.h in double (A. Simper's linear trapezoidal SVF). */
function stage(fc: number, sampleRate: number) {
  const g = Math.tan((Math.PI * fc) / sampleRate), k = Math.SQRT2;
  const a1 = 1 / (1 + g * (g + k)), a2 = g * a1, a3 = g * a2;
  let ic1 = 0, ic2 = 0;
  return (x: number): [band: number, low: number] => {
    const v3 = x - ic2, v1 = a1 * ic1 + a2 * v3, v2 = ic2 + a2 * ic1 + a3 * v3;
    ic1 = 2 * v1 - ic1;
    ic2 = 2 * v2 - ic2;
    return [v1, v2];
  };
}

/** The imager as its header documents it, in double: [left, right]. Parameters held from the first sample. */
function reference(l: Float32Array, r: Float32Array, s: Settings, sampleRate = SR): [Float64Array, Float64Array] {
  const top = f(0.49 * sampleRate), hz = (v: number, lo: number, hi: number) => Math.min(Math.max(f(v), lo), Math.min(hi, top));
  const on = s.monoBelow >= 20, fc = Math.min(f(s.monoBelow), top);
  const lw = f(s.lowWidth ?? 1), hw = f(s.highWidth ?? 1), split = lw !== 1 || hw !== 1;
  const f1 = hz(s.lowCrossover ?? 200, 20, 1000), f2 = hz(s.highCrossover ?? 4000, 1000, 20000);
  const mid = stage(fc, sampleRate), side1 = stage(fc, sampleRate), side2 = stage(fc, sampleRate), k = Math.SQRT2;
  const [sa, sb, m1] = [0, 0, 0].map(() => stage(f1, sampleRate)), [sc, sd, se, m2] = [0, 0, 0, 0].map(() => stage(f2, sampleRate));
  const L = new Float64Array(l.length), R = new Float64Array(l.length);
  for (let i = 0; i < l.length; i++) {
    let m = (l[i]! + r[i]!) / 2, d = (l[i]! - r[i]!) / 2;
    if (on) {
      m -= 2 * k * mid(m)[0];
      let [band, low] = side1(d);
      d = d - k * band - low;
      [band, low] = side2(d);
      d = d - k * band - low;
    }
    if (split) {
      // side: LR4 split at f1, the upper part split again at f2, the low band through the allpass at f2
      let [band, low] = sa!(d);
      const lo = sb!(low)[1], up = d - 2 * k * band - lo;
      [band, low] = sc!(up);
      const bm = sd!(low)[1], bh = up - 2 * k * band - bm, bl = lo - 2 * k * se!(lo)[0];
      d = lw * bl + bm + hw * bh;
      m -= 2 * k * m1!(m)[0];
      m -= 2 * k * m2!(m)[0];
    }
    d *= f(s.width);
    [L[i], R[i]] = s.output === 0 ? [m + d, m - d] : s.output === 1 ? [m, m] : [d, d];
  }
  return [L, R];
}

const peak = (x: Float32Array) => x.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
const maxError = (a: ArrayLike<number>, b: ArrayLike<number>) => {
  let e = 0;
  for (let i = 0; i < a.length; i++) e = Math.max(e, Math.abs(a[i]! - b[i]!));
  return e;
};
/** Amplitude of the `hz` component of x[from, from + n), n a whole number of periods. */
function amplitude(x: Float32Array, hz: number, from: number, n: number): number {
  let c = 0, s = 0;
  for (let i = from; i < from + n; i++) {
    const a = (2 * Math.PI * hz * i) / SR;
    c += x[i]! * Math.cos(a);
    s += x[i]! * Math.sin(a);
  }
  return (2 * Math.hypot(c, s)) / n;
}

/** Power of x[from, from + 2^15) between lo and hi Hz, in dB: a Hann-windowed radix-2 FFT. */
function bandLevel(x: ArrayLike<number>, lo: number, hi: number, from = 0): number {
  const m = 1 << 15, re = new Float64Array(m), im = new Float64Array(m);
  for (let i = 0; i < m; i++) re[i] = x[from + i]! * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / m));
  for (let i = 1, j = 0; i < m; i++) {
    let bit = m >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) [re[i], re[j], im[i], im[j]] = [re[j]!, re[i]!, im[j]!, im[i]!];
  }
  for (let len = 2; len <= m; len <<= 1)
    for (let i = 0; i < m; i += len)
      for (let k = 0; k < len / 2; k++) {
        const a = (-2 * Math.PI * k) / len, c = Math.cos(a), sn = Math.sin(a), u = i + k, v = u + len / 2;
        const tr = re[v]! * c - im[v]! * sn, ti = re[v]! * sn + im[v]! * c;
        [re[v], im[v], re[u], im[u]] = [re[u]! - tr, im[u]! - ti, re[u]! + tr, im[u]! + ti];
      }
  let p = 0;
  for (let k = Math.ceil((lo * m) / SR); k <= Math.floor((hi * m) / SR); k++) p += re[k]! ** 2 + im[k]! ** 2;
  return 10 * Math.log10(p);
}
const sideOf = (a: Float32Array, b: Float32Array) => Float64Array.from(a, (v, i) => (v - b[i]!) / 2);
const midOf = (a: Float32Array, b: Float32Array) => Float64Array.from(a, (v, i) => (v + b[i]!) / 2);

/** The click score of tests/click.ts with a stereo input whose side is not zero (220 Hz and 55 Hz in each channel at
 * other phases) and the jump at a frame that is no zero crossing; the worst of both channels over `window` samples. */
async function stereoClickScore(params: Record<string, number>, param: string, value: number, window = 64): Promise<number> {
  const at = 24_011, tone = (hz: number, phase: number) => (i: number) => Math.sin((2 * Math.PI * hz * i) / SR + phase);
  const [a, b, c, d] = [tone(220, 0), tone(55, 0), tone(220, 2), tone(55, 0.5)];
  const l = Float32Array.from({ length: SR }, (_, i) => 0.35 * a(i) + 0.3 * b(i));
  const r = Float32Array.from({ length: SR }, (_, i) => 0.35 * c(i) + 0.3 * d(i));
  const out = await stereoImager.render({ sampleRate: SR, input: [l, r], params, events: [{ frame: at, param, value }] });
  let worst = 0;
  for (const y of out) {
    const d2 = (i: number) => Math.abs(y[i]! - 2 * y[i - 1]! + y[i - 2]!);
    let jump = 0, steady = 1e-7;
    for (let i = at - 1; i < at + window; i++) jump = Math.max(jump, d2(i));
    for (let i = at - 4000; i < at - 2; i++) steady = Math.max(steady, d2(i));
    for (let i = at + 12000; i < at + 16000; i++) steady = Math.max(steady, d2(i));
    worst = Math.max(worst, jump / steady);
  }
  return worst;
}

describe('stereo_imager', () => {
  const l = noise(SR / 2, 11, 0.5), r = noise(SR / 2, 12, 0.5);

  test('width 1 with monoBelow off and output stereo passes the input bit for bit', async () => {
    const [yl, yr] = await stereoImager.render({ sampleRate: SR, input: [l, r] });
    expect(same(yl!, l) && same(yr!, r)).toBe(true);
    const [zl, zr] = await stereoImager.render({ sampleRate: SR, input: [l, r], params: { monoBelow: 19.9 } });
    expect(same(zl!, l) && same(zr!, r)).toBe(true); // below 20 Hz the crossover is off
  });

  test('widths give M + w S and M - w S, computed in float, bit for bit; width 0 makes both outputs equal', async () => {
    for (const width of [0, 0.3, 1.5, 2]) {
      const [yl, yr] = await stereoImager.render({ sampleRate: SR, input: [l, r], params: { width } });
      const m = l.map((v, i) => f(f(v + r[i]!) * 0.5)), s = l.map((v, i) => f(f(f(v - r[i]!) * 0.5) * f(width)));
      expect(same(yl!, m.map((v, i) => v + s[i]!))).toBe(true);
      expect(same(yr!, m.map((v, i) => v - s[i]!))).toBe(true);
      if (width === 0) expect(yl!.every((v, i) => v === yr![i])).toBe(true);
    }
  });

  test('the module follows the documented crossover within 1e-6 of the input peak, for every output', async () => {
    for (const monoBelow of [40, 120, 500])
      for (const [width, output] of [[1, 0], [1.6, 0], [0.4, 1], [2, 2]] as const) {
        const settings = { width, monoBelow, output };
        const out = await stereoImager.render({ sampleRate: SR, input: [l, r], params: settings });
        const ref = reference(l, r, settings);
        out.forEach((y, c) => expect({ settings, c, error: maxError(y, ref[c]!) / 0.5 < 1e-6 }).toEqual({ settings, c, error: true }));
      }
  });

  test('below the crossover the side falls as the Linkwitz-Riley highpass: -6.02 dB at it, 24 dB per octave far below', async () => {
    const fc = 120, settle = SR / 2, n = 2 * SR; // every test frequency has a whole number of periods in n samples
    const g = Math.tan((Math.PI * fc) / SR);
    const lr4 = (hz: number) => { const r4 = (Math.tan((Math.PI * hz) / SR) / g) ** 4; return 20 * Math.log10(r4 / (1 + r4)); };
    const measured: number[] = [];
    for (const hz of [7.5, 15, 30, 60, 120, 240]) {
      const x = sine(settle + n, hz, 0.5);
      const [yl, yr] = await stereoImager.render({ sampleRate: SR, input: [x, x.map((v) => -v)], params: { monoBelow: fc } });
      const db = 20 * Math.log10(amplitude(yl!, hz, settle, n) / amplitude(x, hz, settle, n));
      expect(Math.abs(db - lr4(hz))).toBeLessThan(0.05);
      expect(yr!.every((v, i) => v === -yl![i]!)).toBe(true); // pure side stays pure side
      measured.push(db);
    }
    expect(measured[4]).toBeCloseTo(-6.02, 2);
    // Two and three octaves below the crossover the slope is the asymptote's 24 dB per octave.
    for (const i of [0, 1]) expect(Math.abs(measured[i + 1]! - measured[i]! - 24)).toBeLessThan(0.1);
  });

  test('the mono sum of the output is the allpassed mono sum of the input, at every width', async () => {
    const monoBelow = 80;
    const mid = stage(monoBelow, SR);
    const allpassed = Float64Array.from(l, (v, i) => { const m = (v + r[i]!) / 2; return m - 2 * Math.SQRT2 * mid(m)[0]; });
    for (const width of [0, 1, 2]) {
      const [yl, yr] = await stereoImager.render({ sampleRate: SR, input: [l, r], params: { width, monoBelow } });
      expect(maxError(yl!.map((v, i) => (v + yr![i]!) / 2), allpassed)).toBeLessThan(1e-6);
    }
    // and the allpass is not the identity: the low end moved in phase
    expect(maxError(allpassed, l.map((v, i) => (v + r[i]!) / 2))).toBeGreaterThan(0.01);
  });

  test('output mid and side put one signal on both channels; their sum and difference are the stereo output', async () => {
    const params = { width: 1.4, monoBelow: 150 };
    const [sl, sr] = await stereoImager.render({ sampleRate: SR, input: [l, r], params: { ...params, output: 0 } });
    const [ml, mr] = await stereoImager.render({ sampleRate: SR, input: [l, r], params: { ...params, output: 1 } });
    const [dl, dr] = await stereoImager.render({ sampleRate: SR, input: [l, r], params: { ...params, output: 2 } });
    expect(same(ml!, mr!) && same(dl!, dr!)).toBe(true);
    expect(same(sl!, ml!.map((v, i) => v + dl![i]!))).toBe(true);
    expect(same(sr!, ml!.map((v, i) => v - dl![i]!))).toBe(true);
    expect(peak(dl!)).toBeGreaterThan(0.1);
  });

  test('turning the crossover off fades it out within 150 ms, then passes the input; on again, it starts as a fresh one', async () => {
    const params = { monoBelow: 200 };
    const events = [{ frame: 6000, param: 'monoBelow', value: 0 }, { frame: 14000, param: 'monoBelow', value: 200 }];
    const out = await stereoImager.render({ sampleRate: SR, input: [l, r], params, events });
    // a fresh instance, off until the same event
    const fresh = await stereoImager.render({ sampleRate: SR, input: [l.subarray(13200), r.subarray(13200)], events: [{ frame: 800, param: 'monoBelow', value: 200 }] });
    out.forEach((y, c) => {
      expect(same(y.subarray(6000 + 7200, 14000), [l, r][c]!.subarray(13200, 14000))).toBe(true);
      expect(same(y.subarray(13200), fresh[c]!)).toBe(true);
    });
  });

  test('the band split leaves the input as it is while lowWidth and highWidth are 1, wherever the crossovers sit', async () => {
    for (const params of [{ lowCrossover: 90, highCrossover: 9000 }, { lowWidth: 1, highWidth: 1, lowCrossover: 1000, highCrossover: 1000 }] as Record<string, number>[]) {
      const [yl, yr] = await stereoImager.render({ sampleRate: SR, input: [l, r], params });
      expect(same(yl!, l) && same(yr!, r)).toBe(true);
    }
    // and back at 1 after a change, the split fades out to the plain path
    const events = [{ frame: 3000, param: 'lowWidth', value: 0.2 }, { frame: 9000, param: 'lowWidth', value: 1 }];
    const [yl, yr] = await stereoImager.render({ sampleRate: SR, input: [l, r], events });
    expect(same(yl!.subarray(16200), l.subarray(16200)) && same(yr!.subarray(16200), r.subarray(16200))).toBe(true);
    expect(same(yl!.subarray(3000, 9000), l.subarray(3000, 9000))).toBe(false);
  });

  test('the band split follows the documented model within 4e-6 of the input peak, for every output', async () => {
    const cases: Settings[] = [
      { width: 1, monoBelow: 0, output: 0, lowWidth: 0, highWidth: 1 },
      { width: 1.3, monoBelow: 0, output: 0, lowWidth: 0.4, highWidth: 1.8, lowCrossover: 150, highCrossover: 6000 },
      { width: 0.8, monoBelow: 90, output: 0, lowWidth: 2, highWidth: 0, lowCrossover: 300, highCrossover: 2500 },
      { width: 2, monoBelow: 40, output: 1, lowWidth: 0.5, highWidth: 1.5, lowCrossover: 20, highCrossover: 20000 },
      { width: 0.6, monoBelow: 120, output: 2, lowWidth: 0.1, highWidth: 1.2, lowCrossover: 1000, highCrossover: 1000 },
    ];
    for (const settings of cases) {
      const out = await stereoImager.render({ sampleRate: SR, input: [l, r], params: { ...settings } });
      const ref = reference(l, r, settings);
      // float rounding through up to ten stages: 1.64e-6 measured
      out.forEach((y, c) => expect({ settings, c, error: maxError(y, ref[c]!) / 0.5 < 4e-6 }).toEqual({ settings, c, error: true }));
    }
  });

  test('lowWidth and highWidth scale the side of their band on noise; the mid band and the mid keep their level', async () => {
    const at = SR / 4, p = { lowCrossover: 150, highCrossover: 6000 }, l = noise(SR, 21, 0.5), r = noise(SR, 22, 0.5);
    const sIn = sideOf(l, r), mIn = midOf(l, r);
    const level = (x: ArrayLike<number>, lo: number, hi: number) => bandLevel(x, lo, hi, at);
    for (const [lowWidth, highWidth] of [[0.25, 1], [1, 1.75], [0, 2], [1.6, 0.5]] as const) {
      const [yl, yr] = await stereoImager.render({ sampleRate: SR, input: [l, r], params: { ...p, lowWidth, highWidth } });
      const s = sideOf(yl!, yr!), m = midOf(yl!, yr!);
      const change = (x: ArrayLike<number>, y: ArrayLike<number>, lo: number, hi: number) => level(y, lo, hi) - level(x, lo, hi);
      const want = (w: number) => (w === 0 ? -Infinity : 20 * Math.log10(w));
      // two octaves inside each band
      const low = change(sIn, s, 20, 37.5), band = change(sIn, s, 600, 1500), high = change(sIn, s, 24000 - 4000, 24000);
      if (lowWidth === 0) expect(low).toBeLessThan(-40);
      else expect(Math.abs(low - want(lowWidth))).toBeLessThan(0.1);
      expect(Math.abs(band)).toBeLessThan(0.05);
      expect(Math.abs(high - want(highWidth))).toBeLessThan(0.1);
      for (const [lo, hi] of [[20, 37.5], [600, 1500], [20000, 24000]]) expect(Math.abs(change(mIn, m, lo!, hi!))).toBeLessThan(0.05);
    }
  });

  test('the crossovers set the band edges: the side through lowWidth 0 falls as the LR4 highpass at lowCrossover, through highWidth 0 as the LR4 lowpass at highCrossover', async () => {
    const settle = SR / 2, n = SR; // whole numbers of periods in n samples
    const t = (hz: number) => Math.tan((Math.PI * hz) / SR);
    for (const [kind, fc, freqs] of [['low', 150, [37.5, 75, 150, 300]], ['low', 600, [150, 300, 600, 1200]], ['high', 2000, [1000, 2000, 4000]], ['high', 9000, [4500, 9000, 18000]]] as const) {
      const params: Record<string, number> = kind === 'low' ? { lowWidth: 0, lowCrossover: fc } : { highWidth: 0, lowCrossover: 20, highCrossover: fc };
      for (const hz of freqs) {
        const x = sine(settle + n, hz, 0.5);
        const [yl, yr] = await stereoImager.render({ sampleRate: SR, input: [x, x.map((v) => -v)], params });
        const db = 20 * Math.log10(amplitude(yl!, hz, settle, n) / amplitude(x, hz, settle, n));
        const r4 = (t(hz) / t(fc)) ** 4, want = 20 * Math.log10(kind === 'low' ? r4 / (1 + r4) : 1 / (1 + r4));
        expect({ kind, fc, hz, ok: Math.abs(db - want) < 0.05 }).toEqual({ kind, fc, hz, ok: true });
        expect(yr!.every((v, i) => v === -yl![i]!)).toBe(true); // pure side stays pure side
      }
    }
  });

  test('with the bands split, the mono sum is still the input\'s through the allpasses, and the bands sum to an allpass', async () => {
    const p = { monoBelow: 60, lowCrossover: 250, highCrossover: 3000 }, l = noise(SR, 31, 0.5), r = noise(SR, 32, 0.5);
    const [am, a1, a2] = [stage(60, SR), stage(250, SR), stage(3000, SR)];
    const ap = (st: (x: number) => [number, number], x: number) => x - 2 * Math.SQRT2 * st(x)[0];
    const allpassed = Float64Array.from(l, (v, i) => ap(a2, ap(a1, ap(am, (v + r[i]!) / 2))));
    for (const [width, lowWidth, highWidth] of [[1, 0, 2], [0, 0.5, 1.5], [2, 1.7, 0.2]] as const) {
      const [yl, yr] = await stereoImager.render({ sampleRate: SR, input: [l, r], params: { ...p, width, lowWidth, highWidth } });
      expect(maxError(midOf(yl!, yr!), allpassed)).toBeLessThan(1e-6);
    }
    // lowWidth and highWidth 1 + 2^-23 run the split: the three bands of the side add up to the side through the same
    // two allpasses as the mid
    const [b1, b2] = [stage(200, SR), stage(4000, SR)], g = f(1 + 2 ** -23);
    const [yl, yr] = await stereoImager.render({ sampleRate: SR, input: [l, r], params: { lowWidth: g, highWidth: g } });
    const sIn = sideOf(l, r), s = sideOf(yl!, yr!), sideAllpassed = sIn.map((v) => ap(b2, ap(b1, v)));
    expect(maxError(s, sideAllpassed)).toBeLessThan(2e-6);
    expect(maxError(s, sIn)).toBeGreaterThan(0.01); // and it is not the identity: the phase moved
  });

  test('every continuous parameter glides: click score below 3 for jumps to 25% and 75% of its range', async () => {
    const split = { lowWidth: 0.3, highWidth: 1.7 };
    for (const p of stereoImager.spec.params.filter((q) => !q.values))
      for (const at of [0.25, 0.75]) {
        const value = p.min + at * (p.max - p.min), base = p.name.endsWith('Crossover') ? split : {};
        expect({ p: p.name, at, ok: (await clickScore(stereoImager, p.name, value, base)) < 3 }).toEqual({ p: p.name, at, ok: true });
        // with a side signal, the jump off a zero crossing, over the whole 250 ms after the jump
        expect({ p: p.name, at, ok: (await stereoClickScore(base, p.name, value, 12000)) < 3 }).toEqual({ p: p.name, at, ok: true });
      }
    // and the transitions in and out: a crossover turned off, the split faded out, frequencies moved while running
    const cases: [Record<string, number>, string, number][] = [
      [{ monoBelow: 150 }, 'monoBelow', 0], [{ monoBelow: 150 }, 'monoBelow', 400], [{ lowWidth: 0.3 }, 'lowWidth', 1],
      [{ highWidth: 1.8 }, 'highWidth', 1], [{ lowWidth: 0, highWidth: 2 }, 'highCrossover', 15250],
    ];
    for (const [base, param, value] of cases) expect({ base, param, ok: (await stereoClickScore(base, param, value, 12000)) < 3 }).toEqual({ base, param, ok: true });
  });

  test('a glide lands on the set value: 0.5 s after a jump the output is a fresh instance\'s at the new setting within 1e-6', async () => {
    const cases: [Record<string, number>, string, number][] = [
      [{ width: 0.4 }, 'width', 1.7], [{ monoBelow: 300 }, 'monoBelow', 45], [{ lowWidth: 0.2 }, 'lowCrossover', 400],
      [{ highWidth: 1.9, lowWidth: 0.5 }, 'highCrossover', 2500], [{}, 'lowWidth', 0.6], [{ lowWidth: 0.5 }, 'highWidth', 1.4],
    ];
    for (const [params, param, value] of cases) {
      const out = await stereoImager.render({ sampleRate: SR, input: [l, r], params, events: [{ frame: 1000, param, value }] });
      const fresh = await stereoImager.render({ sampleRate: SR, input: [l, r], params: { ...params, [param]: value } });
      out.forEach((y, c) => expect({ param, c, error: maxError(y.subarray(SR / 2 - 1), fresh[c]!.subarray(SR / 2 - 1)) < 1e-6 }).toEqual({ param, c, error: true }));
    }
  });
});
