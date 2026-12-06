import { describe, expect, test } from 'bun:test';
import { dynamicEq } from '../../src/effects/dynamic_eq.ts';
import { sidechainEq } from '../../src/effects/sidechain_eq.ts';
import { clickScore, jumpScores } from '../click.ts';
import { noise, rms, same, sine, SR } from '../dsp.ts';
import { DEFAULTS as DYNAMIC, reference, type Settings } from './dynamic_eq_reference.ts';

const toDb = (g: number) => 20 * Math.log10(g);
const DEFAULTS: Settings = { ...DYNAMIC, frequency: 100 };

/** Kicks: a 60 Hz sine decaying with a 60 ms time constant, peak 0.9, every `period` seconds. */
function kicks(length: number, period = 0.5): Float32Array {
  const p = Math.round(period * SR);
  return Float32Array.from({ length }, (_, i) => 0.9 * Math.exp(-(i % p) / (0.06 * SR)) * Math.sin((2 * Math.PI * 60 * (i % p)) / SR));
}

const render = (audio: Float32Array[], key: Float32Array[], params: Partial<Settings & { source: number }> = {}, events = []) =>
  sidechainEq.render({ sampleRate: SR, input: [...audio, ...key], params: { ...params }, events });

describe('sidechain_eq', () => {
  // Measured in 10 ms windows: -11.979, -12.002 and -12.000 dB from 15, 20 and 30 ms into each kick (the release sets
  // in by 40 ms, -11.93 dB, as the kick decays), -0.007 dB from 450 ms on.
  test('a kick on the key cuts a steady bass\'s band by the range while it sounds, and the band returns after the release', async () => {
    const length = 2 * SR, bass = sine(length, 100, 0.25), key = kicks(length), w = 0.01 * SR;
    const [y] = await render([bass, bass], [key, key], { release: 0.05 });
    const band = (at: number) => toDb(rms(y!, at, at + w) / rms(bass, at, at + w));
    for (let beat = 1; beat < 4; beat++) {
      const start = beat * 0.5 * SR;
      for (const ms of [15, 20, 30]) expect(Math.abs(band(start + ms * 48) + 12)).toBeLessThan(0.03);
      expect(Math.abs(band(start + 0.45 * SR))).toBeLessThan(0.02);
    }
  });

  test('source internal: the key changes nothing, the output is the dynamic EQ\'s on the audio, bit for bit', async () => {
    const length = SR, bass = sine(length, 100, 0.25), quiet = sine(length, 100, 0.01);
    for (const [audio, params] of [[[bass, noise(length, 2, 0.3)], {}], [[quiet, quiet], {}],
      [[noise(length, 1, 0.5), noise(length, 2, 0.1)], { type: 2, frequency: 6000, range: -18, threshold: -40 }]] as const) {
      const own = await render([...audio], [kicks(length), noise(length, 5, 0.9)], { ...params, source: 1 });
      const dynamic = await dynamicEq.render({ sampleRate: SR, input: [...audio], params: { frequency: 100, ...params } });
      own.forEach((y, c) => expect(same(y, dynamic[c]!)).toBe(true));
    }
    // a bass below the threshold passes as it is: G is exactly 0 dB
    const out = await render([quiet, quiet], [kicks(length), kicks(length)], { source: 1 });
    out.forEach((y) => expect(same(y, quiet)).toBe(true));
  });

  // Measured worst: 1.0e-5 of the peak.
  test('kick and noise keys follow the double-precision model with the detector on the key within 3e-5', async () => {
    const length = SR / 2;
    const audio = [sine(length, 100, 0.25).map((v, i) => v + 0.1 * Math.sin(i / 3)), noise(length, 2, 0.3)];
    const keys = [[kicks(length), kicks(length).map((v) => 0.5 * v)], [noise(length, 3, 0.5), noise(length, 4, 0.05)]];
    const cases: Partial<Settings>[] = [{}, { type: 1, frequency: 80, range: -9, attack: 0, release: 0.2, detectorFrequency: 60 },
      { type: 0, frequency: 2000, gain: 3, range: 6, q: 4, threshold: -40 }, { listen: 1, detectorFrequency: 60, detectorQ: 4 }];
    for (const key of keys)
      for (const c of cases) {
        const out = await render(audio, key, c);
        const ref = reference(audio, { ...DEFAULTS, ...c }, undefined, key);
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

  test('detection is linked: a key in either channel gives the same band gain to both outputs', async () => {
    const length = SR / 2, key = kicks(length), silent = new Float32Array(length);
    const audio = [sine(length, 100, 0.25), noise(length, 2, 0.3)];
    const left = await render(audio, [key, silent]);
    const right = await render(audio, [silent, key]);
    left.forEach((y, c) => expect(same(y, right[c]!)).toBe(true));
    expect(rms(left[0]!, 0.01 * SR, 0.04 * SR)).toBeLessThan(0.3 * rms(audio[0]!, 0.01 * SR, 0.04 * SR));
  });

  test('no parameter jump clicks: every click score below 3', async () => {
    for (const q of sidechainEq.spec.params.filter((p) => !p.values))
      for (const f of [0.25, 0.75]) {
        const score = await clickScore(sidechainEq, q.name, q.min + f * (q.max - q.min));
        expect({ param: q.name, f, ok: score < 3 }).toEqual({ param: q.name, f, ok: true });
      }
  });

  test('a reset at frame n gives the same samples from n on as a fresh render of the rest', async () => {
    const n = 5001, length = SR / 2;
    const input = [sine(length, 100, 0.25), noise(length, 2, 0.3), kicks(length), noise(length, 4, 0.2)];
    const params = { release: 0.5, gain: 3 };
    const reset = await sidechainEq.render({ sampleRate: SR, input, params, events: [{ frame: n, reset: true }] });
    const plain = await sidechainEq.render({ sampleRate: SR, input, params });
    const fresh = await sidechainEq.render({ sampleRate: SR, input: input.map((c) => c.subarray(n)), params });
    reset.forEach((y, c) => {
      expect(same(y.subarray(n), fresh[c]!)).toBe(true);
      expect(same(plain[c]!.subarray(n), fresh[c]!)).toBe(false);
    });
  });
});

// Requested 2026-12-06 (plans/2026-12-06_22-30_clicks-everywhere.md): no parameter jump or slow turn clicks. Before,
// tests/click.ts' jumpScores measured q 6.31 / 1.00 (jump / turn), gain 3.90 / 1.02, attack 1.52 / 93.59, release 47.15 / 3.65, detectorQ 8.32 / 1.00 and
// range at the sine's worst phase 4.21 (2026-12-06).
describe('sidechainEq: jumps and slow turns', () => {
  test('the parameters that clicked jump and turn below 3', async () => {
    for (const [param, from, to] of [['q', 0.1, 10], ['gain', 0, -24], ['attack', 0.5, 0], ['release', 0.08, 0], ['release', 2, 0], ['detectorQ', 2, 0.1], ['range', 24, -24]] as const) {
      const { jump, turn } = await jumpScores(sidechainEq, param, from, to);
      expect({ param, from, to, jump: jump < 3, turn: turn < 3 }).toEqual({ param, from, to, jump: true, turn: true });
    }
  });
});
