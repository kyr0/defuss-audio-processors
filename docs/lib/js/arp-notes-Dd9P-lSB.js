const ARP_VELOCITY = 100;
class ArpNotes {
  /** The note sounding, or -1. */
  sounding = -1;
  /** The messages of one block of the arp's outputs, whose first sample is frame `start`. */
  block(value, step, start) {
    const out = [];
    for (let i = 0; i < step.length; i++) {
      if (step[i] < 0.5) continue;
      if (this.sounding >= 0) out.push({ frame: start + i, data: Uint8Array.of(128, this.sounding, 0) });
      const note = Math.round(value[i]);
      this.sounding = note >= 0 && note <= 127 ? note : -1;
      if (this.sounding >= 0) out.push({ frame: start + i, data: Uint8Array.of(144, note, ARP_VELOCITY) });
    }
    return out;
  }
  /** The note-off of the note sounding, if one does; none sounds after it. */
  stop() {
    const note = this.sounding;
    this.sounding = -1;
    return note >= 0 ? Uint8Array.of(128, note, 0) : null;
  }
}

export { ARP_VELOCITY as A, ArpNotes as a };
