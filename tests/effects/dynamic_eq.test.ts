import { describe, expect, test } from 'bun:test';
import { dynamicEq } from '../../src/effects/dynamic_eq.ts';
import { impulse, noise, response, rms, same, sine, SR } from '../dsp.ts';
import { coefficient } from '../lib/dynamics_reference.ts';

const toDb = (g: number) => 20 * Math.log10(g);

interface Settings {
  type: number; frequency: number; q: number; gain: number; threshold: number; ratio: number; range: number;
  attack: number; release: number; detectorFrequency: number; detectorQ: number; listen: number;
}
const DEFAULTS: Settings = {
  type: 0, frequency: 7000, q: 1, gain: 0, threshold: -30, ratio: 4, range: -12, attack: 0.002, release: 0.08,
  detectorFrequency: 0, detectorQ: 2, listen: 0,
};

/** |H| of the analog prototype at the prewarped frequency, which the bilinear transform maps exactly. */
function prototype(type: number, f0: number, q: number, gainDb: number, hz: number): number {
  const w = Math.tan((Math.PI * hz) / SR) / Math.tan((Math.PI * f0) / SR), A = 10 ** (gainDb / 40), sa = Math.sqrt(A);
  // Numerator and denominator as [constant, s, s^2] coefficients, evaluated at s = j w.
  const [num, den] = type === 0 ? [[1, A / q, 1], [1, 1 / (A * q), 1]]
    : type === 1 ? [[A * A, A * sa / q, A], [1, sa / q, A]]
    : [[A, A * sa / q, A * A], [A, sa / q, 1]];
  const mag = (c: number[]) => Math.hypot(c[0]! - c[2]! * w * w, c[1]! * w);
  return mag(num) / mag(den);
}

/** The dynamic EQ as c/effects/dynamic_eq.h documents it, in double: the output channels. */
function reference(input: Float32Array[], s: Settings): Float64Array[] {
  const fd = s.detectorFrequency >= 20 ? s.detectorFrequency : s.frequency;
  const svf = (hz: number, q: number) => {
    const g = Math.tan((Math.PI * hz) / SR), k = 1 / q, a1 = 1 / (1 + g * (g + k));
    return { k, a1, a2: g * a1, a3: g * g * a1 };
  };
  const tick = (c: { a1: number; a2: number; a3: number }, st: number[], x: number) => {
    const v3 = x - st[1]!, v1 = c.a1 * st[0]! + c.a2 * v3, v2 = st[1]! + c.a2 * st[0]! + c.a3 * v3;
    st[0] = 2 * v1 - st[0]!;
    st[1] = 2 * v2 - st[1]!;
    return [v1, v2] as const;
  };
  const det = svf(fd, s.detectorQ), g0 = Math.tan((Math.PI * s.frequency) / SR), k0 = 1 / s.q;
  const ds = input.map(() => [0, 0]), bs = input.map(() => [0, 0]);
  const attack = coefficient(s.attack, SR), release = coefficient(s.release, SR);
  const out = input.map((x) => new Float64Array(x.length));
  let y = 0;
  for (let n = 0; n < input[0]!.length; n++) {
    const bp = input.map((x, c) => det.k * tick(det, ds[c]!, x[n]!)[0]);
    const level = toDb(Math.max(1e-6, ...bp.map(Math.abs)));
    const r = (1 - 1 / s.ratio) * Math.max(0, level - s.threshold);
    y = r + (r > y ? attack : release) * (y - r);
    const G = s.gain + Math.sign(s.range || 1) * Math.min(y, Math.abs(s.range)), A = 10 ** (G / 40);
    let g = g0, k = k0, m0 = 1, m1: number, m2 = 0;
    if (s.type === 0) [k, m1] = [k0 / A, (k0 / A) * (A * A - 1)];
    else if (s.type === 1) [g, m1, m2] = [g0 / Math.sqrt(A), k0 * (A - 1), A * A - 1];
    else [g, m0, m1, m2] = [g0 * Math.sqrt(A), A * A, k0 * (1 - A) * A, 1 - A * A];
    const a1 = 1 / (1 + g * (g + k)), band = { a1, a2: g * a1, a3: g * g * a1 };
    input.forEach((x, c) => {
      const [v1, v2] = tick(band, bs[c]!, x[n]!);
      out[c]![n] = s.listen ? bp[c]! : G !== 0 ? m0 * x[n]! + m1 * v1 + m2 * v2 : x[n]!;
    });
  }
  return out;
}

const render = (input: Float32Array[], params: Partial<Settings>) =>
  dynamicEq.render({ sampleRate: SR, input, params: { ...params } });

