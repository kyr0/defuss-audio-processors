/** effects/pitch_shifter: shifted frequencies measured from the phase advance of the output, levels, amplitude
 * ripple and residual of shifted sines, a chord, the identity at 0 semitones, the latency, the phase reset at onsets
 * (crest factor of a pulse train), formant preservation against the synthesized envelope, and the timing of
 * parameter changes. */
import { describe, expect, test } from 'bun:test';
import { create as createFFT } from '../../src/analysis/fft.ts';
import { pitchShifter, pitchShifterLatency } from '../../src/effects/pitch_shifter.ts';
import { createEngine } from '../../src/offline.ts';
import { clickScore } from '../click.ts';
import { impulse, noise, same, SR } from '../dsp.ts';

const ratioOf = (semitones: number, cents = 0) => 2 ** ((semitones + cents / 100) / 12);
const cents = (hz: number, reference: number) => 1200 * Math.log2(hz / reference);
const dB = (x: number) => 20 * Math.log10(x);

/** The shifted output with the latency removed: sample n of the result belongs to input sample n. */
async function shift(input: Float32Array[], params: Record<string, number>, events: { frame: number; param: string; value: number }[] = [], sampleRate = SR): Promise<Float32Array[]> {
  const latency = pitchShifterLatency(sampleRate);
  const out = await pitchShifter.render({ sampleRate, input, params, events, tail: (latency + 1) / sampleRate });
  return out.map((c) => c.slice(latency, latency + input[0]!.length));
}

const tones = (length: number, partials: [hz: number, amplitude: number, phase: number][], sampleRate = SR) =>
  Float32Array.from({ length }, (_, i) => partials.reduce((s, [hz, a, p]) => s + a * Math.sin((2 * Math.PI * hz * i) / sampleRate + p), 0));

/** Complex amplitude of y near hz over [from, from + n): a Hann-weighted correlation with exp(-i 2 pi hz t), phase
 * referenced to t = 0 and scaled so that a sine of amplitude a gives magnitude a. */
function demodulate(y: Float32Array, hz: number, from: number, n: number, sampleRate = SR): [number, number] {
  const w = (2 * Math.PI * hz) / sampleRate;
  let re = 0, im = 0, sum = 0;
  for (let i = 0; i < n; i++) {
    const h = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n), v = y[from + i]! * h, t = from + i;
    re += v * Math.cos(w * t);
    im -= v * Math.sin(w * t);
    sum += h;
  }
  return [(2 * re) / sum, (2 * im) / sum];
}

/** Frequency and amplitude of the partial near hz between `from` and `to`: hz plus the mean phase advance of
 * demodulate() over blocks of n samples, n / 2 apart (unambiguous within sampleRate / n Hz of hz). */
function partial(y: Float32Array, hz: number, from: number, to: number, sampleRate = SR, n = 4096) {
  const z: [number, number][] = [];
  for (let at = from; at + n <= to; at += n / 2) z.push(demodulate(y, hz, at, n, sampleRate));
  let advance = 0, level = 0;
  for (let k = 1; k < z.length; k++) {
    const [a, b] = z[k]!, [c, d] = z[k - 1]!;
    advance += Math.atan2(b * c - a * d, a * c + b * d);
  }
  for (const [a, b] of z) level += Math.hypot(a, b);
  return { hz: hz + ((advance / (z.length - 1)) * sampleRate) / (2 * Math.PI * (n / 2)), level: level / z.length };
}

/** Envelope ripple (dB, max over min) of y[from, from + 65536) from its analytic signal, and the residual after the
 * least-squares sine at hz relative to the segment's energy (dB). The segment's first and last 10% fade in and out
 * (raised cosine), so the circular transform sees no edges, and the ripple is read between 15% and 85%. */
