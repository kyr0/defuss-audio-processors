import { describe, expect, test } from 'bun:test';
import { gate } from '../../src/effects/gate.ts';
import { createEngine } from '../../src/offline.ts';
import { jumpScores } from '../click.ts';
import { cookbook, noise, same, sine, SR } from '../dsp.ts';

const f = Math.fround;
const dbGain = (db: number) => f(10 ** (db / 20));
const coefficient = (seconds: number) => (seconds > 0 ? f(Math.exp(-1 / (f(seconds) * SR))) : 0);

interface Settings { threshold: number; hysteresis: number; attack: number; hold: number; release: number; range: number; keyHighpass?: number }
const DEFAULTS: Settings = { threshold: -40, hysteresis: 6, attack: 0.001, hold: 0.05, release: 0.1, range: -80 };

/** x through the RBJ cookbook highpass at `hz` with Q 1/sqrt 2, in double: the bilinear transform of the second-order
 * Butterworth highpass prewarped at hz, the transfer function of gate.h's trapezoidal SVF in another form. */
function highpass(x: Float32Array, hz: number): Float64Array {
  const [[b0, b1, b2], [a0, a1, a2]] = cookbook('highpass', hz, Math.SQRT1_2, 0) as [number[], number[]];
  const y = new Float64Array(x.length);
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let n = 0; n < x.length; n++) {
    y[n] = (b0! * x[n]! + b1! * x1 + b2! * x2 - a1! * y1 - a2! * y2) / a0!;
    [x2, x1, y2, y1] = [x1, x[n]!, y1, y[n]!];
  }
  return y;
}

/** |H| of the second-order Butterworth highpass at `hz` after the bilinear transform prewarped at `cutoff`. */
const butterworth = (hz: number, cutoff: number) => {
  const r = Math.tan((Math.PI * hz) / SR) / Math.tan((Math.PI * cutoff) / SR);
  return (r * r) / Math.sqrt(1 + r ** 4);
};

/** The gate as c/effects/gate.h documents it, in double: the gain on every sample for the linked peak of `input`,
 * each channel through the detector highpass when keyHighpass is 20 Hz or more. */
function reference(input: Float32Array[], s: Settings): Float64Array {
  const open = dbGain(s.threshold), close = dbGain(s.threshold - s.hysteresis), closed = dbGain(s.range);
  const hold = Math.round(f(s.hold) * SR), attack = coefficient(s.attack), release = coefficient(s.release);
  const heard = (s.keyHighpass ?? 0) >= 20 ? input.map((c) => highpass(c, s.keyHighpass!)) : input;
  const gains = new Float64Array(input[0]!.length);
  let isOpen = false, count = 0, g = closed;
  for (let n = 0; n < gains.length; n++) {
    const level = Math.max(...heard.map((c) => Math.abs(c[n]!)));
    if (level >= open || (isOpen && level >= close)) {
      isOpen = true;
      count = hold;
    }
    else if (count) count--;
    else isOpen = false;
    const target = isOpen ? 1 : closed;
    g = target + (g - target) * (target > g ? attack : release);
    gains[n] = g;
  }
  return gains;
}

/** A constant level (linear) per segment: [seconds, level]. A constant input makes y / x the gain on every sample. */
function steps(...segments: [number, number][]): Float32Array {
  const x = new Float32Array(segments.reduce((n, [s]) => n + Math.round(s * SR), 0));
  let at = 0;
  for (const [s, level] of segments) x.fill(level, at, (at += Math.round(s * SR)));
  return x;
}

const gainOf = (y: Float32Array, x: Float32Array) => Float64Array.from(y, (v, i) => v / x[i]!);
const maxError = (a: ArrayLike<number>, b: ArrayLike<number>) => {
  let e = 0;
  for (let i = 0; i < a.length; i++) e = Math.max(e, Math.abs(a[i]! - b[i]!));
  return e;
};
/** Largest |y - g x| relative to the peak of x: how far the module's gain is from the reference gain g. The module
 * runs the follower in float, so its gain drifts from the double reference by up to about 1e-6 over a release. */
