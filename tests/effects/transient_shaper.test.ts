import { describe, expect, test } from 'bun:test';
import { transientShaper } from '../../src/effects/transient_shaper.ts';
import { clickScore, jumpScores } from '../click.ts';
import { cookbook, noise, rms, same, sine, SR } from '../dsp.ts';
import { coefficient, gainError } from '../lib/dynamics_reference.ts';

const toDb = (g: number) => 20 * Math.log10(g);

interface Settings { attack: number; sustain: number; speed: number; length: number; output: number; mix?: number }
const DEFAULTS: Settings = { attack: 0, sustain: 0, speed: 0.02, length: 0.2, output: 0 };
const WINDOW = Math.round(0.02 * SR);

/** A jump of output and mix at frame `at`, which then glide toward their new values through c/lib/smooth.h's two-stage
 * glide over 10 ms (two one-poles in series, each with a 5 ms time constant). */
interface Glide { at: number; output: number; mix: number }

/** The shaper as c/effects/transient_shaper.h documents it, in double: the gain on every sample, smoothed through a
 * two-stage glide over 3 ms (two one-poles in series, each with a 1.5 ms time constant), with output and mix as they
 * glide after `jump`. */
function reference(input: Float32Array[], s: Settings, jump?: Glide): Float64Array {
  const speed = coefficient(s.speed, SR), length = coefficient(s.length, SR), glide = coefficient(0.0015, SR);
  const slow = Math.exp(-1 / (0.005 * SR));
  let output = s.output, mix = s.mix ?? 1, outputMid = output, mixMid = mix;
  const level = Float64Array.from(input[0]!, (_, n) => Math.max(...input.map((c) => Math.abs(c[n]!))));
  const db = (v: number) => 20 * Math.log10(Math.max(v, 1e-6));
  const gains = new Float64Array(level.length);
  let a = 0, r = 0, mid = 0, smoothed = 0;
  for (let n = 0; n < level.length; n++) {
    let e = 0;
    for (let k = Math.max(0, n - WINDOW + 1); k <= n; k++) e = Math.max(e, level[k]!);
    a = e > a ? e + speed * (a - e) : e;
    r = e > r ? e : e + length * (r - e);
    const g = s.attack * Math.min(24, db(e) - db(a)) + s.sustain * Math.min(24, db(r) - db(e));
    const target = Math.min(24, Math.max(-24, g));
    mid = target + glide * (mid - target);
    smoothed = mid + glide * (smoothed - mid);
    if (Math.abs(mid - target) < 1e-6 && Math.abs(smoothed - target) < 1e-6) mid = smoothed = target;
    if (jump && n >= jump.at) {
      outputMid = jump.output + slow * (outputMid - jump.output);
      output = outputMid + slow * (output - outputMid);
      mixMid = jump.mix + slow * (mixMid - jump.mix);
      mix = mixMid + slow * (mix - mixMid);
    }
    gains[n] = (1 - mix) * 10 ** (output / 20) + mix * 10 ** ((smoothed + output) / 20);
  }
  return gains;
}

/** A tone burst after `lead` seconds of silence, decaying with time constant `tau`. */
function burst(length: number, hz: number, tau: number, lead = 0.1, gain = 0.8): Float32Array {
  const start = Math.round(lead * SR);
  return Float32Array.from({ length }, (_, i) =>
    i < start ? 0 : gain * Math.exp(-(i - start) / (tau * SR)) * Math.sin((2 * Math.PI * hz * (i - start)) / SR));
}

const render = (input: Float32Array[], params: Partial<Settings>) =>
  transientShaper.render({ sampleRate: SR, input, params: { ...params } });

/** The docs groove's low end, the input on which clicks were reported (2026-12-07): two notes of a saturated 55 Hz bass
 * (scripts/docs-audio.ts' bass), a kick whose pitch falls from 166 to 46 Hz under the first, and a noise hat every
 * 0.3 s. The kick's tail beats against the bass, so the crests of the sum rise and fall by several dB. */