async function steadiness(y: Float32Array, hz: number, from: number) {
  const n = 65536, fft = await createFFT(n), fade = n / 10;
  for (let i = 0; i < n; i++) {
    const edge = Math.min(i, n - 1 - i);
    fft.time[i] = y[from + i]! * (edge < fade ? 0.5 - 0.5 * Math.cos((Math.PI * edge) / fade) : 1);
  }
  const s = fft.forward();
  s[0] = s[1] = 0;
  for (let k = 1; k < n / 2; k++) [s[2 * k], s[2 * k + 1]] = [s[2 * k + 1]!, -s[2 * k]!]; // Hilbert: times -i
  const hilbert = fft.inverse();
  let lo = Infinity, hi = 0;
  for (let i = Math.round(0.15 * n); i < Math.round(0.85 * n); i++) {
    const e = Math.hypot(y[from + i]!, hilbert[i]! / n);
    lo = Math.min(lo, e);
    hi = Math.max(hi, e);
  }
  // Least squares on cos and sin at hz.
  const w = (2 * Math.PI * hz) / SR;
  let cc = 0, ss = 0, cs = 0, yc = 0, ys = 0, yy = 0;
  for (let i = 0; i < n; i++) {
    const c = Math.cos(w * i), sn = Math.sin(w * i), v = y[from + i]!;
    cc += c * c;
    ss += sn * sn;
    cs += c * sn;
    yc += v * c;
    ys += v * sn;
    yy += v * v;
  }
  const det = cc * ss - cs * cs, a = (yc * ss - ys * cs) / det, b = (ys * cc - yc * cs) / det;
  const fitted = a * yc + b * ys; // energy the fit explains
  return { ripple: dB(hi / lo), residual: 10 * Math.log10((yy - fitted) / yy) };
}

describe('pitch_shifter: shifted sines', () => {
  const cases: [hz: number, semitones: number, cents: number][] = [
    [440, 12, 0], [440, -12, 0], [440, 7, 0], [1000, 5, 37], [441.7, 3, 0], [100, 24, 0], [3000, -24, 0],
    [523.25, -5, -50], [300, 24, 100], [300, -24, -100],
  ];
  for (const [hz, semitones, ct] of cases)
    test(`${hz} Hz, ${semitones} semitones ${ct} cents: within 1 cent of the target, level within 0.1 dB, ripple under 1 dB, residual under -40 dB`, async () => {
      const x = tones(3 * SR, [[hz, 0.5, 0]]);
      const [y] = await shift([x], { semitones, cents: ct });
      const target = hz * ratioOf(semitones, ct);
      const p = partial(y!, target, SR / 2, (5 * SR) / 2);
      const { ripple, residual } = await steadiness(y!, p.hz, SR / 2);
      expect({ cents: Math.abs(cents(p.hz, target)) < 1, level: Math.abs(dB(p.level / 0.5)) < 0.1, ripple: ripple < 1, residual: residual < -40 })
        .toEqual({ cents: true, level: true, ripple: true, residual: true });
    });
});

describe('pitch_shifter: glides', () => {
  // The fractional part of each region's shift is linear interpolation between bins (Laroche and Dolson's choice).
  // Rounding to whole bins instead jumps a glide's frame frequency by a bin whenever the rounding flips: 46 cents at
  // worst on this sweep, 0.9 with interpolation (measured 2026-12-05 on a native build).
  test('a sine sweeping 100 Hz to 2 kHz in 4 s, +5 semitones: instantaneous frequency within 2 cents, envelope within 1 dB', async () => {
    const seconds = 4, k = Math.log(20) / seconds, n = 262144;
    const x = Float32Array.from({ length: seconds * SR }, (_, i) => 0.5 * Math.sin((2 * Math.PI * 100 * (Math.exp((k * i) / SR) - 1)) / k));
    const [y] = await shift([x], { semitones: 5 });
    const fft = await createFFT(n), fade = 4800;
    fft.time.fill(0);
    for (let i = 0; i < y!.length; i++) fft.time[i] = y![i]! * (0.5 - 0.5 * Math.cos((Math.PI * Math.min(i, y!.length - 1 - i, fade)) / fade));
    const real = Float32Array.from(fft.time), s = fft.forward();
    s[0] = s[1] = 0;
    for (let b = 1; b < n / 2; b++) [s[2 * b], s[2 * b + 1]] = [s[2 * b + 1]!, -s[2 * b]!];
    const imag = fft.inverse();
    const phase = Array.from({ length: y!.length }, (_, i) => Math.atan2(imag[i]! / n, real[i]!));
    const w = 480; // 10 ms
    let worst = 0, lo = Infinity, hi = 0;
    for (let i = Math.round(0.3 * SR); i < Math.round(3.7 * SR); i += 240) {
      let turn = phase[i + w]! - phase[i]!; // whole turns are added back from the expected advance
      const expected = 100 * Math.exp((k * (i + w / 2)) / SR) * ratioOf(5);
      turn += 2 * Math.PI * Math.round(((2 * Math.PI * expected * w) / SR - turn) / (2 * Math.PI));
      worst = Math.max(worst, Math.abs(cents((turn * SR) / (2 * Math.PI * w), expected)));
      const e = Math.hypot(real[i]!, imag[i]! / n);
      lo = Math.min(lo, e);
      hi = Math.max(hi, e);
    }
    expect({ cents: worst < 2, envelope: dB(hi / lo) < 1 }).toEqual({ cents: true, envelope: true });
  });
});

