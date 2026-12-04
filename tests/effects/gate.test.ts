import { describe, expect, test } from 'bun:test';
import { gate } from '../../src/effects/gate.ts';
import { createEngine } from '../../src/offline.ts';
import { noise, same, sine, SR } from '../dsp.ts';

const f = Math.fround;
const dbGain = (db: number) => f(10 ** (db / 20));
const coefficient = (seconds: number) => (seconds > 0 ? f(Math.exp(-1 / (f(seconds) * SR))) : 0);

interface Settings { threshold: number; hysteresis: number; attack: number; hold: number; release: number; range: number }
const DEFAULTS: Settings = { threshold: -40, hysteresis: 6, attack: 0.001, hold: 0.05, release: 0.1, range: -80 };

/** The gate as c/effects/gate.h documents it, in double: the gain on every sample for the linked peak of `input`. */
function reference(input: Float32Array[], s: Settings): Float64Array {
  const open = dbGain(s.threshold), close = dbGain(s.threshold - s.hysteresis), closed = dbGain(s.range);
  const hold = Math.round(f(s.hold) * SR), attack = coefficient(s.attack), release = coefficient(s.release);
  const gains = new Float64Array(input[0]!.length);
  let isOpen = false, count = 0, g = closed;
  for (let n = 0; n < gains.length; n++) {
    const level = Math.max(...input.map((c) => Math.abs(c[n]!)));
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
