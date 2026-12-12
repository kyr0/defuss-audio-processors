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
 * - Gated Reverb: a room's return that a keyed gate opens on each hit and cuts 180 ms later.
 * - Reverb Send: a hall on a send, whose tail freezeEvents holds.
 * VERIFIED: tests/stamps.test.ts. */
import type { RackDoc, RackEvent } from './rack.ts';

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

/** Gated Reverb (plans/01 A6: "gated reverb as a 100% wet return with key-driven gate/duck and band damping"): the
 * dry signal plus a fully wet room, darkened above about 6.6 kHz (highCutoff 100), whose return a keyed gate opens on
 * each hit of the dry signal and closes 180 ms later, cutting the tail. */
export const gatedReverb: Stamp = {
  id: 'gated-reverb', version: 1, name: 'Gated Reverb', processors: ['effects/reverb', 'effects/sidechain_gate'],
  rack: {
    nodes: [
      { id: 'room', kind: 'processor', processor: 'effects/reverb', params: { wet: 1, decay: 2, size: 0.6, highCutoff: 100 } },
      { id: 'gate', kind: 'processor', processor: 'effects/sidechain_gate', params: { threshold: -24, hysteresis: 12, attack: 0.0005, hold: 0.18, release: 0.03, range: -80 } },
      { id: 'return', kind: 'gain', gain: 0.7 },
    ],
    audio: [
      { from: 'input', to: 'output' }, { from: 'input', to: 'room' }, { from: 'room', to: 'gate' }, { from: 'input', to: 'gate', port: 'key' },
      { from: 'gate', to: 'return' }, { from: 'return', to: 'output' },
    ],
  },
};

/** Reverb Send: the dry signal plus a send (gain node `send`) into a fully wet hall (`room`). freezeEvents holds its
 * tail. */
export const reverbSend: Stamp = {
  id: 'reverb-send', version: 1, name: 'Reverb Send', processors: ['effects/reverb'],
  rack: {
    nodes: [{ id: 'send', kind: 'gain', gain: 0.5 }, { id: 'room', kind: 'processor', processor: 'effects/reverb', params: { wet: 1, decay: 3, size: 0.7 } }],
    audio: [{ from: 'input', to: 'output' }, { from: 'input', to: 'send' }, { from: 'send', to: 'room' }, { from: 'room', to: 'output' }],
  },
};

/** Events that freeze Reverb Send's tail on `frame` (plans/01 A6: "freeze is opt-in with bounded feedback and ramped
 * input"): the send glides shut over the gain node's 5 ms and the decay goes to 100 s, its largest, a feedback still
 * below 1, so the tail holds without growing; off, the send opens to `send` and the decay returns to `decay`. */
export function freezeEvents(frame: number, on: boolean, restore: { send?: number; decay?: number } = {}): RackEvent[] {
  return [
    { frame, kind: 'base', node: 'send', param: 'gain', value: on ? 0 : restore.send ?? 0.5 },
    { frame, kind: 'base', node: 'room', param: 'decay', value: on ? 100 : restore.decay ?? 3 },
  ];
}

/** Every stamp, by id. */
export const stamps: Readonly<Record<string, Stamp>> = {
  [trancePump.id]: trancePump, [acidMovement.id]: acidMovement, [randomHold.id]: randomHold, [smoothRandom.id]: smoothRandom,
  [gatedReverb.id]: gatedReverb, [reverbSend.id]: reverbSend,
};