describe('pitch_shifter: chords', () => {
  for (const [name, notes, levelBound] of [['C5 E5 G5', [523.25, 659.26, 783.99], 0.5], ['C4 E4 G4', [261.63, 329.63, 392], 2]] as const)
    test(`${name}: every partial moves by the ratio within 1 cent; levels within ${levelBound} dB`, async () => {
      const x = tones(3 * SR, notes.map((hz, i) => [hz, 0.25, i] as [number, number, number]));
      for (const semitones of [7, -5, 12, -12]) {
        const [y] = await shift([x], { semitones });
        for (const hz of notes) {
          const target = hz * ratioOf(semitones), p = partial(y!, target, SR / 2, (5 * SR) / 2, SR, 8192);
          expect({ semitones, hz, cents: Math.abs(cents(p.hz, target)) < 1, level: Math.abs(dB(p.level / 0.25)) < levelBound })
            .toEqual({ semitones, hz, cents: true, level: true });
        }
      }
    });
});

describe('pitch_shifter: identity, mix and latency', () => {
  test('0 semitones, 0 cents, mix 1: the input delayed by the latency within -120 dB, formant on or off', async () => {
    const x = noise(SR, 5, 0.5);
    for (const formant of [0, 1]) {
      const [y] = await shift([x], { formant });
      let err = 0, energy = 0;
      x.forEach((v, i) => {
        err += (y![i]! - v) ** 2;
        energy += v * v;
      });
      expect({ formant, ok: 10 * Math.log10(err / energy) < -120 }).toEqual({ formant, ok: true });
    }
  });

  test('the latency is the FFT size minus one: 2047 at 44.1 and 48 kHz, 1023 at 22.05 kHz, 4095 at 96 kHz', async () => {
    expect([22050, 44100, 48000, 96000].map(pitchShifterLatency)).toEqual([1023, 2047, 2047, 4095]);
    for (const sampleRate of [22050, 44100, 48000, 96000]) {
      const latency = pitchShifterLatency(sampleRate);
      const [y] = await pitchShifter.render({ sampleRate, input: [impulse(4096, 100)], tail: latency / sampleRate });
      const peak = y!.reduce((best, v, i) => (Math.abs(v) > Math.abs(y![best]!) ? i : best), 0);
      expect({ sampleRate, peak, rest: y!.every((v, i) => i === peak || Math.abs(v) < 1e-6) }).toEqual({ sampleRate, peak: 100 + latency, rest: true });
    }
  });

  test('mix 0 gives the delayed input bit for bit at any shift; mix m gives (1 - m) dry + m wet', async () => {
    const x = noise(SR, 6, 0.5);
    const [dry] = await shift([x], { semitones: 7, mix: 0 });
    expect(same(dry!, x)).toBe(true);
    const [wet] = await shift([x], { semitones: 7 });
    const [half] = await shift([x], { semitones: 7, mix: 0.3 });
    const f = Math.fround;
    expect(half!.every((v, i) => Math.abs(v - (f(f(1 - f(0.3)) * dry![i]!) + f(wet![i]! * f(0.3)))) < 1e-6)).toBe(true);
  });

  test('a mix change glides along the one-pole of c/lib/smooth.h (10 ms), from the sample of the change, and does not click', async () => {
    const x = noise(SR, 6, 0.5), latency = pitchShifterLatency(SR);
    const changes = [{ frame: 9000, value: 0.2 }, { frame: 9300, value: 0.9 }, { frame: 30000, value: 0 }];
    const events = changes.map((e) => ({ ...e, param: 'mix' }));
    const [dry] = await shift([x], { semitones: 7, mix: 0 });
    const [wet] = await shift([x], { semitones: 7 });
    const [glided] = await shift([x], { semitones: 7 }, events.map((e) => ({ ...e, frame: e.frame })));
    // The mix the module uses on output sample n, in float: m = t + a (m - t), m = t once |m - t| <= 1e-6 or still.
    const f = Math.fround, a = f(Math.exp(f(-1 / f(f(0.01) * SR))));
    let m = 1, t = 1, worst = 0;
    for (let n = 0; n < x.length; n++) {
      for (const c of changes) if (c.frame === n + latency) t = f(c.value);
      if (m !== t) {
        const next = f(t + f(a * f(m - t)));
        m = Math.abs(next - t) <= f(1e-6) || next === m ? t : next;
      }
      worst = Math.max(worst, Math.abs(glided![n]! - (f(f(1 - m) * dry![n]!) + f(wet![n]! * m))));
    }
    expect(worst).toBeLessThan(1e-6);
    // Before smoothing the click probe of tests/click.ts scored 130.3 and 42.8 at +7 semitones (312.3 and 135.3 at -5
    // semitones 30 cents); at 0 semitones the shifted path is the delayed input, so a mix change cannot step.
    for (const value of [0.25, 0.75]) expect(await clickScore(pitchShifter, 'mix', value, { semitones: 7 })).toBeLessThan(3);
  });

  test('channels are independent: the left of a stereo render equals the mono render of the left', async () => {
    const l = noise(SR, 7, 0.5), r = tones(SR, [[440, 0.5, 0]]);
    const [stereoLeft] = await pitchShifter.render({ sampleRate: SR, input: [l, r], params: { semitones: 5, formant: 1 } });
    const [mono] = await pitchShifter.render({ sampleRate: SR, input: [l], params: { semitones: 5, formant: 1 } });
    expect(same(stereoLeft!, mono!)).toBe(true);
  });
});

