/** effects/limiter: the output's true peak, measured by the ITU-R BS.1770-4 Annex 2 meter (analysis/loudness_meter,
 * verified in its own tests) and by a band-limited 16x reconstruction (tests/lib/loudness_reference.ts), against the
 * ceiling; the bit-exact delay below the ceiling; latency, channel link and release. */
import { describe, expect, test } from 'bun:test';
import { loudnessMeter } from '../../src/analysis/loudness_meter.ts';
import { limiter } from '../../src/effects/limiter.ts';
import { jumpScores } from '../click.ts';
import { impulse, noise, same } from '../dsp.ts';
import { db, idealPeak } from '../lib/loudness_reference.ts';

const SR = 48000;

/** Limiter output with a tail that covers the latency, so the whole delayed input comes out. */
const limit = (input: Float32Array[], lookahead = 0.005, params: Record<string, number> = {}, sampleRate = SR) =>
  limiter.render({ sampleRate, input, capacity: lookahead, params, tail: lookahead + 0.01 });

/** The BS.1770-4 Annex 2 true peak (dBTP) of a stereo pair, as the meter reads it. */
async function annexPeak([l, r]: Float32Array[], sampleRate = SR): Promise<number> {
  const y = await loudnessMeter.render({ sampleRate, input: [l!, r!], tail: 0.2 });
  return y[4]!.at(-1)!;
}

const lowpassed = (seed: number, gain: number) => {
  let s = 0;
  return noise(SR, seed, gain).map((v) => (s += 0.3 * (v - s))); // one pole, about 2.7 kHz
};
const sweep = Float32Array.from({ length: 2 * SR }, (_, i) => // 20 Hz to 20 kHz in 2 s, +6 dBFS
  2 * Math.sin(((2 * Math.PI * 20 * 2) / Math.log(1000)) * (1000 ** (i / SR / 2) - 1)));
const signals: Record<string, Float32Array[]> = {
  'white noise, +12 dBFS': [noise(SR, 1, 4), noise(SR, 2, 4)],
  'lowpassed noise, +8 dBTP': [lowpassed(3, 3), lowpassed(4, 3)],
  'sweep 20 Hz to 20 kHz, +6 dBFS': [sweep, sweep],
  'fs/4 at 45 degrees, +3 dBTP (EBU Tech 3341 case 19)': [0, 1].map(() =>
    Float32Array.from({ length: SR }, (_, i) => 1.41 * Math.sin((2 * Math.PI * i) / 4 + Math.PI / 4))),
  'square wave at 997 Hz, sample peak 0.99, +2 dBTP': [0, 1].map(() =>
    Float32Array.from({ length: SR }, (_, i) => (Math.floor((i * 997 * 2) / SR) % 2 ? -0.99 : 0.99))),
};

describe('limiter: true peak against the ceiling', () => {
  for (const [name, input] of Object.entries(signals))
    test(`${name}: the Annex 2 true peak stays at the ceiling within 0.001 dB (5 ms), 0.003 dB (1 ms), 0.05 dB (11 samples)`, async () => {
      expect(await annexPeak(input)).toBeGreaterThan(1);
      for (const [lookahead, tolerance] of [[0.005, 0.001], [0.001, 0.003], [0, 0.05]] as const)
        for (const ceiling of [-0.1, -1, -6]) {
          const peak = await annexPeak(await limit(input, lookahead, { ceiling }));
          expect({ lookahead, ceiling, peak, ok: peak <= ceiling + tolerance }).toMatchObject({ ok: true });
        }
    });

  test('against a band-limited reconstruction the residual is the Annex interpolator\'s under-read: within 0.6 dB on a sweep, 0.8 dB on lowpassed noise', async () => {
    // Measured +0.43 dB (sweep) and +0.50 dB (lowpassed noise) at -1 dBTP. The Annex's 4-phase filter falls off near
    // fs/2 (each phase -0.4 to -2.1 dB at 0.45 fs) and samples the waveform at quarter samples, which Annex 2,
    // Appendix 1 bounds at 0.55 dB under-read at 0.45 fs; the limiter cannot see what its detector does not.
    for (const [name, bound] of [['sweep 20 Hz to 20 kHz, +6 dBFS', 0.6], ['lowpassed noise, +8 dBTP', 0.8]] as const) {
      const [l, r] = await limit(signals[name]!);
      const over = db(Math.max(idealPeak(l!), idealPeak(r!))) + 1;
      expect({ name, over, ok: over > 0 && over < bound }).toMatchObject({ ok: true });
    }
  });

  test('at 96 kHz (2x) and 192 kHz (1x) the Annex 2 true peak stays at the ceiling within 0.001 dB', async () => {
    for (const sr of [96000, 192000]) {
      const input = [lowpassed(5, 3), lowpassed(6, 3)];
      const peak = await annexPeak(await limit(input, 0.005, {}, sr), sr);
      expect({ sr, peak, ok: peak <= -1 + 0.001 }).toMatchObject({ ok: true });
    }
  });
});

