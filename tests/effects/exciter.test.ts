import { describe, expect, test } from 'bun:test';
import { exciter } from '../../src/effects/exciter.ts';
import { clickScore, jumpScores } from '../click.ts';
import { biquadResponse, cookbook, dft, noise, response, same, sine, SR } from '../dsp.ts';
import { Oversampler } from '../lib/halfband_reference.ts';
import { aliasing as planAliasing, BINS } from './aliasing.ts';

interface Settings { frequency: number; drive: number; even: number; amount: number; listen?: number; tone?: number; oversampling?: number }
const DEFAULTS: Settings = { frequency: 3000, drive: 12, even: 0.3, amount: 0.25 };

/** The linear response of the 2x wet path's averaging, in double: up through the halfbands, (a + b) / 2 at the high
 * rate (the ADAA of a straight line), down; complex gain at `hz`. */
function chain(hz: number, sr = SR): [number, number] {
  const os = new Oversampler(1, Math.fround), n = 4096, ir = new Float64Array(n);
  let prev = 0;
  for (let i = 0; i < n; i++) {
    const up = os.up(i === 0 ? 1 : 0);
    ir[i] = os.down(up.map((b) => {
      const m = (prev + b) / 2;
      prev = b;
      return m;
    }));
  }
  return response(ir, hz, sr);
}

/** log cosh u without overflow, as c/effects/adaa_saturate.h writes it. */
const logcosh = (u: number) => Math.abs(u) + Math.log1p(Math.exp(-2 * Math.abs(u))) - Math.LN2;

