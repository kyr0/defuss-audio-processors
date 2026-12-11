import { describe, expect, test } from 'bun:test';
import { sidechainCompressor } from '../../src/effects/sidechain_compressor.ts';
import { clickScore, jumpScores } from '../click.ts';
import { noise, rms, same, sine, SR } from '../dsp.ts';
import { coefficient as coef, deviation, staticCurve } from '../lib/dynamics_reference.ts';

const f = Math.fround;
const dbGain = (db: number) => 10 ** (db / 20);
const toDb = (g: number) => 20 * Math.log10(g);
const coefficient = (seconds: number) => coef(seconds, SR);

interface Settings {
  threshold: number; ratio: number; knee: number; attack: number; release: number; keyHighpass: number;
  source: number; makeup: number; mix: number; lookahead: number;
}
const DEFAULTS: Settings = {
  threshold: -24, ratio: 4, knee: 6, attack: 0.002, release: 0.15, keyHighpass: 20, source: 0, makeup: 0, mix: 1,
  lookahead: 0,
};
/** The parameter glides: c/lib/smooth.h's two-stage glide over 10 ms, two one-poles in series with a 5 ms time
 * constant each. Of a jump, a^n (1 + n (1 - a)) remains after n samples (the cascade's step response). */
const GLIDE = Math.exp(-1 / (0.005 * SR));
const remains = (n: number) => GLIDE ** n * (1 + n * (1 - GLIDE));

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
/** The audio delayed by `d` frames, zeros first. */
const delayed = (x: Float32Array, d: number, length = x.length) => {
  const y = new Float32Array(length);
  y.set(x.subarray(0, Math.max(0, length - d)), d);
  return y;
};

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
  // The probe of plans/2026-12-06_17-57_sound-controls-speed.md: makeup scored 30.3 and mix 16.5 before their glides.
  test('no parameter jump clicks: every click score below 3', async () => {
    for (const q of sidechainCompressor.spec.params.filter((p) => !p.values))
      for (const f of [0.25, 0.75]) {
        const score = await clickScore(sidechainCompressor, q.name, q.min + f * (q.max - q.min));
        expect({ param: q.name, f, ok: score < 3 }).toEqual({ param: q.name, f, ok: true });
      }
  });

  test('makeup glides in dB and mix linearly, each through the two-stage 10 ms glide, and then hold their targets exactly', async () => {
    const length = SR / 2, at = 12_000, audio = dc(length);
    const loud = nyquist([length / SR, -6]); // a steady key the highpass passes unchanged: 13.5 dB of reduction
    const silent = new Float32Array(length);
    const [up] = await sidechainCompressor.render({ sampleRate: SR, input: [audio, audio, silent, silent],
      events: [{ frame: at, param: 'makeup', value: 12 }] });
    const [held] = await render([audio, audio], [silent, silent], { makeup: 12 });
    for (let k = 0; k < 2_000; k++)
      expect(Math.abs(toDb(up![at + k]! / 0.25) - 12 * (1 - remains(k + 1)))).toBeLessThan(2e-3);
    // the glide takes its target once both stages are within 1e-4 dB: 12 a^n (1 + n (1 - a)) <= 1e-4 after 70 ms
    expect(same(up!.subarray(at + 0.12 * SR), held!.subarray(at + 0.12 * SR))).toBe(true);
    const s = { attack: 0, release: 0, knee: 0 };
    const [dry] = await sidechainCompressor.render({ sampleRate: SR, input: [audio, audio, loud, loud], params: s,
      events: [{ frame: at, param: 'mix', value: 0 }] });
    const g = dbGain(-0.75 * (-6 + 24));
    for (let k = 0; k < 2_000; k++)
      expect(Math.abs(dry![at + k]! / 0.25 - (1 + remains(k + 1) * (g - 1)))).toBeLessThan(1e-5);
    expect(dry!.subarray(at + 0.12 * SR).every((v) => v === 0.25)).toBe(true);
  });

  test('threshold glides: with attack and release 0 the reduction follows the curve at the gliding threshold', async () => {
    const length = SR / 2, at = 12_000, audio = dc(length), key = nyquist([length / SR, -6]);
    const [y] = await sidechainCompressor.render({ sampleRate: SR, input: [audio, audio, key, key],
      params: { attack: 0, release: 0, knee: 0, ratio: 4 }, events: [{ frame: at, param: 'threshold', value: -36 }] });
    const level = toDb(f(dbGain(-6)));
    for (let k = 0; k < 3_000; k++) {
      const t = -36 + 12 * remains(k + 1);
      expect(Math.abs(-toDb(y![at + k]! / 0.25) - 0.75 * (level - t))).toBeLessThan(2e-3);
    }
  });

  test('lookahead delays the audio by round(lookahead x fs) samples, bit for bit, at 44.1, 48 and 96 kHz', async () => {
    for (const sampleRate of [44100, 48000, 96000])
      for (const lookahead of [0.001, 0.005, 0.01]) {
        const length = 4096, d = Math.round(lookahead * sampleRate);
        const audio = [noise(length, 1, 0.5), noise(length, 2, 0.5)], key = [kicks(length), kicks(length)];
        // ratio 1 makes the gain exactly 1, so the output is the delayed audio
        const out = await sidechainCompressor.render({ sampleRate, input: [...audio, ...key], params: { ratio: 1, lookahead }, tail: 0.01 });
        out.forEach((y, c) => expect({ sampleRate, lookahead, c, ok: same(y, delayed(audio[c]!, d, length + Math.round(0.01 * sampleRate))) })
          .toEqual({ sampleRate, lookahead, c, ok: true }));
      }
  });

  // Measured on these kicks at 48 kHz, every sample of the first 60 Hz cycle reduced by at least: attack 1 ms 4.42 dB,
  // 2 ms 6.55 dB, 5 ms 8.01 dB with lookahead = attack (11.26 dB at 2 ms with twice the attack); 0.76 to 0.91 dB
  // without lookahead, the rest of the previous kick's release.
  test('lookahead at the attack time or more ducks a kick\'s first cycle by at least 4 dB on every sample; without, the onset passes', async () => {
    // The audio varies, so its gain y[n + d] / x[n] is read at the delay the lookahead claims.
    const length = SR, key = kicks(length), audio = noise(length, 5, 0.05).map((v) => v + 0.25), onset = SR / 2, cycle = SR / 60;
    const least = async (attack: number, lookahead: number) => {
      const d = Math.round(lookahead * SR);
      const [y] = await render([audio, audio], [key, key], { attack, lookahead });
      return -toDb(Math.max(...Array.from({ length: cycle }, (_, k) => y![onset + d + k]! / audio[onset + k]!)));
    };
    for (const attack of [0.001, 0.002, 0.005]) {
      expect(await least(attack, 0)).toBeLessThan(1);
      expect(await least(attack, attack)).toBeGreaterThan(4);
      expect(await least(attack, Math.min(0.01, 2 * attack))).toBeGreaterThan(await least(attack, attack));
    }
  });

  // The fade's weights are 0.5 - 0.5 cos(pi k / L) for k = 1 .. L - 1, L = 480 samples (10 ms), from the event's
  // sample on; then the new position alone.
  test('a lookahead change crossfades the two read positions with a raised cosine over 10 ms', async () => {
    const length = SR / 2, at = 10_000, fade = 0.01 * SR;
    const audio = [noise(length, 1, 0.5), sine(length, 220, 0.5)], key = [kicks(length), kicks(length)];
    const out = await sidechainCompressor.render({ sampleRate: SR, input: [...audio, ...key], params: { ratio: 1, lookahead: 0.002 },
      events: [{ frame: at, param: 'lookahead', value: 0.007 }] });
    out.forEach((y, c) => {
      const from = delayed(audio[c]!, 96), to = delayed(audio[c]!, 336);
      expect(same(y.subarray(0, at), from.subarray(0, at))).toBe(true);
      for (let k = 0; k < fade - 1; k++) {
        const w = 0.5 - 0.5 * Math.cos((Math.PI * (k + 1)) / fade);
        expect(Math.abs(y[at + k]! - (from[at + k]! + w * (to[at + k]! - from[at + k]!)))).toBeLessThan(1e-6);
      }
      expect(same(y.subarray(at + fade - 1), to.subarray(at + fade - 1))).toBe(true);
    });
  });

  test('a reset with lookahead empties the delay: from frame n on, a fresh render of the rest', async () => {
    const n = 5001, length = SR / 2;
    const input = [noise(length, 1, 0.5), noise(length, 2, 0.5), kicks(length), noise(length, 4, 0.2)];
    const params = { threshold: -40, release: 0.5, lookahead: 0.005 };
    const reset = await sidechainCompressor.render({ sampleRate: SR, input, params, events: [{ frame: n, reset: true }] });
    const fresh = await sidechainCompressor.render({ sampleRate: SR, input: input.map((c) => c.subarray(n)), params });
    reset.forEach((y, c) => expect(same(y.subarray(n), fresh[c]!)).toBe(true));
  });
});

