/** The MIDI transformer (plans/2026-12-09_22-58_midi-producers-transformer.md R2): MIDI in, transformed MIDI out, by
 * one of four algorithms.
 * - Can't Go Wrong: each note moves to the nearest note of a scale in a key; a note halfway between two of its notes
 *   goes down.
 * - Note Repeater: each note plays again `repeats` times, `delay` ms apart, each copy as long as the note.
 * - Microtuner: each note is detuned by its pitch class's tuning knob, -100 to 100 cents.
 * - Humanizer: each note gets a delay, a velocity offset and a detune. In random mode each is drawn uniformly within
 *   its knob's range (the delay from 0 to `timing` ms, the others within ±their knob); in params mode the knobs' values
 *   apply as they stand, so the cables that move them set them per note.
 * Every output is returned at once with its time, never earlier than its input: Web MIDI's send, Control.set at a frame
 * and the MIDI recorder all take a later time, so the transformer needs no timer of its own.
 * A note's note-off (and its poly aftertouch) follows the plan its note-on got: the same output notes at the same
 * delays, so a setting changed while a note is held cannot leave a note hanging. A note-off without a note-on passes
 * unchanged. Every other message (controllers, programs, SysEx, aftertouch) passes unchanged at its time, except pitch
 * bend under a detune (below).
 * Detune (D3): MIDI 1.0 has no per-note pitch, so a detune goes out as a pitch bend on the note's channel right before
 * its note-on: the channel's incoming bend plus the cents, at ±2 semitones a full bend (General MIDI's default range).
 * An incoming bend passes on with the offset of the channel's last note; a note without a detune after one with a
 * detune resets the bend. Notes held together on one channel share its bend, so a polyphonic synth detunes them alike;
 * the library's producers play one note at a time.
 * VERIFIED: tests/midi/transform.test.ts. */

/** A MIDI message and its time in ms. */
export interface TimedMidi {
  data: Uint8Array;
  time: number;
}

export const ALGORITHMS = ["Can't Go Wrong", 'Note Repeater', 'Microtuner', 'Humanizer'] as const;
export const KEYS = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'] as const;
/** The tuning knobs' parameter names, C to B. */
export const TUNING = ['tuneC', 'tuneCs', 'tuneD', 'tuneEb', 'tuneE', 'tuneF', 'tuneFs', 'tuneG', 'tuneAb', 'tuneA', 'tuneBb', 'tuneB'] as const;

/** The scales, as semitones above the key. */
export const SCALES: readonly { name: string; steps: readonly number[] }[] = [
  { name: 'major (Ionian)', steps: [0, 2, 4, 5, 7, 9, 11] },
  { name: 'minor (Aeolian)', steps: [0, 2, 3, 5, 7, 8, 10] },
  { name: 'Dorian', steps: [0, 2, 3, 5, 7, 9, 10] },
  { name: 'Phrygian', steps: [0, 1, 3, 5, 7, 8, 10] },
  { name: 'Lydian', steps: [0, 2, 4, 6, 7, 9, 11] },
  { name: 'Mixolydian', steps: [0, 2, 4, 5, 7, 9, 10] },
  { name: 'Locrian', steps: [0, 1, 3, 5, 6, 8, 10] },
  { name: 'harmonic minor', steps: [0, 2, 3, 5, 7, 8, 11] },
  { name: 'melodic minor', steps: [0, 2, 3, 5, 7, 9, 11] },
  { name: 'Phrygian dominant', steps: [0, 1, 4, 5, 7, 8, 10] },
  { name: 'Lydian dominant', steps: [0, 2, 4, 6, 7, 9, 10] },
  { name: 'altered', steps: [0, 1, 3, 4, 6, 8, 10] },
  { name: 'Hungarian minor', steps: [0, 2, 3, 6, 7, 8, 11] },
  { name: 'double harmonic major', steps: [0, 1, 4, 5, 7, 8, 11] },
  { name: 'major pentatonic', steps: [0, 2, 4, 7, 9] },
  { name: 'minor pentatonic', steps: [0, 3, 5, 7, 10] },
  { name: 'blues', steps: [0, 3, 5, 6, 7, 10] },
  { name: 'whole tone', steps: [0, 2, 4, 6, 8, 10] },
  { name: 'diminished (whole-half)', steps: [0, 2, 3, 5, 6, 8, 9, 11] },
  { name: 'diminished (half-whole)', steps: [0, 1, 3, 4, 6, 7, 9, 10] },
];

/** The transformer's settings: its parameters by name (src/ui/modulators/midi_transformer.tsx lists their ranges). */
export type TransformSettings = Readonly<Record<string, number>>;

