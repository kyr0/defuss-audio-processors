import { describe, expect, test } from 'bun:test';
import { clipper } from '../../src/effects/clipper.ts';
import { noise, response, same, sine, SR } from '../dsp.ts';
import { design, groupDelayDc, Oversampler, STAGES } from '../lib/halfband_reference.ts';

const f = Math.fround;
const dbGain = (db: number) => f(Math.exp((db * Math.LN10) / 20));
interface Settings { drive: number; ceiling: number; knee: number; oversampling: number; safety: number }

/** The curve of c/effects/clipper.h in double, from its antiderivative F (even): x^2/2 on the line,
 * k^2/2 + k t + t^2/2 - t^3/(3w) + t^4/(12 w^2) on the cubic (t = |x| - k), F(k + w) + c (|x| - k - w) beyond. */
function shape(s: Settings) {
  const c = dbGain(s.ceiling), k = f((1 - f(s.knee)) * c), w = f(3 * f(c - k)), e = k + w;
  const fx = (x: number) => {
    const a = Math.abs(x), t = Math.min(Math.max(a - k, 0), w);
    return Math.sign(x) * (Math.min(a, k) + (w > 0 ? t - (t * t) / w + (t * t * t) / (3 * w * w) : 0));
  };
  const F = (x: number) => {
    const a = Math.abs(x);
    if (a <= k) return (a * a) / 2;
    const t = Math.min(a - k, w), knee = (k * k) / 2 + k * t + (t * t) / 2 - (w > 0 ? (t ** 3) / (3 * w) - (t ** 4) / (12 * w * w) : 0);
    return a <= e ? knee : knee + c * (a - e);
  };
  const mean = (a: number, b: number) => (Math.abs(b - a) < 1e-9 ? fx((a + b) / 2) : (F(b) - F(a)) / (b - a));
  return { c, k, fx, mean };
}

/** The clipper as its header documents it, in double: drive, curve (1x) or halfbands around the ADAA mean, clamp. */
function model(x: Float32Array, s: Settings): Float64Array {
  const { c, fx, mean } = shape(s), g = dbGain(s.drive), os = new Oversampler(s.oversampling, f);
  const y = new Float64Array(x.length);
  let prev = 0;
  for (let i = 0; i < x.length; i++) {
    const v = f(x[i]! * g);
    let out: number;
    if (s.oversampling === 0) out = fx(v);
    else out = os.down(os.up(v).map((b) => {
      const m = mean(prev, b);
      prev = b;
      return m;
    }));
    y[i] = s.safety || s.oversampling === 0 ? Math.min(Math.max(out, -c), c) : out;
  }
  return y;
}

/** Energy of everything but the harmonics of f0 below Nyquist, relative to the fundamental, in dB, over the last 0.1 s
 * of a 0.6 s render (whole periods: f0 a multiple of 10 Hz). */
async function aliasing(sr: number, f0: number, s: Partial<Settings>): Promise<number> {
  const n = sr / 10, x = sine(sr / 2 + n, f0, 0.5, sr);
  const [y] = await clipper.render({ sampleRate: sr, input: [x], params: { ...s } });
  const seg = y!.subarray(sr / 2);
  const energy = (hz: number) => {
    const [re, im] = response(seg, hz, sr);
    return (2 * (re * re + im * im)) / n;
  };
  let total = 0, harmonics = 0;
  for (const v of seg) total += v * v;
  for (let h = f0; h < sr / 2; h += f0) harmonics += energy(h);
  return 10 * Math.log10((total - harmonics) / energy(f0));
}

