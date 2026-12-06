import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { frequencyShifter } from '../../src/effects/frequency_shifter.ts';
import { createEngine } from '../../src/offline.ts';
import { RESET } from '../../src/spec.ts';
import { clickScore, jumpScores } from '../click.ts';
import { compileWasm } from '../cc.ts';
import { noise, same, sine, SR } from '../dsp.ts';

const f = Math.fround;
// O. Niemitalo, "90 degree phase difference IIR allpass pair" (2003): the section parameters a; each section uses a^2.
const QA = [0.6923878, 0.9360654322959, 0.9882295226860, 0.9987488452737]; // then one sample of delay
const IA = [0.4021921162426, 0.8561710882420, 0.9722909545651, 0.9952884791278];
const Q2 = QA.map((a) => f(a * a)), I2 = IA.map((a) => f(a * a)); // as the module rounds them

type C = [number, number];
const cmul = (a: C, b: C): C => [a[0] * b[0] - a[1] * b[1], a[0] * b[1] + a[1] * b[0]];
const cdiv = (a: C, b: C): C => { const d = b[0] ** 2 + b[1] ** 2; return [(a[0] * b[0] + a[1] * b[1]) / d, (a[1] * b[0] - a[0] * b[1]) / d]; };
/** Frequency response at w (rad/sample) of the chain of sections (c - z^-2) / (1 - c z^-2), times z^-delay. */
function chainResponse(c: number[], w: number, delay: number): C {
  let h: C = [Math.cos(delay * w), -Math.sin(delay * w)];
  const z2: C = [Math.cos(2 * w), -Math.sin(2 * w)];
  for (const k of c) h = cmul(h, cdiv([k - z2[0], -z2[1]], [1 - k * z2[0], -k * z2[1]]));
  return h;
}
/** Phase of I over Q in degrees. */
const phaseDifference = (w: number) => { const r = cdiv(chainResponse(I2, w, 0), chainResponse(Q2, w, 1)); return (Math.atan2(r[1], r[0]) * 180) / Math.PI; };

interface Settings { shift: number; mode: number; mix: number; feedback: number; spread: number }
const NEUTRAL: Settings = { shift: 0, mode: 0, mix: 1, feedback: 0, spread: 0 };

type Glide = { frame: number; param: 'mix' | 'feedback'; value: number };
/** One sample of the two-stage glide of c/lib/smooth.h (dap_smooth2) at 10 ms, in float as the module computes it:
 * m = t + a (m - t), then v = m + a (v - m), a = exp(-1 / (0.005 fs)); both take t once both are within the snap of
 * it, or once a step changes neither. */
const GLIDE = f(Math.exp(f(-1 / f(f(0.5 * f(0.01)) * SR))));
type Stage = { v: number; m: number };
const glide = (g: Stage, t: number, snap: number) => {
  if (g.v === t && g.m === t) return t;
  const m = f(t + f(GLIDE * f(g.m - t))), v = f(m + f(GLIDE * f(g.v - m)));
  const done = (Math.abs(f(v - t)) <= f(snap) && Math.abs(f(m - t)) <= f(snap)) || (v === g.v && m === g.m);
  [g.v, g.m] = done ? [t, t] : [v, m];
  return g.v;
};

/** The shifter of c/effects/frequency_shifter.h in double, both channels; `shifts` are shift events by frame and
 * `glides` mix and feedback events, each gliding to its value (the shift within 1e-3 Hz, the others within 1e-6). */
function reference(input: Float32Array[], s: Settings, shifts: { frame: number; value: number }[] = [], glides: Glide[] = []): Float64Array[] {
  const spread = f(s.spread);
  const onePole = (hz: number) => { const g = Math.tan((Math.PI * hz) / SR); return g / (1 + g); };
  const gh = onePole(SR / 4800), gl = onePole(0.45 * SR);
  return input.map((x, ch) => {
    const chain = (c: number[]) => {
      const st = c.map(() => [0, 0, 0, 0]);
      return (v: number) => {
        c.forEach((k, j) => {
          const [x1, x2, y1, y2] = st[j]!;
          const y = k * (v + y2!) - x2!;
          st[j] = [v, x1!, y, y1!];
          v = y;
        });
        return v;
      };
    };
    const qChain = chain(Q2), iChain = chain(I2);
    const rate = (shift: number) => (2 * Math.PI * f(shift) * (ch === 0 ? 1 : 1 - 2 * spread)) / SR;
    let q = 0, wet = 0, hp = 0, lp = 0, theta = 0, next = 0, g = 0;
    const stage = (x: number): Stage => ({ v: f(x), m: f(x) });
    const value = { mix: stage(s.mix), feedback: stage(s.feedback), shift: stage(s.shift) };
    const target = { mix: f(s.mix), feedback: f(s.feedback), shift: f(s.shift) };
    const y = new Float64Array(x.length);
    for (let n = 0; n < x.length; n++) {
      while (next < shifts.length && shifts[next]!.frame <= n) target.shift = f(shifts[next++]!.value);
      while (g < glides.length && glides[g]!.frame <= n) target[glides[g]!.param] = f(glides[g++]!.value);
      const mix = glide(value.mix, target.mix, 1e-6), fb = glide(value.feedback, target.feedback, 1e-6);
      const step = rate(glide(value.shift, target.shift, 1e-3));
      let v = (wet - hp) * gh, low = v + hp;
      hp = low + v;
      v = (wet - low - lp) * gl;
      low = v + lp;
      lp = low + v;
      const u = x[n]! + fb * low;
      const qn = q;
      q = qChain(u);
      const i = iChain(u);
      wet = s.mode === 1 ? i * Math.cos(theta) : i * Math.cos(theta) - qn * Math.sin(theta);
      theta += step;
      y[n] = x[n]! * (1 - mix) + wet * mix;
    }
    return y;
  });
}

