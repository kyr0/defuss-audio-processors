import { describe, expect, test } from 'bun:test';
import { create as createFFT } from '../../src/analysis/fft.ts';
import { createEngine } from '../../src/offline.ts';
import { noise } from '../../src/producers/noise.ts';
import { same, SR } from '../dsp.ts';

const f = Math.fround;
const M64 = 0xffffffffffffffffn;
const MUL = 6364136223846793005n;

/** splitmix64's output for the state z (Steele, Lea and Flood 2014; Vigna's splitmix64.c). */
const mix = (z: bigint) => {
  z = (z + 0x9e3779b97f4a7c15n) & M64;
  z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & M64;
  z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & M64;
  return z ^ (z >> 31n);
};

/** PCG32 XSH-RR (O'Neill 2014) in BigInt: the reference generator. */
function pcg32(state: bigint, increment: bigint) {
  return () => {
    const old = state;
    state = (old * MUL + increment) & M64;
    const shifted = Number((((old >> 18n) ^ old) >> 27n) & 0xffffffffn), rot = Number(old >> 59n);
    return ((shifted >>> rot) | (shifted << ((32 - rot) & 31))) >>> 0;
  };
}

/** The white draws of c/producers/noise.h for (seed, stream): the top 24 bits of PCG32, times 2^-23. */
function draws(seed: number, stream: number, length: number): Float64Array {
  const next = pcg32(mix((BigInt(seed) << 32n) | BigInt(stream)), 1442695040888963407n);
  return Float64Array.from({ length }, () => ((next() | 0) >> 8) * 2 ** -23);
}

// Paul Kellet's refined pink filter, as published, and the brown integrator of noise.h.
const POLES = [0.99886, 0.99332, 0.969, 0.8665, 0.55, -0.7616].map(f);
const GAINS = [0.0555179, 0.0750759, 0.153852, 0.3104856, 0.5329522, -0.016898].map(f);
const [DIRECT, DELAYED, ZERO] = [f(0.5362), f(0.115926), f(0.152)];
const leak = (sampleRate: number) => f(Math.exp((-2 * Math.PI * 5) / sampleRate));

function pink(x: ArrayLike<number>): Float64Array {
  const b = new Float64Array(7);
  return Float64Array.from({ length: x.length }, (_, n) => {
    for (let k = 0; k < 6; k++) b[k] = POLES[k]! * b[k]! + x[n]! * GAINS[k]!;
    const y = b.reduce((s, v) => s + v, 0) + x[n]! * DIRECT;
    b[6] = x[n]! * DELAYED;
    return y;
  });
}

function brown(x: ArrayLike<number>, sampleRate: number): Float64Array {
  const a = leak(sampleRate);
  let y = 0;
  return Float64Array.from({ length: x.length }, (_, n) => (y = a * y + x[n]! + ZERO * (x[n - 1] ?? 0)));
}

/** The differentiator (1 - z^-1) / (1 + c z^-1) of noise.h, after the pink filter for blue. */
function differentiate(x: ArrayLike<number>): Float64Array {
  let prevIn = 0, prevOut = 0;
  return Float64Array.from({ length: x.length }, (_, n) => {
    prevOut = x[n]! - prevIn - ZERO * prevOut;
    prevIn = x[n]!;
    return prevOut;
  });
}
const blue = (x: Float64Array) => differentiate(pink(x));
const violet = (x: Float64Array) => differentiate(x);

/** Stationary RMS of a filter for the uniform draws (variance 1/3): sqrt(sum h^2 / 3), summing its impulse response. */
function stationaryRms(filter: (x: Float64Array) => Float64Array, length: number): number {
  const h = filter(Float64Array.from({ length }, (_, n) => (n === 0 ? 1 : 0)));
  return Math.sqrt(h.reduce((s, v) => s + v * v, 0) / 3);
}

const COLORS = ['white', 'pink', 'brown', 'blue', 'violet', 'velvet'] as const;

