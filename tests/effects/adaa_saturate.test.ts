import { describe, expect, test } from 'bun:test';
import { adaaSaturate } from '../../src/effects/adaa_saturate.ts';
import { clickScore, jumpScores } from '../click.ts';
import { impulse, noise, response, same, sine, SR } from '../dsp.ts';
import { design, groupDelayDc, Oversampler, STAGES } from '../lib/halfband_reference.ts';
import { aliasing as planAliasing, BINS } from './aliasing.ts';

const curves: [string, (x: number) => number][] = [
  ['tanh', Math.tanh],
  ['hard', (x) => Math.max(-1, Math.min(1, x))],
  ['cubic', (x) => (x < -1 ? -1 : x > 1 ? 1 : x * (1.5 - 0.5 * x * x))],
];

/** Power at `hz` of a window whose length is a whole number of periods of every aliased component. */
function power(y: Float32Array, hz: number): number {
  const w = (2 * Math.PI * hz) / SR;
  const c = 2 * Math.cos(w);
  let s1 = 0;
  let s2 = 0;
  for (let n = 0; n < y.length; n++) [s1, s2] = [y[n]! + c * s1 - s2, s1];
  return (s1 * s1 + s2 * s2 - c * s1 * s2) / ((y.length * y.length) / 4);
}

describe('saturate', () => {
  for (const [shape, [name, f]] of curves.entries()) {
    test(`${name}: a held input settles on the static curve`, async () => {
      for (const level of [-3, -0.6, 0.2, 0.9, 2.5]) {
        const [y] = await adaaSaturate.render({ sampleRate: SR, input: [new Float32Array(8).fill(level)], params: { shape, drive: 6 } });
        expect(y![7]!).toBeCloseTo(f(level * 10 ** (6 / 20)), 6);
      }
    });

    test(`${name}: antialiasing cuts aliases below the fundamental by over 20 dB at +18 dB drive`, async () => {
      // A 4988 Hz tone: its harmonics above Nyquist fold back to inharmonic tones, the audible kind of aliasing.
      const window = SR / 4;
      const x = sine(2 * window, 4988);
      const g = 10 ** (18 / 20);
      const [y] = await adaaSaturate.render({ sampleRate: SR, input: [x], params: { shape, drive: 18 } });
      const naive = Float32Array.from(x, (v) => f(g * v));
      const aliases = (s: Float32Array) => {
        let e = 0;
        for (let hz = 20; hz < 4000; hz += 4) e += power(s, hz);
        return 10 * Math.log10(e / power(s, 4988));
      };
      // Observed 27 to 29 dB less (shapes tanh, hard, cubic).
      expect(aliases(naive.subarray(window)) - aliases(y!.subarray(window))).toBeGreaterThan(20);
    });
  }

  test('small signals pass through (1 + z^-1) / 2 times drive: half a sample late, cos(pi f / fs) at f', async () => {
    for (const hz of [1000, 10000]) {
      const [y] = await adaaSaturate.render({ sampleRate: SR, input: [sine(SR / 10, hz, 1e-3)], params: { drive: 12 } });
      const [x] = [sine(SR / 10, hz, 1e-3)];
      const [yr, yi] = response(y!, hz);
      const [xr, xi] = response(x!, hz);
      const gain = Math.hypot(yr, yi) / Math.hypot(xr, xi);
      expect(20 * Math.log10(gain / (10 ** (12 / 20) * Math.cos((Math.PI * hz) / SR)))).toBeCloseTo(0, 2);
    }
  });
});

/** Largest absolute difference between two equally long signals. */
const maxDiff = (a: Float32Array, b: ArrayLike<number>) => a.reduce((m, v, i) => Math.max(m, Math.abs(v - b[i]!)), 0);

