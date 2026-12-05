import { describe, expect, test } from 'bun:test';
import { stepGate, stepPattern } from '../../src/modulators/step_gate.ts';
import { same, SR } from '../dsp.ts';

const f = Math.fround;
const BEATS = [1, 0.5, 0.25, 0.125, 1 / 3, 1 / 6, 1 / 12];
const DEFAULT = [1, 0, 1, 1, 0, 1, 1, 0, 1, 0, 1, 1, 0, 1, 0, 1];

interface Settings { bpm: number; division: number; length: number; swing: number; depth: number; stereo: number; levels: number[] }

/** Samples per step, as the header computes it. */
const stepSamples = (bpm: number, division: number, sampleRate = SR) => ((sampleRate * 60) / f(bpm)) * BEATS[division]!;

/** The targets of c/modulators/step_gate.h for fixed settings: [left, right]. With attack and release 0 the output is
 * its target on every sample. */
function targets(frames: number, s: Settings, sampleRate = SR): [Float32Array, Float32Array] {
  const T = stepSamples(s.bpm, s.division, sampleRate), swing = f(s.swing), length = f(s.length), depth = f(s.depth);
  const at = (u: number) => Math.floor(u * T + 0.5);
  const floor = f(1 - depth), level = (i: number) => f(floor + f(depth * f(s.levels[i % s.levels.length]!)));
  const out: [Float32Array, Float32Array] = [new Float32Array(frames).fill(floor), new Float32Array(frames).fill(floor)];
  for (let k = 0; ; k++) {
    const odd = k % 2 === 1, start = odd ? k + swing : k, end = odd ? k + 1 : k + 1 + swing;
    const from = at(start), off = at(start + length * (end - start));
    if (from >= frames) return out;
    out[0].fill(level(k), from, Math.min(off, frames));
    out[1].fill(level(k + s.stereo), from, Math.min(off, frames));
  }
}

const params = (s: Settings) => ({
  bpm: s.bpm, division: s.division, steps: s.levels.length, length: s.length, swing: s.swing, depth: s.depth,
  stereo: s.stereo, attack: 0, release: 0, ...Object.fromEntries(s.levels.map((v, i) => [`step${i + 1}`, v])),
});