describe('limiter: delay, latency, link, release', () => {
  test('below the ceiling the output is the input delayed by the lookahead, bit for bit', async () => {
    const input = [noise(SR, 7, 0.5), noise(SR, 8, 0.5)]; // true peak about -4 dBTP
    expect(await annexPeak(input)).toBeLessThan(-1);
    const out = await limiter.render({ sampleRate: SR, input });
    const L = 240;
    out.forEach((y, c) => {
      expect(y.subarray(0, L).every((v) => v === 0)).toBe(true);
      expect(same(y.subarray(L), input[c]!.subarray(0, SR - L))).toBe(true);
    });
  });

  test('after a limited burst the output is the delayed input again, bit for bit, once the release has ended', async () => {
    const x = noise(SR, 9, 0.3);
    for (let i = 1000; i < 3000; i++) x[i]! *= 8;
    const out = await limiter.render({ sampleRate: SR, input: [x, x], params: { release: 0.01 } });
    // Release ends where 1 - gain < 1e-6: ln(1e6) x 0.01 s = 0.14 s after the hold, which ends 241 samples after the burst.
    const from = 3000 + 241 + Math.ceil(0.14 * SR) + 240;
    expect(same(out[0]!.subarray(from), x.subarray(from - 240, SR - 240))).toBe(true);
    expect(out[0]![3000]! / x[3000 - 240]!).toBeLessThan(0.5);
  });

  test('the latency is round(lookahead x sample rate) samples, at least 11 (0 at 1x)', async () => {
    for (const [lookahead, sr, latency] of [[0, SR, 11], [0.0001, SR, 11], [0.001, SR, 48], [0.0123, SR, 590], [0.5, SR, 24000], [0, 192000, 0], [0.001, 96000, 96]] as const) {
      const x = impulse(30000, 1000);
      for (let i = 0; i < x.length; i++) x[i]! *= 0.5;
      const [y] = await limiter.render({ sampleRate: sr, input: [x, x], capacity: lookahead });
      expect({ lookahead, sr, at: y!.indexOf(0.5) }).toEqual({ lookahead, sr, at: 1000 + latency });
    }
  });

  test('one gain for both channels: a loud left channel turns the quiet right one down by the same factor', async () => {
    const left = Float32Array.from({ length: SR }, (_, i) => 2 * Math.sin((2 * Math.PI * 440 * i) / SR));
    const right = Float32Array.from({ length: SR }, (_, i) => 0.1 * Math.sin((2 * Math.PI * 1000 * i) / SR + 1));
    const [l, r] = await limiter.render({ sampleRate: SR, input: [left, right] });
    for (const i of [12000, 30000, 47000]) expect(Math.abs(l![i]! / left[i - 240]! - r![i]! / right[i - 240]!)).toBeLessThan(1e-6);
    expect(r![30000]! / right[30000 - 240]!).toBeLessThan(0.5);
  });

  test('the gain returns toward 1 with time constant `release`', async () => {
    const tau = 0.05;
    const x = Float32Array.from({ length: SR }, (_, i) => (i < 2400 ? 2 : 0.25) * Math.sin((2 * Math.PI * 997 * i) / SR));
    const [y] = await limiter.render({ sampleRate: SR, input: [x, x], params: { release: tau } });
    // The 4.8 ms box average of an exponential is the same exponential, so 1 - gain falls by e every tau.
    const gain = (t: number) => { // from the output sample of largest magnitude near t
      let best = t;
      for (let i = t; i < t + 48; i++) if (Math.abs(x[i - 240]!) > Math.abs(x[best - 240]!)) best = i;
      return y![best]! / x[best - 240]!;
    };
    const t0 = 2400 + 240 + 241 + 240 + 480, t1 = t0 + tau * SR;
    expect(1 - gain(t0)).toBeGreaterThan(0.05);
    expect(Math.abs((1 - gain(t1)) / (1 - gain(t0)) - Math.exp(-1))).toBeLessThan(0.01);
  });
});

