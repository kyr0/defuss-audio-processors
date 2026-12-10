/** A step pattern on the musical clock (plans/01-existing-processors-20261210-bfd26955.md A4, "LFO, envelope, steps
 * and random"): step_gate's levels, swing and gate length, plus per step a probability, a ratchet count (1 to 8), a
 * tie and a slew, as plain data. `stepSignal` writes the gate level for every frame of the clock's spans, so a rack
 * plays it as a control signal. Pure: no audio, no I/O.
 * Timing: step k of the pattern starts at position u_k = k (+ swing for odd k) in steps of `division` beats, as
 * step_gate's grid; swing applies once, then a ratchet of r splits the step's own length into r hits, each open for
 * `length` of its share. A tie holds the gate open to the next step's start. A slew ramps each hit from 0 to its level
 * over `slew` of the hit's open time.
 * Draws: whether a hit plays is a hash of (seed, stream, pass, step, ratchet), never a running generator, so a seek, a
 * loop or another block split gives the same hits. `mode` repeat draws pass 0 on every pass of the pattern (the same
 * variation each time); evolve draws the pass number (a new variation each pass).
 * Why hashes rather than a seeded sequence: a sequence depends on how many draws came before, which a seek changes.
 * VERIFIED: tests/steps.test.ts. */

import type { Span } from './clock.ts';

export interface Step {
  /** Gate level in [0, 1]; 0 is a rest. */
  level: number;
  /** Chance in [0, 1] that each hit of the step plays (default 1). */
  probability?: number;
  /** Hits in the step, 1 to 8 (default 1). */
  ratchet?: number;
  /** Hold the gate open into the next step. */
  tie?: boolean;
  /** Share of each hit's open time spent rising from 0 to the level, 0 to 1 (default 0). */
  slew?: number;
}

export interface StepPattern {
  format: 'defuss-steps';
  version: 1;
  steps: Step[];
  /** Beats per step: 0.25 for sixteenths, 1/6 for sixteenth triplets. */
  division: number;
  /** Delay of every second step, 0 to 0.75 of a step. */
  swing?: number;
  /** Open share of each hit, 0.05 to 1 (default 0.5). */
  length?: number;
  seed?: number;
  /** Which stream of draws (another pattern with the same seed draws differently). */
  stream?: number;
  mode?: 'repeat' | 'evolve';
}

const finite = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);

/** Checks a pattern read from anywhere and returns it with only the fields it knows. Throws RangeError. */
export function checkSteps(input: StepPattern): StepPattern {
  const p = input as Partial<StepPattern>;
  if (p.format !== 'defuss-steps' || p.version !== 1) throw new RangeError('steps: not defuss-steps of version 1');
  if (!Array.isArray(p.steps) || p.steps.length < 1 || p.steps.length > 64) throw new RangeError('steps: 1 to 64 steps');
  if (!(finite(p.division) && p.division > 0 && p.division <= 16)) throw new RangeError('steps: division in (0, 16] beats');
  const range = (name: string, x: unknown, lo: number, hi: number) => {
    if (x !== undefined && !(finite(x) && x >= lo && x <= hi)) throw new RangeError(`steps: ${name} outside [${lo}, ${hi}]`);
  };
  range('swing', p.swing, 0, 0.75);
  range('length', p.length, 0.05, 1);
  if (p.seed !== undefined && !Number.isInteger(p.seed)) throw new RangeError('steps: seed is a whole number');
  if (p.stream !== undefined && !Number.isInteger(p.stream)) throw new RangeError('steps: stream is a whole number');
  if (p.mode !== undefined && p.mode !== 'repeat' && p.mode !== 'evolve') throw new RangeError('steps: mode is repeat or evolve');
  const steps = p.steps.map((s, i): Step => {
    range(`step ${i + 1} level`, s.level, 0, 1);
    if (!finite(s.level)) throw new RangeError(`steps: step ${i + 1} needs a level`);
    range(`step ${i + 1} probability`, s.probability, 0, 1);
    if (s.ratchet !== undefined && !(Number.isInteger(s.ratchet) && s.ratchet >= 1 && s.ratchet <= 8)) throw new RangeError(`steps: step ${i + 1} ratchet is 1 to 8`);
    range(`step ${i + 1} slew`, s.slew, 0, 1);
    if (s.tie !== undefined && typeof s.tie !== 'boolean') throw new RangeError(`steps: step ${i + 1} tie is a boolean`);
    const q: Step = { level: s.level };
    if (s.probability !== undefined) q.probability = s.probability;
    if (s.ratchet !== undefined) q.ratchet = s.ratchet;
    if (s.tie !== undefined) q.tie = s.tie;
    if (s.slew !== undefined) q.slew = s.slew;
    return q;
  });
  const out: StepPattern = { format: 'defuss-steps', version: 1, steps, division: p.division };
  if (p.swing !== undefined) out.swing = p.swing;
  if (p.length !== undefined) out.length = p.length;
  if (p.seed !== undefined) out.seed = p.seed;
  if (p.stream !== undefined) out.stream = p.stream;
  if (p.mode !== undefined) out.mode = p.mode;
  return out;
}

/** A uniform draw in [0, 1) from five whole numbers: SplitMix32-style mixing of each into a running hash. */
export function draw(seed: number, stream: number, pass: number, step: number, ratchet: number): number {
  let h = 0x9e3779b9 ^ seed;
  for (const v of [stream, pass, step, ratchet]) {
    h = Math.imul(h ^ (v | 0), 0x85ebca6b);
    h ^= h >>> 13;
    h = Math.imul(h, 0xc2b2ae35);
    h ^= h >>> 16;
  }
  return (h >>> 0) / 2 ** 32;
}

/** The gate level at step-grid position `g` (steps since beat 0). */
export function stepLevel(p: StepPattern, g: number): number {
  const swing = p.swing ?? 0, length = p.length ?? 0.5, n = p.steps.length;
  // the step holding g: odd steps start late by the swing
  let k = Math.floor(g);
  const start = (j: number) => j + (j % 2 !== 0 ? swing : 0);
  if (start(k) > g) k--;
  const u = start(k), d = start(k + 1) - u, step = p.steps[((k % n) + n) % n]!;
  if (step.level === 0) return 0;
  if (step.tie) return step.level;
  const r = step.ratchet ?? 1, local = ((g - u) / d) * r, j = Math.min(r - 1, Math.floor(local)), within = local - j;
  if (within >= length) return 0;
  const probability = step.probability ?? 1;
  if (probability < 1) {
    const pass = p.mode === 'evolve' ? Math.floor(k / n) : 0;
    if (draw(p.seed ?? 0, p.stream ?? 0, pass, ((k % n) + n) % n, j) >= probability) return 0;
  }
  const slew = step.slew ?? 0;
  return slew > 0 && within < slew * length ? step.level * (within / (slew * length)) : step.level;
}

/** Writes the pattern's gate level for every frame of `spans` into `out` (out[0] is stream frame `offset`): the step
 * grid follows the clock's beat, so it restarts with seeks and loop wraps. While stopped it holds. */
export function stepSignal(p: StepPattern, spans: readonly Span[], out: Float32Array, offset: number): void {
  for (const s of spans) {
    for (let f = s.frame; f < s.frame + s.frames; f++) {
      const beat = s.playing ? s.tempo.beatAt(s.seconds + (f - s.anchor) / s.sampleRate) : s.from;
      out[f - offset] = stepLevel(p, beat / p.division);
    }
  }
}
