import { describe, expect, test } from 'bun:test';
import { transientShaper } from '../../src/effects/transient_shaper.ts';
import { clickScore, jumpScores } from '../click.ts';
import { noise, rms, same, sine, SR } from '../dsp.ts';
import { coefficient, gainError } from '../lib/dynamics_reference.ts';

const toDb = (g: number) => 20 * Math.log10(g);

interface Settings { attack: number; sustain: number; speed: number; length: number; output: number; mix?: number }
const DEFAULTS: Settings = { attack: 0, sustain: 0, speed: 0.02, length: 0.2, output: 0 };
const WINDOW = Math.round(0.02 * SR);

/** A jump of output and mix at frame `at`, which then glide toward their new values through c/lib/smooth.h's two-stage
 * glide over 10 ms (two one-poles in series, each with a 5 ms time constant). */
interface Glide { at: number; output: number; mix: number }

/** The shaper as c/effects/transient_shaper.h documents it, in double: the gain on every sample, smoothed over 1 ms,
 * with output and mix as they glide after `jump`. */
function reference(input: Float32Array[], s: Settings, jump?: Glide): Float64Array {
  const speed = coefficient(s.speed, SR), length = coefficient(s.length, SR), glide = coefficient(0.001, SR);
  const slow = Math.exp(-1 / (0.005 * SR));
  let output = s.output, mix = s.mix ?? 1, outputMid = output, mixMid = mix;
  const level = Float64Array.from(input[0]!, (_, n) => Math.max(...input.map((c) => Math.abs(c[n]!))));
  const db = (v: number) => 20 * Math.log10(Math.max(v, 1e-6));
  const gains = new Float64Array(level.length);
  let a = 0, r = 0, smoothed = 0;
  for (let n = 0; n < level.length; n++) {
    let e = 0;
    for (let k = Math.max(0, n - WINDOW + 1); k <= n; k++) e = Math.max(e, level[k]!);
    a = e > a ? e + speed * (a - e) : e;
    r = e > r ? e : e + length * (r - e);
    const g = s.attack * Math.min(24, db(e) - db(a)) + s.sustain * Math.min(24, db(r) - db(e));
    const target = Math.min(24, Math.max(-24, g));
    smoothed = target + glide * (smoothed - target);
    if (Math.abs(smoothed - target) < 1e-6) smoothed = target;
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

/** Seconds from the loudest 5 ms window until a window is 20 dB below it. */
function fall20(x: Float32Array): number {
  const w = 0.005 * SR, levels: number[] = [];
  for (let at = 0; at + w <= x.length; at += w) levels.push(rms(x, at, at + w));
  const peak = levels.indexOf(Math.max(...levels));
  const end = levels.findIndex((v, i) => i > peak && v < levels[peak]! / 10);
  return ((end - peak) * w) / SR;
}

describe('transient_shaper', () => {
  // 8.3e-4 dB at most (measured): a slow follower that has just started rising is a small difference of two floats.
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
    expect(first(up!)).toBeGreaterThan(12); // +19.2 dB measured
    expect(first(down!)).toBeLessThan(-10); // -13.1 dB measured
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

  // The attack difference stays at its 24 dB cap for 0.065 speed after an onset, 1.3 ms at the default speed, too short
  // for the 1 ms smoother to arrive (10.42 dB of 12 measured); at speed 0.1 the plateau lasts 6.5 ms (11.989 dB).
  test('each difference is capped at 24 dB and the gain at +-24 dB, the output gain on top', async () => {
    const x = burst(SR / 2, 200, 0.05, 0.1, 0.9);
    for (const [params, bound] of [[{ attack: 1, sustain: 1, output: 3 }, 27], [{ attack: -1, sustain: -1, output: -3 }, -27],
      [{ attack: 0.5, speed: 0.1 }, 12], [{ attack: -0.25, speed: 0.1 }, -6]] as const) {
      const [y] = await render([x, x], params);
      const gains = Array.from(y!, (v, n) => (Math.abs(x[n]!) > 1e-3 ? toDb(v / x[n]!) : NaN)).filter((v) => !Number.isNaN(v));
      const extreme = bound > 0 ? Math.max(...gains) : Math.min(...gains);
      expect({ ...params, reached: Math.abs(extreme - bound) < 0.02, passed: Math.abs(extreme) > Math.abs(bound) + 1e-3 })
        .toEqual({ ...params, reached: true, passed: false });
    }
  });

  // Reported 2026-12-05 (crackle on the docs groove): the gain jumped up to 13.3 dB from one sample to the next, at
  // onsets and where a peak left the 20 ms window. A 1 ms smoother moves it at most 24 (1 - e^(-1/48)) = 0.49 dB.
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
    expect(first(full!)).toBeLessThan(-10); // as in the attack test above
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
  // (measured 2026-12-06); attack and sustain need none of their own, since the 1 ms glide of the gain they scale
  // moves it at most 0.495 dB per sample after such a jump, as after an onset.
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
