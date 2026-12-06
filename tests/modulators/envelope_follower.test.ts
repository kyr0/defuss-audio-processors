import { describe, expect, test } from 'bun:test';
import { envelopeFollower } from '../../src/modulators/envelope_follower.ts';
import { jumpScores } from '../click.ts';
import { noise, same, sine, SR } from '../dsp.ts';
import { coefficient } from '../lib/dynamics_reference.ts';

const f = Math.fround;

interface Settings { attack: number; release: number; detector: number; low: number; high: number; invert: number }
const DEFAULTS: Settings = { attack: 0.005, release: 0.1, detector: 0, low: -60, high: 0, invert: 0 };

/** The documented map of a level in dB to [0, 1]. */
function map(db: number, s: Settings): number {
  const v = s.high > s.low ? Math.min(1, Math.max(0, (db - s.low) / (s.high - s.low))) : db >= s.low ? 1 : 0;
  return s.invert ? 1 - v : v;
}

/** The follower as c/modulators/envelope_follower.h documents it, in double: the output on every sample. */
function reference(l: Float32Array, r: Float32Array, s: Settings): Float64Array {
  const a = coefficient(s.attack, SR), b = coefficient(s.release, SR);
  const out = new Float64Array(l.length);
  let env = 0;
  for (let n = 0; n < l.length; n++) {
    const p = Math.max(Math.abs(l[n]!), Math.abs(r[n]!)), x = s.detector ? p * p : p;
    env = x + (x > env ? a : b) * (env - x);
    out[n] = map(s.detector ? 10 * Math.log10(Math.max(env, 1e-12)) : 20 * Math.log10(Math.max(env, 1e-6)), s);
  }
  return out;
}

/** A constant level (linear) per segment: [seconds, level]. */
function steps(...segments: [number, number][]): Float32Array {
  const x = new Float32Array(segments.reduce((n, [s]) => n + Math.round(s * SR), 0));
  let at = 0;
  for (const [s, level] of segments) x.fill(level, at, (at += Math.round(s * SR)));
  return x;
}

const maxError = (a: ArrayLike<number>, b: ArrayLike<number>, from = 0, to = a.length) => {
  let e = 0;
  for (let i = from; i < to; i++) e = Math.max(e, Math.abs(a[i]! - b[i]!));
  return e;
};
const render = (l: Float32Array, r: Float32Array, params: Partial<Settings>) =>
  envelopeFollower.render({ sampleRate: SR, input: [l, r], params: { ...params } }).then(([y]) => y!);