function bassAndDrums(): Float32Array {
  const x = new Float32Array(1.2 * SR), hat = noise(0.1 * SR, 5, 0.15), tau = 2 * Math.PI;
  for (const start of [0, 0.6])
    for (let i = 0; i < 0.6 * SR; i++) {
      const t = i / SR, env = Math.min(1, t / 0.004) * Math.exp(-t / 0.9) * (t < 0.54 ? 1 : Math.exp(-(t - 0.54) / 0.02));
      x[start * SR + i]! += 0.3 * Math.tanh(1.8 * env * (Math.sin(tau * 55 * t) + 0.3 * Math.sin(tau * 110 * t)));
    }
  let phase = 0;
  for (let i = 0; i < 0.5 * SR; i++) {
    phase += (tau * (46 + 120 * Math.exp(-i / (0.028 * SR)))) / SR;
    x[i]! += 0.62 * Math.tanh(1.6 * Math.sin(phase) * Math.exp(-i / (0.22 * SR)));
  }
  for (const start of [0, 0.3, 0.6, 0.9]) for (let i = 0; i < hat.length; i++) x[start * SR + i]! += hat[i]! * Math.exp(-i / (0.035 * SR));
  return x;
}

/** A 4th-order Butterworth high-pass at 500 Hz (two cookbook biquads), in double. */
function highpass(x: ArrayLike<number>): Float64Array {
  let y = Float64Array.from(x);
  for (const q of [0.5412, 1.3066]) {
    const [b, a] = cookbook('highpass', 500, q, 0);
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    y = y.map((v) => {
      const o = (b[0]! * v + b[1]! * x1 + b[2]! * x2 - a[1]! * y1 - a[2]! * y2) / a[0]!;
      x2 = x1; x1 = v; y2 = y1; y1 = o;
      return o;
    });
  }
  return y;
}

/** Seconds from the loudest 5 ms window until a window is 20 dB below it. */
function fall20(x: Float32Array): number {
  const w = 0.005 * SR, levels: number[] = [];
  for (let at = 0; at + w <= x.length; at += w) levels.push(rms(x, at, at + w));
  const peak = levels.indexOf(Math.max(...levels));
  const end = levels.findIndex((v, i) => i > peak && v < levels[peak]! / 10);
  return ((end - peak) * w) / SR;
}