const deviation = (y: Float32Array, x: Float32Array, g: Float64Array) =>
  maxError(y, Float64Array.from(x, (v, i) => v * g[i]!)) / x.reduce((m, v) => Math.max(m, Math.abs(v)), 0);

describe('gate', () => {
  const low = dbGain(-70); // below both thresholds, so the gain is measurable while the gate is closed

  test('a burst opens the gate on its first sample and closes it hold + 1 samples after its last, on time constants', async () => {
    const settings = { ...DEFAULTS, attack: 0.002, hold: 0.01, release: 0.02 };
    const x = steps([0.1, low], [0.2, dbGain(-20)], [0.4, low]);
    const [y] = await gate.render({ sampleRate: SR, input: [x], params: { ...settings } });
    const g = gainOf(y!, x);
    const on = 0.1 * SR, off = 0.3 * SR, hold = 0.01 * SR, closed = dbGain(-80);
    const attack = coefficient(0.002), release = coefficient(0.02);
    expect(same(y!.subarray(0, on), x.subarray(0, on).map((v) => v * closed))).toBe(true); // closed before the burst
    for (let k = 0; k < 0.05 * SR; k++) expect(Math.abs(g[on + k]! - (1 - (1 - closed) * attack ** (k + 1)))).toBeLessThan(1e-6);
    // Open through the hold: the last sample at the level is off - 1, so the gain starts falling on off + hold.
    expect(g[off + hold - 1]).toBe(1);
    for (let k = 0; k < 0.2 * SR; k++)
      expect(Math.abs(g[off + hold + k]! - (closed + (1 - closed) * release ** (k + 1)))).toBeLessThan(1e-6);
    // One time constant after opening, the gain covered 63.2% of its way (k + 1 = 96 samples).
    expect(g[on + 95]).toBeCloseTo(1 - (1 - closed) * Math.exp(-1), 5);
  });

  test('the gate opens at the threshold, not 0.1 dB below it', async () => {
    for (const threshold of [-60, -40, -12]) {
      const at = steps([0.05, low], [0.05, dbGain(threshold)]);
      const below = steps([0.05, low], [0.05, f(dbGain(threshold) * 10 ** (-0.1 / 20))]);
      const [ya] = await gate.render({ sampleRate: SR, input: [at], params: { threshold } });
      const [yb] = await gate.render({ sampleRate: SR, input: [below], params: { threshold } });
      expect(ya!.at(-1)).toBe(at.at(-1)!); // fully open: the input passes bit for bit
      expect(same(yb!, below.map((v) => v * dbGain(-80)))).toBe(true);
    }
  });

  test('hysteresis: a level between the two thresholds keeps the gate as it is', async () => {
    const between = dbGain(-43); // threshold -40, hysteresis 6: closes below -46 dB
    // From closed: it stays closed.
    const x1 = steps([0.1, low], [0.5, between]);
    const [y1] = await gate.render({ sampleRate: SR, input: [x1] });
    expect(same(y1!, x1.map((v) => v * dbGain(-80)))).toBe(true);
    // From open: it stays open for 0.5 s, ten times the hold, and closes only when the level drops below -46 dB.
    const x2 = steps([0.05, dbGain(-30)], [0.5, between], [1, dbGain(-47)]);
    const [y2] = await gate.render({ sampleRate: SR, input: [x2] });
    const g2 = gainOf(y2!, x2);
    expect(g2.subarray(0.05 * SR, 0.55 * SR + 0.05 * SR).every((v) => Math.abs(v - 1) < 1e-6)).toBe(true);
    expect(g2.at(-1)!).toBeLessThan(dbGain(-60)); // 0.95 s of release with a 0.1 s time constant
    expect(maxError(g2, reference([x2], DEFAULTS))).toBeLessThan(1e-5);
  });

  test('detection is linked: a burst in one channel opens the gate for both', async () => {
    const quiet = steps([0.4, dbGain(-60)]);
    const loud = steps([0.1, 0], [0.1, dbGain(-10)], [0.2, 0]);
    const [l, r] = await gate.render({ sampleRate: SR, input: [quiet, loud] });
    const g = reference([quiet, loud], DEFAULTS);
    expect(g[0.15 * SR]).toBeCloseTo(1, 6);
    expect(deviation(l!, quiet, g)).toBeLessThan(1e-5); // the quiet channel opens with the loud one
    expect(deviation(r!, loud, g)).toBeLessThan(1e-5);
  });

  test('sine and noise bursts follow the documented gate sample for sample, whatever the settings', async () => {
    const cases: Settings[] = [
      DEFAULTS,
      { threshold: -30, hysteresis: 0, attack: 0, hold: 0, release: 0, range: -100 },
      { threshold: -24, hysteresis: 12, attack: 0.01, hold: 0.002, release: 0.3, range: -20 },
    ];
    const burst = (x: Float32Array, from: number, to: number) => x.map((v, i) => (i >= from && i < to ? v : v * 1e-3));
    const inputs = [
      [burst(sine(SR, 50, 0.1), 0.2 * SR, 0.6 * SR), burst(sine(SR, 3000, 0.05), 0.3 * SR, 0.5 * SR)],
      [burst(noise(SR, 3, 0.2), 0.1 * SR, 0.4 * SR), burst(noise(SR, 4, 0.02), 0.5 * SR, 0.9 * SR)],
    ];
    for (const settings of cases)
      for (const input of inputs) {
        const out = await gate.render({ sampleRate: SR, input, params: { ...settings } });
        const g = reference(input, settings);
        out.forEach((y, c) => expect(deviation(y, input[c]!, g)).toBeLessThan(1e-5));
      }
  });

  test('a hold of half a period keeps a 50 Hz tone near the lower threshold open; no hold makes it chatter', async () => {
    const x = sine(SR, 50, dbGain(-44)); // peaks above -46 dB, but |x| dips below it around every zero crossing
    const lead = steps([0.05, dbGain(-30)]);
    const input = new Float32Array(lead.length + x.length);
    input.set(lead);
    input.set(x, lead.length);
    const [held] = await gate.render({ sampleRate: SR, input: [input], params: { hold: 0.01 } });
    const [bare] = await gate.render({ sampleRate: SR, input: [input], params: { hold: 0 } });
    const g = reference([input], { ...DEFAULTS, hold: 0.01 });
    const chatter = reference([input], { ...DEFAULTS, hold: 0 });
    expect(deviation(held!, input, g)).toBeLessThan(1e-5);
    expect(deviation(bare!, input, chatter)).toBeLessThan(1e-5);
    expect(Math.min(...g.subarray(lead.length))).toBeGreaterThan(0.999);
    // Without hold the release starts in every 5.8 ms dip below -46 dB: 0.1 s time constant, about -0.5 dB per dip.
    expect(Math.min(...chatter.subarray(lead.length))).toBeLessThan(0.95);
  });

  test('range 0 dB passes the input unchanged, bit for bit', async () => {
    const input = [noise(SR, 1, 0.5), sine(SR, 440, 0.001)];
    for (const params of [{ range: 0 }, { range: 0, threshold: -6, attack: 0, release: 0, hold: 0 }] as Record<string, number>[]) {
      const out = await gate.render({ sampleRate: SR, input, params });
      out.forEach((y, c) => expect(same(y, input[c]!)).toBe(true));
    }
  });

  test('a reset closes the gate with its gain at range', async () => {
    const x = steps([0.2, dbGain(-20)]);
    const [y] = await gate.render({ sampleRate: SR, input: [x], params: { attack: 0 } });
    expect(y![100]).toBe(x[100]!);
    const engine = createEngine(gate.spec, await gate.load(), SR, 1, { attack: 0.01 });
    engine.inputs[0]!.fill(dbGain(-20));
    engine.process(256);
    engine.reset();
    engine.process(1);
    // Closed at range again, so the first sample after the reset is the first step of a fresh attack, in float.
    const gain = f(1 + f(f(dbGain(-80) - 1) * coefficient(0.01)));
    expect(engine.outputs[0]![0]).toBe(f(dbGain(-20) * gain));
  });
});