/** The note of scale `scale` in key `key` (0 is C) nearest to `note`, within 0 to 127; a tie goes down. */
export function quantize(note: number, key: number, scale: number): number {
  const steps = SCALES[scale]?.steps ?? SCALES[0]!.steps;
  const base = note - (((note - key) % 12) + 12) % 12;
  let best = -1;
  for (const octave of [-12, 0, 12])
    for (const s of steps) {
      const q = base + octave + s;
      if (q < 0 || q > 127) continue;
      const d = Math.abs(q - note), b = Math.abs(best - note);
      if (best < 0 || d < b || (d === b && q < best)) best = q;
    }
  return best;
}

/** A 14-bit pitch bend value of `cents` added to `bend`, clamped. */
const bendBy = (bend: number, cents: number) => Math.max(0, Math.min(16383, Math.round(bend + cents * 8192 / (100 * 2))));
const bendMessage = (channel: number, value: number) => Uint8Array.of(0xe0 | channel, value & 0x7f, value >> 7);

/** One output note of a note-on and its delay in ms. */
interface Copy { note: number; delay: number }
interface Plan { copies: Copy[] }

/** mulberry32: a 32-bit seeded generator, so the humanizer's draws repeat for a seed. */
function generator(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class MidiTransformer {
  /** The plans of the notes held, oldest first, per channel and key. */
  private readonly plans = new Map<number, Plan[]>();
  /** Per channel: the incoming bend and the cents last added to it. */
  private readonly bendIn = new Float64Array(16).fill(8192);
  private readonly offset = new Float64Array(16);
  private readonly random: () => number;

  constructor(seed = 1) {
    this.random = generator(seed);
  }

  /** The output of one message at `time` ms under settings `s`. */
  process(data: Uint8Array, time: number, s: TransformSettings): TimedMidi[] {
    const status = data[0] ?? 0, type = status & 0xf0, channel = status & 0x0f;
    if (status >= 0xf0 || data.length < 3) return [{ data, time }];
    const key = channel << 7 | (data[1]! & 0x7f);
    if (type === 0x90 && data[2]! > 0) return this.noteOn(channel, data[1]!, data[2]!, time, s, key);
    if (type === 0x80 || type === 0x90 || type === 0xa0) {
      const held = this.plans.get(key);
      const plan = type === 0xa0 ? held?.at(-1) : held?.shift();
      if (held && !held.length) this.plans.delete(key);
      if (!plan) return [{ data, time }];
      return plan.copies.map((c) => ({ data: Uint8Array.of(status, c.note, data[2]!), time: time + c.delay }));
    }
    if (type === 0xe0) {
      this.bendIn[channel] = (data[2]! & 0x7f) << 7 | (data[1]! & 0x7f);
      return this.offset[channel] ? [{ data: bendMessage(channel, bendBy(this.bendIn[channel]!, this.offset[channel]!)), time }] : [{ data, time }];
    }
    return [{ data, time }];
  }

  private noteOn(channel: number, note: number, velocity: number, time: number, s: TransformSettings, key: number): TimedMidi[] {
    const algorithm = Math.round(s.algorithm ?? 0);
    let copies: Copy[] = [{ note, delay: 0 }], cents = 0, v = velocity;
    if (algorithm === 0) copies = [{ note: quantize(note, Math.round(s.key ?? 0), Math.round(s.scale ?? 0)), delay: 0 }];
    else if (algorithm === 1) {
      const repeats = Math.max(0, Math.round(s.repeats ?? 0)), delay = Math.max(0, s.delay ?? 0);
      copies = Array.from({ length: repeats + 1 }, (_, k) => ({ note, delay: k * delay }));
    } else if (algorithm === 2) cents = s[TUNING[note % 12]!] ?? 0;
    else if (algorithm === 3) {
      const params = Math.round(s.mode ?? 0) === 1, timing = Math.max(0, s.timing ?? 0), dv = s.velocity ?? 0, dc = s.detune ?? 0;
      const spread = (range: number) => (2 * this.random() - 1) * Math.abs(range);
      const delay = params ? timing : this.random() * timing;
      v = Math.round(velocity + (params ? dv : spread(dv)));
      cents = params ? dc : spread(dc);
      copies = [{ note, delay }];
    }
    v = Math.max(1, Math.min(127, v));
    const plans = this.plans.get(key) ?? [];
    plans.push({ copies });
    this.plans.set(key, plans);
    const out: TimedMidi[] = [];
    // the detune as the channel's bend, before the note; a plain note after a detuned one resets it
    if (cents || this.offset[channel]) {
      this.offset[channel] = cents;
      out.push({ data: bendMessage(channel, bendBy(this.bendIn[channel]!, cents)), time: time + copies[0]!.delay });
    }
    for (const c of copies) out.push({ data: Uint8Array.of(0x90 | channel, c.note, v), time: time + c.delay });
    return out;
  }
}
