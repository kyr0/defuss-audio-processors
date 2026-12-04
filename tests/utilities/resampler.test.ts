import { describe, expect, test } from 'bun:test';
import { create, type Quality, resample, resampledLength } from '../../src/utilities/resampler.ts';
import { noise, same } from '../dsp.ts';

/** The qualities as c/utilities/resampler.h states them: fractions of the lower Nyquist frequency, dB. */
const QUALITIES = { fast: { pass: 0.8, stop: 1, attenuation: 80 }, high: { pass: 0.9, stop: 1, attenuation: 120 } };

function i0(x: number): number {
  let sum = 1, term = 1;
  for (let k = 1; term > 1e-17 * sum; k++) sum += term *= (x * x) / 4 / (k * k);
  return sum;
}

/** The kernel g(u) of the header in double precision, from Kaiser's formulas for the quality, and its half length. */
function kernel(quality: Quality): { g: (u: number) => number; half: number } {
  const { pass, stop, attenuation } = QUALITIES[quality];
  const fc = (pass + stop) / 4, beta = 0.1102 * (attenuation - 8.7);
  const half = Math.ceil((attenuation - 7.95) / (14.36 * ((stop - pass) / 2)) / 2), norm = i0(beta);
  const g = (u: number) => {
    if (u > half) return 0;
    const x = 2 * Math.PI * fc * u;
    return (2 * fc * (u === 0 ? 1 : Math.sin(x) / x) * i0(beta * Math.sqrt(Math.max(0, 1 - (u / half) ** 2)))) / norm;
  };
  return { g, half };
}

/** Output samples `at` of the conversion, in double: y[k] = rho * sum_n x[n] g(rho |n - k from / to|). */
function reference(x: Float32Array, from: number, to: number, quality: Quality, at: number[]): number[] {
  const { g, half } = kernel(quality), rho = Math.min(1, to / from), reach = Math.floor(half / rho) + 1;
  return at.map((k) => {
    const t = (k * from) / to;
    let acc = 0;
    for (let n = Math.max(0, Math.floor(t) - reach); n <= Math.min(x.length - 1, Math.floor(t) + reach); n++)
      acc += x[n]! * g(rho * Math.abs(n - t));
    return rho * acc;
  });
}

const range = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => from + i);
const tone = (length: number, hz: number, sampleRate: number, gain = 0.5, phase = 0) =>
  Float32Array.from({ length }, (_, i) => gain * Math.sin((2 * Math.PI * hz * i) / sampleRate + phase));

/** Least-squares amplitudes of sines at `hz` in y[from, to), fitted jointly so that each is measured apart from the
 * others; y holds samples at `sampleRate`. */
function amplitudes(y: Float32Array, hz: number[], sampleRate: number, from: number, to: number): number[] {
  const m = 2 * hz.length;
  const a = Array.from({ length: m }, () => new Float64Array(m + 1));
  for (let n = from; n < to; n++) {
    const basis = hz.flatMap((f) => [Math.sin((2 * Math.PI * f * n) / sampleRate), Math.cos((2 * Math.PI * f * n) / sampleRate)]);
    for (let i = 0; i < m; i++) {
      for (let j = 0; j < m; j++) a[i]![j] = a[i]![j]! + basis[i]! * basis[j]!;
      a[i]![m] = a[i]![m]! + basis[i]! * y[n]!;
    }
  }
  for (let c = 0; c < m; c++) { // Gauss-Jordan elimination with partial pivoting on [A | b]
    let p = c;
    for (let r = c + 1; r < m; r++) if (Math.abs(a[r]![c]!) > Math.abs(a[p]![c]!)) p = r;
    [a[c], a[p]] = [a[p]!, a[c]!];
    for (let r = 0; r < m; r++) {
      if (r === c) continue;
      const k = a[r]![c]! / a[c]![c]!;
      for (let j = c; j <= m; j++) a[r]![j] = a[r]![j]! - k * a[c]![j]!;
    }
  }
  const coefficient = (i: number) => a[i]![m]! / a[i]![i]!;
  return hz.map((_, i) => Math.hypot(coefficient(2 * i), coefficient(2 * i + 1)));
}

const db = (v: number) => 20 * Math.log10(v);

