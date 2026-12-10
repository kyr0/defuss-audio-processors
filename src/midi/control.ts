/** MIDI as control signals (plans/01-existing-processors-20261210-bfd26955.md A8): the notes, velocity and one
 * controller of the messages that pass a filter, as four values in [0, 1] a rack's modulation cables carry: the gate
 * (1 while a note is held), the note ((note + bend) / 127), the velocity (/ 127) and the controller (/ 127).
 * The filter takes one channel (or every channel), a note range and a velocity range; a note-off counts only for a
 * note whose note-on passed. Notes held at once form a stack with last-note priority, as MidiVoice's (src/midi/voice.ts):
 * the newest held note sets the note and velocity, a note held twice needs two note-offs, a note-on of velocity 0 is a
 * note-off, and when the top note ends the newest one still held takes over. CC 120 and 123 and `release` (a
 * disconnected source, a stuck note) end every note. While no note is held, the note and velocity keep the last
 * note's, so a cable they drive does not jump at the release. Pitch bend moves the note by BEND_RANGE x bend semitones
 * per channel.
 * Why values in [0, 1] rather than in a parameter's units: a cable's amount and range map them (a range of note 0 to
 * 127 in a pitch parameter's units tracks the keys), the way every other modulator's output is mapped.
 * VERIFIED: tests/midi/control.test.ts. */
import { BEND_RANGE } from './voice.ts';

export interface MidiFilter {
  /** The channel, 0 to 15; every channel when absent. */
  channel?: number;
  /** Lowest and highest note that pass (default 0 and 127). */
  notes?: readonly [number, number];
  /** Lowest and highest note-on velocity that pass (default 1 and 127). */
  velocities?: readonly [number, number];
  /** The controller whose value the fourth output carries (0 to 119). */
  cc?: number;
}

/** The four outputs, in channel order. */
export const MIDI_CONTROL_OUTPUTS = ['gate', 'note', 'velocity', 'cc'] as const;

interface Held { channel: number; note: number; velocity: number; count: number }

export class MidiControl {
  /** gate, note, velocity, cc: the current values. */
  readonly values = new Float32Array(4);
  private readonly stack: Held[] = [];
  private readonly bend = new Float64Array(16);
  private readonly filter: Required<Omit<MidiFilter, 'channel' | 'cc'>> & MidiFilter;

  constructor(filter: MidiFilter = {}) {
    const range = (r: readonly [number, number] | undefined, lo: number, what: string): readonly [number, number] => {
      const [a, b] = r ?? [lo, 127];
      if (!(Number.isInteger(a) && Number.isInteger(b) && lo <= a && a <= b && b <= 127)) throw new RangeError(`MIDI filter: ${what} must be whole numbers, ${lo} <= low <= high <= 127`);
      return [a, b];
    };
    if (filter.channel !== undefined && !(Number.isInteger(filter.channel) && filter.channel >= 0 && filter.channel <= 15)) throw new RangeError('MIDI filter: channel must be 0 to 15');
    if (filter.cc !== undefined && !(Number.isInteger(filter.cc) && filter.cc >= 0 && filter.cc <= 119)) throw new RangeError('MIDI filter: cc must be 0 to 119');
    this.filter = { ...filter, notes: range(filter.notes, 0, 'notes'), velocities: range(filter.velocities, 1, 'velocities') };
  }

  /** Applies one message; true when a value changed. Messages the filter drops, and malformed ones, change nothing. */
  message(data: ArrayLike<number>): boolean {
    const status = data[0] ?? 0, type = status & 0xf0, channel = status & 0x0f, f = this.filter;
    if (status < 0x80 || status >= 0xf0 || data.length < 2 || (f.channel !== undefined && channel !== f.channel)) return false;
    const before = Array.from(this.values);
    const a = data[1]! & 0x7f, b = (data[2] ?? 0) & 0x7f;
    if (type === 0x90 && b > 0) {
      if (a < f.notes[0] || a > f.notes[1] || b < f.velocities[0] || b > f.velocities[1]) return false;
      const k = this.stack.findIndex((h) => h.channel === channel && h.note === a);
      const held = k >= 0 ? this.stack.splice(k, 1)[0]! : { channel, note: a, velocity: b, count: 0 };
      held.count++;
      held.velocity = b;
      this.stack.push(held);
    } else if (type === 0x80 || type === 0x90) {
      const k = this.stack.findIndex((h) => h.channel === channel && h.note === a);
      if (k < 0 || --this.stack[k]!.count > 0) return false;
      this.stack.splice(k, 1);
    } else if (type === 0xb0 && (a === 120 || a === 123)) this.stack.length = 0;
    else if (type === 0xb0 && a === f.cc) this.values[3] = b / 127;
    else if (type === 0xe0 && data.length >= 3) this.bend[channel] = (((b << 7) | a) - 8192) / 8192 * BEND_RANGE;
    else return false;
    this.update();
    return this.values.some((v, i) => v !== before[i]);
  }

  /** Ends every note (a source disconnected, a stuck note); the controller and the bends stay. */
  release(): void {
    this.stack.length = 0;
    this.update();
  }

  private update(): void {
    const top = this.stack.at(-1);
    this.values[0] = top ? 1 : 0;
    if (top) {
      this.values[1] = (top.note + this.bend[top.channel]!) / 127;
      this.values[2] = top.velocity / 127;
    }
  }
}