// Requested 2026-12-06 (plans/2026-12-06_22-30_clicks-everywhere.md): no parameter jump or slow turn clicks. Before,
// tests/click.ts' jumpScores measured attack 65.19 / 7.02 (jump / turn), release 1.00 / 3.38 and makeup 7.46 / 1.05 (2026-12-06): attack or release
// stepped to 0 snapped the follower, and makeup's one-pole glide started with a corner.
describe('sidechainCompressor: jumps and slow turns', () => {
  test('the parameters that clicked jump and turn below 3', async () => {
    for (const [param, from, to] of [['attack', 0.5, 0], ['release', 2, 0], ['makeup', 24, 0], ['makeup', 0, 24], ['mix', 0, 1]] as const) {
      const { jump, turn } = await jumpScores(sidechainCompressor, param, from, to);
      expect({ param, from, to, jump: jump < 3, turn: turn < 3 }).toEqual({ param, from, to, jump: true, turn: true });
    }
  });
});

describe('sidechain_compressor: plan 01 A5 acceptance', () => {
  test('no key audio leaks: a silent program stays silent under a loud key, at any setting', async () => {
    const silence = new Float32Array(SR / 2), key = noise(SR / 2, 7, 0.9);
    for (const params of [{}, { ratio: 20, threshold: -40, makeup: 24, mix: 1 }, { lookahead: 0.005, keyHighpass: 200, mix: 0.5 }] as Record<string, number>[]) {
      const out = await sidechainCompressor.render({ sampleRate: SR, input: [silence, silence, key, key], params, tail: 0.01 });
      expect(out.every((c) => c.every((v) => v === 0))).toBe(true);
    }
  });
});