describe('pitch_shifter: onsets', () => {
  // A pulse train (20 cosine harmonics of 150 Hz, crest factor 16 dB) starting after 1 s of noise at -60 dB. The
  // noise leaves every region a phase rotation of its own; without the reset at the onset the shifted harmonics keep
  // those rotations and the crest factor falls to about 8 dB (measured with the reset disabled, 2026-12-05).
  test('a pulse train after noise keeps its crest factor within 1 dB: the onset resets the phases', async () => {
    const at = SR, f0 = 150;
    const bed = noise(2 * SR, 8, 0.001);
    const x = bed.map((v, i) => (i < at ? v : v + (0.5 / 20) * Array.from({ length: 20 }, (_, k) => Math.cos((2 * Math.PI * f0 * (k + 1) * (i - at)) / SR)).reduce((a, b) => a + b)));
    const crest = (y: Float32Array) => {
      const seg = y.subarray(at + 4800, at + 14400);
      return dB(seg.reduce((m, v) => Math.max(m, Math.abs(v)), 0) / Math.sqrt(seg.reduce((e, v) => e + v * v, 0) / seg.length));
    };
    const reference = crest(x);
    for (const semitones of [7, -5, 12]) {
      const [y] = await shift([x], { semitones });
      expect({ semitones, ok: Math.abs(crest(y!) - reference) < 1 }).toEqual({ semitones, ok: true });
    }
  });
});