describe('step_gate', () => {
  const defaults: Settings = { bpm: 128, division: 2, length: 0.5, swing: 0, depth: 1, stereo: 0, levels: DEFAULT };
  const swung: Settings = { bpm: 140, division: 5, length: 0.7, swing: 0.3, depth: 0.8, stereo: 2, levels: [1, 0.25, 0, 0.6, 0.9] };

  test('with attack and release 0 the output is the documented target on every sample', async () => {
    for (const s of [defaults, swung]) {
      const frames = 3 * SR;
      const out = await stepGate.render({ sampleRate: SR, frames, params: params(s) });
      const ref = targets(frames, s);
      out.forEach((y, c) => expect({ bpm: s.bpm, c, same: same(y, ref[c]!) }).toEqual({ bpm: s.bpm, c, same: true }));
    }
  });

  test('every step starts on sample round(k T), odd steps round((k + swing) T) with swing', async () => {
    // Default pattern at 128 bpm in 1/16: T = 5625 samples, gate open for round(0.5 T) of each step.
    const [y] = await stepGate.render({ sampleRate: SR, frames: 16 * 5625, params: { attack: 0, release: 0 } });
    for (let k = 0; k < 16; k++) {
      expect(y![k * 5625]).toBe(DEFAULT[k]!);
      expect(y![k * 5625 + 2812]).toBe(DEFAULT[k]!);
      expect(y![k * 5625 + 2813]).toBe(0);
    }
    // 140 bpm, 1/16T: T = 3428.57 samples; swing 0.3 starts step 2 (k = 1) round(1.3 T) = 4457 samples in.
    const [z] = await stepGate.render({ sampleRate: SR, frames: 12000, params: { ...params(swung), stereo: 0 } });
    const fl = f(1 - f(0.8)), lv = (x: number) => f(fl + f(f(0.8) * f(x)));
    expect([z![4456], z![4457]]).toEqual([fl, lv(0.25)]);
    expect([z![11313], z![11314]]).toEqual([fl, lv(0.6)]); // k = 3 at round(3.3 T) = 11314
    expect([z![3119], z![3120]]).toEqual([1, fl]); // step 1 closes after 0.7 of 1.3 T: round(0.91 T) = 3120
  });

  test('the grid does not drift: the 10,000th step at 140 bpm in 1/16T starts on round(9999 T)', async () => {
    const sampleRate = 8000, T = stepSamples(140, 5, sampleRate);
    const frames = Math.floor(10001 * T);
    const [y] = await stepGate.render({
      sampleRate, frames, params: { bpm: 140, division: 5, length: 1, attack: 0, release: 0 }, events: stepPattern([1, 0.5]),
    });
    const starts: number[] = [];
    for (let n = 1; n < frames; n++) if (y![n] !== y![n - 1]) starts.push(n);
    expect(starts.length).toBe(10000);
    expect(starts.every((n, i) => n === Math.round((i + 1) * T))).toBe(true);
    expect(starts[9998]).toBe(Math.round(9999 * T));
  });

  test('attack and release follow target - (target - from) a^(k + 1) after each step edge', async () => {
    for (const [attack, release] of [[0.002, 0.01], [0.02, 0.15]] as const) {
      const [y] = await stepGate.render({
        sampleRate: SR, frames: 3 * 5625, params: { attack, release, length: 1 }, events: stepPattern([1, 0]),
      });
      const a = f(Math.exp(-1 / (f(attack) * SR))), r = f(Math.exp(-1 / (f(release) * SR))); // float coefficients
      // Step 1 (k = 1) at 5625 falls to 0 with the release; step 2 at 11250 rises to 1 with the attack.
      for (let k = 0; k < 2000; k++) {
        expect(Math.abs(y![5625 + k]! - y![5624]! * r ** (k + 1))).toBeLessThan(1e-6);
        expect(Math.abs(y![11250 + k]! - (1 - (1 - y![11249]!) * a ** (k + 1)))).toBeLessThan(1e-6);
      }
      expect(y![5624]).toBe(1); // settled on its target, bit for bit
      expect(y![0]).toBe(1); // the first sample starts at its target
    }
  });

  test('a restart event starts step 1 on its sample: the rest equals a fresh render', async () => {
    const at = 7000;
    const [y, z] = await stepGate.render({
      sampleRate: SR, frames: 4 * SR, params: { ...params(swung) }, events: [{ frame: at, param: 'restart', value: 1 }],
    });
    const [u, v] = await stepGate.render({ sampleRate: SR, frames: 4 * SR - at, params: { ...params(swung) } });
    expect(same(y!.subarray(at), u!) && same(z!.subarray(at), v!)).toBe(true);
    const [w] = await stepGate.render({ sampleRate: SR, frames: 4 * SR, params: { ...params(swung) } });
    expect(same(y!.subarray(0, at), w!.subarray(0, at))).toBe(true);
  });

  test('a bpm change keeps the grid position: the next steps follow from it at the new tempo', async () => {
    // 128 bpm: T = 5625; at sample 13251, 3624 samples before step 3, the tempo becomes 192 bpm (T = 3750), so the
    // rest of step 2 takes 3624 x 3750 / 5625 = 2416 samples and step 3 starts on 15667, step 4 on 19417.
    const [y] = await stepGate.render({
      sampleRate: SR, frames: 24000, params: { length: 1, attack: 0, release: 0 },
      events: [...stepPattern([1, 0.5]), { frame: 13251, param: 'bpm', value: 192 }],
    });
    const starts: number[] = [];
    for (let n = 1; n < y!.length; n++) if (y![n] !== y![n - 1]) starts.push(n);
    expect(starts).toEqual([5625, 11250, 15667, 19417, 23167]);
  });
});
