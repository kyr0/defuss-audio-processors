import { describe, expect, test } from 'bun:test';
import { sidechainCompressor } from '../../src/effects/sidechain_compressor.ts';
import { noise, rms, same, sine, SR } from '../dsp.ts';
import { coefficient as coef, deviation, staticCurve } from '../lib/dynamics_reference.ts';

const f = Math.fround;
const dbGain = (db: number) => 10 ** (db / 20);
const toDb = (g: number) => 20 * Math.log10(g);
const coefficient = (seconds: number) => coef(seconds, SR);

interface Settings {
  threshold: number; ratio: number; knee: number; attack: number; release: number; keyHighpass: number;
  source: number; makeup: number; mix: number;
}
const DEFAULTS: Settings = {
  threshold: -24, ratio: 4, knee: 6, attack: 0.002, release: 0.15, keyHighpass: 20, source: 0, makeup: 0, mix: 1,
};

/** The compressor as c/effects/sidechain_compressor.h documents it, in double: the gain on every sample. */
function reference(audio: Float32Array[], key: Float32Array[], s: Settings): Float64Array {
  const det = s.source ? audio : key;
  const g = Math.tan((Math.PI * s.keyHighpass) / SR), k = Math.SQRT2;
  const a1 = 1 / (1 + g * (g + k)), a2 = g * a1, a3 = g * a2;
  const ic = det.map(() => [0, 0]);
  const attack = coefficient(s.attack), release = coefficient(s.release);
  const gains = new Float64Array(audio[0]!.length);
  let y = 0;
  for (let n = 0; n < gains.length; n++) {
    let level = 0;
    det.forEach((x, c) => {
      const st = ic[c]!, v3 = x[n]! - st[1]!;
      const v1 = a1 * st[0]! + a2 * v3, v2 = st[1]! + a2 * st[0]! + a3 * v3;
      st[0] = 2 * v1 - st[0]!;
      st[1] = 2 * v2 - st[1]!;
      level = Math.max(level, Math.abs(x[n]! - k * v1 - v2));
    });
    const xg = toDb(Math.max(level, 1e-6));
    const xl = xg - staticCurve(xg, s.threshold, s.ratio, s.knee);
    y = xl + (xl > y ? attack : release) * (y - xl);
    gains[n] = 1 + s.mix * (dbGain(s.makeup - y) - 1);
  }
  return gains;
}

/** An alternating +-amplitude key per segment [seconds, dB]: a tone at fs/2, which the key highpass passes exactly,
 * so |key| after the highpass is the amplitude on every sample. */
function nyquist(...segments: [number, number][]): Float32Array {
  const x = new Float32Array(segments.reduce((n, [s]) => n + Math.round(s * SR), 0));
  let at = 0;
  for (const [s, db] of segments) {
    const a = f(dbGain(db)), end = at + Math.round(s * SR);
    for (; at < end; at++) x[at] = at % 2 ? -a : a;
  }
  return x;
}

/** Kicks: a 60 Hz sine decaying with a 60 ms time constant, peak 0.9, every `period` seconds. */
function kicks(length: number, period = 0.5): Float32Array {
  const p = Math.round(period * SR);
  return Float32Array.from({ length }, (_, i) => 0.9 * Math.exp(-(i % p) / (0.06 * SR)) * Math.sin((2 * Math.PI * 60 * (i % p)) / SR));
}

const dc = (length: number, v = 0.25) => new Float32Array(length).fill(v);
const render = (audio: Float32Array[], key: Float32Array[], params: Partial<Settings> = {}) =>
  sidechainCompressor.render({ sampleRate: SR, input: [...audio, ...key], params: { ...params } });