describe('transient_shaper', () => {
  // 1.1e-4 dB at most (measured 2026-12-07): a slow follower that has just started rising is a small difference of two
  // floats.
  test('noise and decaying bursts follow a double-precision model of the header within 2e-3 dB', async () => {
    const length = SR / 2;
    const inputs = [[burst(length, 200, 0.1), burst(length, 3000, 0.03, 0.2, 0.3)],
      [noise(length, 1, 0.5).map((v, i) => v * Math.exp(-i / (0.1 * SR))), noise(length, 2, 0.01)]];
    const cases: Partial<Settings>[] = [{ attack: 1, sustain: 1 }, { attack: -1, sustain: -0.5, speed: 0.001, length: 2 },
      { attack: 0.3, sustain: -1, speed: 0.1, length: 0.02, output: 6 }];
    for (const input of inputs)
      for (const c of cases) {
        const g = reference(input, { ...DEFAULTS, ...c });
        const out = await render(input, c);
        out.forEach((y, ch) => expect({ ...c, ch, ok: gainError(y, input[ch]!, g) < 2e-3 }).toEqual({ ...c, ch, ok: true }));
      }
  });

  test('attack, sustain and output 0 pass the input bit for bit', async () => {
    const input = [noise(SR / 2, 1, 0.9), burst(SR / 2, 200, 0.1)];
    for (const params of [{}, { speed: 0.001, length: 2 }]) {
      const out = await render(input, params);
      out.forEach((y, c) => expect(same(y, input[c]!)).toBe(true));
    }
  });

  test('steady tones pass at unity gain: the window maximum does not ripple with the waveform', async () => {
    for (const hz of [30, 50, 100, 1000, 5000])
      for (const params of [{ attack: 1, sustain: 1 }, { attack: -1, sustain: -1 }]) {
        const x = sine(SR / 2, hz, 0.5);
        const [y] = await render([x, x], params);
        let worst = 0;
        for (let n = 0.2 * SR; n < x.length; n++) if (Math.abs(x[n]!) > 1e-3) worst = Math.max(worst, Math.abs(toDb(y![n]! / x[n]!)));
        expect({ hz, ...params, ok: worst < 0.01 }).toEqual({ hz, ...params, ok: true });
      }
  });

  test('attack raises or lowers the onset of a decaying burst and leaves its tail alone', async () => {
    const x = burst(SR / 2, 200, 0.1), on = 0.1 * SR;
    const first = (y: Float32Array) => toDb(rms(y, on, on + 0.01 * SR) / rms(x, on, on + 0.01 * SR));
    const [up] = await render([x, x], { attack: 1 });
    const [down] = await render([x, x], { attack: -1 });
    // +13.7 and -9.0 dB measured (2026-12-07; +16.2 and -13.5 dB before the 3 ms two-stage glide of the gain)
    expect(first(up!)).toBeGreaterThan(12);
    expect(first(down!)).toBeLessThan(-8);
    // Once the slow-attack follower has caught the falling envelope, the attack difference is 0 and the gain exactly 1.
    const tail = on + 0.15 * SR;
    expect(same(up!.subarray(tail), x.subarray(tail))).toBe(true);
    expect(same(down!.subarray(tail), x.subarray(tail))).toBe(true);
  });

  test('sustain shortens or lengthens the decay', async () => {
    const x = burst(SR, 200, 0.1);
    const [short] = await render([x, x], { sustain: -1 });
    const [long] = await render([x, x], { sustain: 1 });
    expect(fall20(x)).toBeCloseTo(0.23, 1); // 0.1 s ln 10, in 5 ms steps
    expect(fall20(short!)).toBeLessThan(0.15); // 0.135 s measured
    expect(fall20(long!)).toBeGreaterThan(0.4); // 0.51 s measured
  });

  // After an onset from silence the attack difference stays at its 24 dB cap for only 0.065 speed (6.5 ms at speed
  // 0.1), too short for the 3 ms two-stage glide to arrive within 0.02 dB. A tone rising by 8.7 dB every 5 ms keeps the
  // slow-attack follower 20 log10(1 + speed / 5 ms) = 26.4 dB behind at speed 0.1, so the attack difference holds
  // its cap for the 40 ms of the rise.
  test('each difference is capped at 24 dB and the gain at +-24 dB, the output gain on top', async () => {
    const x = burst(SR / 2, 200, 0.05, 0.1, 0.9), peak = 0.14 * SR;
    const rising = x.map((v, n) => (n < 0.1 * SR ? 0 : n < peak ? 0.9 * Math.exp((n - peak) / (0.005 * SR)) * Math.sin((2 * Math.PI * 200 * n) / SR) : x[n - peak + 0.1 * SR]!));
    for (const [params, bound, input] of [[{ attack: 1, sustain: 1, output: 3 }, 27, x], [{ attack: -1, sustain: -1, output: -3 }, -27, x],
      [{ attack: 0.5, speed: 0.1 }, 12, rising], [{ attack: -0.25, speed: 0.1 }, -6, rising]] as const) {
      const [y] = await render([input, input], params);
      const gains = Array.from(y!, (v, n) => (Math.abs(input[n]!) > 1e-3 ? toDb(v / input[n]!) : NaN)).filter((v) => !Number.isNaN(v));
      const extreme = bound > 0 ? Math.max(...gains) : Math.min(...gains);
      expect({ ...params, reached: Math.abs(extreme - bound) < 0.02, passed: Math.abs(extreme) > Math.abs(bound) + 1e-3 })
        .toEqual({ ...params, reached: true, passed: false });
    }
  });

  // Reported 2026-12-05 (crackle on the docs groove): the gain jumped up to 13.3 dB from one sample to the next, at
  // onsets and where a peak left the 20 ms window. The 3 ms two-stage glide moves it at most 48 (1 - a) / e = 0.24 dB
  // after the largest jump of its target, a = e^(-1/72) (0.12 dB measured here, 2026-12-07; 0.49 dB with the 1 ms
  // one-pole before).
  test('the gain glides: it moves by at most 0.5 dB per sample on drum-like bursts', async () => {
    const length = SR, hits = noise(length, 3, 0.9);
    for (let n = 0; n < length; n++) hits[n]! *= Math.exp(-((n % (0.25 * SR)) / (0.03 * SR))); // a hit every 250 ms
    const input = [hits, burst(length, 200, 0.05, 0.1, 0.9)];
    for (const params of [{ attack: 1, sustain: 1 }, { attack: -1, sustain: -1 }, { attack: 0.5, sustain: -0.5, output: -6 }]) {
      const out = await render(input, params);
      let worst = 0;
      for (let n = 1; n < length; n++) {
        const c = Math.abs(input[0]![n]!) >= Math.abs(input[1]![n]!) ? 0 : 1, p = Math.abs(input[0]![n - 1]!) >= Math.abs(input[1]![n - 1]!) ? 0 : 1;
        if (Math.abs(input[c]![n]!) < 1e-3 || Math.abs(input[p]![n - 1]!) < 1e-3) continue;
        worst = Math.max(worst, Math.abs(toDb(out[c]![n]! / input[c]![n]!) - toDb(out[p]![n - 1]! / input[p]![n - 1]!)));
      }
      expect({ ...params, ok: worst <= 0.5 }).toEqual({ ...params, ok: true });
    }
  });

  // Reported 2026-12-07 (clicks at the docs card's setting on the groove): the window maximum steps where a crest of
  // the bass arrives or leaves, the 1 ms one-pole passed every step to the gain with a corner, and the bass under it
  // clicked. A third channel at 2^-24, below every level that counts, carries the gain itself. The residual is what
  // the gain's movement adds above 500 Hz, HP(y) - gain HP(x), its loudest 2 ms. Measured 2026-12-07: the gain's
  // largest second difference 0.153 dB and the residual -28.7 dBFS before (1 ms one-pole), 0.0022 dB and -40.7 dBFS
  // with the 3 ms two-stage glide.
  // The card's attack went from 0.5 to 0.7 the same day (requested), to win back the attack contrast; both stay smooth
  // (attack 0.7: 0.0030 dB and -36.1 dBFS measured; the residual grows with the attack, as the gain moves more).
  test('no clicks on a bass under drums at the docs card\'s setting: the gain has no corners', async () => {
    const x = bassAndDrums(), tiny = 2 ** -24;
    for (const attack of [0.5, 0.7]) {
      const [y, probe] = await render([x, new Float32Array(x.length).fill(tiny)], { attack, sustain: -0.5, output: -6 });
      const gain = Array.from(probe!, (v) => v / tiny), g = gain.map(toDb);
      let corner = 0;
      for (let n = 2; n < g.length; n++) corner = Math.max(corner, Math.abs(g[n]! - 2 * g[n - 1]! + g[n - 2]!));
      const hy = highpass(y!), hx = highpass(x);
      let residual = -Infinity;
      for (let at = 0; at + 96 <= x.length; at += 96) {
        let e = 0;
        for (let n = at; n < at + 96; n++) e += (hy[n]! - gain[n]! * hx[n]!) ** 2;
        residual = Math.max(residual, toDb(Math.sqrt(e / 96)));
      }
      expect({ attack, corner: corner < 0.01, residual: residual < -35 }).toEqual({ attack, corner: true, residual: true });
    }
  });

  test('detection is linked: a burst in one channel sets the gain of the other', async () => {
    const x = burst(SR / 2, 200, 0.1), steady = sine(SR / 2, 1000, 0.05);
    const [l, r] = await render([steady, x], { attack: 1 });
    const g = reference([steady, x], { ...DEFAULTS, attack: 1 });
    expect(gainError(l!, steady, g)).toBeLessThan(2e-3);
    expect(gainError(r!, x, g)).toBeLessThan(2e-3);
    expect(rms(l!, 0.1 * SR, 0.11 * SR)).toBeGreaterThan(2 * rms(steady, 0.1 * SR, 0.11 * SR));
  });

  test('a reset at frame n gives the same samples from n on as a fresh render of the rest', async () => {
    const n = 5001;
    const input = [burst(SR / 2, 200, 0.1, 0.05), noise(SR / 2, 2, 0.3)];
    const params = { attack: 0.7, sustain: -0.6 };
    const reset = await transientShaper.render({ sampleRate: SR, input, params, events: [{ frame: n, reset: true }] });
    const plain = await transientShaper.render({ sampleRate: SR, input, params });
    const fresh = await transientShaper.render({ sampleRate: SR, input: input.map((c) => c.subarray(n)), params });
    reset.forEach((y, c) => {
      expect(same(y.subarray(n), fresh[c]!)).toBe(true);
      expect(same(plain[c]!.subarray(n), fresh[c]!)).toBe(false);
    });
  });
});

