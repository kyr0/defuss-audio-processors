/** Factory stamps (plans/01-existing-processors-20261210-bfd26955.md A4, plans/02 "Factory stamps"): starting racks
 * as editable graph data with stable ids and a version, to tune by ear. Each is a RackDoc a host renders (renderRack),
 * plays (liveRack) or edits like any other.
 * - Trance Pump: a quarter-note duck on the clock, near -15 dB on the beat (where the kick is) and back to unity by 70%
 *   of the beat, so the bass clears the kick's attack; it follows the playhead, so after a seek every recovery lands
 *   on the same beat.
 * - Acid Movement: a ladder lowpass at a 300 Hz base, with resonance and drive, whose cutoff an envelope on every 16th
 *   moves up by 2.5 octaves, and accents on steps 1 and 3 by half an octave more; the modulation rides on the base,
 *   which no event rewrites. The ladder smooths its cutoff as Vital does (5 Hz in MIDI notes), so the filter is
 *   brightest 20 to 30 ms after the hit; the envelope decays gently (power -2 over 90% of the step) for that lag: a
 *   power -4 decay over 80% moved the sound above 1 kHz by 13 dB, this one by 14 to 15 dB.
 * - Random Hold and Smooth Random: random_lfo moving a lowpass an octave either way from 1.2 kHz, a new value held on
 *   every eighth, or drifting between values along Perlin noise.
 * VERIFIED: tests/stamps.test.ts. */
import type { RackDoc } from './rack.ts';

export interface Stamp {
  /** Stable id: a saved project names its stamp by it. */
  readonly id: string;
  readonly version: number;
  readonly name: string;
  /** The processors (export paths) the rack names, for RackOptions.processors. */
  readonly processors: readonly string[];
  readonly rack: RackDoc;
}

/** -15 dB as a gain. */
const DUCK = 10 ** (-15 / 20);

export const trancePump: Stamp = {
  id: 'trance-pump', version: 1, name: 'Trance Pump', processors: [],
  rack: {
    nodes: [
      {
        id: 'pump', kind: 'curve', sync: 'project',
        curve: { format: 'defuss-curve', version: 1, domain: 'unipolar', rate: { beats: 1 }, points: [
          { id: 'duck', x: 0, y: DUCK, segment: 'power', power: 2 },
          { id: 'back', x: 0.7, y: 1, segment: 'hold' },
        ] },
      },
      { id: 'level', kind: 'gain', gain: 0, glide: 0 },
    ],
    audio: [{ from: 'input', to: 'level' }, { from: 'level', to: 'output' }],
    mod: [{ from: 'pump', to: 'level', param: 'gain', amount: 1, range: { min: 0, max: 1, scale: { kind: 'linear' } } }],
  },
};

/** Cutoff range of Acid Movement's cables: one turn is five octaves up from the 300 Hz base, so an amount of 0.5 is
 * 2.5 octaves. */
const OCTAVES = 5, BASE = 300;

export const acidMovement: Stamp = {
  id: 'acid-movement', version: 1, name: 'Acid Movement', processors: ['filters/ladder_filter'],
  rack: {
    nodes: [
      { id: 'filter', kind: 'processor', processor: 'filters/ladder_filter', params: { cutoff: BASE, resonance: 0.6, drive: 6, style: 1 } },
      {
        id: 'envelope', kind: 'curve', sync: 'project',
        curve: { format: 'defuss-curve', version: 1, domain: 'unipolar', rate: { beats: 0.25 }, points: [
          { id: 'hit', x: 0, y: 1, segment: 'power', power: -2 },
          { id: 'rest', x: 0.9, y: 0, segment: 'hold' },
        ] },
      },
      { id: 'accents', kind: 'steps', pattern: { format: 'defuss-steps', version: 1, division: 0.25, steps: [{ level: 1 }, { level: 0 }, { level: 0.5 }, { level: 0 }], seed: 1 } },
    ],
    audio: [{ from: 'input', to: 'filter' }, { from: 'filter', to: 'output' }],
    mod: [
      { from: 'envelope', to: 'filter', param: 'cutoff', amount: 0.5, range: { min: BASE, max: BASE * 2 ** OCTAVES, scale: { kind: 'exponential' } } },
      { from: 'accents', to: 'filter', param: 'cutoff', amount: 0.1, range: { min: BASE, max: BASE * 2 ** OCTAVES, scale: { kind: 'exponential' } } },
    ],
  },
};

/** A random source moving a lowpass's cutoff an octave either way from 1.2 kHz (plans/01 A4: "use random_lfo.style =
 * sampleAndHold for internal random hold and Perlin interpolation for smooth random"): random_lfo at one value per
 * eighth on the rack's tempo (its rate synced in Hz per half beat), seeded, its [0, 1] read signed. */
const randomFilter = (id: string, name: string, style: number): Stamp => ({
  id, version: 1, name, processors: ['modulators/random_lfo', 'filters/trapezoidal_svf'],
  rack: {
    nodes: [
      { id: 'random', kind: 'processor', processor: 'modulators/random_lfo', params: { sync: 0, style, seed: 1 }, sync: { frequency: { beats: 0.5, unit: 'Hz' } } },
      { id: 'filter', kind: 'processor', processor: 'filters/trapezoidal_svf', params: { mode: 0, cutoff: 1200, q: 1.2 } },
    ],
    audio: [{ from: 'input', to: 'filter' }, { from: 'filter', to: 'output' }],
    mod: [{ from: 'random', to: 'filter', param: 'cutoff', amount: 1 / Math.log2(4800 / 300), range: { min: 300, max: 4800, scale: { kind: 'exponential' } }, map: 'signed' }],
  },
});

/** Random Hold: a new cutoff on every eighth, held until the next. */
export const randomHold = randomFilter('random-hold', 'Random Hold', 1);
/** Smooth Random: the cutoff drifts between random values along Perlin noise. */
export const smoothRandom = randomFilter('smooth-random', 'Smooth Random', 0);

/** Every stamp, by id. */
export const stamps: Readonly<Record<string, Stamp>> = { [trancePump.id]: trancePump, [acidMovement.id]: acidMovement, [randomHold.id]: randomHold, [smoothRandom.id]: smoothRandom };
