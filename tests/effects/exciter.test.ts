import { describe, expect, test } from 'bun:test';
import { exciter } from '../../src/effects/exciter.ts';
import { biquadResponse, cookbook, dft, noise, response, same, sine, SR } from '../dsp.ts';

interface Settings { frequency: number; drive: number; even: number; amount: number }
const DEFAULTS: Settings = { frequency: 3000, drive: 12, even: 0.3, amount: 0.25 };

/** log cosh u without overflow, as c/effects/adaa_saturate.h writes it. */
const logcosh = (u: number) => Math.abs(u) + Math.log1p(Math.exp(-2 * Math.abs(u))) - Math.LN2;

/** The exciter as c/effects/exciter.h documents it, in double: RBJ highpass (the SVF's bilinear response), the band's
 * RMS level from a 10 ms mean square (at least -80 dBFS), the odd/even saturator through first-order ADAA on the band
 * divided by that level and multiplied by it again, the same highpass again, amount of it added. */
function model(x: Float32Array, s: Settings, sr = SR): Float64Array {
  const f = Math.fround, [b, a] = cookbook('highpass', f(s.frequency), Math.SQRT1_2, 0, sr);
  const g = Math.exp((f(s.drive) * Math.LN10) / 20) * 0.25, e = f(s.even), tb = Math.tanh(0.5), cb = 1 - tb * tb;
  const follow = 1 - Math.exp(-1 / (0.01 * sr));
  const sat = (u: number) => (1 - e) * Math.tanh(u) + (e / cb) * (Math.tanh(u + 0.5) - tb);
  const F = (u: number) => (1 - e) * logcosh(u) + (e / cb) * (logcosh(u + 0.5) - logcosh(0.5) - tb * u);
  const biquad = () => {
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    return (v: number) => {
      const y = (b[0]! * v + b[1]! * x1 + b[2]! * x2 - a[1]! * y1 - a[2]! * y2) / a[0]!;
      [x2, x1, y2, y1] = [x1, v, y1, y];
      return y;
    };
  };
  const hp1 = biquad(), hp2 = biquad(), y = new Float64Array(x.length);
  let u1 = 0, f1 = F(0), power = 0;
  for (let i = 0; i < x.length; i++) {
    const h = hp1(x[i]!);
    power += follow * (h * h - power);
    const level = Math.sqrt(Math.max(power, 1e-8)), u = (g * h) / level, d = u - u1, fu = F(u);
    const w = ((Math.abs(d) > 1e-6 ? (fu - f1) / d : sat((u + u1) / 2)) * level) / g;
    [u1, f1] = [u, fu];
    y[i] = x[i]! + f(s.amount) * hp2(w);
  }
  return y;
}

/** Energy of x's DFT between lo and hi Hz. */
function band(x: Float32Array | Float64Array, lo: number, hi: number, sr = SR): number {
  const [re, im] = dft(x), n = x.length;
  let e = 0;
  for (let k = 1; k < re.length; k++) {
    const hz = (k * sr) / n;
    if (hz >= lo && hz < hi) e += re[k]! ** 2 + im[k]! ** 2;
  }
  return e;
}