describe('saturate: output and mix', () => {
  const x = noise(4803, 3, 0.8);

  test('mix 0 passes the input bit for bit, whatever the shape, drive and output', async () => {
    for (const shape of [0, 1, 2]) {
      const [y] = await adaaSaturate.render({ sampleRate: SR, input: [x], params: { shape, drive: 18, output: -12, mix: 0 } });
      expect(same(y!, x)).toBe(true);
    }
  });

  test('mix 0.5 is the average of the input and the saturated signal', async () => {
    for (const shape of [0, 1, 2]) {
      const [wet] = await adaaSaturate.render({ sampleRate: SR, input: [x], params: { shape, drive: 12 } });
      const [y] = await adaaSaturate.render({ sampleRate: SR, input: [x], params: { shape, drive: 12, mix: 0.5 } });
      // Observed 0: the same float operations.
      expect(maxDiff(y!, Float32Array.from(x, (v, i) => 0.5 * wet![i]! + 0.5 * v))).toBeLessThan(1e-6);
    }
  });

  test('output scales the saturated signal: +6 dB at mix 1, and -9 dB before a 0.3 blend', async () => {
    const [wet] = await adaaSaturate.render({ sampleRate: SR, input: [x], params: { drive: 12 } });
    const [up] = await adaaSaturate.render({ sampleRate: SR, input: [x], params: { drive: 12, output: 6 } });
    const [blend] = await adaaSaturate.render({ sampleRate: SR, input: [x], params: { drive: 12, output: -9, mix: 0.3 } });
    // Observed 1.2e-7 (peak 1.99) and 6.0e-8: float rounding of the gain and the products.
    expect(maxDiff(up!, Float32Array.from(wet!, (w) => 10 ** (6 / 20) * w))).toBeLessThan(1e-6);
    expect(maxDiff(blend!, Float32Array.from(x, (v, i) => 0.3 * 10 ** (-9 / 20) * wet![i]! + 0.7 * v))).toBeLessThan(1e-6);
  });

  test('the input path is not delayed, so mix 0.5 falls toward Nyquist without a notch', async () => {
    // Small signals: the curve gives (x[n] + x[n-1]) / 2, so a 1e-4 impulse at mix 0.5 gives 0.75 then 0.25 of it.
    const a = 1e-4;
    const [y] = await adaaSaturate.render({ sampleRate: SR, input: [impulse(64).map((v) => v * a)], params: { mix: 0.5 } });
    const h = Array.from(y!, (v) => v / a);
    expect(h[0]!).toBeCloseTo(0.75, 6);
    expect(h[1]!).toBeCloseTo(0.25, 6);
    expect(h.slice(2).every((v) => Math.abs(v) < 1e-6)).toBe(true);
    // 0.5 (1 + cos(pi f / fs) e^(-j pi f / fs)): -3.17 dB at 15 kHz, -5.23 dB at 20 kHz, -6.02 dB at Nyquist; a dry
    // path averaged like the curve would give -5.11 and -11.74 dB (c/effects/adaa_saturate.h).
    const db = (hz: number) => 20 * Math.log10(Math.hypot(...response(h, hz)));
    expect(db(15000)).toBeCloseTo(-3.17, 2);
    expect(db(20000)).toBeCloseTo(-5.23, 2);
    let last = Infinity;
    for (let hz = 100; hz < SR / 2; hz += 100) {
      expect(db(hz)).toBeLessThanOrEqual(last + 1e-9);
      expect(db(hz)).toBeGreaterThan(-6.03);
      last = db(hz);
    }
  });

  // Since 2026-12-06 the mix glides (plan P1, a 10 ms one-pole; since plans/2026-12-06_22-30_clicks-everywhere.md the
  // two-stage glide of c/lib/smooth.h) instead of jumping; once the glide has reached 1 the output is the curve's alone
  // again, bit for bit, because the curve kept following the input at mix 0.
  test('at mix 0 the curve keeps following the input: raising the mix glides to the curve alone', async () => {
    const long = noise(16000, 3, 0.8);
    const events = [{ frame: 0, param: 'mix', value: 0 }, { frame: 1001, param: 'mix', value: 1 }];
    const [wet] = await adaaSaturate.render({ sampleRate: SR, input: [long], params: { drive: 12 } });
    const [y] = await adaaSaturate.render({ sampleRate: SR, input: [long], params: { drive: 12 }, events });
    expect(same(y!.subarray(0, 1001), long.subarray(0, 1001))).toBe(true);
    // the glide snaps to 1 within 1e-6 of it, after e^-x (1 + x) <= 1e-6, x = 16.7 stage time constants of 240
    // samples (about 4,010 samples at 48 kHz)
    expect(same(y!.subarray(1001 + 4500), wet!.subarray(1001 + 4500))).toBe(true);
    // two stages of half the time constant each: 1 - a^k (1 + k (1 - a)) of the way after k samples, a = e^(-1/240),
    // 59% after 10 ms (a one-pole: 63%)
    const at = 1001 + 480, mix = (y![at]! - long[at]!) / (wet![at]! - long[at]!), a = Math.exp(-1 / 240);
    expect(mix).toBeCloseTo(1 - a ** 481 * (1 + 481 * (1 - a)), 3);
  });
});