// plans/01 A5: "expose detector listen and peak/RMS modes as explicit additions"
describe('sidechain_compressor detector modes', () => {
  const n = SR / 2, dc = new Float32Array(n).fill(0.5);
  /** The gain on a DC program over the last 0.1 s, in dB, with `key` on both key channels. */
  const steadyDb = async (key: Float32Array, params: Record<string, number>, keyRight = key) => {
    const [l, r] = await sidechainCompressor.render({ sampleRate: SR, input: [dc, dc, key, keyRight], params });
    const mean = (x: Float32Array) => x.subarray(n - SR / 10).reduce((a, v) => a + v, 0) / (SR / 10);
    return [toDb(mean(l!) / 0.5), toDb(mean(r!) / 0.5)];
  };
  test('rms: a steady 1 kHz sine reads 3.01 dB under its peak, so the reduction is the ratio\'s share of the rms level over the threshold', async () => {
    const tone = sine(n, 1000, 0.5), level = toDb(0.5) - 10 * Math.log10(2);
    for (const ratio of [2, 4, 10]) {
      const [gain] = await steadyDb(tone, { detector: 1, ratio, knee: 0, threshold: -30, attack: 0, release: 0 });
      expect(Math.abs(-gain! - (1 - 1 / ratio) * (level + 30))).toBeLessThan(0.05);
    }
    // the peak detector with release 0 follows each sample's |x|: at the crest it reads the peak, 3.01 dB above the rms
    const [l] = await sidechainCompressor.render({ sampleRate: SR, input: [dc, dc, tone, tone], params: { ratio: 10, knee: 0, threshold: -30, attack: 0, release: 0 } });
    const crest = toDb(l!.subarray(n - SR / 10).reduce((m, v) => Math.min(m, v), 1) / 0.5);
    expect(Math.abs(-crest - 0.9 * (toDb(0.5) + 30))).toBeLessThan(0.05);
  });
  test('rms: a left-only key ducks both channels alike (linked)', async () => {
    const [l, r] = await steadyDb(sine(n, 1000, 0.5), { detector: 1 }, new Float32Array(n));
    expect([l! < -3, l]).toEqual([true, r]);
  });
  test('listen: the outputs carry the highpassed key, not the program', async () => {
    const key = sine(n, 1000, 0.5), program = noise(n, 3);
    const [l] = await sidechainCompressor.render({ sampleRate: SR, input: [program, program, key, key], params: { listen: 1 } });
    // a 1 kHz key passes the 20 Hz highpass: within 0.01 dB of its level after the filter settles
    expect(Math.abs(toDb(rms(l!.subarray(SR / 10)) / rms(key.subarray(SR / 10))))).toBeLessThan(0.01);
    const low = sine(n, 100, 0.5), [m] = await sidechainCompressor.render({ sampleRate: SR, input: [program, program, low, low], params: { listen: 1, keyHighpass: 1000 } });
    expect(toDb(rms(m!.subarray(SR / 10)) / rms(low.subarray(SR / 10)))).toBeLessThan(-35);
    const [silent] = await sidechainCompressor.render({ sampleRate: SR, input: [program, program, new Float32Array(n), new Float32Array(n)], params: { listen: 1 } });
    expect(silent!.every((v) => v === 0)).toBe(true);
  });
});
