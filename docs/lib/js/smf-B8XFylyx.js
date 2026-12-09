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

const PPQ = 480, TICKS_PER_SECOND = 960;
const vlq = (n) => {
  const out = [n & 127];
  for (n = Math.floor(n / 128); n > 0; n = Math.floor(n / 128)) out.unshift(n & 127 | 128);
  return out;
};
function writeSmf(messages, duration = 0) {
  const track = [0, 255, 81, 3, 7, 161, 32];
  let last = 0;
  for (const { time, data } of [...messages].sort((a, b) => a.time - b.time)) {
    const tick = Math.max(last, Math.round(time * TICKS_PER_SECOND));
    track.push(...vlq(tick - last));
    last = tick;
    const status = data[0] ?? 0;
    if (status >= 128 && status < 240) track.push(...data);
    else if (status === 240) track.push(240, ...vlq(data.length - 1), ...data.subarray(1));
    else track.push(247, ...vlq(data.length), ...data);
  }
  track.push(...vlq(Math.max(0, Math.round(duration * TICKS_PER_SECOND) - last)), 255, 47, 0);
  const out = new Uint8Array(14 + 8 + track.length), view = new DataView(out.buffer);
  out.set([77, 84, 104, 100], 0);
  view.setUint32(4, 6);
  view.setUint16(8, 0);
  view.setUint16(10, 1);
  view.setUint16(12, PPQ);
  out.set([77, 84, 114, 107], 14);
  view.setUint32(18, track.length);
  out.set(track, 22);
  return out;
}
function readSmf(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (at2) => String.fromCharCode(...bytes.subarray(at2, at2 + 4));
  if (bytes.length < 14 || tag(0) !== "MThd") throw new Error("not a Standard MIDI File");
  const headerLength = view.getUint32(4), tracks = view.getUint16(10), division = view.getUint16(12);
  const events = [], tempos = [];
  let end = 0, order = 0, at = 8 + headerLength;
  for (let t = 0; t < tracks && at + 8 <= bytes.length; t++) {
    const length = view.getUint32(at + 4), stop = Math.min(bytes.length, at + 8 + length);
    if (tag(at) !== "MTrk") {
      at = stop;
      t--;
      continue;
    }
    let p = at + 8, tick = 0, running = 0;
    const number = () => {
      let n = 0, b;
      do {
        b = bytes[p++];
        n = n * 128 + (b & 127);
      } while (b & 128 && p < stop);
      return n;
    };
    while (p < stop) {
      tick += number();
      let status = bytes[p];
      if (status >= 128) p++;
      else status = running;
      if (status >= 128 && status < 240) {
        running = status;
        const size = (status & 240) === 192 || (status & 240) === 208 ? 1 : 2;
        events.push({ tick, order: order++, data: Uint8Array.of(status, ...bytes.subarray(p, p + size)) });
        p += size;
      } else if (status === 240 || status === 247) {
        running = 0;
        const n = number(), body = bytes.subarray(p, p + n);
        events.push({ tick, order: order++, data: status === 240 ? Uint8Array.of(240, ...body) : body.slice() });
        p += n;
      } else if (status === 255) {
        running = 0;
        const type = bytes[p++], n = number();
        if (type === 81 && n === 3) tempos.push({ tick, us: bytes[p] << 16 | bytes[p + 1] << 8 | bytes[p + 2] });
        p += n;
        if (type === 47) break;
      } else throw new Error(`a data byte without a status at byte ${p}`);
    }
    end = Math.max(end, tick);
    at = stop;
  }
  const smpte = (division & 32768) !== 0;
  const seconds = smpte ? (tick) => tick / ((256 - (division >> 8)) * (division & 255)) : (() => {
    const map = tempos.sort((a, b) => a.tick - b.tick), per = (us) => us / 1e6 / division;
    return (tick) => {
      let s = 0, from = 0, us = 5e5;
      for (const c of map) {
        if (c.tick >= tick) break;
        s += (c.tick - from) * per(us);
        from = c.tick;
        us = c.us;
      }
      return s + (tick - from) * per(us);
    };
  })();
  events.sort((a, b) => a.tick - b.tick || a.order - b.order);
  const messages = events.map((e) => ({ time: seconds(e.tick), data: e.data }));
  return { messages, duration: Math.max(seconds(end), messages.at(-1)?.time ?? 0) };
}

export { MidiStore as M, PPQ as P, TICKS_PER_SECOND as T, readSmf as r, writeSmf as w };