describe('sidechain_compressor', () => {
  // Regression (review of 2026-12-05): mix 0 with gain reduction gave w = -0, which turned a -0 input into +0.
  test('mix 0 passes the audio bit for bit while the key ducks, -0 included', async () => {
    const audio = Float32Array.from({ length: 4800 }, (_, i) => (i % 3 === 0 ? -0 : Math.sin(i / 7) * 0.5));
    const key = Float32Array.from({ length: 4800 }, () => 0.9);
    const [l, r] = await sidechainCompressor.render({ sampleRate: SR, input: [audio, audio, key, key], params: { threshold: -40, ratio: 20, mix: 0 } });
    expect(l!.every((v, i) => Object.is(v, audio[i]))).toBe(true);
    expect(r!.every((v, i) => Object.is(v, audio[i]))).toBe(true);
  });

  test('the static gain follows the paper\'s soft-knee curve within 0.01 dB, with makeup and mix', async () => {
    const cases: Partial<Settings>[] = [
      { threshold: -24, ratio: 4, knee: 6 },
      { threshold: -30, ratio: 100, knee: 0 },
      { threshold: -20, ratio: 2, knee: 24 },
      { threshold: -24, ratio: 4, knee: 6, makeup: 6, mix: 0.5 },
    ];
    const levels = Array.from({ length: 61 }, (_, i) => -60 + i);
    const segment = 0.05, n = Math.round(segment * SR);
    const key = nyquist(...levels.map((l) => [segment, l] as [number, number]));
    const audio = dc(key.length);
    for (const c of cases) {
      const s = { ...DEFAULTS, ...c, attack: 0, release: 0 };
      const [out] = await render([audio, audio], [key, key], s);
      const worst = Math.max(...levels.map((l, i) => {
        const level = toDb(f(dbGain(l)));
        const g = 1 + s.mix * (dbGain(s.makeup - (level - staticCurve(level, s.threshold, s.ratio, s.knee))) - 1);
        return Math.abs(toDb(out![(i + 1) * n - 1]! / 0.25) - toDb(g));
      }));
      expect({ ...c, worst: worst < 0.01 }).toEqual({ ...c, worst: true });
    }
  });

  test('the gain reduction rises with the attack and falls with the release time constant', async () => {
    const attack = 0.01, release = 0.1;
    const key = nyquist([0.1, -40], [0.3, -6], [0.6, -40]);
    const audio = dc(key.length);
    const [out] = await render([audio, audio], [key, key], { ratio: 4, knee: 0, attack, release });
    const reduction = (i: number) => -toDb(out![i]! / 0.25);
    const on = 0.1 * SR, off = 0.4 * SR, full = 0.75 * (-6 + 24);
    const a = coefficient(attack), r = coefficient(release);
    for (let k = 0; k < 0.3 * SR; k += 7) expect(Math.abs(reduction(on + k) - full * (1 - a ** (k + 1)))).toBeLessThan(0.02);
    for (let k = 0; k < 0.6 * SR; k += 7) expect(Math.abs(reduction(off + k) - full * (1 - a ** (0.3 * SR)) * r ** (k + 1))).toBeLessThan(0.02);
    expect(reduction(on + attack * SR - 1)).toBeCloseTo(full * (1 - Math.exp(-1)), 1); // 1 - 1/e in one time constant
    expect(reduction(off + release * SR - 1)).toBeCloseTo(full * Math.exp(-1), 1);
    expect(out![on - 1]).toBe(0.25); // below the threshold: no reduction at all
  });

  test('noise and kick keys follow a double-precision model of the header within 2e-3 dB', async () => {
    const length = SR;
    const keys = [[kicks(length), kicks(length).map((v) => 0.5 * v)], [noise(length, 3, 0.3), noise(length, 4, 0.05)]];
    const cases: Partial<Settings>[] = [{}, { attack: 0, release: 0, knee: 0, ratio: 100, threshold: -40 },
      { keyHighpass: 300, knee: 24, makeup: 9, mix: 0.7, release: 0.5 }, { source: 1, threshold: -50 }];
    for (const key of keys)
      for (const c of cases) {
        const s = { ...DEFAULTS, ...c };
        const audio = s.source ? key : [dc(length), noise(length, 9, 0.5)];
        const out = await render(audio, key, s);
        const g = reference(audio, key, s);
        // 2e-3 dB of gain is 2.3e-4 of the signal. The float highpass at 20 Hz carries the largest error: with attack
        // and release 0 it reaches the gain unsmoothed, 1.4e-4 on the kicks (measured); the other cases stay below 1.3e-5.
        out.forEach((y, ch) => expect({ ...c, ch, ok: deviation(y, audio[ch]!, g) < 2.3e-4 }).toEqual({ ...c, ch, ok: true }));
      }
  });

  test('an external kick ducks a steady tone on each kick and, with release 0.1 s, lets it back before the next', async () => {
    const length = 2 * SR, w = 0.01 * SR;
    const tone = sine(length, 220, 0.25);
    const key = kicks(length);
    const [ducked] = await render([tone, tone], [key, key], { release: 0.1 });
    const [own] = await render([tone, tone], [key, key], { source: 1 });
    const windowDb = (y: Float32Array, at: number) => toDb(rms(y, at, at + w) / rms(tone, at, at + w));
    for (let beat = 0; beat < 4; beat++) {
      const start = beat * 0.5 * SR;
      expect(windowDb(ducked!, start + 0.02 * SR)).toBeLessThan(-10); // 20 to 30 ms into the kick
      expect(windowDb(ducked!, start + 0.49 * SR - w)).toBeGreaterThan(-0.5); // just before the next kick
    }
    // The internal source hears only the tone: a steady reduction, no pumping on the kicks.
    const levels = Array.from({ length: 180 }, (_, i) => windowDb(own!, 0.1 * SR + i * w));
    expect(Math.max(...levels) - Math.min(...levels)).toBeLessThan(0.1);
  });

  test('the key highpass keeps a bass key from ducking', async () => {
    const length = SR;
    const bass = sine(length, 50, 0.5), audio = dc(length);
    const duck = async (keyHighpass: number) => {
      const [out] = await render([audio, audio], [bass, bass], { keyHighpass });
      return -toDb(Math.min(...out!.subarray(0.5 * SR)) / 0.25);
    };
    const flat = await duck(20), filtered = await duck(150);
    expect(flat).toBeGreaterThan(10);
    expect(filtered).toBeLessThan(1);
  });

  test('detection is linked: a key in either channel gives the same gain to both outputs', async () => {
    const length = SR / 2, key = kicks(length), silent = new Float32Array(length);
    const audio = [noise(length, 1, 0.3), noise(length, 2, 0.3)];
    const left = await render(audio, [key, silent]);
    const right = await render(audio, [silent, key]);
    left.forEach((y, c) => expect(same(y, right[c]!)).toBe(true));
    expect(rms(left[0]!, 0, 0.1 * SR)).toBeLessThan(0.5 * rms(audio[0]!, 0, 0.1 * SR));
  });

  test('ratio 1, mix 0 and a silent key pass the audio bit for bit', async () => {
    const length = SR / 2;
    const audio = [noise(length, 1, 0.8), sine(length, 440, 0.5)];
    const key = [kicks(length), noise(length, 5, 1)];
    const silent = [new Float32Array(length), new Float32Array(length)];
    for (const [k, params] of [[key, { ratio: 1 }], [key, { mix: 0, threshold: -60, ratio: 100 }],
      [key, { ratio: 1, source: 1, threshold: -60, attack: 0, release: 0 }], [silent, { threshold: -60, ratio: 100 }]] as const) {
      const out = await render(audio, [...k], params);
      out.forEach((y, c) => expect(same(y, audio[c]!)).toBe(true));
    }
  });

  test('a reset at frame n gives the same samples from n on as a fresh render of the rest', async () => {
    const n = 5001, length = SR / 2;
    const input = [noise(length, 1, 0.5), noise(length, 2, 0.5), kicks(length), noise(length, 4, 0.2)];
    const params = { threshold: -40, release: 0.5 };
    const reset = await sidechainCompressor.render({ sampleRate: SR, input, params, events: [{ frame: n, reset: true }] });
    const plain = await sidechainCompressor.render({ sampleRate: SR, input, params });
    const fresh = await sidechainCompressor.render({ sampleRate: SR, input: input.map((c) => c.subarray(n)), params });
    reset.forEach((y, c) => {
      expect(same(y.subarray(n), fresh[c]!)).toBe(true);
      expect(same(plain[c]!.subarray(n), fresh[c]!)).toBe(false);
    });
  });
});
