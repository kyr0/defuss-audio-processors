/** The arp's steps as MIDI notes (requested 2026-12-13: the arp "should simply ALSO produce the same output as MIDI
 * output", so it plays any module that takes MIDI). From the arp's two outputs, its value and its step marks
 * (c/producers/arp.h), each marked step ends the note that sounds and starts the step's value as a note: a note-off
 * and a note-on on the same frame, the off first, so a repeated note strikes again. A value rounds to the nearest
 * note; one outside 0 to 127 starts none, so the step is a rest. Notes go out on channel 1 at velocity 100.
 * Why a note lasts until the next step rather than a gate length: the arp's value output holds a step's value until
 * the next one, and the notes follow it.
 * VERIFIED: tests/midi/arp-notes.test.ts. */

/** A note message on a frame of the arp's outputs. */
export interface FramedMidi {
  frame: number;
  data: Uint8Array;
}

export const ARP_VELOCITY = 100;

export class ArpNotes {
  /** The note sounding, or -1. */
  private sounding = -1;

  /** The messages of one block of the arp's outputs, whose first sample is frame `start`. */
  block(value: Float32Array, step: Float32Array, start: number): FramedMidi[] {
    const out: FramedMidi[] = [];
    for (let i = 0; i < step.length; i++) {
      if (step[i]! < 0.5) continue;
      if (this.sounding >= 0) out.push({ frame: start + i, data: Uint8Array.of(0x80, this.sounding, 0) });
      const note = Math.round(value[i]!);
      this.sounding = note >= 0 && note <= 127 ? note : -1;
      if (this.sounding >= 0) out.push({ frame: start + i, data: Uint8Array.of(0x90, note, ARP_VELOCITY) });
    }
    return out;
  }

  /** The note-off of the note sounding, if one does; none sounds after it. */
  stop(): Uint8Array | null {
    const note = this.sounding;
    this.sounding = -1;
    return note >= 0 ? Uint8Array.of(0x80, note, 0) : null;
  }
}