/** The module above 1x as its header documents it, in double: the input up through HIIR's halfbands, the curve's ADAA
 * mean on every oversampled sample (drive inside), back down; the dry path averages the oversampled input, (a + b) / 2,
 * through its own decimator; out = mix * output * wet + (1 - mix) * dry. */
function model(x: Float32Array, p: { shape: number; drive: number; output?: number; mix?: number; oversampling: number }): Float64Array {
  const f = Math.fround, [, curve] = curves[p.shape]!, g = f(10 ** (p.drive / 20));
  const F = [
    (u: number) => Math.abs(u) + Math.log1p(Math.exp(-2 * Math.abs(u))) - Math.LN2,
    (u: number) => (Math.abs(u) <= 1 ? 0.5 * u * u : Math.abs(u) - 0.5),
    (u: number) => (Math.abs(u) <= 1 ? u * u * (0.75 - 0.125 * u * u) : Math.abs(u) - 0.375),
  ][p.shape]!;
  const os = new Oversampler(p.oversampling, f), dryOs = new Oversampler(p.oversampling, f);
  const mix = f(p.mix ?? 1), o = f(10 ** ((p.output ?? 0) / 20)), y = new Float64Array(x.length);
  let x1 = 0, prev = 0;
  for (let i = 0; i < x.length; i++) {
    const up = os.up(x[i]!);
    const dry = dryOs.down(up.map((b, j) => ((j === 0 ? prev : up[j - 1]!) + b) / 2));
    const wet = os.down(up.map((b) => {
      const u = g * f(b), d = u - x1, m = Math.abs(d) > 1e-6 ? (F(u) - F(x1)) / d : curve((u + x1) / 2);
      x1 = u;
      return m;
    }));
    prev = up[up.length - 1]!;
    y[i] = mix * o * wet + (1 - mix) * dry;
  }
  return y;
}