describe('resampler', () => {
  test('equals a double-precision reference of the same windowed sinc, rational and irrational ratios', async () => {
    const pairs = [[48000, 44100], [44100, 48000], [48000, 96000], [96000, 44100], [44100, 44100 * Math.SQRT2]];
    const worst: Record<Quality, number> = { fast: 0, high: 0 };
    for (const quality of ['fast', 'high'] as const) {
      const converter = await create(quality);
      for (const [from, to] of pairs) {
        const x = [noise(6000, 11, 0.5), noise(6000, 12, 0.5)]; // more than one 4,096-sample block
        const y = converter.resample({ sampleRate: from!, channels: x }, to!).channels;
        y.forEach((c, i) => {
          const want = reference(x[i]!, from!, to!, quality, range(0, c.length));
          for (let k = 0; k < c.length; k++) worst[quality] = Math.max(worst[quality], Math.abs(c[k]! - want[k]!));
        });
      }
    }
    // What remains is the table's linear interpolation between phases and float rounding: measured 1.4e-5 (fast) and
    // 1.2e-7 (high) at most, on noise peaking at 0.5.
    expect(worst.fast).toBeLessThan(3e-5);
    expect(worst.high).toBeLessThan(5e-7);
  });

  test('conversions of 768:1 down and 1:768 up equal the reference', async () => {
    for (const quality of ['fast', 'high'] as const) {
      const converter = await create(quality);
      const x = noise(30720, 5, 0.5);
      const down = converter.resample({ sampleRate: 768000, channels: [x] }, 1000).channels[0]!;
      expect(down.length).toBe(40);
      const at = [0, 1, 17, 39];
      const want = reference(x, 768000, 1000, quality, at);
      at.forEach((k, i) => expect(Math.abs(down[k]! - want[i]!)).toBeLessThan(1e-6));
      const short = noise(20, 6, 0.5);
      const up = converter.resample({ sampleRate: 1000, channels: [short] }, 768000).channels[0]!;
      expect(up.length).toBe(15360);
      const upAt = range(0, 15360).filter((k) => k % 97 === 0);
      reference(short, 1000, 768000, quality, upAt).forEach((v, i) => expect(Math.abs(up[upAt[i]!]! - v)).toBeLessThan(3e-5));
    }
  });

  for (const quality of ['fast', 'high'] as const) {
    const { pass, attenuation } = QUALITIES[quality];
    test(`${quality}: passband ripple and stopband attenuation, measured with sines`, async () => {
      const converter = await create(quality);
      const run = (from: number, to: number, hz: number[]) => {
        const x = new Float32Array(from / 2);
        for (const f of hz) tone(x.length, f, from, 0.5 / hz.length).forEach((v, i) => (x[i] = x[i]! + v));
        return converter.resample({ sampleRate: from, channels: [x] }, to).channels[0]!;
      };
      let ripple = 0;
      for (const [from, to] of [[48000, 44100], [44100, 48000]] as const)
        for (let i = 1; i <= 12; i++) {
          const hz = (i / 12) * pass * 22050;
          const y = run(from, to, [hz]);
          ripple = Math.max(ripple, Math.abs(db(amplitudes(y, [hz], to, 2000, y.length - 2000)[0]! / 0.5)));
        }
      // Down: a tone above the output's Nyquist frequency would fold to 44100 - f.
      let stop = -Infinity;
      for (const f of [22100, 23000, 23900]) {
        const y = run(48000, 44100, [f, 1000]);
        stop = Math.max(stop, db(amplitudes(y, [44100 - f, 1000], 44100, 2000, y.length - 2000)[0]! / 0.25));
      }
      // Up: a tone between the passband and the input's Nyquist frequency would leave an image at 44100 - f, which
      // folds at 24 kHz.
      for (const f of [pass * 22050 + 100, 21000, 22000]) {
        const y = run(44100, 48000, [f]);
        const image = 44100 - f > 24000 ? 48000 - (44100 - f) : 44100 - f;
        stop = Math.max(stop, db(amplitudes(y, [image, f], 48000, 2000, y.length - 2000)[0]! / 0.5));
      }
      // Measured: fast 4.7e-4 dB and -80.4 dB, high 2.2e-6 dB and -125.7 dB; the kernel's continuous response, computed
      // offline, ripples by 6.8e-4 and 6.2e-6 dB and stays below -80.4 and -120.9 dB from fN up.
      expect(ripple).toBeLessThan(quality === 'high' ? 2e-5 : 1e-3);
      expect(stop).toBeLessThan(-attenuation);
    });
  }

  test('a sine keeps its frequency, phase and level between 44.1, 48 and 96 kHz', async () => {
    for (const quality of ['fast', 'high'] as const) {
      const converter = await create(quality);
      let worst = 0;
      for (const from of [44100, 48000, 96000])
        for (const to of [44100, 48000, 96000]) {
          if (from === to) continue;
          for (const hz of [997, 15000]) {
            const y = converter.resample({ sampleRate: from, channels: [tone(from / 2, hz, from)] }, to).channels[0]!;
            const want = tone(y.length, hz, to);
            for (let k = 2000; k < y.length - 2000; k++) worst = Math.max(worst, Math.abs(y[k]! - want[k]!));
          }
        }
      expect(worst).toBeLessThan(quality === 'high' ? 1e-6 : 1e-4); // measured 1.8e-7 and 3.4e-5 of a 0.5 sine
    }
  });

  test('48 kHz to 44.1 kHz and back returns a band-limited signal', async () => {
    const hz = [100, 1000, 5000, 12000, 17000];
    const x = new Float32Array(48000);
    hz.forEach((f, i) => tone(x.length, f, 48000, 0.1, i).forEach((v, n) => (x[n] = x[n]! + v)));
    for (const quality of ['fast', 'high'] as const) {
      const there = await resample({ sampleRate: 48000, channels: [x] }, 44100, { quality });
      const back = (await resample(there, 48000, { quality })).channels[0]!;
      expect(back.length).toBe(x.length);
      let error = 0, signal = 0;
      for (let n = 2000; n < x.length - 2000; n++) {
        error += (back[n]! - x[n]!) ** 2;
        signal += x[n]! ** 2;
      }
      // Measured -130 dB (high) and -83 dB (fast): twice the passband ripple, plus the interpolation error.
      expect(10 * Math.log10(error / signal)).toBeLessThan(quality === 'high' ? -120 : -75);
    }
  });

  test('the length is round(frames * to / from), halves up', async () => {
    const cases = [[0, 48000, 44100, 0], [1, 48000, 44100, 1], [1001, 48000, 44100, 920], [920, 44100, 48000, 1001],
      [1, 2000, 1000, 1], [3, 2000, 1000, 2], [5, 4000, 1000, 1], [7, 1000, 1500, 11]] as const;
    for (const [frames, from, to, length] of cases) {
      expect(resampledLength(frames, from, to)).toBe(length);
      const out = await resample({ sampleRate: from, channels: [noise(frames)] }, to, { quality: 'fast' });
      expect(out.channels[0]!.length).toBe(length);
      expect(out.sampleRate).toBe(to);
    }
  });

  test('one converter serves conversion after conversion; equal rates return copies', async () => {
    const converter = await create('fast');
    const a = { sampleRate: 48000, channels: [noise(5000, 1), noise(5000, 2)] };
    const first = converter.resample(a, 44100);
    converter.resample({ sampleRate: 22050, channels: [noise(3000, 3)] }, 96000);
    const again = converter.resample(a, 44100);
    const fresh = await resample(a, 44100, { quality: 'fast' });
    first.channels.forEach((c, i) => expect(same(c, again.channels[i]!) && same(c, fresh.channels[i]!)).toBe(true));
    const copy = converter.resample(a, 48000);
    expect(copy.channels[0]).not.toBe(a.channels[0]);
    copy.channels.forEach((c, i) => expect(same(c, a.channels[i]!)).toBe(true));
  });

  test('bad rates, channels and qualities are rejected', async () => {
    const x = { sampleRate: 48000, channels: [noise(10)] };
    for (const rate of [999, 768001, NaN, Infinity]) {
      await expect(resample(x, rate)).rejects.toThrow(/target sample rate/);
      await expect(resample({ ...x, sampleRate: rate }, 48000)).rejects.toThrow(/recording sample rate/);
    }
    await expect(resample({ sampleRate: 48000, channels: [] }, 44100)).rejects.toThrow(/at least one channel/);
    await expect(resample({ sampleRate: 48000, channels: [noise(10), noise(11)] }, 44100)).rejects.toThrow(/equal length/);
    await expect(create('best' as Quality)).rejects.toThrow(/unknown quality/);
  });
});