/** Amplitude of the `hz` component of x[from, from + n) through a 4-term Blackman-Harris window (sidelobes -92 dB). */
function amplitude(x: ArrayLike<number>, hz: number, from: number, n: number): number {
  let re = 0, im = 0, sum = 0;
  for (let k = 0; k < n; k++) {
    const t = (2 * Math.PI * k) / (n - 1);
    const w = 0.35875 - 0.48829 * Math.cos(t) + 0.14128 * Math.cos(2 * t) - 0.01168 * Math.cos(3 * t);
    const a = (2 * Math.PI * hz * (from + k)) / SR;
    re += w * x[from + k]! * Math.cos(a);
    im += w * x[from + k]! * Math.sin(a);
    sum += w;
  }
  return (2 * Math.hypot(re, im)) / sum;
}
const db = (x: number) => 20 * Math.log10(x);
const peak = (x: ArrayLike<number>) => { let m = 0; for (let i = 0; i < x.length; i++) m = Math.max(m, Math.abs(x[i]!)); return m; };
const maxError = (a: ArrayLike<number>, b: ArrayLike<number>) => { let e = 0; for (let i = 0; i < a.length; i++) e = Math.max(e, Math.abs(a[i]! - b[i]!)); return e; };

describe('frequency_shifter', () => {
  test("Niemitalo's pair, with its a^2 rounded to float, keeps 90 +- 0.71 degrees from 22 Hz to 23,978 Hz at 48 kHz", () => {
    let worst = 0;
    for (let hz = 22; hz <= 23978; hz += hz < 1000 ? 1 : 10) worst = Math.max(worst, Math.abs(phaseDifference((2 * Math.PI * hz) / SR) - 90));
    expect(worst).toBeLessThan(0.71);
    // The unwanted sideband of a phase error e is tan(e / 2) of the wanted one: -44.2 dB at 0.7 degrees.
    expect(db(Math.tan((worst * Math.PI) / 360))).toBeLessThan(-44);
    expect(Math.abs(phaseDifference((2 * Math.PI * 10) / SR) - 90)).toBeGreaterThan(5); // outside the band it fails
  });

  test('a sine moves by `shift` Hz, up or down, with the other sideband at least 40 dB down across the band', async () => {
    const settle = SR / 2, n = SR;
    let worst = -Infinity;
    for (const [hz, shifts] of [[30, [25, -25]], [100, [40, -40]], [1000, [300, -300]], [5000, [2000, -2000]],
      [12000, [1500, -700]], [21000, [2000, -2000]], [23000, [700, -300]]] as const)
      for (const shift of shifts) {
        const x = sine(settle + n, hz, 0.5);
        const [y] = await frequencyShifter.render({ sampleRate: SR, input: [x, x], params: { shift } });
        const wanted = amplitude(y!, hz + shift, settle, n), other = amplitude(y!, Math.abs(hz - shift), settle, n);
        // A phase error e at the input frequency leaves the other sideband at tan(e / 2) of the wanted one.
        const predicted = db(Math.tan((Math.abs(phaseDifference((2 * Math.PI * hz) / SR) - 90) * Math.PI) / 360));
        expect({ hz, shift, gain: Math.abs(db(wanted / 0.5)) < 0.001 }).toEqual({ hz, shift, gain: true });
        expect({ hz, shift, other: db(other / wanted) < -40 }).toEqual({ hz, shift, other: true });
        if (predicted > -80) expect({ hz, shift, asPredicted: Math.abs(db(other / wanted) - predicted) < 0.1 }).toEqual({ hz, shift, asPredicted: true });
        worst = Math.max(worst, db(other / wanted));
      }
    expect(worst).toBeCloseTo(-44.25, 1); // at 30 Hz, near the band's lower edge
  });

  test('ring mode gives both sidebands at half amplitude; spread moves the right channel by shift (1 - 2 spread)', async () => {
    const settle = SR / 2, n = SR, hz = 1000, x = sine(settle + n, hz, 0.5);
    const [ring] = await frequencyShifter.render({ sampleRate: SR, input: [x, x], params: { shift: 200, mode: 1 } });
    for (const side of [800, 1200]) expect(Math.abs(db(amplitude(ring!, side, settle, n) / 0.25))).toBeLessThan(0.01);
    for (const [spread, to] of [[0.5, 1000], [1, 800], [0.25, 1100]] as const) {
      const [l, r] = await frequencyShifter.render({ sampleRate: SR, input: [x, x], params: { shift: 200, spread } });
      expect(Math.abs(db(amplitude(l!, 1200, settle, n) / 0.5))).toBeLessThan(0.01);
      expect(Math.abs(db(amplitude(r!, to, settle, n) / 0.5))).toBeLessThan(0.01);
    }
  });

  test('mix 0 passes the input bit for bit, whatever the other settings', async () => {
    const l = noise(SR / 4, 51, 0.5), r = noise(SR / 4, 52, 0.5);
    const [yl, yr] = await frequencyShifter.render({ sampleRate: SR, input: [l, r], params: { mix: 0, shift: 300, feedback: 0.9, spread: 1 } });
    expect(same(yl!, l) && same(yr!, r)).toBe(true);
  });

  test('the module follows the documented shifter, feedback, mix and spread included', async () => {
    const l = noise(SR / 2, 61, 0.5), r = noise(SR / 2, 62, 0.5);
    const cases: Settings[] = [
      NEUTRAL,
      { shift: 137.5, mode: 0, mix: 0.6, feedback: 0.7, spread: 0.3 },
      { shift: -1200, mode: 0, mix: 1, feedback: 0.95, spread: 1 },
      { shift: 55, mode: 1, mix: 0.5, feedback: 0.5, spread: 0 },
    ];
    const shifts = [{ frame: 9000, value: 400 }, { frame: 17001, value: -30 }];
    for (const s of cases) {
      const out = await frequencyShifter.render({
        sampleRate: SR, input: [l, r], params: { ...s }, events: shifts.map((e) => ({ ...e, param: 'shift' })),
      });
      const ref = reference([l, r], s, shifts);
      out.forEach((y, c) => expect({ s, c, ok: maxError(y, ref[c]!) < 1e-5 }).toEqual({ s, c, ok: true }));
    }
  });

  test('mix and feedback glide to a new value along the two-stage glide of c/lib/smooth.h (10 ms), and a jump does not click', async () => {
    const l = noise(SR / 2, 63, 0.5), r = noise(SR / 2, 64, 0.5), s: Settings = { shift: 137.5, mode: 0, mix: 0.6, feedback: 0.7, spread: 0.3 };
    const glides: Glide[] = [{ frame: 6000, param: 'mix', value: 0.1 }, { frame: 6100, param: 'feedback', value: 0.95 },
      { frame: 6300, param: 'mix', value: 1 }, { frame: 12000, param: 'feedback', value: 0 }, { frame: 14000, param: 'mix', value: 0 }];
    const out = await frequencyShifter.render({ sampleRate: SR, input: [l, r], params: { ...s }, events: glides });
    const ref = reference([l, r], s, [], glides);
    out.forEach((y, c) => expect({ c, ok: maxError(y, ref[c]!) < 1e-5 }).toEqual({ c, ok: true }));
    // Once the mix has reached 0 the input passes bit for bit again: the glide snaps to its target within 1e-6, on the
    // 4,005th sample from the event (the float model above; e^-x (1 + x) = 1e-6 at x = 16.7 stage time constants).
    expect(same(out[0]!.subarray(14000 + 4004), l.subarray(14000 + 4004))).toBe(true);
    expect(same(out[0]!.subarray(14000 + 3900), l.subarray(14000 + 3900))).toBe(false);
    // A reset during a glide ends it at its value: from the reset on the output is a fresh render of the rest.
    const reset = await frequencyShifter.render({ sampleRate: SR, input: [l, r], params: { ...s },
      events: [{ frame: 9000, param: 'mix', value: 0.2 }, { frame: 9000, param: 'feedback', value: 0.1 }, { frame: 9100, reset: true }] });
    const fresh = await frequencyShifter.render({ sampleRate: SR, input: [l.subarray(9100), r.subarray(9100)], params: { ...s, mix: 0.2, feedback: 0.1 } });
    reset.forEach((y, c) => expect(same(y.subarray(9100), fresh[c]!)).toBe(true));
    // The click probe of tests/click.ts: a jump from the default to 25% and 75% of the range (before smoothing:
    // mix 913.7 and 303.9, feedback 213.6 and 701.3).
    for (const [param, values] of [['mix', [0.25, 0.75]], ['feedback', [0.2375, 0.7125]]] as const)
      for (const value of values) {
        const score = await clickScore(frequencyShifter, param, value);
        expect({ param, value, smooth: score < 3 }).toEqual({ param, value, smooth: true });
      }
  });

  // plans/2026-12-06_22-30_clicks-everywhere.md: shift and spread changed the oscillators' rate on the event's sample.
  // The phase stays continuous, but every partial's slope steps with its frequency, a corner at the test sine's peak:
  // jump 12.35 in tests/click.ts' jumpScores (shift 0 -> -1000 Hz), spread 7.79 at shift 1000 Hz. The mix's one-pole
  // started at its steepest slope (3.10 from 0 to 1). Shift and spread now glide too, all four in two stages, and the
  // shift's glide ends on the rotation a jump would have set (the model test above follows it within 1e-5).
  test('shift, spread and mix: jumps and slow turns score below 3', async () => {
    const cases: [string, number, number, Record<string, number>][] = [
      ['shift', 0, -1000, {}], ['shift', 1000, 0, {}], ['shift', -2000, 2000, { feedback: 0.9 }], ['shift', 0, 300, { mode: 1 }],
      ['spread', 0, 1, { shift: 1000 }], ['spread', 0, 0.75, { shift: 1000 }], ['mix', 0, 1, {}], ['mix', 1, 0, { shift: 1000 }],
    ];
    for (const [param, from, to, params] of cases) {
      const s = await jumpScores(frequencyShifter, param, from, to, { params });
      expect({ param, from, to, params, jump: s.jump < 3, turn: s.turn < 3 }).toEqual({ param, from, to, params, jump: true, turn: true });
    }
  });

  test('feedback 0.95 stays bounded where the loop without its band limit diverges', async () => {
    const length = 10 * SR;
    const cases = [
      { shift: -0.1, x: sine(length, 100, 0.5) },
      { shift: 0.1, x: new Float32Array(length).fill(0.5) },
      { shift: 0.01, x: Float32Array.from({ length }, (_, i) => (i % 2 ? 0.5 : -0.5)) },
      { shift: 2000, x: noise(length, 71, 0.5) },
    ];
    for (const { shift, x } of cases) {
      const out = await frequencyShifter.render({ sampleRate: SR, input: [x, x], params: { shift, feedback: 0.95 } });
      const gain = Math.max(...out.map(peak)) / 0.5;
      expect({ shift, bounded: gain < 25 }).toEqual({ shift, bounded: true });
    }
  });

  test('the SIMD128 build equals the scalar build bit for bit, in random block splits with events and a reset', async () => {
    const { wasm, stderr } = compileWasm('wasm/effects/frequency_shifter.c');
    expect(stderr).toBe('');
    const scalar = new WebAssembly.Module(readFileSync(wasm));
    const simd = await frequencyShifter.load();
    const { spec } = frequencyShifter;
    const length = 20000, input = [noise(length, 81, 0.5), noise(length, 82, 0.5)];
    for (const x of input) x.fill(0, 12000); // silence through the flush threshold
    const events = [[100, 'shift', 333], [100, 'feedback', 0.9], [4000, 'spread', 0.7], [6000, 'mode', 1],
      [8000, 'reset', 0], [8001, 'mode', 0], [9000, 'mix', 0.4]] as const;
    const run = (module: WebAssembly.Module, seed: number) => {
      const engine = createEngine(spec, module, SR, 2);
      for (const [frame, name, value] of events)
        engine.schedule(frame, name === 'reset' ? RESET : spec.params.findIndex((p) => p.name === name), value);
      const out = engine.outputs.map(() => new Float32Array(length));
      for (let at = 0, s = seed; at < length;) {
        s = (s * 1103515245 + 12345) % 2 ** 31;
        const n = Math.min(length - at, 1 + (s % engine.block));
        engine.inputs.forEach((b, c) => b.set(input[c]!.subarray(at, at + n)));
        engine.process(n);
        engine.outputs.forEach((b, c) => out[c]!.set(b.subarray(0, n), at));
        at += n;
      }
      return out;
    };
    const a = run(simd, 3), b = run(scalar, 11);
    a.forEach((y, c) => expect(same(y, b[c]!)).toBe(true));
    expect(peak(a[0]!.subarray(0, 12000))).toBeGreaterThan(0.1);
  });
});