describe('noise', () => {
  test('the reference generators reproduce their published outputs', () => {
    // pcg32-demo of pcg-c-basic: pcg32_srandom_r(&rng, 42u, 54u), then six pcg32_random_r calls.
    const inc = (54n << 1n) | 1n;
    const seeded = ((((0n * MUL + inc) & M64) + 42n) * MUL + inc) & M64;
    const next = pcg32(seeded, inc);
    expect(Array.from({ length: 6 }, next)).toEqual([0xa15c02b7, 0x7b47f409, 0xba1d3330, 0x83d2f293, 0xbfa4784b, 0xcbed606e]);
    // splitmix64 from the state 0: its first three outputs.
    const golden = 0x9e3779b97f4a7c15n;
    expect([0n, golden, (2n * golden) & M64].map(mix)).toEqual([0xe220a8397b1dcdafn, 0x6e789e6aa1b965f4n, 0x06c45d188009454fn]);
  });

  test('white noise is the top 24 bits of PCG32, one stream per channel, scaled to the level', async () => {
    for (const seed of [0, 12345, 16777215]) {
      const out = await noise.render({ sampleRate: SR, frames: 3000, params: { seed, level: 0 } });
      // level 0 dB: the gain is sqrt(3), so the RMS of the uniform draws (1/sqrt(3)) becomes 1.
      out.forEach((y, stream) => expect(same(y, Float32Array.from(draws(seed, stream, 3000), (x) => f(Math.sqrt(3)) * x))).toBe(true));
    }
  });

  test('pink is Kellet\'s filter and brown the leaky integrator with its zero, on the same draws, scaled to the level', async () => {
    for (const sampleRate of [44100, 48000, 96000])
      for (const [color, filter] of [[1, pink], [2, (x: Float64Array) => brown(x, sampleRate)]] as const) {
        const level = -6;
        const rms = stationaryRms(filter, 20 * sampleRate);
        const out = await noise.render({ sampleRate, frames: sampleRate, params: { color, level, seed: 9 } });
        out.forEach((y, stream) => {
          const want = filter(draws(9, stream, sampleRate)).map((v) => (v * 10 ** (level / 20)) / rms);
          let error = 0;
          for (let n = 0; n < y.length; n++) error = Math.max(error, Math.abs(y[n]! - want[n]!));
          expect(error).toBeLessThan(1e-5 * 10 ** (level / 20)); // float recursion against double
        });
      }
  });

  test('blue is pink and violet white through the differentiator with its pole at -0.152, on the same draws, scaled to the level', async () => {
    for (const sampleRate of [44100, 48000])
      for (const [color, filter] of [[3, blue], [4, violet]] as const) {
        const level = -6;
        const rms = stationaryRms(filter, 20 * sampleRate);
        const out = await noise.render({ sampleRate, frames: sampleRate, params: { color, level, seed: 9 } });
        out.forEach((y, stream) => {
          const want = filter(draws(9, stream, sampleRate)).map((v) => (v * 10 ** (level / 20)) / rms);
          let error = 0;
          for (let n = 0; n < y.length; n++) error = Math.max(error, Math.abs(y[n]! - want[n]!));
          expect(error).toBeLessThan(1e-5 * 10 ** (level / 20));
        });
      }
  });

  test('velvet holds one impulse of +-level x sqrt(T) per period of T = round(rate / density) samples, signs balanced', async () => {
    for (const [sampleRate, density] of [[48000, 2000], [44100, 1500], [48000, 48000]] as const) {
      const T = Math.round(sampleRate / density), level = -20, peak = 10 ** (level / 20) * Math.sqrt(T);
      const out = await noise.render({ sampleRate, frames: 200 * T, params: { color: 5, level, density, seed: 2 } });
      for (const y of out) {
        let plus = 0;
        for (let p = 0; p < 200; p++) {
          const nonzero = [...y.subarray(p * T, (p + 1) * T)].filter((v) => v !== 0);
          expect(nonzero.length).toBe(1);
          expect(Math.abs(Math.abs(nonzero[0]!) - peak)).toBeLessThan(1e-6 * peak);
          if (nonzero[0]! > 0) plus++;
        }
        expect(Math.abs(plus - 100)).toBeLessThan(5 * Math.sqrt(50)); // binomial, 5 sigma
      }
    }
  });

  test('a seed event restarts the sequence on its sample; a color change starts the new filter from rest', async () => {
    const [y] = await noise.render({
      sampleRate: SR, frames: 6000, params: { level: 0, seed: 1 },
      events: [{ frame: 2000, param: 'seed', value: 2 }, { frame: 4000, param: 'color', value: 2 }],
    });
    const scale = f(Math.sqrt(3));
    const two = draws(2, 0, 4000);
    expect(same(y!.subarray(0, 2000), Float32Array.from(draws(1, 0, 2000), (x) => scale * x))).toBe(true);
    expect(same(y!.subarray(2000, 4000), Float32Array.from(two.subarray(0, 2000), (x) => scale * x))).toBe(true);
    const rms = stationaryRms((x) => brown(x, SR), 20 * SR);
    const want = brown(two.subarray(2000), SR).map((v) => v / rms);
    for (let n = 0; n < 2000; n++) expect(Math.abs(y![4000 + n]! - want[n]!)).toBeLessThan(1e-5);
  });

  test('the same seed renders the same samples, and a reset starts them again', async () => {
    const a = await noise.render({ sampleRate: SR, frames: 5000, params: { color: 1, seed: 77 } });
    const b = await noise.render({ sampleRate: SR, frames: 5000, params: { color: 1, seed: 77 } });
    a.forEach((y, c) => expect(same(y, b[c]!)).toBe(true));
    const engine = createEngine(noise.spec, await noise.load(), SR, 2, { color: 1, seed: 77 });
    engine.process(256);
    const first = engine.outputs.map((o) => o.slice(0, 256));
    engine.process(256);
    engine.reset();
    engine.process(256);
    engine.outputs.forEach((o, c) => expect(same(o.slice(0, 256), first[c]!)).toBe(true));
    const other = await noise.render({ sampleRate: SR, frames: 5000, params: { color: 1, seed: 78 } });
    expect(same(other[0]!, a[0]!)).toBe(false);
  });

  test('channels and seeds are uncorrelated at every lag up to 1,000 samples', async () => {
    const n = SR;
    const [l, r] = await noise.render({ sampleRate: SR, frames: n + 1000, params: { seed: 5 } });
    const [s] = await noise.render({ sampleRate: SR, frames: n + 1000, params: { seed: 6 } });
    const correlation = (a: Float32Array, b: Float32Array, lag: number) => {
      let ab = 0, aa = 0, bb = 0;
      for (let i = 0; i < n; i++) {
        ab += a[i]! * b[i + lag]!;
        aa += a[i]! ** 2;
        bb += b[i + lag]! ** 2;
      }
      return ab / Math.sqrt(aa * bb);
    };
    // Independent white noise: each coefficient has standard deviation 1 / sqrt(n); 5 sigma bounds 2,002 of them
    // with a chance of a false alarm below 1e-3.
    let worst = 0;
    for (let lag = 0; lag <= 1000; lag++)
      worst = Math.max(worst, Math.abs(correlation(l!, r!, lag)), Math.abs(correlation(r!, l!, lag)), Math.abs(correlation(l!, s!, lag)));
    expect(worst).toBeLessThan(5 / Math.sqrt(n));
  });

  /** Welch's averaged periodogram (Hann window, 50% overlap) of each channel with the library's FFT, as the mean
   * power density in each octave band around `centers`, in dB. */
  async function octaveBands(channels: Float32Array[], sampleRate: number, size: number, centers: number[]): Promise<number[]> {
    const fft = await createFFT(size);
    const window = Float64Array.from({ length: size }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / size));
    const power = new Float64Array(size / 2);
    for (const x of channels)
      for (let at = sampleRate; at + size <= x.length; at += size / 2) { // skip the first second: the filters settle
        for (let i = 0; i < size; i++) fft.time[i] = x[at + i]! * window[i]!;
        const X = fft.forward();
        for (let k = 1; k < size / 2; k++) power[k] = power[k]! + X[2 * k]! ** 2 + X[2 * k + 1]! ** 2;
      }
    return centers.map((fc) => {
      let sum = 0, bins = 0;
      for (let k = Math.ceil((fc / Math.SQRT2) * (size / sampleRate)); k < (fc * Math.SQRT2 * size) / sampleRate; k++) {
        sum += power[k]!;
        bins++;
      }
      return 10 * Math.log10(sum / bins);
    });
  }

  /** Least-squares slope in dB per octave of `levels` over log2 of `centers`, and the largest distance from that line. */
  function fit(centers: number[], levels: number[]): { slope: number; spread: number } {
    const xs = centers.map(Math.log2);
    const mx = xs.reduce((a, b) => a + b) / xs.length, my = levels.reduce((a, b) => a + b) / levels.length;
    const slope = xs.reduce((s, x, i) => s + (x - mx) * (levels[i]! - my), 0) / xs.reduce((s, x) => s + (x - mx) ** 2, 0);
    return { slope, spread: Math.max(...levels.map((v, i) => Math.abs(v - (my + slope * (xs[i]! - mx))))) };
  }

  for (const [sampleRate, size] of [[48000, 16384], [96000, 32768]] as const)
    test(`at ${sampleRate / 1000} kHz white and velvet are flat, pink and brown fall 3.01 and 6.02, blue and violet rise 3.01 and 6.02 dB per octave, in octaves 31.25 Hz to 16 kHz`, async () => {
      const centers = Array.from({ length: 10 }, (_, k) => 1000 * 2 ** (k - 5)); // 31.25 Hz ... 16 kHz, bands 22 Hz to 22.6 kHz
      for (const [color, slope] of [[0, 0], [1, -10 * Math.log10(2)], [2, -20 * Math.log10(2)], [3, 10 * Math.log10(2)], [4, 20 * Math.log10(2)], [5, 0]] as const) {
        const out = await noise.render({ sampleRate, frames: 41 * sampleRate, params: { color, seed: 3 } });
        const measured = fit(centers, await octaveBands(out, sampleRate, size, centers));
        // Over 20 seeds the worst cases were 0.021 dB/octave and 0.24 dB (brown at 96 kHz): estimation noise in the
        // 31.25 Hz band (8 bins) plus the filters' own deviation, up to 0.05 dB for pink and 0.13 dB for brown.
        expect({ color: COLORS[color], slopeError: Math.abs(measured.slope - slope) < 0.04, spread: measured.spread < 0.35 })
          .toEqual({ color: COLORS[color], slopeError: true, spread: true });
      }
    });

  test('level is the RMS of each channel in dBFS, for every color', async () => {
    for (const color of [0, 1, 2, 3, 4, 5]) {
      const out = await noise.render({ sampleRate: SR, frames: 61 * SR, params: { color, level: -12, seed: 4 } });
      let energy = 0, count = 0;
      for (const y of out)
        for (let i = SR; i < y.length; i++) {
          energy += y[i]! ** 2;
          count++;
        }
      // Estimation noise of 60 s: white about 0.002 dB (sigma), pink and brown more, because their low frequencies
      // hold few independent samples; over 20 seeds and 40 s the worst errors were 0.005, 0.047 and 0.19 dB.
      expect(Math.abs(10 * Math.log10(energy / count) + 12)).toBeLessThan([0.01, 0.1, 0.4, 0.01, 0.01, 0.001][color]!);
    }
    // The level scales the same draws: -120 dB and 0 dB differ by exactly that factor, within float rounding.
    const [quiet] = await noise.render({ sampleRate: SR, frames: 1000, params: { color: 2, level: -120 } });
    const [loud] = await noise.render({ sampleRate: SR, frames: 1000, params: { color: 2, level: 0 } });
    for (let i = 0; i < 1000; i++) expect(Math.abs(quiet![i]! - loud![i]! * 1e-6)).toBeLessThanOrEqual(1e-6 * Math.abs(loud![i]!) * 2 ** -21);
  });
});