describe('transient_shaper: mix, parallel shaping', () => {
  const input = [burst(SR / 2, 200, 0.1), noise(SR / 2, 2, 0.3).map((v, i) => v * Math.exp(-i / (0.05 * SR)))];
  const shaping = { attack: 1, sustain: -1 };

  test('mix 0 passes the input bit for bit; mix 0.5 is the mean of the input and the mix 1 output', async () => {
    const dry = await render(input, { ...shaping, mix: 0 });
    dry.forEach((y, c) => expect(same(y, input[c]!)).toBe(true));
    // The neutral setting stays exact at any mix: (1 - mix) + mix rounds to 1 for every float mix in [0, 1].
    for (const mix of [0.1, 0.3, 0.7]) (await render(input, { mix })).forEach((y, c) => expect(same(y, input[c]!)).toBe(true));
    const wet = await render(input, shaping), half = await render(input, { ...shaping, mix: 0.5 });
    // y = x (0.5 + 0.5 g) against (x + x g) / 2: a few roundings of the larger of |x| and |x g| apart.
    half.forEach((y, c) => {
      let worst = 0;
      for (let n = 0; n < y.length; n++) {
        const x = input[c]![n]!, mean = (x + wet[c]![n]!) / 2;
        worst = Math.max(worst, Math.abs(y[n]! - mean) / Math.max(Math.abs(x), Math.abs(wet[c]![n]!), 1e-30));
      }
      expect({ c, ok: worst < 2 ** -22 }).toEqual({ c, ok: true });
    });
  });

  test('output sets the level after the blend: at mix 0 the input times 10^(output / 20)', async () => {
    const [y] = await render(input, { ...shaping, mix: 0, output: 6 });
    let worst = 0;
    for (let n = 0; n < y!.length; n++) if (Math.abs(input[0]![n]!) > 1e-6) worst = Math.max(worst, Math.abs(toDb(y![n]! / input[0]![n]!) - 6));
    expect(worst).toBeLessThan(1e-4); // dap_dyn_gain's error, 5.5e-5 dB at most
  });

  test('at mix 0.5 a cut takes at most 6.02 dB off the onset: the dry half stays', async () => {
    const x = burst(SR / 2, 200, 0.1), on = 0.1 * SR;
    const first = (y: Float32Array) => toDb(rms(y, on, on + 0.01 * SR) / rms(x, on, on + 0.01 * SR));
    const [full] = await render([x, x], { attack: -1 });
    const [half] = await render([x, x], { attack: -1, mix: 0.5 });
    expect(first(full!)).toBeLessThan(-8); // as in the attack test above
    expect(first(half!)).toBeGreaterThan(20 * Math.log10(0.5)); // 0.5 + 0.5 g > 0.5 for any gain g > 0
    expect(first(half!)).toBeLessThan(-3);
  });
  // The probe of plans/2026-12-06_17-57_sound-controls-speed.md: output scored 26.0 before its glide.
  test('no parameter jump clicks: every click score below 3', async () => {
    for (const q of transientShaper.spec.params)
      for (const f of [0.25, 0.75]) {
        const score = await clickScore(transientShaper, q.name, q.min + f * (q.max - q.min));
        expect({ param: q.name, f, ok: score < 3 }).toEqual({ param: q.name, f, ok: true });
      }
  });

  // Before the glides a mix jump from 1 to 0.25 on an onset at attack 1 moved the gain by 6.36 dB in one sample
  // (measured 2026-12-06); attack and sustain need none of their own, since the 3 ms two-stage glide of the gain they
  // scale moves it at most 0.12 dB per sample after such a jump, as after an onset (measured 2026-12-07).
  test('output glides in dB and mix linearly through the two-stage 10 ms glide: the gain follows the model within 2e-3 dB', async () => {
    const at = 24_030; // 30 samples into the second burst
    const x = Float32Array.from({ length: SR }, (_, i) => 0.8 * Math.exp(-(i % 24_000) / (0.1 * SR)) * Math.sin((2 * Math.PI * 200 * (i % 24_000)) / SR));
    const hits = noise(SR, 3, 0.9).map((v, n) => v * Math.exp(-((n % (0.25 * SR)) / (0.03 * SR))));
    for (const [input, s, jump] of [[[x], { attack: 1 }, { at, output: -12, mix: 0.25 }],
      [[hits, x], { attack: -1, sustain: 1, output: 6, mix: 0.5 }, { at: 30_001, output: -3, mix: 1 }]] as const) {
      const settings = { ...DEFAULTS, ...s };
      const out = await transientShaper.render({ sampleRate: SR, input: [...input], params: { ...s },
        events: [{ frame: jump.at, param: 'output', value: jump.output }, { frame: jump.at, param: 'mix', value: jump.mix }] });
      const g = reference([...input], settings, jump);
      out.forEach((y, ch) => expect({ ...jump, ch, ok: gainError(y, input[ch]!, g) < 2e-3 }).toEqual({ ...jump, ch, ok: true }));
    }
  });
});