describe('envelope_follower', () => {
  test('step response and release follow the follower\'s equation within 1e-6, peak and rms', async () => {
    const attack = 0.01, release = 0.05, a = coefficient(attack, SR), b = coefficient(release, SR);
    const lo = f(0.01), hi = f(0.5);
    const x = steps([0.1, lo], [0.2, hi], [0.3, lo]);
    for (const detector of [0, 1]) {
      const s = { ...DEFAULTS, attack, release, detector, low: -100, high: 12 };
      const y = await render(x, x, s);
      const on = 0.1 * SR, off = 0.3 * SR;
      const p = (v: number) => (detector ? v * v : v);
      const level = (env: number) => (detector ? 10 * Math.log10(env) : 20 * Math.log10(env));
      // From 0, env_k = p(lo) (1 - a^(k+1)); then the rise toward hi from where that got, env_k = p(hi) + (start -
      // p(hi)) a^(k+1); then the release from the value the rise reached.
      const start = p(lo) * (1 - a ** on), top = p(hi) + (start - p(hi)) * a ** (off - on);
      const first = Float64Array.from({ length: on }, (_, k) => map(level(p(lo) * (1 - a ** (k + 1))), s));
      const rise = Float64Array.from({ length: off - on }, (_, k) => map(level(p(hi) + (start - p(hi)) * a ** (k + 1)), s));
      const fall = Float64Array.from({ length: x.length - off }, (_, k) => map(level(p(lo) + (top - p(lo)) * b ** (k + 1)), s));
      expect({ detector, first: maxError(y.subarray(0, on), first) < 1e-6 }).toEqual({ detector, first: true });
      expect({ detector, rise: maxError(y.subarray(on, off), rise) < 1e-6 }).toEqual({ detector, rise: true });
      expect({ detector, fall: maxError(y.subarray(off), fall) < 1e-6 }).toEqual({ detector, fall: true });
    }
  });

  test('steady levels map linearly in dB between low and high, inverted on request', async () => {
    for (const detector of [0, 1])
      for (const invert of [0, 1])
        for (const [low, high] of [[-60, 0], [-40, -10], [-100, 12]] as const) {
          const s = { ...DEFAULTS, attack: 0, release: 0, detector, invert, low, high };
          for (let db = -110; db <= 6; db += 4) {
            const v = f(10 ** (db / 20));
            const x = steps([0.01, v]);
            const y = await render(x, x, s);
            const expected = map(detector ? 10 * Math.log10(v * v) : 20 * Math.log10(v), s);
            expect({ detector, invert, low, high, db, ok: Math.abs(y.at(-1)! - expected) < 1e-6 })
              .toEqual({ detector, invert, low, high, db, ok: true });
          }
        }
  });

  test('rms with equal attack and release reads a sine 3 dB below the peak that an instant attack holds', async () => {
    const x = sine(SR, 1000, 0.5), s = { ...DEFAULTS, low: -100, high: 12 };
    const level = (y: Float32Array) => -100 + 112 * y.at(-1)!;
    const rmsLevel = level(await render(x, x, { ...s, detector: 1, attack: 0.05, release: 0.05 }));
    const peakLevel = level(await render(x, x, { ...s, attack: 0, release: 0.5 }));
    expect(Math.abs(rmsLevel - 20 * Math.log10(0.5 / Math.SQRT2))).toBeLessThan(0.05);
    expect(Math.abs(peakLevel - 20 * Math.log10(0.5))).toBeLessThan(0.05);
  });

  test('high <= low gives a step at low', async () => {
    for (const [low, high] of [[-20, -30], [-30, -30]] as const)
      for (const invert of [0, 1]) {
        const s = { ...DEFAULTS, attack: 0, release: 0, low, high, invert };
        const at = await render(steps([0.01, f(10 ** (low / 20))]), steps([0.01, 0]), s);
        const below = await render(steps([0.01, f(10 ** ((low - 0.01) / 20))]), steps([0.01, 0]), s);
        expect([at.at(-1), below.at(-1)]).toEqual(invert ? [0, 1] : [1, 0]);
      }
  });

  // The float follower drifts from the double one by its roundings, which a long release accumulates: 1.1e-5 at most
  // here (measured, rms with a 1 s release, 74 dB between low and high), 1.8e-6 with the defaults.
  test('noise and tones follow a double-precision model of the header within 3e-5', async () => {
    const length = SR / 2;
    const inputs = [[noise(length, 1, 0.5), noise(length, 2, 0.01)],
      [sine(length, 50, 0.3).map((v, i) => (i < SR / 4 ? v : v * 0.01)), sine(length, 3000, 0.02)]];
    const cases: Partial<Settings>[] = [{}, { detector: 1, attack: 0.05, release: 1, low: -80, high: -6 },
      { attack: 0, release: 0, invert: 1, low: -30, high: 6 }];
    for (const [l, r] of inputs)
      for (const c of cases) {
        const y = await render(l!, r!, c);
        expect({ ...c, ok: maxError(y, reference(l!, r!, { ...DEFAULTS, ...c })) < 3e-5 }).toEqual({ ...c, ok: true });
      }
  });

  test('the louder channel sets the level; silence gives 0, inverted 1', async () => {
    const loud = steps([0.2, 0.5]), quiet = steps([0.2, 0.001]);
    const a = await render(loud, quiet, {}), b = await render(quiet, loud, {});
    expect(same(a, b)).toBe(true);
    expect(a.at(-1)).toBeCloseTo(map(20 * Math.log10(0.5), DEFAULTS), 6);
    const silent = new Float32Array(4800);
    expect((await render(silent, silent, {})).every((v) => v === 0)).toBe(true);
    expect((await render(silent, silent, { invert: 1 })).every((v) => v === 1)).toBe(true);
  });

  test('a reset at frame n gives the same samples from n on as a fresh render of the rest', async () => {
    const n = 5001, l = noise(SR / 2, 1, 0.5), r = steps([0.25, 0.3], [0.25, 0]);
    const params = { release: 1, detector: 1 };
    const reset = await envelopeFollower.render({ sampleRate: SR, input: [l, r], params, events: [{ frame: n, reset: true }] });
    const plain = await envelopeFollower.render({ sampleRate: SR, input: [l, r], params });
    const fresh = await envelopeFollower.render({ sampleRate: SR, input: [l.subarray(n), r.subarray(n)], params });
    expect(same(reset[0]!.subarray(n), fresh[0]!)).toBe(true);
    expect(same(plain[0]!.subarray(n), fresh[0]!)).toBe(false);
  });
});