describe('gate: keyHighpass, a highpass on the detector only', () => {
  const PROBE = f(1e-4); // a constant -80 dB channel, below every threshold and removed by the highpass: y / PROBE is the gain
  const probe = (length: number) => new Float32Array(length).fill(PROBE);
  const gainsOf = (y: Float32Array) => Float64Array.from(y, (v) => v / PROBE);
  const tone = (hz: number, gain: number, from = 0, to = Infinity, length = SR) =>
    Float32Array.from({ length }, (_, i) => (i >= from && i < to ? gain * Math.sin((2 * Math.PI * hz * (i - from)) / SR) : 0));
  const sum = (...xs: Float32Array[]) => xs[0]!.map((_, i) => xs.reduce((s, x) => s + x[i]!, 0));

  test('at 500 Hz a 60 Hz kick no longer holds a hi-hat gate open, and the hats still open it', async () => {
    // A kick's low end at -6 dBFS under 20 ms hats at 5 kHz, -20 dBFS; the threshold -30 dB sits between them.
    const hats = [0.1, 0.3, 0.5].map((t) => t * SR), length = 0.6 * SR;
    const x = sum(tone(60, 0.5, 0, Infinity, length), ...hats.map((t) => tone(5000, 0.1, t, t + 0.02 * SR, length)));
    const params = { threshold: -30, hold: 0.01, release: 0.01 };
    // The detector reads the kick through |H(60 Hz)| = -36.84 dB: at -42.86 dB, 12.86 dB under the threshold.
    expect(20 * Math.log10(0.5 * butterworth(60, 500))).toBeCloseTo(-42.86, 2);
    const [, off] = await gate.render({ sampleRate: SR, input: [x, probe(length)], params });
    const [, on] = await gate.render({ sampleRate: SR, input: [x, probe(length)], params: { ...params, keyHighpass: 500 } });
    const gOff = gainsOf(off!), gOn = gainsOf(on!);
    expect(Math.min(...gOff.subarray(0.02 * SR))).toBeGreaterThan(0.999); // the kick holds it open throughout
    for (const t of hats) {
      expect(Math.max(...gOn.subarray(t - 0.001 * SR, t))).toBeLessThan(dbGain(-60)); // closed before each hat
      expect(Math.min(...gOn.subarray(t + 0.015 * SR, t + 0.02 * SR))).toBeGreaterThan(0.999); // open on it
    }
    expect(same(on!.subarray(0, hats[0]!), probe(hats[0]!).map((v) => v * dbGain(-80)))).toBe(true); // never opened before
  });

  test('the detector hears a second-order Butterworth highpass: 3.01 dB down at the cutoff, 12.3 dB an octave below', async () => {
    // Tones faded in over 20 ms (no onset transient in the highpass), 0.5 dB above or below the level that reaches the
    // threshold through |H|; threshold -40 dB, keyHighpass 1 kHz.
    const length = 0.4 * SR, fade = 0.02 * SR;
    for (const [hz, loss] of [[1000, -3.01], [500, -12.32]] as const) {
      expect(20 * Math.log10(butterworth(hz, 1000))).toBeCloseTo(loss, 2);
      for (const margin of [0.5, -0.5]) {
        const x = tone(hz, dbGain(-40 - loss + margin), 0, Infinity, length).map((v, i) => v * (i < fade ? 0.5 - 0.5 * Math.cos((Math.PI * i) / fade) : 1));
        const [, y] = await gate.render({ sampleRate: SR, input: [x, probe(length)], params: { keyHighpass: 1000 } });
        const [, plain] = await gate.render({ sampleRate: SR, input: [x, probe(length)] });
        expect(gainsOf(plain!).at(-1)).toBeCloseTo(1, 6); // without the highpass every one of these tones opens the gate
        expect({ hz, margin, open: gainsOf(y!).at(-1)! > 0.999, closed: same(y!, probe(length).map((v) => v * dbGain(-80))) })
          .toEqual({ hz, margin, open: margin > 0, closed: margin < 0 });
      }
    }
  });

  test('the audio is not filtered: an open gate passes the input bit for bit', async () => {
    const x = sum(tone(60, 0.5), tone(5000, 0.1));
    const [y] = await gate.render({ sampleRate: SR, input: [x], params: { keyHighpass: 500, attack: 0 } });
    expect(same(y!, x)).toBe(true); // x[0] = 0, and the 5 kHz part opens it on sample 1
  });

  test('sine and noise bursts follow the documented gate with its highpass sample for sample', async () => {
    const burst = (x: Float32Array, from: number, to: number) => x.map((v, i) => (i >= from && i < to ? v : v * 1e-3));
    const inputs = [
      [burst(sine(SR, 50, 0.1), 0.2 * SR, 0.6 * SR), burst(sine(SR, 3000, 0.05), 0.3 * SR, 0.5 * SR)],
      [burst(noise(SR, 3, 0.2), 0.1 * SR, 0.4 * SR), burst(noise(SR, 4, 0.02), 0.5 * SR, 0.9 * SR)],
    ];
    for (const keyHighpass of [100, 1000])
      for (const settings of [{ ...DEFAULTS, keyHighpass }, { threshold: -30, hysteresis: 0, attack: 0, hold: 0, release: 0, range: -100, keyHighpass }])
        for (const input of inputs) {
          const out = await gate.render({ sampleRate: SR, input, params: { ...settings } });
          const g = reference(input, settings);
          out.forEach((y, c) => expect({ keyHighpass, c, ok: deviation(y, input[c]!, g) < 1e-5 }).toEqual({ keyHighpass, c, ok: true }));
        }
  });

  test('a reset, or switching keyHighpass back on, starts the detector highpass from silence', async () => {
    // A 40 Hz tone at -1 dBFS leaves the highpass's lowpass state near its crest at frame n = 5100; then a -60 dB noise
    // follows, below the threshold. A filter state kept from the tone would ring into the detector and open the gate.
    const n = 5100, length = SR / 2;
    const x = tone(40, 0.9, 0, n, length);
    x.set(noise(length - n, 5, 1e-3), n);
    const quiet = { keyHighpass: 200, hold: 0, release: 0 };
    const fresh = await gate.render({ sampleRate: SR, input: [x.subarray(n)], params: quiet });
    const reset = await gate.render({ sampleRate: SR, input: [x], params: quiet, events: [{ frame: n, reset: true }] });
    expect(same(reset[0]!.subarray(n), fresh[0]!)).toBe(true);
    expect(same(fresh[0]!, x.subarray(n).map((v) => v * dbGain(-80)))).toBe(true); // closed throughout
    // Off at n, the gate closes at once (hold and release 0); back on at n + 100, the filter restarts as a fresh one.
    const back = await gate.render({ sampleRate: SR, input: [x], params: quiet,
      events: [{ frame: n, param: 'keyHighpass', value: 0 }, { frame: n + 100, param: 'keyHighpass', value: 200 }] });
    expect(same(back[0]!.subarray(n + 1), fresh[0]!.subarray(1))).toBe(true);
  });
});

