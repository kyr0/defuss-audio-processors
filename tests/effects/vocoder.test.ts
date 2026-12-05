import { describe, expect, test } from 'bun:test';
import { vocoder } from '../../src/effects/vocoder.ts';
import { readFileSync } from 'node:fs';
import { decodeWav } from '../../site/audio.ts';
import { biquadResponse, cookbook, noise, powerAbove, rms, same, sine, SR } from '../dsp.ts';

interface Settings {
  bands: number; lowFrequency: number; highFrequency: number; q: number; attack: number; release: number;
  formantShift: number; flatten: number; unvoiced: number; mix: number; gain: number;
}
const DEFAULTS: Settings = {
  bands: 16, lowFrequency: 100, highFrequency: 8000, q: 1, attack: 0.005, release: 0.05, formantShift: 0, flatten: 1, unvoiced: 0.2, mix: 1, gain: 0,
};
const f = Math.fround;
const hz = (x: number) => Math.min(Math.max(f(x), 1), f(Math.min(20000, f(0.49 * SR))));
const KAPPA = 0.251, KAPPA_FLAT = 1.58, REFERENCE = 10 ** (-18 / 20), CAP = f(10 ** (-30 / 20)), EPSILON = f(1e-9);

/** The band design of c/effects/vocoder.h: centers, Q, the TPT SVF coefficients (float) of every band and the two
 * normalizations. */
function design(s: Settings) {
  const lo = hz(s.lowFrequency), hi = Math.max(lo, hz(s.highFrequency)), b = Math.floor(f(s.bands) + 0.5);
  const rho = Math.exp(Math.log(hi / lo) / (b - 1)), d = Math.sqrt(rho) - 1 / Math.sqrt(rho);
  const q = Math.min(100, Math.max(0.1, d > 0 ? (f(s.q) * Math.sqrt(Math.SQRT2 - 1)) / d : 100));
  const shift = Math.exp((-f(s.formantShift) * Math.LN2) / 12);
  const svf = (center: number) => {
    const g = Math.tan((Math.PI * hz(center)) / SR), a = 1 / (1 + g * (g + 1 / q));
    return { a1: f(a), a2: f(g * a), a3: f(g * g * a), k: f(1 / q), g };
  };
  const centers = Array.from({ length: b }, (_, i) => lo * Math.exp(Math.log(rho) * i));
  let power = 0;
  for (const c of centers) power += (Math.sin((2 * Math.PI * hz(c)) / SR) / (4 * q)) * (Math.sin((2 * Math.PI * hz(c * shift)) / SR) / (4 * q));
  const bank = Math.log(rho) > 1e-9 ? Math.PI / (4 * q * Math.log(rho)) : b;
  const g = Math.tan((Math.PI * hz(hi)) / SR), a = 1 / (1 + g * (g + Math.SQRT2));
  return {
    centers, q, syn: centers.map(svf), ana: centers.map((c) => svf(c * shift)),
    plain: f(KAPPA / (REFERENCE * Math.sqrt(power))), flat: f(KAPPA_FLAT / Math.sqrt(bank)),
    hp: { a1: f(a), a2: f(g * a), a3: f(g * g * a), k: f(Math.SQRT2) },
  };
}

type Coefs = { a1: number; a2: number; a3: number; k: number };
/** A TPT SVF in double; band() returns k * v1, high() x - k v1 - v2, magnitude() k sqrt(max(v1^2 - v2 hp, v1^2)) of
 * the last tick, hp its highpass. */
function svf(c: Coefs) {
  let s1 = 0, s2 = 0, v1 = 0, v2 = 0, hp = 0;
  const tick = (x: number) => {
    const v3 = x - s2;
    v1 = c.a1 * s1 + c.a2 * v3;
    v2 = s2 + c.a2 * s1 + c.a3 * v3;
    s1 = 2 * v1 - s1;
    s2 = 2 * v2 - s2;
    hp = x - c.k * v1 - v2;
  };
  return { band: (x: number) => (tick(x), c.k * v1), high: (x: number) => (tick(x), x - c.k * v1 - v2), magnitude: () => c.k * Math.sqrt(Math.max(v1 * v1 - v2 * hp, v1 * v1)) };
}