describe('dynamic_eq', () => {
  // Measured worst: 1e-4 dB.
  test('below the threshold each band type matches its analog prototype within 0.001 dB', async () => {
    const cases: Partial<Settings>[] = [
      { type: 0, frequency: 7000, q: 1, gain: 9 }, { type: 0, frequency: 7000, q: 1, gain: -9 },
      { type: 0, frequency: 300, q: 4, gain: 6 }, { type: 1, frequency: 200, q: 0.707, gain: 6 },
      { type: 1, frequency: 200, q: 2, gain: -12 }, { type: 2, frequency: 6000, q: 0.707, gain: -6 },
      { type: 2, frequency: 6000, q: 2, gain: 12 },
    ];
    const scale = 1e-3; // an impulse at -60 dB stays below the -30 dB threshold, so only the static gain acts
    for (const c of cases) {
      const s = { ...DEFAULTS, ...c };
      const [ir] = await render([impulse(16384).map((v) => v * scale)], s);
      let worst = 0;
      for (let hz = 20; hz <= 20000; hz *= 1.05) {
        const [re, im] = response(ir!, hz);
        worst = Math.max(worst, Math.abs(toDb(Math.hypot(re, im) / scale) - toDb(prototype(s.type, s.frequency, s.q, s.gain, hz))));
      }
      expect({ ...c, ok: worst < 1e-3 }).toEqual({ ...c, ok: true });
    }
  });

  // A steady tone at the band and detector frequency; measured worst 7e-4 dB.
  test('above the threshold the band moves by the gain reduction, limited to the range, within 0.005 dB', async () => {
    const length = SR / 2;
    for (const level of [-40, -20, -6])
      for (const ratio of [2, 4])
        for (const range of [-12, -6, 6])
          for (const gain of [0, 3]) {
            const x = sine(length, 1000, 10 ** (level / 20));
            const s = { ...DEFAULTS, frequency: 1000, ratio, range, gain, attack: 0, release: 1 };
            const [y] = await render([x], s);
            const r = (1 - 1 / ratio) * Math.max(0, level - s.threshold);
            const expected = gain + Math.sign(range) * Math.min(r, Math.abs(range));
            const measured = toDb(rms(y!, length - 0.1 * SR, length) / rms(x, length - 0.1 * SR, length));
            expect({ level, ratio, range, gain, ok: Math.abs(measured - expected) < 5e-3 })
              .toEqual({ level, ratio, range, gain, ok: true });
          }
  });

  test('the detector hears its own band: tuned an octave above a tone it does not react', async () => {
    const x = sine(SR / 2, 1000, 0.1); // -20 dB
    const params = { frequency: 1000, threshold: -25, range: -12 };
    const [away] = await render([x], { ...params, detectorFrequency: 2000 }); // the bandpass gives -30 dB there
    const [on] = await render([x], { ...params, detectorFrequency: 1000 });
    expect(same(away!, x)).toBe(true);
    expect(rms(on!, SR / 4, SR / 2)).toBeLessThan(0.9 * rms(x, SR / 4, SR / 2));
  });

  // Measured worst: 8e-6 of the peak.
  test('noise and tone bursts follow a double-precision model of the header within 3e-5; listen outputs the detector band', async () => {
    const length = SR / 2;
    const bursts = (hz: number, gain: number) => sine(length, hz, gain).map((v, i) => ((i / (0.05 * SR)) & 1 ? v : 0.01 * v));
    const inputs = [[noise(length, 1, 0.5), noise(length, 2, 0.1)], [bursts(7000, 0.5), bursts(6500, 0.2)]];
    const cases: Partial<Settings>[] = [{}, { type: 2, frequency: 6000, q: 0.707, range: -18, ratio: 10, threshold: -40 },
      { type: 1, frequency: 300, gain: -4, range: 9, attack: 0, release: 0, detectorFrequency: 5000, detectorQ: 0.5 },
      { listen: 1, detectorFrequency: 6000, detectorQ: 4 }];
    for (const input of inputs)
      for (const c of cases) {
        const out = await render(input, c);
        const ref = reference(input, { ...DEFAULTS, ...c });
        out.forEach((y, ch) => {
          let e = 0, peak = 0;
          for (let n = 0; n < y.length; n++) {
            e = Math.max(e, Math.abs(y[n]! - ref[ch]![n]!));
            peak = Math.max(peak, Math.abs(ref[ch]![n]!));
          }
          expect({ ...c, ch, ok: e / peak < 3e-5 }).toEqual({ ...c, ch, ok: true });
        });
      }
  });

  test('gain 0 and range 0 pass the input bit for bit, whatever the type', async () => {
    const input = [noise(SR / 2, 1, 0.9), sine(SR / 2, 7000, 0.5)];
    for (const type of [0, 1, 2]) {
      const out = await render(input, { type, gain: 0, range: 0, threshold: -60, ratio: 20 });
      out.forEach((y, c) => expect(same(y, input[c]!)).toBe(true));
    }
  });

  test('a reset at frame n gives the same samples from n on as a fresh render of the rest', async () => {
    const n = 5001, input = [noise(SR / 2, 1, 0.5), noise(SR / 2, 2, 0.3)];
    const params = { gain: 3, release: 0.5, threshold: -40 };
    const reset = await dynamicEq.render({ sampleRate: SR, input, params, events: [{ frame: n, reset: true }] });
    const plain = await dynamicEq.render({ sampleRate: SR, input, params });
    const fresh = await dynamicEq.render({ sampleRate: SR, input: input.map((c) => c.subarray(n)), params });
    reset.forEach((y, c) => {
      expect(same(y.subarray(n), fresh[c]!)).toBe(true);
      expect(same(plain[c]!.subarray(n), fresh[c]!)).toBe(false);
    });
  });
});
