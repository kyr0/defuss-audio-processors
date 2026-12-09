/** Standard MIDI Files for the MIDI recorder (plans/2026-12-09_17-05_recorders.md D3): its messages written as one
 * track and read back, byte for byte. A file is written in format 0 at 480 ticks per quarter note and 120 BPM, so a
 * second is 960 ticks; a channel message is written whole (no running status), a SysEx message as an F0 event, and
 * any other system message as an F7 escape, so every message the recorder kept comes back as it was. Reading takes
 * formats 0, 1 and 2, running status, tempo changes in any track and SMPTE time divisions, and merges the tracks in
 * time order.
 * Why a codec of our own rather than a dependency: the format is a header, chunks and variable-length numbers; the
 * package keeps its dependencies to its peers.
 * VERIFIED: tests/recorders/smf.test.ts. */
import type { MidiMessage } from './midi.ts';

/** Ticks per quarter note, and per second at the written tempo (120 BPM). */
export const PPQ = 480, TICKS_PER_SECOND = 960;

const vlq = (n: number): number[] => {
  const out = [n & 0x7f];
  for (n = Math.floor(n / 128); n > 0; n = Math.floor(n / 128)) out.unshift((n & 0x7f) | 0x80);
  return out;
};

/** The messages as a format 0 Standard MIDI File, with its end at `duration` seconds (at least the last message). */
export function writeSmf(messages: readonly MidiMessage[], duration = 0): Uint8Array {
  const track: number[] = [0x00, 0xff, 0x51, 0x03, 0x07, 0xa1, 0x20]; // tempo 500000 µs per quarter note
  let last = 0;
  for (const { time, data } of [...messages].sort((a, b) => a.time - b.time)) {
    const tick = Math.max(last, Math.round(time * TICKS_PER_SECOND));
    track.push(...vlq(tick - last));
    last = tick;
    const status = data[0] ?? 0;
    if (status >= 0x80 && status < 0xf0) track.push(...data);
    else if (status === 0xf0) track.push(0xf0, ...vlq(data.length - 1), ...data.subarray(1));
    else track.push(0xf7, ...vlq(data.length), ...data);
  }
  track.push(...vlq(Math.max(0, Math.round(duration * TICKS_PER_SECOND) - last)), 0xff, 0x2f, 0x00);
  const out = new Uint8Array(14 + 8 + track.length), view = new DataView(out.buffer);
  out.set([0x4d, 0x54, 0x68, 0x64], 0);
  view.setUint32(4, 6);
  view.setUint16(8, 0);
  view.setUint16(10, 1);
  view.setUint16(12, PPQ);
  out.set([0x4d, 0x54, 0x72, 0x6b], 14);
  view.setUint32(18, track.length);
  out.set(track, 22);
  return out;
}

/** A Standard MIDI File's messages in time order with their times in seconds, and its length in seconds (the latest
 * end of a track). Meta events (tempo, names, end of track) are read, not returned. Throws on a file that is not one. */
export function readSmf(bytes: Uint8Array): { messages: MidiMessage[]; duration: number } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (at: number) => String.fromCharCode(...bytes.subarray(at, at + 4));
  if (bytes.length < 14 || tag(0) !== 'MThd') throw new Error('not a Standard MIDI File');
  const headerLength = view.getUint32(4), tracks = view.getUint16(10), division = view.getUint16(12);
  const events: { tick: number; order: number; data: Uint8Array }[] = [], tempos: { tick: number; us: number }[] = [];
  let end = 0, order = 0, at = 8 + headerLength;
  for (let t = 0; t < tracks && at + 8 <= bytes.length; t++) {
    const length = view.getUint32(at + 4), stop = Math.min(bytes.length, at + 8 + length);
    if (tag(at) !== 'MTrk') { at = stop; t--; continue; }
    let p = at + 8, tick = 0, running = 0;
    const number = () => { let n = 0, b: number; do { b = bytes[p++]!; n = n * 128 + (b & 0x7f); } while (b & 0x80 && p < stop); return n; };
    while (p < stop) {
      tick += number();
      let status = bytes[p]!;
      if (status >= 0x80) p++;
      else status = running;
      if (status >= 0x80 && status < 0xf0) {
        running = status;
        const size = (status & 0xf0) === 0xc0 || (status & 0xf0) === 0xd0 ? 1 : 2;
        events.push({ tick, order: order++, data: Uint8Array.of(status, ...bytes.subarray(p, p + size)) });
        p += size;
      } else if (status === 0xf0 || status === 0xf7) {
        running = 0;
        const n = number(), body = bytes.subarray(p, p + n);
        events.push({ tick, order: order++, data: status === 0xf0 ? Uint8Array.of(0xf0, ...body) : body.slice() });
        p += n;
      } else if (status === 0xff) {
        running = 0;
        const type = bytes[p++]!, n = number();
        if (type === 0x51 && n === 3) tempos.push({ tick, us: (bytes[p]! << 16) | (bytes[p + 1]! << 8) | bytes[p + 2]! });
        p += n;
        if (type === 0x2f) break;
      } else throw new Error(`a data byte without a status at byte ${p}`);
    }
    end = Math.max(end, tick);
    at = stop;
  }
  // ticks to seconds: SMPTE frames, or quarter notes at the tempo in force (120 BPM until the first change)
  const smpte = (division & 0x8000) !== 0;
  const seconds = smpte
    ? (tick: number) => tick / ((256 - (division >> 8)) * (division & 0xff))
    : (() => {
      const map = tempos.sort((a, b) => a.tick - b.tick), per = (us: number) => us / 1e6 / division;
      return (tick: number) => {
        let s = 0, from = 0, us = 500000;
        for (const c of map) { if (c.tick >= tick) break; s += (c.tick - from) * per(us); from = c.tick; us = c.us; }
        return s + (tick - from) * per(us);
      };
    })();
  events.sort((a, b) => a.tick - b.tick || a.order - b.order);
  const messages = events.map((e) => ({ time: seconds(e.tick), data: e.data }));
  return { messages, duration: Math.max(seconds(end), messages.at(-1)?.time ?? 0) };
}