/** The vocoder of c/effects/vocoder.h in double. */
function model(x: Float32Array[], s: Settings): Float64Array[] {
  const { syn, ana, plain, flat, hp } = design(s);
  const att = f(Math.exp(-1 / (f(s.attack) * SR))), rel = f(Math.exp(-1 / (f(s.release) * SR)));
  const gain = f(Math.exp((f(s.gain) * Math.LN10) / 20)), wet = f(f(s.mix) * gain), dry = f(f(1 - f(s.mix)) * gain);
  const wPlain = f(f(1 - f(s.flatten)) * plain), wFlat = f(f(s.flatten) * flat);
  const mod = ana.map((c) => [svf(c), svf(c)]), env = ana.map(() => 0);
  const car = [0, 1].map(() => syn.map((c) => [svf(c), svf(c)])), carEnv = [syn.map(() => 0), syn.map(() => 0)], peak = [0, 0];
  const high = svf(hp);
  const y = [new Float64Array(x[0]!.length), new Float64Array(x[0]!.length)];
  for (let i = 0; i < y[0]!.length; i++) {
    const m = f(0.5 * f(x[2]![i]! + x[3]![i]!)), acc = [0, 0], floor = peak.map((p) => Math.max(p * CAP, EPSILON));
    mod.forEach(([s1, s2], j) => {
      s2!.band(s1!.band(m));
      const e = s2!.magnitude();
      env[j] = e + (e > env[j]! ? att : rel) * (env[j]! - e);
    });
    for (const c of [0, 1]) {
      const bands = car[c]!.map(([s1, s2], j) => {
        const b = s2!.band(s1!.band(x[c]![i]!)), e = s2!.magnitude(), old = carEnv[c]![j]!;
        carEnv[c]![j] = e > old ? e : e + rel * (old - e);
        return b;
      });
      const ce = carEnv[c]!, last = ce.length - 1;
      peak[c] = Math.max(...ce);
      // Each band divided by the largest carrier envelope of itself and its neighbors (the padding repeats the last).
      bands.forEach((b, j) => {
        const limit = Math.max(ce[j]!, ce[Math.max(0, j - 1)]!, ce[Math.min(last, j + 1)]!, floor[c]!);
        acc[c]! += env[j]! * (wPlain + wFlat / limit) * b;
      });
    }
    const u = f(s.unvoiced) * high.high(m);
    for (const c of [0, 1]) y[c]![i] = dry * x[c]![i]! + wet * (acc[c]! + u);
  }
  return y;
}

/** Cascaded band power response at `at` Hz: the analog prototype at x = tan(pi at / fs) / tan(pi center / fs). */
const bandPower = (center: number, q: number, at: number) => {
  const x = Math.tan((Math.PI * at) / SR) / Math.tan((Math.PI * hz(center)) / SR);
  return 1 / (1 + q * q * (x - 1 / x) ** 2) ** 2;
};
const chirp = (length: number, from: number, to: number, gain: number) => {
  let phase = 0;
  return Float32Array.from({ length }, (_, i) => {
    phase += (2 * Math.PI * from * (to / from) ** (i / length)) / SR;
    return gain * Math.sin(phase);
  });
};
const peak = (x: Float64Array) => x.reduce((m, v) => Math.max(m, Math.abs(v)), 0);