// Requested 2026-12-06 (plans/2026-12-06_22-30_clicks-everywhere.md): no parameter jump or slow turn clicks. Before,
// tests/click.ts' jumpScores measured output 12.99 / 1.14 (jump / turn, 2026-12-06): its one-pole glide started with a corner.
describe('transientShaper: jumps and slow turns', () => {
  test('the parameters that clicked jump and turn below 3', async () => {
    for (const [param, from, to] of [['output', 24, -24], ['output', 0, 24]] as const) {
      const { jump, turn } = await jumpScores(transientShaper, param, from, to);
      expect({ param, from, to, jump: jump < 3, turn: turn < 3 }).toEqual({ param, from, to, jump: true, turn: true });
    }
  });
});

describe('transient_shaper: plan 01 A5 acceptance', () => {
  const n = SR / 2, at = 2000;
  /** A click (a 1 ms ramp) on a decaying 180 Hz tone starting at frame 2000, peaking near `db` dBFS. */
  const hit = (db: number) => {
    const g = 10 ** (db / 20);
    return Float32Array.from({ length: n }, (_, i) => (i < at ? 0
      : g * (Math.exp(-(i - at) / (0.08 * SR)) * Math.sin((2 * Math.PI * 180 * (i - at)) / SR) + (i < at + 48 ? 0.8 * (1 - (i - at) / 48) : 0))));
  };
  const windowRms = (x: Float32Array, from: number, to: number) => Math.sqrt(x.subarray(from, to).reduce((e, v) => e + v * v, 0) / (to - from));
  /** dB change of the onset (its first 5 ms) and of the held part (100 to 300 ms in). */
  const changes = async (db: number, params: Record<string, number>) => {
    const x = hit(db), [y] = await transientShaper.render({ sampleRate: SR, input: [x, x], params });
    const onset = [at, at + 0.005 * SR] as const, held = [at + 0.1 * SR, at + 0.3 * SR] as const;
    return [20 * Math.log10(windowRms(y!, ...onset) / windowRms(x, ...onset)), 20 * Math.log10(windowRms(y!, ...held) / windowRms(x, ...held))];
  };

  test('a click-plus-decay changes onset and held RMS in the chosen directions, the same at -12 and -30 dBFS', async () => {
    for (const [params, onsetSign, heldSign] of [[{ attack: 0.8 }, 1, 0], [{ attack: -0.8 }, -1, 0], [{ sustain: 0.8 }, 0, 1], [{ sustain: -0.8 }, 0, -1]] as const) {
      const [loud, quiet] = [await changes(-12, params), await changes(-30, params)];
      for (const [k, sign] of [[0, onsetSign], [1, heldSign]] as const) {
        if (sign) expect(Math.sign(loud[k]!)).toBe(sign);
        if (sign) expect(Math.abs(loud[k]!)).toBeGreaterThan(1);
        expect(Math.abs(loud[k]! - quiet[k]!)).toBeLessThan(0.01); // level independence
      }
    }
  });
});