// Requested 2026-12-06 (plans/2026-12-06_22-30_clicks-everywhere.md): no parameter jump or slow turn clicks. Before
// the coefficient glides, attack from 1 s to 0 scored jump 8.42 and turn 86.85 in tests/click.ts' jumpScores: the
// last step to 0 snapped the gain onto its target (measured 2026-12-06).
describe('gate: attack and release glide their coefficients', () => {
  test('attack jumped or turned from 1 s to 0 scores below 3', async () => {
    const { jump, turn } = await jumpScores(gate, 'attack', 1, 0);
    expect({ jump: jump < 3, turn: turn < 3 }).toEqual({ jump: true, turn: true });
  });

  test('release jumped from 10 s to 0 while the gate closes on a quiet tone moves the gain without a step', async () => {
    // A 220 Hz tone at -6 dBFS that drops by 44 dB at 0.25 s, below the close level: the gate closes after the hold
    // and the gain falls with a 10 s time constant. Release 0 at 0.5 s snapped the gain from 0.97 to the range on one
    // sample, a second difference of 3.09e-3 against 2.59e-6 before (1,197 times; measured 2026-12-06 on 3d87fea);
    // gliding, 2.97e-6.
    const x = Float32Array.from({ length: SR }, (_, i) => 0.5 * Math.sin((2 * Math.PI * 220 * i) / SR) * (i < 12_000 ? 1 : 10 ** (-44 / 20)));
    const [y] = await gate.render({ sampleRate: SR, input: [x], params: { release: 10 }, events: [{ frame: 24_055, param: 'release', value: 0 }] });
    const d2 = (from: number, to: number) => {
      let m = 0;
      for (let i = from; i < to; i++) m = Math.max(m, Math.abs(y![i]! - 2 * y![i - 1]! + y![i - 2]!));
      return m;
    };
    expect(d2(24_000, 36_000)).toBeLessThan(3 * d2(20_000, 24_000));
    expect(y![40_000]! / x[40_000]!).toBeCloseTo(dbGain(-80), 9); // and then it is closed at the range
  });
});