describe('vocoder', () => {
  test('the output follows the double-precision model across band counts, formant shifts, q, follower times and flatten', async () => {
    const n = 12000;
    const inputs = [chirp(n, 60, 12000, 0.4), noise(n, 3, 0.3), noise(n, 4, 0.3), sine(n, 440, 0.5)];
    inputs[0]!.fill(0, 0, n / 4); // a carrier that starts after silence: the floor's lower bound and an onset
    inputs[3] = Float32Array.from(inputs[3]!, (v, i) => (i > n / 2 ? v : v * (i / n))); // a modulator that swells
    const cases: Partial<Settings>[] = [{ bands: 8 }, { bands: 13, formantShift: 5, q: 0.5, attack: 0.001, release: 0.2, flatten: 0.5 },
      { bands: 32, formantShift: -7, q: 2, lowFrequency: 50, highFrequency: 16000, unvoiced: 1, mix: 0.7, gain: -6, flatten: 0 }];
    for (const params of cases) {
      const s = { ...DEFAULTS, ...params };
      const y = await vocoder.render({ sampleRate: SR, input: inputs, params });
      const ref = model(inputs, s);
      for (const c of [0, 1]) {
        let worst = 0;
        for (let i = 0; i < n; i++) worst = Math.max(worst, Math.abs(y[c]![i]! - ref[c]![i]!));
        expect({ params, c, error: worst / peak(ref[c]!) < 2e-5 }).toEqual({ params, c, error: true });
      }
    }
  });

  test('the designed bands are log-spaced and adjacent bands cross at -3 dB', () => {
    for (const bands of [8, 16, 32]) {
      const { centers, q } = design({ ...DEFAULTS, bands });
      expect(centers[0]).toBeCloseTo(100, 9);
      expect(centers.at(-1)).toBeCloseTo(8000, 6);
      for (let i = 1; i < bands; i++) {
        const mid = Math.sqrt(centers[i - 1]! * centers[i]!);
        // Prewarping pins the centers; the bilinear warping lowers the crossing toward Nyquist (by 1 dB near 8 kHz).
        for (const c of [centers[i - 1]!, centers[i]!]) {
          const db = 10 * Math.log10(bandPower(c, q, mid));
          const ok = mid < 2000 ? Math.abs(db + 3.0103) < 0.1 : db <= -3.0103 && db > -4.1;
          expect({ bands, i, ok }).toEqual({ bands, i, ok: true });
        }
        expect(bandPower(centers[i]!, q, centers[i]!)).toBeCloseTo(1, 12);
      }
    }
    // The design's prototype is the cookbook bandpass (constant 0 dB peak): equal at the center and on the slopes.
    const { centers, q } = design(DEFAULTS);
    for (const at of [300, 1000, 2500]) {
      const [b, a] = cookbook('bandpass', centers[7]!, q, 0);
      const [re, im] = biquadResponse(b, a, at);
      expect(Math.abs((re * re + im * im) ** 2 - bandPower(centers[7]!, q, at))).toBeLessThan(1e-6); // the module rounds the center to float
    }
  });

  test('with flatten 0 a carrier sine at a band center passes only while the modulator has energy in that band', async () => {
    const { centers } = design(DEFAULTS);
    const seg = SR / 4, j = 4;
    const carrier = sine(5 * seg, centers[j]!, 0.5);
    const mod = new Float32Array(5 * seg);
    mod.set(sine(seg, centers[j]!, 0.5), seg);
    mod.set(sine(seg, centers[j + 4]!, 0.5), 3 * seg);
    mod.set(sine(seg, centers[j + 8]!, 0.5), 4 * seg);
    const [y] = await vocoder.render({ sampleRate: SR, input: [carrier, carrier, mod, mod], params: { unvoiced: 0, flatten: 0 } });
    const [flat] = await vocoder.render({ sampleRate: SR, input: [carrier, carrier, mod, mod], params: { unvoiced: 0 } });
    expect(y!.subarray(0, seg).every((v) => v === 0) && flat!.subarray(0, seg).every((v) => v === 0)).toBe(true); // a silent modulator: nothing
    const level = (from: number) => rms(y!, from + seg / 2, from + seg);
    const inBand = level(seg), released = rms(y!, 3 * seg - 2400, 3 * seg);
    const db = (v: number) => 20 * Math.log10(v / inBand);
    // Four bands away the skirts of the bands between still meet (-24 dB measured); eight bands away -42 dB.
    expect([db(level(3 * seg)) < -20, db(level(4 * seg)) < -40, db(released) < -30]).toEqual([true, true, true]);
  });

  // Reported 2026-12-05 (crackle and aliasing on the docs card): the envelopes rippled within each cycle. The
  // modulator's follower on |band| put the ripple on every band's gain (harmonics at -37 dB for a 120 Hz tone), and the
  // carrier's instant-attack follower on |band| clipped every crest of two partials beating in a band.
  test('steady tones come out without harmonics; two partials beating in a band are not clipped', async () => {
    const n = 2 * SR, worst: Record<string, number> = {};
    for (const hz of [120, 440, 2000]) {
      const mod = sine(n, hz, 0.3), two = sine(n, hz, 0.2).map((v, i) => v + 0.2 * Math.sin((2 * Math.PI * 1.03 * hz * i) / SR));
      for (const flatten of [0, 1]) {
        const [one] = await vocoder.render({ sampleRate: SR, input: [mod, mod, mod, mod], params: { flatten, unvoiced: 0 } });
        worst.one = Math.max(worst.one ?? -Infinity, powerAbove(one!, 2 * hz));
      }
      const [beating] = await vocoder.render({ sampleRate: SR, input: [two, two, mod, mod], params: { unvoiced: 0 } });
      worst.two = Math.max(worst.two ?? -Infinity, powerAbove(beating!, 2 * hz));
    }
    expect({ one: worst.one! < -80, two: worst.two! < -45 }).toEqual({ one: true, two: true });
  });

  test('with a silent carrier the output is unvoiced * the modulator highpassed at highFrequency', async () => {
    const n = 9600, m = [noise(n, 7, 0.5), noise(n, 8, 0.5)], zero = new Float32Array(n);
    const [y] = await vocoder.render({ sampleRate: SR, input: [zero, zero, ...m], params: { unvoiced: 0.5, highFrequency: 5000 } });
    const [b, a] = cookbook('highpass', 5000, Math.SQRT1_2, 0); // the cookbook biquad in direct form, independent of the SVF
    let [x1, x2, y1, y2] = [0, 0, 0, 0], worst = 0;
    for (let i = 0; i < n; i++) {
      const x0 = f(0.5 * f(m[0]![i]! + m[1]![i]!));
      const y0 = (b[0]! * x0 + b[1]! * x1 + b[2]! * x2 - a[1]! * y1 - a[2]! * y2) / a[0]!;
      [x2, x1, y2, y1] = [x1, x0, y1, y0];
      worst = Math.max(worst, Math.abs(y![i]! - 0.5 * y0));
    }
    expect(worst).toBeLessThan(1e-5);
  });

  test('mix 0 at 0 dB passes the carrier bit for bit', async () => {
    const x = [noise(5000, 1, 0.5), noise(5000, 2, 0.5), noise(5000, 3, 0.5), noise(5000, 4, 0.5)];
    const y = await vocoder.render({ sampleRate: SR, input: x, params: { mix: 0 } });
    expect(same(y[0]!, x[0]!) && same(y[1]!, x[1]!)).toBe(true);
  });

  test('with flatten 1 the level follows the modulator: a carrier 20 dB quieter gives the same output', async () => {
    const g = REFERENCE * Math.sqrt(3), n = SR; // uniform noise in [-g, g) has RMS g / sqrt(3)
    const x = [noise(n, 1, g), noise(n, 2, g), noise(n, 3, g), noise(n, 4, g)];
    const quiet = [x[0]!.map((v) => v / 10), x[1]!.map((v) => v / 10), x[2]!, x[3]!];
    const level = async (input: Float32Array[], flatten: number) => {
      const [l, r] = await vocoder.render({ sampleRate: SR, input, params: { flatten, unvoiced: 0 } });
      return 20 * Math.log10(Math.hypot(rms(l!, n / 2), rms(r!, n / 2)));
    };
    expect(Math.abs((await level(quiet, 1)) - (await level(x, 1)))).toBeLessThan(0.2);
    expect(Math.abs((await level(quiet, 0)) - (await level(x, 0)) + 20)).toBeLessThan(0.2); // plain multiplication
  });

  // Carrier: a strong sine in band 2 and a weak one in band 14, twelve bands apart (each leaks below -70 dB into the
  // other's band); modulator: equal sines in both bands. The output's ratio at the two frequencies shows how far
  // flatten lifts the weak band: fully within 30 dB of the strongest band, by 30 dB at most beyond.
  test('flatten lifts a weak carrier band to the strong one within 30 dB, and 30 dB beyond', async () => {
    const { centers } = design(DEFAULTS);
    const [lo, hi] = [centers[2]!, centers[14]!], n = SR;
    const component = (y: Float32Array, hz: number) => {
      let re = 0, im = 0;
      for (let i = n / 2; i < n; i++) {
        const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * (i - n / 2)) / (n / 2)), a = (2 * Math.PI * hz * i) / SR;
        re += w * y[i]! * Math.cos(a);
        im += w * y[i]! * Math.sin(a);
      }
      return Math.hypot(re, im);
    };
    const mod = Float32Array.from({ length: n }, (_, i) => 0.25 * Math.sin((2 * Math.PI * lo * i) / SR) + 0.25 * Math.sin((2 * Math.PI * hi * i) / SR));
    const ratio = async (weakDb: number, flatten: number) => {
      const car = Float32Array.from({ length: n }, (_, i) => 0.5 * Math.sin((2 * Math.PI * lo * i) / SR) + 0.5 * 10 ** (weakDb / 20) * Math.sin((2 * Math.PI * hi * i) / SR));
      const [y] = await vocoder.render({ sampleRate: SR, input: [car, car, mod, mod], params: { flatten, unvoiced: 0 } });
      return 20 * Math.log10(component(y!, hi) / component(y!, lo));
    };
    const [plain, within, edge, beyond, capped] = [await ratio(-50, 0), await ratio(-20, 1), await ratio(-30, 1), await ratio(-40, 1), await ratio(-50, 1)];
    // Measured: plain -49.9 dB; flatten 1: +0.65 dB at -20, +0.45 at -30, then -8.82 at -40 and -18.82 at -50. Below
    // the cap the steps are exact (-10.000 dB from -40 to -50); at -30 the weak band's envelope, which the strong tone's
    // leak through the band makes slightly uneven, still sits a little above the floor, so -40 lands 9.27 dB lower.
    expect({ plain: Math.abs(plain + 50) < 1, within: Math.abs(within) < 1.5 && Math.abs(edge) < 1.5,
      beyond: Math.abs(beyond - edge + 10) < 1, capped: Math.abs(capped - beyond + 10) < 0.05 })
      .toEqual({ plain: true, within: true, beyond: true, capped: true });
  });

  // Requested 2026-12-05 by the orchestrator: at the defaults the output follows the modulator's level on the docs
  // recordings with peaks below 0 dBFS, and flatten blends timbre at about equal level.
  test('docs voice over keys: output near the voice level, peaks below 0 dBFS; flatten 0 and 0.5 at about the same level', async () => {
    const load = (name: string) => decodeWav(readFileSync(new URL(`../../docs/audio/${name}.wav`, import.meta.url))).channels;
    const voice = load('voice'), keys = load('keys'), n = Math.min(voice[0]!.length, keys[0]!.length);
    const input = [keys[0]!, keys[1]!, voice[0]!, voice[1]!].map((c) => c.subarray(0, n));
    const level = (l: Float32Array, r: Float32Array) => 20 * Math.log10(Math.hypot(rms(l), rms(r)) / Math.SQRT2);
    const outs = await Promise.all([1, 0, 0.5].map((flatten) => vocoder.render({ sampleRate: SR, input, params: { flatten } })));
    const [flat, plain, half] = outs.map(([l, r]) => level(l!, r!));
    const top = Math.max(...outs[0]!.map((c) => c.reduce((m, v) => Math.max(m, Math.abs(v)), 0)));
    // Measured: -22.5 dBFS against the voice's -19.3, peaks -3.8 dBFS; flatten 0 -22.3, flatten 0.5 -22.6.
    expect({ near: Math.abs(flat! - level(input[2]!, input[3]!)) < 3.5, peak: top < 1, plain: Math.abs(plain! - flat!) < 1, half: Math.abs(half! - flat!) < 1 })
      .toEqual({ near: true, peak: true, plain: true, half: true });
  });
});