describe('saturate: oversampling', () => {
  test('at 2x and 4x the module equals the documented model, computed in double', async () => {
    const x = Float32Array.from(noise(5000, 8, 1), (v, i) => v * (0.1 + i / 2500));
    const cases = [
      { shape: 0, drive: 12, oversampling: 1 }, { shape: 1, drive: 18, oversampling: 2 }, { shape: 2, drive: 6, oversampling: 1, mix: 0.4, output: -6 },
      { shape: 0, drive: 24, oversampling: 2, mix: 0.7, output: 3 }, { shape: 1, drive: 0, oversampling: 1, mix: 0 },
    ];
    for (const p of cases) {
      const [y] = await adaaSaturate.render({ sampleRate: SR, input: [x], params: p as Record<string, number> });
      const want = model(x, p);
      // measured 2026-12-06: at most 3.0e-6 (float halfbands against double ones)
      expect({ ...p, error: maxDiff(y!, want) < 1e-5 }).toEqual({ ...p, error: true });
    }
  });

  // Requested 2026-12-06 (plan P2c). The plan's figure at drive 18, 5 kHz / 1 kHz, measured 2026-12-06:
  // tanh -23.4 / -89.8 (1x), -65.1 / -141.6 (2x), -84.2 / -141.0 (4x); hard -20.6 / -49.1, -49.3 / -72.5, -70.5 / -91.3;
  // cubic -19.4 / -53.6, -53.4 / -86.4, -77.3 / -112.2.
  test('oversampling cuts the aliasing at 5 kHz by at least 25 dB at 2x and 45 dB at 4x', async () => {
    for (const shape of [0, 1, 2]) {
      const base = await planAliasing(adaaSaturate, { drive: 18, shape }, BINS.k5);
      const two = await planAliasing(adaaSaturate, { drive: 18, shape, oversampling: 1 }, BINS.k5);
      const four = await planAliasing(adaaSaturate, { drive: 18, shape, oversampling: 2 }, BINS.k5);
      expect({ shape, two: base - two >= 25, four: base - four >= 45 }).toEqual({ shape, two: true, four: true });
    }
  });

  test('above 1x small signals pass the halfbands with the ADAA droop at the high rate and a fixed group delay', async () => {
    const n = 8192, a = 1e-4, x = new Float32Array(n);
    x[0] = a;
    const delays = STAGES.map(([c, t]) => groupDelayDc(design(c, t)));
    for (const oversampling of [1, 2]) {
      const F = 2 ** oversampling;
      for (const mix of [1, 0.5, 0]) {
        const [y] = await adaaSaturate.render({ sampleRate: SR, input: [x], params: { oversampling, mix } });
        // mix blends two copies of the same linear chain (tanh is linear to 3e-9 at 1e-4): no comb at any mix
        for (let i = 0; i <= 45; i++) {
          const hz = (i / 100) * SR, [re, im] = response(y!, hz);
          const droop = 20 * Math.log10(Math.cos((Math.PI * hz) / (F * SR)));
          expect(Math.abs(20 * Math.log10(Math.hypot(re, im) / a) - droop)).toBeLessThan(1e-3);
        }
        const phase = (hz: number) => Math.atan2(response(y!, hz)[1], response(y!, hz)[0]);
        const measured = -(phase(20) - phase(10)) / ((2 * Math.PI * 10) / SR);
        const stated = delays.slice(0, oversampling).reduce((s, d, i) => s + (2 * d - 1) / 2 ** (i + 1), 0) + 1 / (2 * F);
        expect(measured).toBeCloseTo(stated, 2);
        expect(Math.round(stated * 1000) / 1000).toBe([3.364, 4.481][oversampling - 1]!);
      }
    }
  });

  test('at 1x the new parameter changes nothing: oversampling 0 renders as the default', async () => {
    const x = noise(3000, 6, 0.9);
    const [a] = await adaaSaturate.render({ sampleRate: SR, input: [x], params: { drive: 12, shape: 2, mix: 0.6 } });
    const [b] = await adaaSaturate.render({ sampleRate: SR, input: [x], params: { drive: 12, shape: 2, mix: 0.6, oversampling: 0 } });
    expect(same(a!, b!)).toBe(true);
  });

  test('output and mix glide: a jump from the default to 25% and 75% of the range scores a click below 3', async () => {
    // Before 2026-12-06 they jumped: output 48.3, mix 13.8 (to 0.25) and 5.2 (to 0.75). Measured after: 0.29 to 1.01.
    for (const oversampling of [0, 2])
      for (const [param, value] of [['output', -12], ['output', 12], ['mix', 0.25], ['mix', 0.75]] as const)
        expect({ oversampling, param, value, score: (await clickScore(adaaSaturate, param, value, { oversampling })) < 3 }).toEqual({ oversampling, param, value, score: true });
  });

  // plans/2026-12-06_22-30_clicks-everywhere.md: drive stepped (jump 66.2, slow turn 17.1 in tests/click.ts' jumpScores,
  // a step of the curve's input gain at the test sine's peak), and the one-pole glides of output and mix started at
  // their steepest slope (output 14.8, mix 3.58 at output +24 dB). Drive now glides in dB, all three in two stages.
  test('drive, output and mix: jumps and slow turns score below 3 at 1x, 2x and 4x', async () => {
    const cases: [string, number, number, Record<string, number>][] = [
      ['drive', 0, -24, {}], ['drive', 0, -6, {}], ['drive', -24, 48, { oversampling: 2 }], ['drive', 48, -24, { oversampling: 1, shape: 1 }],
      ['drive', 0, 30, { shape: 2, mix: 0.5 }], ['output', 24, -24, {}], ['output', -24, 24, { oversampling: 2 }],
      ['mix', 1, 0, { output: 24 }], ['mix', 0, 1, { output: -24, oversampling: 1 }],
    ];
    for (const [param, from, to, params] of cases) {
      const s = await jumpScores(adaaSaturate, param, from, to, { params });
      expect({ param, from, to, params, jump: s.jump < 3, turn: s.turn < 3 }).toEqual({ param, from, to, params, jump: true, turn: true });
    }
  });
});