describe('gate: mode expander, a downward expander below the threshold (plan 01 A5)', () => {
  /** The expander as c/effects/gate.h documents it, in double: the gate's detection, and while closed the target
   * max(range, (peak / threshold)^(ratio - 1)) for the held peak. */
  function expander(input: Float32Array[], s: Settings & { ratio: number }): Float64Array {
    const open = dbGain(s.threshold), close = dbGain(s.threshold - s.hysteresis), closed = dbGain(s.range);
    const hold = Math.round(f(s.hold) * SR), attack = coefficient(s.attack), release = coefficient(s.release);
    const gains = new Float64Array(input[0]!.length);
    let isOpen = false, count = 0, g = closed, peak = 0, peakCount = 0;
    for (let n = 0; n < gains.length; n++) {
      const level = Math.max(...input.map((c) => Math.abs(c[n]!)));
      if (level >= open || (isOpen && level >= close)) {
        isOpen = true;
        count = hold;
      } else if (count) count--;
      else isOpen = false;
      if (level >= peak) [peak, peakCount] = [level, hold];
      else if (peakCount) peakCount--;
      else peak = level;
      const target = isOpen ? 1 : Math.max(closed, peak > 0 ? (peak / open) ** (s.ratio - 1) : 0);
      g = target + (g - target) * (target > g ? attack : release);
      gains[n] = g;
    }
    return gains;
  }
  const SETTINGS = { ...DEFAULTS, hold: 0.01, release: 0.05, ratio: 2 };
  /** The gain at the end of a steady 100 Hz tone at `db`, its last peak's output over its input. */
  const settled = async (db: number, params: Record<string, number>) => {
    const x = sine(SR, 100, dbGain(db));
    const [y] = await gate.render({ sampleRate: SR, input: [x], params: { ...SETTINGS, mode: 1, ...params } });
    let at = x.length - 480;
    for (let n = at; n < x.length; n++) if (Math.abs(x[n]!) > Math.abs(x[at]!)) at = n;
    return 20 * Math.log10(y![at]! / x[at]!);
  };

  test('a tone 12 dB under the threshold settles at (ratio - 1) times -12 dB: 0, -12 and -36 dB at 1:1, 2:1 and 4:1', async () => {
    for (const [ratio, db] of [[1, 0], [2, -12], [4, -36]] as const) expect(Math.abs((await settled(-52, { ratio })) - db)).toBeLessThan(0.01);
  });

  test('range floors the expansion: 9 times -12 dB at 10:1 stops at -80 dB', async () => {
    expect(Math.abs((await settled(-52, { ratio: 10 })) + 80)).toBeLessThan(0.01);
  });

  test('at the threshold and above it opens to unity, as the gate', async () => {
    expect(Math.abs(await settled(-30, { ratio: 4 }))).toBeLessThan(1e-4);
  });

  test('sine and noise bursts follow the documented expander sample for sample, whatever the settings', async () => {
    const cases = [
      SETTINGS,
      { threshold: -30, hysteresis: 0, attack: 0, hold: 0, release: 0, range: -100, ratio: 3 },
      { threshold: -24, hysteresis: 12, attack: 0.01, hold: 0.002, release: 0.3, range: -20, ratio: 1.5 },
    ];
    const burst = (x: Float32Array, from: number, to: number) => x.map((v, i) => (i >= from && i < to ? v : v * 1e-2));
    const inputs = [
      [burst(sine(SR, 50, 0.1), 0.2 * SR, 0.6 * SR), burst(sine(SR, 3000, 0.05), 0.3 * SR, 0.5 * SR)],
      [burst(noise(SR, 3, 0.2), 0.1 * SR, 0.4 * SR), burst(noise(SR, 4, 0.02), 0.5 * SR, 0.9 * SR)],
    ];
    for (const settings of cases)
      for (const input of inputs) {
        const out = await gate.render({ sampleRate: SR, input, params: { ...settings, mode: 1 } });
        const g = expander(input, settings);
        out.forEach((y, c) => expect(deviation(y, input[c]!, g)).toBeLessThan(1e-5));
      }
  });

  test('hovering at the threshold honors hysteresis: open stays open at unity, closed stays expanded', async () => {
    // threshold -40, hysteresis 6: -43 dB lies between the thresholds
    const from = (lead: number) => steps([0.05, dbGain(lead)], [0.5, dbGain(-43)]);
    const params = { ...SETTINGS, hold: 0.01, mode: 1, ratio: 2 };
    const opened = from(-30), closed = from(-60);
    const [yo] = await gate.render({ sampleRate: SR, input: [opened], params });
    const [yc] = await gate.render({ sampleRate: SR, input: [closed], params });
    expect(gainOf(yo!, opened).subarray(0.05 * SR).every((g) => Math.abs(g - 1) < 1e-6)).toBe(true);
    expect(Math.abs(20 * Math.log10(gainOf(yc!, closed).at(-1)!) + 3)).toBeLessThan(0.01); // 3 dB under: -3 dB at 2:1
  });

  test('gate mode ignores ratio, bit for bit', async () => {
    const input = [noise(SR, 5, 0.3).map((v, i) => (i < SR / 2 ? v : v * 1e-3))];
    const [a] = await gate.render({ sampleRate: SR, input, params: { ratio: 2 } });
    const [b] = await gate.render({ sampleRate: SR, input, params: { ratio: 7 } });
    expect(same(a!, b!)).toBe(true);
  });

  test('a reset forgets the held peak: after it the output equals a fresh instance', async () => {
    const loud = sine(SR, 100, dbGain(-50)), quiet = sine(SR, 100, dbGain(-70));
    const run = createEngine(gate.spec, await gate.load(), SR, 1, { ...SETTINGS, mode: 1, hold: 1 });
    run.inputs[0]!.set(loud.subarray(0, 128));
    run.process(128);
    run.reset();
    const fresh = createEngine(gate.spec, await gate.load(), SR, 1, { ...SETTINGS, mode: 1, hold: 1 });
    for (const e of [run, fresh]) {
      e.inputs[0]!.set(quiet.subarray(0, 128));
      e.process(128);
    }
    expect(same(run.outputs[0]!.subarray(0, 128), fresh.outputs[0]!.subarray(0, 128))).toBe(true);
  });
});