describe('clipper', () => {
  test('with safety on, or at 1x, no output sample exceeds the ceiling, hard and soft', async () => {
    const input = [sine(9600, 5000, 1), noise(9600, 2, 1), sine(9600, 110, 0.9)];
    const modes = [[0, 0], [0, 1], [1, 1], [2, 1], [3, 1]] as const; // [oversampling, safety]
    for (const [oversampling, safety] of modes)
      for (const knee of [0, 0.4, 1])
        for (const ceiling of [0, -6, -24]) {
          const out = await clipper.render({ sampleRate: SR, input, params: { drive: 24, knee, ceiling, oversampling, safety } });
          const c = dbGain(ceiling);
          for (const y of out) expect(Math.max(...y.map(Math.abs))).toBeLessThanOrEqual(c);
        }
  });

  test('with safety off (the default) the oversampled output overshoots the ceiling by the halfbands\' ringing', async () => {
    // 48 kHz, hard knee, ceiling 0 dBFS, +18 dB drive on a sine at 0.5: at most +2.6 dB at 5 kHz, +0.1 dB at 110 Hz.
    for (const [hz, bound] of [[5000, 2.6], [110, 0.1]] as const)
      for (const oversampling of [1, 2, 3]) {
        const [y] = await clipper.render({ sampleRate: SR, input: [sine(SR / 2, hz, 0.5)], params: { drive: 18, oversampling } });
        const peak = 20 * Math.log10(Math.max(...y!.subarray(SR / 4).map(Math.abs)));
        expect({ hz, oversampling, over: peak > 0 && peak <= bound }).toEqual({ hz, oversampling, over: true });
      }
  });

  test('at 1x and 0 dB drive the input passes bit for bit below the knee', async () => {
    for (const [knee, ceiling] of [[0, 0], [0.5, -6], [1, 0], [0.25, -24]] as const) {
      const k = f((1 - knee) * dbGain(ceiling)), x = noise(8192, 7, 1).map((v) => v * k);
      const negativeZero = new Float32Array([-0, 0, -0, k, -k]);
      for (const input of [x, negativeZero]) {
        const [y] = await clipper.render({ sampleRate: SR, input: [input], params: { oversampling: 0, knee, ceiling } });
        expect(same(y!, input)).toBe(true);
      }
    }
  });

  test('the module equals the documented clipper, computed in double, at every oversampling', async () => {
    const x = Float32Array.from(noise(6000, 3, 1), (v, i) => v * (0.2 + i / 3000)); // from inside the knee to far beyond
    const burst = sine(6000, 3170, 0.9);
    const cases: Settings[] = [
      { drive: 0, ceiling: 0, knee: 0, oversampling: 0, safety: 1 },
      { drive: 12, ceiling: -3, knee: 0.6, oversampling: 0, safety: 1 },
      { drive: 6, ceiling: -1, knee: 0.3, oversampling: 1, safety: 0 },
      { drive: 18, ceiling: 0, knee: 0, oversampling: 2, safety: 1 },
      { drive: 9, ceiling: -12, knee: 1, oversampling: 3, safety: 0 },
      { drive: 24, ceiling: -6, knee: 0.1, oversampling: 3, safety: 1 },
    ];
    for (const s of cases)
      for (const input of [x, burst]) {
        const [y] = await clipper.render({ sampleRate: SR, input: [input], params: { ...s } });
        const want = model(input, s);
        let e = 0;
        for (let i = 0; i < y!.length; i++) e = Math.max(e, Math.abs(y![i]! - want[i]!));
        expect({ ...s, error: e < 2e-5 }).toEqual({ ...s, error: true });
      }
  });

  test('aliasing of a 5 kHz sine at +18 dB drive: at least 30 dB below the 1x clipper without safety, lower with it', async () => {
    for (const sr of [44100, 48000])
      for (const knee of [0, 0.5]) {
        const naive = await aliasing(sr, 5000, { drive: 18, knee, oversampling: 0 });
        for (const oversampling of [1, 2, 3]) {
          const free = await aliasing(sr, 5000, { drive: 18, knee, oversampling, safety: 0 });
          const safe = await aliasing(sr, 5000, { drive: 18, knee, oversampling, safety: 1 });
          expect({ sr, knee, oversampling, reduction: naive - free >= 30 }).toEqual({ sr, knee, oversampling, reduction: true });
          expect({ sr, knee, oversampling, reduction: naive - safe >= 5 }).toEqual({ sr, knee, oversampling, reduction: true });
        }
      }
  });

  test('below the knee the oversampled path is unity gain to 0.45 fs but for the ADAA droop, with the stated delay', async () => {
    const n = 8192, x = new Float32Array(n);
    x[0] = 1e-3; // far below the knee
    const delays = STAGES.map(([c, t]) => groupDelayDc(design(c, t)));
    for (const oversampling of [1, 2, 3]) {
      const F = 2 ** oversampling;
      const [y] = await clipper.render({ sampleRate: SR, input: [x], params: { oversampling } });
      for (let i = 0; i <= 45; i++) {
        const hz = (i / 100) * SR, [re, im] = response(y!, hz);
        const droop = 20 * Math.log10(Math.abs(Math.cos((Math.PI * hz) / (F * SR))));
        expect(Math.abs(20 * Math.log10(Math.hypot(re, im) / 1e-3) - droop)).toBeLessThan(1e-4);
      }
      const phase = (hz: number) => Math.atan2(response(y!, hz)[1], response(y!, hz)[0]);
      const measured = -(phase(20) - phase(10)) / ((2 * Math.PI * 10) / SR);
      const stated = delays.slice(0, oversampling).reduce((s, d, i) => s + (2 * d - 1) / 2 ** (i + 1), 0) + 1 / (2 * F);
      expect(measured).toBeCloseTo(stated, 2);
      expect(Math.round(stated * 1000) / 1000).toBe([3.364, 4.481, 4.944][oversampling - 1]!);
    }
  });

  // Six channels run as a group of four lanes and a group of two, which packs both halfband paths in one vector; a
  // mono render packs too, so equal channels show both layouts compute the same bits at every oversampling.
  test('channels run in SIMD lanes independently, beyond four channels too', async () => {
    const input = Array.from({ length: 6 }, (_, c) => noise(3000, c + 1, 0.3 * (c + 1)));
    for (const oversampling of [0, 1, 2, 3]) {
      const params = { drive: 12, knee: 0.5, oversampling };
      const all = await clipper.render({ sampleRate: SR, input, params });
      for (let c = 0; c < input.length; c++) {
        const [mono] = await clipper.render({ sampleRate: SR, input: [input[c]!], params });
        expect(same(all[c]!, mono!)).toBe(true);
      }
    }
  });
});