describe('noise: correlation of the two channels (plan 01 A7)', () => {
  const frames = 2 * SR;
  const pearson = (x: Float32Array, y: Float32Array) => {
    let xy = 0, xx = 0, yy = 0;
    for (let i = 0; i < x.length; i++) {
      xy += x[i]! * y[i]!;
      xx += x[i]! ** 2;
      yy += y[i]! ** 2;
    }
    return xy / Math.sqrt(xx * yy);
  };
  const rms = (x: Float32Array) => Math.sqrt(x.reduce((e, v) => e + v * v, 0) / x.length);

  test('the right channel is correlation x left + sqrt(1 - correlation^2) x its own stream, in float, for every color', async () => {
    for (let color = 0; color <= 5; color++) {
      const [left, own] = await noise.render({ sampleRate: SR, frames: SR / 4, params: { color, seed: 9 } });
      for (const rho of [-1, -0.5, 0.3, 0.8, 1]) {
        const [l, r] = await noise.render({ sampleRate: SR, frames: SR / 4, params: { color, seed: 9, correlation: rho } });
        const a = f(rho), b = f(Math.sqrt(1 - a * a));
        expect(same(l!, left!)).toBe(true);
        expect(same(r!, Float32Array.from(own!, (v, i) => f(f(a * left![i]!) + f(b * v))))).toBe(true);
      }
    }
  });

  test('white noise: measured correlation within 0.01 of the setting, the right channel still at the level', async () => {
    for (const rho of [-0.7, 0, 0.5, 0.9]) {
      const [l, r] = await noise.render({ sampleRate: SR, frames, params: { level: -12, seed: 4, correlation: rho } });
      expect(Math.abs(pearson(l!, r!) - rho)).toBeLessThan(0.01);
      expect(Math.abs(20 * Math.log10(rms(r!)) + 12)).toBeLessThan(0.05);
    }
  });

  test('1 plays the left channel on both, -1 its inverse; correlation 0 and the default render the same samples', async () => {
    const [l1, r1] = await noise.render({ sampleRate: SR, frames: SR / 4, params: { color: 1, correlation: 1 } });
    expect(r1!.every((v, i) => v === l1![i])).toBe(true);
    const [lm, rm] = await noise.render({ sampleRate: SR, frames: SR / 4, params: { color: 2, correlation: -1 } });
    expect(rm!.every((v, i) => v === -lm![i]!)).toBe(true);
    const [, r0] = await noise.render({ sampleRate: SR, frames: SR / 4, params: { correlation: 0 } });
    const [, rd] = await noise.render({ sampleRate: SR, frames: SR / 4 });
    expect(same(r0!, rd!)).toBe(true);
  });

  test('a correlation event applies from its sample', async () => {
    const [l, r] = await noise.render({ sampleRate: SR, frames: 4096, events: [{ frame: 1000, param: 'correlation', value: 1 }] });
    expect(r![999]).not.toBe(l![999]!);
    expect(r!.subarray(1000).every((v, i) => v === l![1000 + i])).toBe(true);
  });
});