describe('exciter', () => {
  test('amount 0 passes the input bit for bit, whatever the other settings', async () => {
    for (const input of [[noise(6000, 1, 0.9), sine(6000, 7000, 0.5)], [new Float32Array([-0, 0, -0, 1, -1])]])
      for (const params of [{ amount: 0 }, { amount: 0, drive: 24, even: 1, frequency: 1000 }] as Record<string, number>[]) {
        const out = await exciter.render({ sampleRate: SR, input, params });
        out.forEach((y, c) => expect(same(y, input[c]!)).toBe(true));
      }
  });

  test('in the linear regime the added signal is amount x HP^2 x (1 + z^-1)/2 of the input', async () => {
    for (const [hz, frequency] of [[8000, 3000], [4800, 3000], [12000, 6000], [2400, 1000]] as const) {
      const x = sine(9600, hz, 1e-7); // -140 dBFS, under the follower's floor: tanh sees at most 1e-3, linear to 1e-6
      const [y] = await exciter.render({ sampleRate: SR, input: [x], params: { frequency, amount: 0.5 } });
      const added = Float64Array.from(y!, (v, i) => v - x[i]!).subarray(4800), dry = x.subarray(4800);
      const [ar, ai] = response(added, hz), [xr, xi] = response(dry, hz);
      const [hr, hi] = biquadResponse(...cookbook('highpass', frequency, Math.SQRT1_2, 0), hz);
      const w = (2 * Math.PI * hz) / SR;
      // amount x H^2 x (1 + e^-jw)/2, times X
      const h2r = hr * hr - hi * hi, h2i = 2 * hr * hi, avr = (1 + Math.cos(w)) / 2, avi = -Math.sin(w) / 2;
      const kr = 0.5 * (h2r * avr - h2i * avi), ki = 0.5 * (h2r * avi + h2i * avr);
      const wr = kr * xr - ki * xi, wi = kr * xi + ki * xr;
      expect(Math.abs(20 * Math.log10(Math.hypot(ar, ai) / Math.hypot(wr, wi)))).toBeLessThan(1e-3);
      expect(Math.abs(Math.atan2(ar * wi - ai * wr, ar * wr + ai * wi))).toBeLessThan(1e-3);
    }
  });

  test('the module equals the documented exciter, computed in double', async () => {
    const inputs = [noise(8000, 4, 0.7), sine(8000, 5000, 0.5), Float32Array.from(noise(8000, 9, 1), (v, i) => v * (i / 8000))];
    const cases: Settings[] = [DEFAULTS, { frequency: 1000, drive: 24, even: 1, amount: 1 }, { frequency: 12000, drive: 0, even: 0, amount: 0.7 }];
    for (const s of cases)
      for (const x of inputs) {
        const [y] = await exciter.render({ sampleRate: SR, input: [x], params: { ...s } });
        const want = model(x, s);
        let e = 0;
        for (let i = 0; i < x.length; i++) e = Math.max(e, Math.abs(y![i]! - want[i]!));
        expect({ ...s, error: e < 1e-5 }).toEqual({ ...s, error: true });
      }
  });

  // Requested 2026-12-06 (option A): drive sets how hard the band is saturated whatever its level, so a quiet band gets
  // the harmonics a loud one gets. Before, a -60 dBFS tone got its 3rd harmonic at -111.5 dB, a -20 dBFS one at -31.8.
  test('a quiet band gets the harmonics a loud one gets', async () => {
    const SR48 = 48000, n = 48000, at = (x: Float64Array, hz: number) => Math.hypot(...response(x, hz, SR48));
    const harmonics = async (amp: number) => {
      const x = sine(n, 4000, amp);
      const [y] = await exciter.render({ sampleRate: SR48, input: [x], params: { frequency: 3000, drive: 18, even: 0.5, amount: 1 } });
      const added = Float64Array.from(y!.subarray(4800), (v, i) => v - x[4800 + i]!), one = at(added, 4000);
      return [20 * Math.log10(at(added, 8000) / one), 20 * Math.log10(at(added, 12000) / one)];
    };
    const [loud2, loud3] = await harmonics(0.1), [quiet2, quiet3] = await harmonics(0.001); // -20 and -60 dBFS
    expect(Math.abs(quiet2! - loud2!)).toBeLessThan(0.1);
    expect(Math.abs(quiet3! - loud3!)).toBeLessThan(0.1);
    expect(quiet3!).toBeGreaterThan(-20); // measured -13.5 dB
  });

  test('the added energy below frequency / 2 stays 30 dB under the added energy above frequency', async () => {
    const n = 4096;
    const inputs = { noise: noise(4800 + n, 6, 0.7), sine5k: sine(4800 + n, 5000, 0.5), sine11k: sine(4800 + n, 11000, 0.5) };
    for (const [name, x] of Object.entries(inputs))
      for (const frequency of [1000, 3000, 8000]) {
        if (name === 'sine5k' && frequency > 5000) continue; // nothing above the band to excite
        const [y] = await exciter.render({ sampleRate: SR, input: [x], params: { frequency, drive: 24, even: 0.5, amount: 1 } });
        const added = Float64Array.from(y!.subarray(4800), (v, i) => v - x[4800 + i]!);
        const below = band(added, 0, frequency / 2), above = band(added, frequency, SR / 2);
        const ratio = 10 * Math.log10(above / below);
        expect({ name, frequency, ok: ratio >= 30 }).toEqual({ name, frequency, ok: true });
      }
  });

  test('channels run in SIMD lanes independently, beyond four channels too', async () => {
    const input = Array.from({ length: 6 }, (_, c) => noise(3000, c + 1, 0.2 * (c + 1)));
    const params = { drive: 18, even: 0.7, amount: 0.6, frequency: 2000 };
    const all = await exciter.render({ sampleRate: SR, input, params });
    for (let c = 0; c < input.length; c++) {
      const [mono] = await exciter.render({ sampleRate: SR, input: [input[c]!], params });
      expect(same(all[c]!, mono!)).toBe(true);
    }
  });
});