describe('pitch_shifter: formants', () => {
  // Harmonics of f0 whose amplitudes follow an envelope with formants at 700 and 1800 Hz on a -6 dB per octave tilt.
  const envelope = (hz: number) =>
    10 ** ((-6 * Math.log2(Math.max(hz, 50) / 150) + 18 * Math.exp(-0.5 * (Math.log2(hz / 700) / 0.25) ** 2) +
      12 * Math.exp(-0.5 * (Math.log2(hz / 1800) / 0.2) ** 2)) / 20);
  const deviation = (measured: number[], expected: number[]) => {
    const d = measured.map((m, k) => dB(m) - dB(expected[k]!)).sort((a, b) => a - b);
    const mid = d[d.length >> 1]!, c = d.map((v) => v - mid);
    return { max: Math.max(...c.map(Math.abs)), rms: Math.sqrt(c.reduce((e, v) => e + v * v, 0) / c.length) };
  };
  for (const f0 of [110, 150, 220])
    test(`f0 ${f0} Hz, +-7 semitones: formant 1 keeps the envelope (rms under 2 dB), formant 0 moves it with the pitch (within 0.1 dB)`, async () => {
      const count = Math.floor(8000 / f0);
      const x = tones(2 * SR, Array.from({ length: count }, (_, k) => [f0 * (k + 1), envelope(f0 * (k + 1)), 0.3 * (k + 1) ** 2] as [number, number, number]));
      const peak = x.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
      x.forEach((v, i) => (x[i] = (0.5 * v) / peak));
      for (const semitones of [7, -7]) {
        const r = ratioOf(semitones), ks = Array.from({ length: count }, (_, k) => k + 1).filter((k) => f0 * k * r < 4000 && f0 * k < 4000);
        const levels = async (formant: number) => {
          const [y] = await shift([x], { semitones, formant });
          return ks.map((k) => Math.hypot(...demodulate(y!, f0 * k * r, SR / 2, SR / 2)));
        };
        const preserved = await levels(1), shifted = await levels(0);
        const there = ks.map((k) => envelope(f0 * k * r)), moved = ks.map((k) => envelope(f0 * k));
        expect({ f0, semitones, kept: deviation(preserved, there).rms < 2, moved: deviation(shifted, moved).max < 0.1, differ: deviation(shifted, there).rms > 4 })
          .toEqual({ f0, semitones, kept: true, moved: true, differ: true });
      }
    });

  // formantShift moves the envelope by its semitones: from where formant on keeps it, or from where formant off
  // carries it with the pitch. The shift is read off the output as the envelope shift that fits the partials best (in
  // 0.05 semitone steps), so every partial counts and not only the few around a formant's peak.
  for (const f0 of [110, 150, 220])
    test(`f0 ${f0} Hz: formantShift -5 and +4 moves the envelope by that many semitones within 0.5 (rms under 2 dB)`, async () => {
      const count = Math.floor(8000 / f0);
      const x = tones(2 * SR, Array.from({ length: count }, (_, k) => [f0 * (k + 1), envelope(f0 * (k + 1)), 0.3 * (k + 1) ** 2] as [number, number, number]));
      const peak = x.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
      x.forEach((v, i) => (x[i] = (0.5 * v) / peak));
      for (const [semitones, formant] of [[0, 1], [7, 1], [-7, 1], [7, 0]] as const)
        for (const formantShift of [-5, 4]) {
          const r = ratioOf(semitones), base = formant ? 1 : r;
          const hz = Array.from({ length: count }, (_, k) => f0 * (k + 1) * r).filter((h) => h < 4000 && h / r < 4000);
          const [y] = await shift([x], { semitones, formant, formantShift });
          const levels = hz.map((h) => Math.hypot(...demodulate(y!, h, SR / 2, SR / 2)));
          const at = (st: number) => deviation(levels, hz.map((h) => envelope(h / (base * ratioOf(st))))).rms;
          let fitted = 0;
          for (let st = -12; st <= 12; st += 0.05) if (at(st) < at(fitted)) fitted = st;
          expect({ f0, semitones, formant, formantShift, fitted: Math.abs(fitted - formantShift) < 0.5, rms: at(formantShift) < 2, unmoved: at(0) > 4 })
            .toEqual({ f0, semitones, formant, formantShift, fitted: true, rms: true, unmoved: true });
        }
    });
});