describe('limiter: gain, the input gain before detection and limiting', () => {
  const rmsDb = (x: Float32Array) => 10 * Math.log10(x.reduce((e, v) => e + v * v, 0) / x.length);

  test('below the ceiling the output is the delayed input times 10^(gain / 20)', async () => {
    // Noise at -20 dBFS raised by 6 and 12 dB stays under -1 dBTP; lowpassed noise at +8 dBTP lowered by 12 dB too. Each
    // output sample is the input sample times the gain as a float, rounded once: within 2^-22 of the exact product.
    const L = 240;
    for (const [input, gain] of [[[noise(SR, 7, 0.1), noise(SR, 8, 0.1)], 6], [[noise(SR, 7, 0.1), noise(SR, 8, 0.1)], 12],
      [signals['lowpassed noise, +8 dBTP']!, -12]] as const) {
      const scaled = input.map((x) => x.map((v) => v * 10 ** (gain / 20)));
      expect(await annexPeak(scaled)).toBeLessThan(-1);
      const out = await limiter.render({ sampleRate: SR, input: [...input], params: { gain } });
      out.forEach((y, c) => {
        expect(y.subarray(0, L).every((v) => v === 0)).toBe(true);
        let worst = 0;
        for (let i = L; i < SR; i++) {
          const exact = input[c]![i - L]! * 10 ** (gain / 20);
          worst = Math.max(worst, Math.abs(y[i]! - exact) / Math.max(Math.abs(exact), 1e-30));
        }
        expect({ gain, c, ok: worst <= 2 ** -22 }).toEqual({ gain, c, ok: true });
      });
    }
  });

  test('pushed into the ceiling, the true peak stays at it and the output gets louder', async () => {
    // Lowpassed noise at -6 dBTP pushed by +12 and +24 dB, to +6 and +18 dBTP.
    const input = [lowpassed(3, 0.6), lowpassed(4, 0.6)];
    expect(await annexPeak(input)).toBeLessThan(-1);
    const levels = [];
    for (const gain of [0, 12, 24])
      for (const ceiling of [-1, -6]) {
        const out = await limit(input, 0.005, { gain, ceiling });
        const peak = await annexPeak(out);
        expect({ gain, ceiling, peak, ok: peak <= ceiling + 0.001 }).toMatchObject({ ok: true });
        if (ceiling === -1) levels.push(rmsDb(out[0]!));
      }
    // The release (0.1 s) holds the gain down between peaks, so the second 12 dB adds far less than the first.
    expect(levels[1]! - levels[0]!).toBeGreaterThan(3);
    expect(levels[2]!).toBeGreaterThan(levels[1]!);
  });
});

// Requested 2026-12-06 (plans/2026-12-06_22-30_clicks-everywhere.md): no parameter jump or slow turn clicks. Before,
// tests/click.ts' jumpScores measured gain 68.48 / 49.80 (jump / turn) and ceiling 5.07 / 1.01 (2026-12-06): the input
// gain stepped, and the step reached the output one lookahead later; a ceiling jump made the gain's ramp over the
// lookahead start and end with a corner.
describe('limiter: gain and ceiling glide in dB', () => {
  test('gain and ceiling jump and turn below 3', async () => {
    for (const [param, from, to] of [['gain', 0, -3], ['gain', 24, -12], ['gain', -12, 24], ['ceiling', -1, -60], ['ceiling', -60, 0]] as const) {
      const { jump, turn } = await jumpScores(limiter, param, from, to);
      expect({ param, from, to, jump: jump < 3, turn: turn < 3 }).toEqual({ param, from, to, jump: true, turn: true });
    }
  });

  test('below the ceiling a gain jump reaches the delayed input through the two-stage 10 ms glide in dB', async () => {
    // Noise at -20 dBFS, gain 0 -> -6 dB at frame 3001: input sample m >= 3001 is scaled by 10^(d / 20) with
    // d = -6 + 6 a^n (1 + n (1 - a)), n = m - 3000, a = exp(-1 / (0.005 fs)), and comes out L = 240 samples later.
    const L = 240, at = 3001, a = Math.exp(-1 / (0.005 * SR));
    const input = [noise(SR / 4, 7, 0.1), noise(SR / 4, 8, 0.1)];
    const out = await limiter.render({ sampleRate: SR, input, events: [{ frame: at, param: 'gain', value: -6 }] });
    out.forEach((y, c) => {
      let worst = 0;
      for (let m = 0; m < SR / 4 - L; m++) {
        const n = m - at + 1, d = n < 1 ? 0 : -6 + 6 * a ** n * (1 + n * (1 - a));
        const exact = input[c]![m]! * 10 ** (d / 20);
        worst = Math.max(worst, Math.abs(y[m + L]! - exact) / Math.max(Math.abs(exact), 1e-30));
      }
      // within the glide's snap, 1e-4 dB (1.15e-5): it takes its target once both stages are that close (9.5e-6 measured)
      expect({ c, ok: worst < 1.2e-5 }).toEqual({ c, ok: true });
    });
  });

  test('while the gain glides into the ceiling, the true peak stays at the ceiling', async () => {
    // Lowpassed noise at -6 dBTP pushed by a jump of +24 dB, and a ceiling jump from -1 to -12 dBTP under +12 dB.
    const input = [lowpassed(3, 0.6), lowpassed(4, 0.6)];
    for (const [params, events, ceiling] of [[{}, [{ frame: 9_000, param: 'gain', value: 24 }], -1],
      [{ gain: 12 }, [{ frame: 9_000, param: 'ceiling', value: -12 }], -1]] as const) {
      const out = await limiter.render({ sampleRate: SR, input, capacity: 0.005, params, events: [...events], tail: 0.015 });
      const peak = await annexPeak(out);
      expect({ params, peak, ok: peak <= ceiling + 0.001 }).toMatchObject({ ok: true });
      // after the ceiling's glide (99.9% in 46 ms) the output holds the new ceiling
      if ('ceiling' in events[0]!) expect(await annexPeak(out.map((y) => y.subarray(12_000)))).toBeLessThanOrEqual(-12 + 0.001);
    }
  });
});