/** The exciter as c/effects/exciter.h documents it, in double: RBJ highpass (the SVF's bilinear response), the band's
 * RMS level from a 10 ms mean square (at least -80 dBFS), the odd/even saturator through first-order ADAA on the band
 * divided by that level (at 2x on the oversampled samples, through HIIR's halfbands) and multiplied by it again, the
 * same highpass again, the tone lowpass below 20 kHz, amount of it added (or alone, with listen). */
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
  const lowpass = (() => {
    if ((s.tone ?? 20000) >= 20000) return (v: number) => v;
    const [lb, la] = cookbook('lowpass', f(s.tone!), Math.SQRT1_2, 0, sr);
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    return (v: number) => {
      const y = (lb[0]! * v + lb[1]! * x1 + lb[2]! * x2 - la[1]! * y1 - la[2]! * y2) / la[0]!;
      [x2, x1, y2, y1] = [x1, v, y1, y];
      return y;
    };
  })();
  const hp1 = biquad(), hp2 = biquad(), y = new Float64Array(x.length), os = new Oversampler(1, f), twice = (s.oversampling ?? 1) === 1;
  let u1 = 0, f1 = F(0), power = 0;
  const adaa = (u: number) => {
    const d = u - u1, fu = F(u), m = Math.abs(d) > 1e-6 ? (fu - f1) / d : sat((u + u1) / 2);
    [u1, f1] = [u, fu];
    return m;
  };
  for (let i = 0; i < x.length; i++) {
    const h = hp1(x[i]!);
    power += follow * (h * h - power);
    const level = Math.sqrt(Math.max(power, 1e-8)), u = (g * h) / level;
    const w = ((twice ? os.down(os.up(f(u)).map((b) => f(adaa(b)))) : adaa(u)) * level) / g;
    const added = f(s.amount) * lowpass(hp2(w));
    y[i] = s.listen ? added : x[i]! + added;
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

  test('in the linear regime the added signal is amount x HP^2 x the ADAA average (at 1x, (1 + z^-1)/2) of the input', async () => {
    for (const oversampling of [0, 1])
    for (const [hz, frequency] of [[8000, 3000], [4800, 3000], [12000, 6000], [2400, 1000]] as const) {
      const x = sine(9600, hz, 1e-7); // -140 dBFS, under the follower's floor: tanh sees at most 1e-3, linear to 1e-6
      const [y] = await exciter.render({ sampleRate: SR, input: [x], params: { frequency, amount: 0.5, oversampling } });
      const added = Float64Array.from(y!, (v, i) => v - x[i]!).subarray(4800), dry = x.subarray(4800);
      const [ar, ai] = response(added, hz), [xr, xi] = response(dry, hz);
      const [hr, hi] = biquadResponse(...cookbook('highpass', frequency, Math.SQRT1_2, 0), hz);
      const w = (2 * Math.PI * hz) / SR;
      // amount x H^2 x (1 + e^-jw)/2 at 1x, or the halfband chain around the high rate's average at 2x, times X
      const [avr, avi] = oversampling ? chain(hz) : [(1 + Math.cos(w)) / 2, -Math.sin(w) / 2];
      const h2r = hr * hr - hi * hi, h2i = 2 * hr * hi;
      const kr = 0.5 * (h2r * avr - h2i * avi), ki = 0.5 * (h2r * avi + h2i * avr);
      const wr = kr * xr - ki * xi, wi = kr * xi + ki * xr;
      expect(Math.abs(20 * Math.log10(Math.hypot(ar, ai) / Math.hypot(wr, wi)))).toBeLessThan(1e-3);
      expect(Math.abs(Math.atan2(ar * wi - ai * wr, ar * wr + ai * wi))).toBeLessThan(1e-3);
    }
  });

  test('the module equals the documented exciter, computed in double', async () => {
    const inputs = [noise(8000, 4, 0.7), sine(8000, 5000, 0.5), Float32Array.from(noise(8000, 9, 1), (v, i) => v * (i / 8000))];
    const cases: Settings[] = [DEFAULTS, { frequency: 1000, drive: 24, even: 1, amount: 1 }, { frequency: 12000, drive: 0, even: 0, amount: 0.7 },
      { ...DEFAULTS, oversampling: 0 }, { frequency: 1500, drive: 24, even: 0.5, amount: 1, oversampling: 0 },
      { frequency: 2000, drive: 18, even: 0.4, amount: 0.6, tone: 5000 }, { frequency: 2500, drive: 6, even: 0.2, amount: 0.8, listen: 1, tone: 9000 },
      { frequency: 1500, drive: 24, even: 0.5, amount: 1, listen: 1, oversampling: 0 }];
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
    expect(quiet3!).toBeGreaterThan(-20); // measured -12.7 dB at 2x (-13.5 dB at 1x)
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

  // Plan P2d (2026-12-06): the curve at 2x. The plan's figure, 5 kHz / 1 kHz, measured 2026-12-06: the docs preset
  // (1.5 kHz, drive 24, even 0.5, amount 1) -35.1 / -98.1 dB at 1x, -69.8 / -141.6 at 2x; the defaults -59.9 / -148.3
  // and -103.3 / -148.5.
  test('the 2x curve cuts the aliasing at 5 kHz by at least 25 dB', async () => {
    for (const params of [{ frequency: 1500, amount: 1, drive: 24, even: 0.5 }, {}] as Record<string, number>[]) {
      const one = await planAliasing(exciter, { ...params, oversampling: 0 }, BINS.k5), two = await planAliasing(exciter, params, BINS.k5);
      expect({ ...params, cut: one - two >= 25 }).toEqual({ ...params, cut: true });
    }
  });

  test('listen outputs only what is added: the render minus its input, silence at amount 0', async () => {
    const x = noise(6000, 12, 0.6);
    for (const oversampling of [0, 1]) {
      const params = { frequency: 2000, drive: 18, even: 0.4, amount: 0.7, oversampling };
      const [y] = await exciter.render({ sampleRate: SR, input: [x], params });
      const [solo] = await exciter.render({ sampleRate: SR, input: [x], params: { ...params, listen: 1 } });
      let e = 0;
      for (let i = 0; i < x.length; i++) e = Math.max(e, Math.abs(solo![i]! - (y![i]! - x[i]!)));
      expect(e).toBeLessThan(1e-6); // measured 3.0e-8: the rounding of x + added
      const [quiet] = await exciter.render({ sampleRate: SR, input: [x], params: { ...params, listen: 1, amount: 0 } });
      expect(quiet!.every((v) => v === 0)).toBe(true);
    }
  });

  test('tone lowpasses the added signal: at 4 kHz its energy above 8 kHz falls by more than 20 dB', async () => {
    const x = noise(4800 + 4096, 13, 0.7), params = { frequency: 2000, drive: 18, even: 0.5, amount: 1, listen: 1 };
    const [open] = await exciter.render({ sampleRate: SR, input: [x], params });
    const [dark] = await exciter.render({ sampleRate: SR, input: [x], params: { ...params, tone: 4000 } });
    const above = (y: Float32Array) => band(y.subarray(4800), 8000, SR / 2);
    expect(10 * Math.log10(above(open!) / above(dark!))).toBeGreaterThan(20); // measured 22.3 dB: 12 dB per octave
  });

  test('listen and tone glide: a toggle or a jump to 25% and 75% of the range scores a click below 3', async () => {
    // Measured 2026-12-06: 0.15 to 1.00.
    const jumps: [string, number, Record<string, number>][] = [['listen', 1, {}], ['listen', 0, { listen: 1 }], ['tone', 5750, {}], ['tone', 15250, {}], ['tone', 20000, { tone: 5750 }]];
    for (const [param, value, params] of jumps) expect({ param, value, score: (await clickScore(exciter, param, value, params)) < 3 }).toEqual({ param, value, score: true });
  });

  // plans/2026-12-06_22-30_clicks-everywhere.md: drive and frequency applied from their event's sample. With the band at
  // 1 kHz and amount 1 a drive jump stepped the added signal (tests/click.ts' jumpScores up to 164 at 1x, 117 at 2x) and
  // a frequency jump moved both highpasses at once (up to 9.3). Both now glide in two stages, drive in dB and frequency
  // in octaves, with the highpasses' coefficients per sample while it moves.
  test('drive and frequency: jumps and slow turns score below 3 at 1x and 2x', async () => {
    const cases: [string, number, number, Record<string, number>][] = [
      ['drive', 12, 0, {}], ['drive', 24, 0, { frequency: 1000, amount: 1 }], ['drive', 12, 0, { frequency: 1000, amount: 1, oversampling: 0 }],
      ['frequency', 1000, 16000, {}], ['frequency', 1000, 12250, { amount: 1 }], ['frequency', 1000, 12250, { amount: 1, oversampling: 0 }],
    ];
    for (const [param, from, to, params] of cases) {
      const s = await jumpScores(exciter, param, from, to, { params });
      expect({ param, from, to, params, jump: s.jump < 3, turn: s.turn < 3 }).toEqual({ param, from, to, params, jump: true, turn: true });
    }
  });
});
