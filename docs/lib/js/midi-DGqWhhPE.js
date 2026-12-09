class MidiStore {
  /** The messages in time order (equal times keep their arrival order). */
  messages = [];
  span = 0;
  /** Seconds stored: the last message's time, or longer when a take ran on in silence (extend). */
  get duration() {
    return this.span;
  }
  /** Stores `data` at `time`, after the messages of the same time. */
  add(time, data) {
    const m = this.messages;
    let lo = 0, hi = m.length;
    while (lo < hi) {
      const mid = lo + hi >> 1;
      if (m[mid].time <= time) lo = mid + 1;
      else hi = mid;
    }
    m.splice(lo, 0, { time, data });
    this.span = Math.max(this.span, time);
  }
  /** Lengthens the store to `time`: a take's silence at its end belongs to it, so a loop of it keeps its length. */
  extend(time) {
    this.span = Math.max(this.span, time);
  }
  /** The messages in [start, end). */
  between(start, end) {
    return this.messages.filter((m) => m.time >= start && m.time < end);
  }
  clear() {
    this.messages.length = 0;
    this.span = 0;
  }
  /** The notes, paired per channel and key: a note-on (velocity above 0) opens one, the next note-off or note-on at
   * velocity 0 of that key closes it; one still open ends at the store's end. */
  notes() {
    const open = /* @__PURE__ */ new Map(), out = [];
    for (const { time, data } of this.messages) {
      const type = data[0] & 240, channel = data[0] & 15, key = channel << 7 | data[1] & 127;
      if (data.length < 3 || type !== 144 && type !== 128) continue;
      if (type === 144 && data[2] > 0) {
        const n = { note: data[1], channel, velocity: data[2], start: time, end: this.span };
        out.push(n);
        open.set(key, [...open.get(key) ?? [], n]);
      } else {
        const n = open.get(key)?.shift();
        if (n) n.end = time;
      }
    }
    return out;
  }
}

export { MidiStore as M };
