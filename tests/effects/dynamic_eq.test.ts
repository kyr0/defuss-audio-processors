import { describe, expect, test } from 'bun:test';
import { dynamicEq } from '../../src/effects/dynamic_eq.ts';
import { clickScore } from '../click.ts';
import { impulse, noise, response, rms, same, sine, SR } from '../dsp.ts';
import { DEFAULTS, reference, type Jump, type Settings } from './dynamic_eq_reference.ts';

const toDb = (g: number) => 20 * Math.log10(g);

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
  // The probe of plans/2026-12-06_17-57_sound-controls-speed.md at the defaults (gain scored 61.2 before its glide),
  // and with the band on the probe's 220 Hz tone, where the 12 dB cut holds: there frequency scored 310.0, q 89.3,
  // gain 147.9 and range 13.2 before their glides (measured 2026-12-06).
  test('no parameter jump clicks: every click score below 3, at the defaults and with the band on the tone', async () => {
    for (const base of [{}, { frequency: 220 }] as Record<string, number>[])
      for (const q of dynamicEq.spec.params.filter((p) => !p.values))
        for (const f of [0.25, 0.75]) {
          const score = await clickScore(dynamicEq, q.name, q.min + f * (q.max - q.min), base);
          expect({ ...base, param: q.name, f, ok: score < 3 }).toEqual({ ...base, param: q.name, f, ok: true });
        }
  });

  // Measured worst: 1.8e-5 of the peak, the static model's own error at a 9 dB shelf gain (before the jump 1.1e-5).
  // Requested 2026-12-06 (plans/2026-12-06_22-30_clicks-everywhere.md): the glides take two stages, the detector and
  // the follower's coefficients glide too, and a range change glides the band gain onto the new curve.
  test('jumps of every continuous parameter glide: noise and tone bursts follow the model within 3e-5', async () => {
    const length = SR / 2;
    const bursts = (hz: number, gain: number) => sine(length, hz, gain).map((v, i) => ((i / (0.05 * SR)) & 1 ? v : 0.01 * v));
    const inputs = [[noise(length, 1, 0.5), noise(length, 2, 0.1)], [bursts(7000, 0.5), bursts(6500, 0.2)]];
    const jumps: [Partial<Settings>, Jump][] = [
      [{}, { at: 6001, to: { gain: 6, range: -6, frequency: 3000, q: 4, threshold: -45, ratio: 8 } }],
      [{ type: 2, frequency: 6000, q: 0.707, gain: -3, range: 9, threshold: -40 }, { at: 12_345, to: { gain: 9, range: -18, frequency: 9000, q: 2, threshold: -20, ratio: 2 } }],
      [{ type: 1, frequency: 300, gain: 4, detectorFrequency: 5000 }, { at: 777, to: { gain: -6, range: 0, frequency: 120, q: 0.3, ratio: 20 } }],
      [{ range: -18, threshold: -40 }, { at: 4321, to: { detectorFrequency: 3000, detectorQ: 0.5, attack: 0, release: 0.5 } }],
      [{ detectorFrequency: 9000, attack: 0.05, release: 0 }, { at: 2222, to: { detectorFrequency: 0, detectorQ: 8, attack: 0.001, release: 0.2, range: 6 } }],
    ];
    for (const input of inputs)
      for (const [c, jump] of jumps) {
        const s = { ...DEFAULTS, ...c };
        const out = await dynamicEq.render({ sampleRate: SR, input, params: { ...c },
          events: Object.entries(jump.to).map(([param, value]) => ({ frame: jump.at, param, value })) });
        const ref = reference(input, s, jump);
        out.forEach((y, ch) => {
          let e = 0, peak = 0;
          for (let n = 0; n < y.length; n++) {
            e = Math.max(e, Math.abs(y[n]! - ref[ch]![n]!));
            peak = Math.max(peak, Math.abs(ref[ch]![n]!));
          }
          expect({ ...c, ch, e: e / peak < 3e-5 }).toEqual({ ...c, ch, e: true });
        });
      }
  });
});
describe('dynamic_eq: mode wideband (plan 01 A5, wideband de-essing)', () => {
  /** A voice stand-in: a 200 Hz tone at -12 dBFS, with 7 kHz bursts at -6 dBFS (the "s") from 0.5 to 0.7 s and 1.2 to
   * 1.4 s. 7 kHz is the 35th harmonic of 200 Hz, so over whole 200 Hz cycles the burst is orthogonal to the tone. */
  const S = 0.25, BURSTS = [[24000, 33600], [57600, 67200]] as const;
  const voice = () => Float32Array.from({ length: 72000 }, (_, i) => S * Math.sin((2 * Math.PI * 200 * i) / SR)
    + (BURSTS.some(([a, b]) => i >= a && i < b) ? 0.5 * Math.sin((2 * Math.PI * 7000 * i) / SR) : 0));
  /** The 200 Hz tone's amplitude in [a, a + 4800) (20 whole cycles). */
  const tone = (y: Float32Array, a: number) => {
    let c = 0, s = 0;
    for (let i = a; i < a + 4800; i++) {
      c += y[i]! * Math.cos((2 * Math.PI * 200 * i) / SR);
      s += y[i]! * Math.sin((2 * Math.PI * 200 * i) / SR);
    }
    return (2 * Math.hypot(c, s)) / 4800;
  };
  const de = async (mode: number) => (await dynamicEq.render({ sampleRate: SR, input: [voice()], params: { mode, range: -12, threshold: -30, ratio: 4, release: 0.02 } }))[0]!;

  test('the tone passes bit for bit before the first burst, and its level is unity again after the release', async () => {
    const x = voice(), y = await de(1);
    expect(same(y.subarray(0, 24000), x.subarray(0, 24000))).toBe(true);
    expect(Math.abs(toDb(tone(y, 48000) / S))).toBeLessThan(0.05); // 0.3 s after the first burst
  });
  test('during a burst the whole program is cut by the range: the 200 Hz tone falls by 12 dB, as the burst does', async () => {
    const y = await de(1);
    for (const [a] of BURSTS) expect(Math.abs(toDb(tone(y, a + 2400) / S) + 12)).toBeLessThan(0.1);
  });
  test('split mode cuts the band only: the 200 Hz tone stays within 0.1 dB during a burst', async () => {
    const y = await de(0);
    for (const [a] of BURSTS) expect(Math.abs(toDb(tone(y, a + 2400) / S))).toBeLessThan(0.1);
  });
});