// Requested 2026-12-06 (plans/2026-12-06_22-30_clicks-everywhere.md): no parameter jump or slow turn clicks; the
// output is scored as a gain on the test sine. Before, tests/click.ts' jumpScores measured attack 89.85 / 2.78 (jump /
// turn), release 1.00 / 4.10, low 40.31 / 151.89, high 59.28 / 17.06 (2026-12-06).
describe('envelope_follower: glides', () => {
  test('attack, release, low and high jump and turn below 3 where they clicked', async () => {
    for (const [param, from, to] of [['attack', 1, 0], ['release', 5, 0], ['low', 0, -100], ['low', -60, -25], ['high', 0, 12], ['high', 12, -60]] as const) {
      const { jump, turn } = await jumpScores(envelopeFollower, param, from, to, { asGain: true });
      expect({ param, from, to, jump: jump < 3, turn: turn < 3 }).toEqual({ param, from, to, jump: true, turn: true });
    }
  });

  test('a new low or high maps at once, and the output glides onto the new map through the two-stage 10 ms glide', async () => {
    // A steady level of -20 dB (the follower reaches it exactly): low -60 maps it to 2/3, low -30 to 1/3. From the
    // change on, the output is the new map plus the old map's difference times a^n (1 + n (1 - a)), n = k + 1 on the
    // k-th sample, a = exp(-1 / (0.005 fs)): c/lib/smooth.h's two one-poles in series.
    const x = steps([0.5, f(0.1)]), at = 12_001, a = Math.exp(-1 / (0.005 * SR));
    const level = 20 * Math.log10(f(0.1));
    for (const [param, value, before, after] of [['low', -30, map(level, DEFAULTS), map(level, { ...DEFAULTS, low: -30 })],
      ['high', -10, map(level, DEFAULTS), map(level, { ...DEFAULTS, high: -10 })]] as const) {
      const [y] = await envelopeFollower.render({ sampleRate: SR, input: [x, x], events: [{ frame: at, param, value }] });
      let worst = 0;
      for (let k = 0; k < 4_000; k++) {
        const n = k + 1, model = after + (before - after) * a ** n * (1 + n * (1 - a));
        worst = Math.max(worst, Math.abs(y![at + k]! - model));
      }
      expect({ param, worst: worst < 1e-6 }).toEqual({ param, worst: true });
      expect(y![at - 1]!).toBeCloseTo(before, 6);
      // the glide ends on the new map: from then on the output is that of a render held at the new setting
      const [held] = await envelopeFollower.render({ sampleRate: SR, input: [x, x], params: { [param]: value } });
      expect(same(y!.subarray(at + 4_000), held!.subarray(at + 4_000))).toBe(true);
    }
  });
});
