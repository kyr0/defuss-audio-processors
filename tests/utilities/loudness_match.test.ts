/** utilities/loudness_match: the signal comes out at the reference's K-weighted loudness (ITU-R BS.1770-4, measured by
 * the double-precision reference in tests/lib/loudness_reference.ts); silence holds the gain; the gain never leaves
 * +-maxGain; freeze holds it; the window sets how fast it settles. */
import { describe, expect, test } from 'bun:test';
import { loudnessMatch } from '../../src/utilities/loudness_match.ts';
import { cookbook, noise } from '../dsp.ts';
import { biquad, kWeight48, lufs } from '../lib/loudness_reference.ts';

const SR = 48000;
const scale = (x: Float32Array, g: number) => Float32Array.from(x, (v) => v * g);
/** Stereo noise at about -16 dBFS RMS, `seconds` long. */
const pair = (seconds: number, seed = 1) => [noise(seconds * SR, seed, 0.3), noise(seconds * SR, seed + 1, 0.3)];

/** BS.1770 loudness (LUFS) of a stereo pair over samples [from, to). */
function loudness([l, r]: Float32Array[], from: number, to: number): number {
  const [yl, yr] = [kWeight48(l!), kWeight48(r!)];
  let e = 0;
  for (let i = from; i < to; i++) e += yl[i]! ** 2 + yr[i]! ** 2;
  return lufs(e / (to - from));
}

const match = (reference: Float32Array[], signal: Float32Array[], params: Record<string, number> = {}, events = []) =>
  loudnessMatch.render({ sampleRate: SR, input: [...reference, ...signal], params, events });

/** The gain the module applied at sample i (signal nonzero there). */
const gainAt = (out: Float32Array[], signal: Float32Array[], i: number) => out[0]![i]! / signal[0]![i]!;