describe('pitch_shifter: parameter timing and state', () => {
  // The click score of tests/click.ts reads 64 samples after the change, before a frame that saw it can reach the
  // output (n - 1 samples later); here the window spans the latency and two hops. Input: the synthetic vowel at 220 Hz
  // (formantShift has nothing to move on a single sine) or the probe's 220 Hz sine.
  test('a change of semitones, cents or formantShift reaches the output through the overlap-add without a click', async () => {
    const vowel = tones(SR, Array.from({ length: 36 }, (_, k) => [220 * (k + 1), 1 / (k + 1), 0.3 * (k + 1) ** 2] as [number, number, number]));
    const top = vowel.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
    vowel.forEach((v, i) => (vowel[i] = (0.5 * v) / top));
    const probe = tones(SR, [[220, 0.5, 0]]), at = 24000, window = pitchShifterLatency(SR) + 1024;
    const score = async (x: Float32Array, params: Record<string, number>, param: string, value: number) => {
      const [y] = await pitchShifter.render({ sampleRate: SR, input: [x], params, events: [{ frame: at, param, value }] });
      const d2 = (i: number) => Math.abs(y![i]! - 2 * y![i - 1]! + y![i - 2]!);
      let change = 0, steady = 1e-7;
      for (let i = at - 1; i < at + window; i++) change = Math.max(change, d2(i));
      for (let i = at - 4000; i < at - 2; i++) steady = Math.max(steady, d2(i));
      for (let i = at + 12000; i < at + 16000; i++) steady = Math.max(steady, d2(i));
      return change / steady;
    };
    for (const params of [{ formant: 1 }, { formant: 1, semitones: 7 }, { semitones: -5 }] as Record<string, number>[])
      for (const [x, param, value] of [[vowel, 'formantShift', -6], [vowel, 'formantShift', 6], [probe, 'semitones', -12], [probe, 'semitones', 12], [probe, 'cents', 50]] as const)
        expect({ params, param, value, smooth: (await score(x, params, param, value)) < 3 }).toEqual({ params, param, value, smooth: true });
  });

  test('a shift change applies from the next frame: frames end every 512 samples at 48 kHz, on sample 512 m - 1', async () => {
    const x = noise(2 * SR, 9, 0.5);
    const at = (frame: number) =>
      pitchShifter.render({ sampleRate: SR, input: [x], params: { semitones: 3 }, events: [{ frame, param: 'semitones', value: -4 }] });
    const [a] = await at(5000), [b] = await at(5119), [c] = await at(5120), [d] = await at(4607);
    expect([same(a!, b!), same(b!, c!), same(a!, d!)]).toEqual([true, false, false]);
  });

  test('any split into process calls gives the same samples with a shift, formants and shift events', async () => {
    const length = 20000, input = [noise(length, 10, 0.5), noise(length, 11, 0.5)];
    const params = { semitones: 7, cents: -30, formant: 1, mix: 0.8 };
    const events = [{ frame: 3000, param: 'semitones', value: -9 }, { frame: 6000, param: 'formantShift', value: 3 }, { frame: 7000, param: 'mix', value: 0.3 },
      { frame: 9001, param: 'cents', value: 55 }, { frame: 15000, param: 'formant', value: 0 }];
    const whole = await pitchShifter.render({ sampleRate: SR, input, params, events });
    const { spec } = pitchShifter;
    const engine = createEngine(spec, await pitchShifter.load(), SR, 2, params);
    for (const e of events) engine.schedule(e.frame, spec.params.findIndex((p) => p.name === e.param), e.value);
    const out = engine.outputs.map(() => new Float32Array(length));
    let seed = 3;
    for (let at = 0; at < length; ) {
      seed = (seed * 1103515245 + 12345) % 2 ** 31;
      const n = Math.min(length - at, 1 + (seed % engine.block));
      engine.inputs.forEach((buffer, c) => buffer.set(input[c]!.subarray(at, at + n)));
      engine.process(n);
      engine.outputs.forEach((buffer, c) => out[c]!.set(buffer.subarray(0, n), at));
      at += n;
    }
    expect(whole.map((c, k) => same(c.subarray(0, length), out[k]!))).toEqual([true, true]);
  });

  test('a NaN or infinite input sample spoils at most the next two frames of output, then the output is finite again', async () => {
    for (const bad of [NaN, Infinity, -Infinity])
      for (const formant of [0, 1]) {
        const x = tones(SR, [[440, 0.5, 0]]);
        x[10000] = bad;
        const [y] = await pitchShifter.render({ sampleRate: SR, input: [x], params: { semitones: 7, formant } });
        expect({ bad, formant, last: y!.findLastIndex((v) => !Number.isFinite(v)) < 10000 + 2 * 2048 }).toEqual({ bad, formant, last: true });
      }
  });

  test('a reset at frame n gives the same samples from n on as a fresh render of the rest', async () => {
    const n = 7000, x = noise(3 * SR, 12, 0.5), params = { semitones: -5, formant: 1 };
    const [reset] = await pitchShifter.render({ sampleRate: SR, input: [x], params, events: [{ frame: n, reset: true }] });
    const [fresh] = await pitchShifter.render({ sampleRate: SR, input: [x.subarray(n)], params });
    expect(same(reset!.subarray(n), fresh!)).toBe(true);
  });
});
