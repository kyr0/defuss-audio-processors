// Regression (review of 2026-12-05): one NaN or infinite input sample left the clipper at -3.4e38 (safety off) and the
// sidechain compressor, dynamic EQ, parametric EQ and exciter NaN or deaf until a reset. Their end-of-block flush now
// zeroes state that is not finite, and their detectors read such a sample as silence, so each recovers by the next
// process block (256 frames).
import { describe, expect, test } from 'bun:test';
import { clipper } from '../../src/effects/clipper.ts';
import { dynamicEq } from '../../src/effects/dynamic_eq.ts';
import { exciter } from '../../src/effects/exciter.ts';
import { parametricEq } from '../../src/effects/parametric_eq.ts';
import { sidechainCompressor } from '../../src/effects/sidechain_compressor.ts';
import { sine, SR } from '../dsp.ts';

const N = SR; // 1 s
const BAD = [100, 200]; // NaN, then +inf, both inside the first block
/** A 1 kHz sine at `level` with a NaN and an infinity in it. */
const poisoned = (level: number) => {
  const x = sine(N, 1000, level);
  x[BAD[0]!] = Number.NaN;
  x[BAD[1]!] = Number.POSITIVE_INFINITY;
  return x;
};
const rms = (x: Float32Array, from: number) => Math.sqrt(x.subarray(from).reduce((e, v) => e + v * v, 0) / (x.length - from));
const finiteFrom = (y: Float32Array, from: number) => y.subarray(from).every(Number.isFinite);
/** From frame 512 on the output is finite and its level within `db` of the clean render's over the last half second. */
function recovered(bad: Float32Array, clean: Float32Array, db = 0.5) {
  expect(finiteFrom(bad, 512)).toBe(true);
  expect(Math.abs(20 * Math.log10(rms(bad, N / 2) / rms(clean, N / 2)))).toBeLessThan(db);
}

describe('one NaN and one infinite input sample', () => {
  test('clipper (safety off, 4x) recovers instead of holding -3.4e38', async () => {
    const params = { drive: 12, ceiling: -6, oversampling: 2, safety: 0 };
    const [bad] = await clipper.render({ sampleRate: SR, input: [poisoned(0.3)], params });
    const [clean] = await clipper.render({ sampleRate: SR, input: [sine(N, 1000, 0.3)], params });
    recovered(bad!, clean!);
  });

  test('sidechain compressor: an infinite key sample does not stop the ducking', async () => {
    const audio = sine(N, 220, 0.5), key = poisoned(0.5), cleanKey = sine(N, 1000, 0.5);
    const params = { threshold: -30, ratio: 10 };
    const [bad] = await sidechainCompressor.render({ sampleRate: SR, input: [audio, audio, key, key], params });
    const [clean] = await sidechainCompressor.render({ sampleRate: SR, input: [audio, audio, cleanKey, cleanKey], params });
    recovered(bad!, clean!, 0.1);
    expect(rms(bad!, N / 2) / rms(audio, N / 2)).toBeLessThan(0.5); // it compresses again
  });

  test('dynamic EQ (gain 3 dB) recovers', async () => {
    const params = { gain: 3, frequency: 1000 };
    const [bad] = await dynamicEq.render({ sampleRate: SR, input: [poisoned(0.3)], params });
    const [clean] = await dynamicEq.render({ sampleRate: SR, input: [sine(N, 1000, 0.3)], params });
    recovered(bad!, clean!);
  });

  test('parametric EQ (a 6 dB bell at 1 kHz) recovers', async () => {
    const params = { b1Type: 1, b1Frequency: 1000, b1Gain: 6, b1Q: 1 };
    const [bad] = await parametricEq.render({ sampleRate: SR, input: [poisoned(0.3)], params });
    const [clean] = await parametricEq.render({ sampleRate: SR, input: [sine(N, 1000, 0.3)], params });
    recovered(bad!, clean!);
  });

  test('exciter recovers', async () => {
    const [bad] = await exciter.render({ sampleRate: SR, input: [poisoned(0.3)], params: { amount: 1 } });
    const [clean] = await exciter.render({ sampleRate: SR, input: [sine(N, 1000, 0.3)], params: { amount: 1 } });
    recovered(bad!, clean!);
  });
});

// Review of 2026-12-05: dynamic_eq's scalar path for 5 to 32 channels ran in no test; six copies of one channel must
// equal the mono render bit for bit for every band type.
test('dynamic EQ with six channels equals its mono render bit for bit', async () => {
  const x = sine(N / 4, 7000, 0.5).map((v, i) => v * (i % 2400 < 1200 ? 1 : 0.1));
  for (const type of [0, 1, 2]) {
    const params = { type, threshold: -30, range: -12, gain: 2 };
    const [mono] = await dynamicEq.render({ sampleRate: SR, input: [x], params });
    const six = await dynamicEq.render({ sampleRate: SR, input: Array.from({ length: 6 }, () => x), params });
    for (const c of six) expect(c.every((v, i) => Object.is(v, mono![i]))).toBe(true);
  }
});