describe('loudness_match', () => {
  test('a copy of the reference at -6 dB comes out as the reference, within 1e-5 of full scale after 5 s', async () => {
    const ref = pair(8);
    const sig = ref.map((c) => scale(c, 0.5));
    const out = await match(ref, sig);
    let err = 0;
    for (let i = 5 * SR; i < 8 * SR; i++) err = Math.max(err, Math.abs(out[0]![i]! - ref[0]![i]!), Math.abs(out[1]![i]! - ref[1]![i]!));
    expect(err).toBeLessThan(1e-5);
  });

  test('a lowpass-filtered copy (2 kHz, 12.6 LU quieter) comes out at the reference\'s loudness within 0.05 LU', async () => {
    const ref = pair(12, 5);
    const [b, a] = cookbook('lowpass', 2000, 0.707, 0, SR);
    const sig = ref.map((c) => Float32Array.from(biquad(b.map((v) => v / a[0]!), a.map((v) => v / a[0]!), c)));
    expect(loudness(ref, 6 * SR, 12 * SR) - loudness(sig, 6 * SR, 12 * SR)).toBeGreaterThan(5);
    const out = await match(ref, sig);
    expect(Math.abs(loudness(out, 6 * SR, 12 * SR) - loudness(ref, 6 * SR, 12 * SR))).toBeLessThan(0.05);
  });

  test('a signal below -70 LUFS never raises the gain: it stays at its start, 0 dB', async () => {
    const ref = pair(3);
    const sig = ref.map((c) => scale(c, 1e-5)); // about -116 LUFS
    const out = await match(ref, sig);
    for (const i of [100, SR, 3 * SR - 1]) expect(gainAt(out, sig, i)).toBe(1);
  });

  test('a reference that stops leaves the gain where it was: a tail keeps its level relation', async () => {
    const ref = pair(8).map((c) => { c.fill(0, 5 * SR); return c; });
    const sig = pair(8, 7).map((c) => scale(c, 0.5)); // independent noise at -6 dB; it goes on after the reference stops
    const out = await match(ref, sig, { smoothing: 0 });
    const before = gainAt(out, sig, 5 * SR - 1), held = gainAt(out, sig, Math.round(5.1 * SR));
    expect(Math.abs(20 * Math.log10(before) - 6.02)).toBeLessThan(0.1);
    // The reference's K-weighting filters ring out above -70 LUFS for two sub-blocks: measured 0.014 dB.
    expect(Math.abs(20 * Math.log10(held / before))).toBeLessThan(0.02);
    // Then it holds; out / signal recovers the gain to float32 rounding (1e-7).
    for (const t of [5.5, 7, 8 - 1 / SR]) expect(Math.abs(gainAt(out, sig, Math.round(t * SR)) / held - 1)).toBeLessThan(1e-6);
  });

  test('a signal that a processor gates is not boosted for its gaps: +6 dB within 0.1 dB', async () => {
    // 1 s on at -6 dB, 1 s off. Ungated, a 3 s window holding 1 or 2 s of signal would ask for +7.8 to +10.8 dB. The K-weighting
    // filters ring out above -70 LUFS for about two sub-blocks after each stop, which counts a little reference energy
    // against almost no signal energy.
    const ref = pair(9);
    const sig = ref.map((c) => Float32Array.from(c, (v, i) => (Math.floor(i / SR) % 2 ? 0 : 0.5 * v)));
    const out = await match(ref, sig, { smoothing: 0 });
    for (const t of [4.5, 6.5, 8.5]) expect(Math.abs(20 * Math.log10(gainAt(out, sig, t * SR)) - 6.02)).toBeLessThan(0.1);
  });

  test('the gain never leaves +-maxGain: 40 dB too quiet or too loud gives exactly +-12 dB', async () => {
    const ref = pair(3);
    for (const [g, expected] of [[0.01, 10 ** (12 / 20)], [100, 10 ** (-12 / 20)]] as const) {
      const sig = ref.map((c) => scale(c, g));
      const out = await match(ref, sig, { maxGain: 12, smoothing: 0.05 });
      let worst = 0;
      for (let i = 0; i < 3 * SR; i += 7) worst = Math.max(worst, Math.abs(Math.log(gainAt(out, sig, i))));
      expect(worst).toBeLessThanOrEqual(Math.log(10 ** (12 / 20)) * (1 + 1e-6));
      expect(Math.abs(gainAt(out, sig, 3 * SR - 1) / expected - 1)).toBeLessThan(1e-5);
    }
  });

  test('freeze holds the gain while the signal\'s level changes', async () => {
    const ref = pair(8);
    const sig = ref.map((c) => Float32Array.from(c, (v, i) => v * (i < 5 * SR ? 0.5 : 0.25)));
    const out = await match(ref, sig, {}, [{ frame: 5 * SR, param: 'freeze', value: 1 }] as never);
    const before = gainAt(out, sig, 5 * SR - 1);
    expect(Math.abs(before - 2)).toBeLessThan(1e-4);
    expect(Math.abs(gainAt(out, sig, 8 * SR - 1) / before - 1)).toBeLessThan(1e-4);
  });

  test('with smoothing 0 the gain is exact one window after a level step, and steps only every 10 ms', async () => {
    const ref = pair(4);
    const sig = ref.map((c) => Float32Array.from(c, (v, i) => v * (i < 2 * SR ? 0.5 : 0.125)));
    const out = await match(ref, sig, { window: 0.5, smoothing: 0 });
    expect(Math.abs(gainAt(out, sig, 2 * SR - 1) / 2 - 1)).toBeLessThan(1e-6);
    // Exact but for the K-weighting filters' memory of the louder half, 0.5 s back: measured 1.9e-6.
    expect(Math.abs(gainAt(out, sig, 2.5 * SR + 480) / 8 - 1)).toBeLessThan(1e-5);
    const g = Array.from({ length: 480 }, (_, k) => gainAt(out, sig, 2 * SR + 960 + k));
    expect(new Set(g.map((v) => v.toPrecision(6))).size).toBeLessThanOrEqual(2); // one 10 ms sub-block: one change at most
  });
});
