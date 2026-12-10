/** Step patterns on the clock (plans/01-existing-processors-20261210-bfd26955.md A4, "LFO, envelope, steps and
 * random": identical seeded sequences across block splits, probability 0 and 1, ratchets inside their step, repeat
 * against evolve, loops). */
import { describe, expect, test } from 'bun:test';
import { MusicalClock, TempoMap } from '../src/clock.ts';
import { checkSteps, draw, stepLevel, stepSignal, type StepPattern } from '../src/steps.ts';

const SR = 48000;
const pattern = (rest: Partial<StepPattern> = {}): StepPattern => ({
  format: 'defuss-steps', version: 1, division: 0.25, length: 0.5, seed: 7,
  steps: [{ level: 1, probability: 0.5 }, { level: 0.5, ratchet: 3 }, { level: 1, tie: true }, { level: 0.8, slew: 0.5 }], ...rest,
});

/** The signal for `frames` frames at 120 BPM, advanced in blocks of `sizes()`. */
function play(p: StepPattern, frames: number, sizes: () => number, setup?: (c: MusicalClock) => void): Float32Array {
  const clock = new MusicalClock(SR, new TempoMap([{ beat: 0, bpm: 120 }]));
  clock.schedule({ frame: 0, kind: 'play' });
  setup?.(clock);
  const out = new Float32Array(frames);
  for (let at = 0; at < frames; ) {
    const n = Math.min(sizes(), frames - at);
    stepSignal(p, clock.advance(n), out.subarray(at), at);
    at += n;
  }
  return out;
}

describe('step patterns', () => {
  test('the same hits whatever the block split', () => {
    let seed = 3;
    const random = () => 1 + ((seed = (seed * 1103515245 + 12345) % 2 ** 31) % 500);
    expect(play(pattern(), 4 * SR, random)).toEqual(play(pattern(), 4 * SR, () => 4096));
  });

  test('probability 0 plays nothing, 1 plays every hit', () => {
    const steps = [{ level: 1, probability: 0 }];
    expect(play(pattern({ steps }), SR, () => 128).every((v) => v === 0)).toBe(true);
    // a sixteenth at 120 BPM is 6000 frames; open for the first half of each
    const all = play(pattern({ steps: [{ level: 1, probability: 1 }] }), SR, () => 128);
    for (let k = 0; k < 8; k++) expect([all[k * 6000], all[k * 6000 + 2999], all[k * 6000 + 3000]]).toEqual([1, 1, 0]);
  });

  test('a ratchet of three splits its step into three hits inside it, after the swing', () => {
    const p = pattern({ steps: [{ level: 1 }, { level: 1, ratchet: 3 }], swing: 0.2 });
    // step 1 (odd) starts at position 1.2 and lasts 0.8 steps; each hit lasts 0.8 / 3 and opens for half of it
    for (const [g, open] of [[1.19, false], [1.2, true], [1.2 + 0.8 / 6 - 1e-9, true], [1.2 + 0.8 / 6 + 1e-9, false], [1.2 + 0.8 / 3 + 1e-9, true], [1.2 + 0.8 * 5 / 6 + 1e-9, false]] as const)
      expect([g, stepLevel(p, g) > 0]).toEqual([g, open]);
  });

  test('a tie holds the gate open into the next step; a slew ramps each hit', () => {
    const p = pattern();
    expect(stepLevel(p, 2.99)).toBe(1);
    expect(stepLevel(p, 3 + 0.5 * 0.5 * 0.5)).toBeCloseTo(0.4, 12); // halfway up its slew
  });

  test('repeat draws the same variation every pass, evolve a new one; a loop repeats exactly', () => {
    const p = pattern({ steps: Array.from({ length: 4 }, () => ({ level: 1, probability: 0.5 })) });
    const hits = (q: StepPattern, pass: number) => [0, 1, 2, 3].map((k) => stepLevel(q, pass * 4 + k + 0.1));
    expect(hits(p, 1)).toEqual(hits(p, 0));
    const evolve = { ...p, mode: 'evolve' as const };
    expect([0, 1, 2, 3, 4, 5].some((pass) => JSON.stringify(hits(evolve, pass)) !== JSON.stringify(hits(evolve, 0)))).toBe(true);
    // a one-bar loop at 120 BPM (96,000 frames) plays its first pass again
    const looped = play(evolve, 3 * 96000, () => 1000, (c) => c.schedule({ frame: 0, kind: 'loop', loop: { start: 0, end: 4 } }));
    expect(looped.subarray(96000, 192000)).toEqual(looped.subarray(0, 96000));
  });

  test('draws spread evenly and depend on every input', () => {
    let sum = 0;
    for (let i = 0; i < 10000; i++) sum += draw(1, 0, 0, i, 0);
    expect(Math.abs(sum / 10000 - 0.5)).toBeLessThan(0.01);
    const base = draw(1, 2, 3, 4, 5);
    for (const other of [draw(9, 2, 3, 4, 5), draw(1, 9, 3, 4, 5), draw(1, 2, 9, 4, 5), draw(1, 2, 3, 9, 5), draw(1, 2, 3, 4, 9)]) expect(other).not.toBe(base);
  });

  test('rejects a pattern it cannot play, and reads a saved one back equal', () => {
    for (const bad of [pattern({ steps: [] }), pattern({ division: 0 }), pattern({ steps: [{ level: 1, ratchet: 9 }] }), pattern({ swing: 0.9 })])
      expect(() => checkSteps(bad)).toThrow(RangeError);
    expect(checkSteps(JSON.parse(JSON.stringify(pattern())))).toEqual(pattern());
  });
});
