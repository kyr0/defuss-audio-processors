/** A MIDI recorder's store (plans/2026-12-09_17-05_recorders.md D3): every message as it arrived, its raw bytes and
 * its time in seconds from the store's start, in time order. Nothing is parsed but what a drawing needs: the notes,
 * paired from their note-on and note-off messages. A take overdubs by merging its messages in at their times.
 * Why raw bytes rather than parsed events: the recorder keeps and forwards everything 1:1 (notes, control changes,
 * pitch bend, SysEx), the user's requirement; a parsed model would drop what it does not know.
 * VERIFIED: tests/recorders/midi.test.ts. */

export interface MidiMessage {
  /** Seconds from the store's start. */
  time: number;
  /** The message's bytes, as received. */
  data: Uint8Array;
}

/** A note for drawing: its key, channel, velocity and span in seconds. */
export interface MidiNote {
  note: number;
  channel: number;
  velocity: number;
  start: number;
  end: number;
}

export class MidiStore {
  /** The messages in time order (equal times keep their arrival order). */
  readonly messages: MidiMessage[] = [];
  private span = 0;

  /** Seconds stored: the last message's time, or longer when a take ran on in silence (extend). */
  get duration(): number {
    return this.span;
  }

  /** Stores `data` at `time`, after the messages of the same time. */
  add(time: number, data: Uint8Array): void {
    const m = this.messages;
    let lo = 0, hi = m.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (m[mid]!.time <= time) lo = mid + 1; else hi = mid; }
    m.splice(lo, 0, { time, data });
    this.span = Math.max(this.span, time);
  }

  /** Lengthens the store to `time`: a take's silence at its end belongs to it, so a loop of it keeps its length. */
  extend(time: number): void {
    this.span = Math.max(this.span, time);
  }

  /** The messages in [start, end). */
  between(start: number, end: number): MidiMessage[] {
    return this.messages.filter((m) => m.time >= start && m.time < end);
  }

  clear(): void {
    this.messages.length = 0;
    this.span = 0;
  }

  /** The notes, paired per channel and key: a note-on (velocity above 0) opens one, the next note-off or note-on at
   * velocity 0 of that key closes it; one still open ends at the store's end. */
  notes(): MidiNote[] {
    const open = new Map<number, MidiNote[]>(), out: MidiNote[] = [];
    for (const { time, data } of this.messages) {
      const type = data[0]! & 0xf0, channel = data[0]! & 0x0f, key = (channel << 7) | (data[1]! & 0x7f);
      if (data.length < 3 || (type !== 0x90 && type !== 0x80)) continue;
      if (type === 0x90 && data[2]! > 0) {
        const n: MidiNote = { note: data[1]!, channel, velocity: data[2]!, start: time, end: this.span };
        out.push(n);
        open.set(key, [...(open.get(key) ?? []), n]);
      } else {
        const n = open.get(key)?.shift();
        if (n) n.end = time;
      }
    }
    return out;
  }
}
