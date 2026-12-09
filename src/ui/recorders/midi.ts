/** The MIDI recorder's medium (plans/2026-12-09_17-05_recorders.md D3): a MidiStore of every message as received,
 * byte for byte, and the take's own for the input chart. A message's time (performance.now's clock, Web MIDI's) maps
 * to the context's clock through the context's output timestamp, so a message lands where the playback was when it
 * was heard. A piece plays its messages unchanged at their times (reverse: in mirrored time, a note's on and off
 * swapped so it still sounds); they wait in a queue and go out 50 ms ahead, so stopping drops what has not gone out
 * and ends every sounding note after what has. Files are Standard MIDI Files (src/recorders/smf.ts).
 * VERIFIED: e2e/docs.ts records the demo phrase, plays it into a MIDI output node, downloads and loads a .mid. */
import { MidiStore, type MidiMessage, type MidiNote } from '../../recorders/midi.ts';
import { readSmf, writeSmf } from '../../recorders/smf.ts';
import type { Piece } from '../../recorders/transport.ts';
import type { MidiListener } from '../patch/midi.ts';
import { rollChart, rowsFor, RULER, type Marks, type Rows } from './charts.ts';
import type { Medium, MediumIo } from './recorder.ts';
import type { TimeView } from './timeline.ts';

/** The context and the listener the MIDI recorder plays into. */
export interface MidiIo extends MediumIo {
  send: MidiListener;
}

/** Seconds a message goes out before its time. */
const LEAD = 0.05;

/** A store's notes, paired again only when it changed. */
class Notes {
  private seen = -1;
  private span = -1;
  private list: MidiNote[] = [];
  constructor(private readonly store: MidiStore) {}
  get(): MidiNote[] {
    if (this.seen !== this.store.messages.length || this.span !== this.store.duration) {
      this.seen = this.store.messages.length;
      this.span = this.store.duration;
      this.list = this.store.notes();
    }
    return this.list;
  }
}

export class MidiMedium implements Medium {
  readonly kind = 'midi';
  readonly unit = 1;
  readonly minPerPx = 0.0005;
  readonly accept = '.mid,.midi,audio/midi,audio/x-midi';
  private readonly store = new MidiStore();
  private readonly take = new MidiStore();
  private readonly notes = { store: new Notes(this.store), input: new Notes(this.take) };
  private io: MidiIo | null = null;
  private takeStart: number | null = null;
  private pending: { data: Uint8Array; time: number }[] = [];
  private queue: { data: Uint8Array; time: number }[] = [];
  private sounding = new Set<number>();
  private lastTo: number | null = null;
  private rows: Record<'input' | 'store', Rows | null> = { input: null, store: null };

  /** `limit`: the most messages the store keeps. */
  constructor(private readonly limit = 1_000_000) {}

  length = () => this.store.duration;
  takeLength = () => this.take.duration;

  clear(): void {
    this.store.clear();
    this.take.clear();
    this.rows = { input: null, store: null };
  }

  newTake(): void {
    this.take.clear();
    this.takeStart = null;
    this.rows.input = null;
  }

  attach(io: MediumIo | null): void {
    this.io = io as MidiIo | null;
    this.pending = [];
    this.queue = [];
    this.sounding.clear();
    this.lastTo = null;
  }

  /** A message arriving at the recorder's MIDI input (time in ms on performance.now's clock, 0 for now). */
  receive(data: Uint8Array, time: number): void {
    this.pending.push({ data, time: time || performance.now() });
  }

  /** Context seconds of performance.now milliseconds, and back. */
  private clock(): { toContext(ms: number): number; toPerformance(s: number): number } {
    const ctx = this.io!.context as AudioContext, ts = ctx.getOutputTimestamp?.();
    const c = ts?.contextTime ?? ctx.currentTime, p = ts?.performanceTime ?? performance.now();
    return { toContext: (ms) => c + (ms - p) / 1000, toPerformance: (s) => p + (s - c) * 1000 };
  }

  record(where: ((t: number) => number) | null): boolean {
    if (!this.io) return true;
    const clock = this.clock(), now = this.io.context.currentTime;
    // what is due goes out, 50 ms ahead
    const due = this.queue.filter((m) => m.time <= now + LEAD);
    if (due.length) {
      this.queue = this.queue.filter((m) => m.time > now + LEAD);
      for (const m of due) this.out(m.data, clock.toPerformance(m.time));
    }
    // messages are written once their time has come (a device may send ahead)
    const arrived = this.pending.filter((m) => clock.toContext(m.time) <= now);
    this.pending = this.pending.filter((m) => clock.toContext(m.time) > now);
    if (!where) return true;
    this.takeStart ??= arrived.length ? Math.min(now, ...arrived.map((m) => clock.toContext(m.time))) : now;
    for (const m of arrived) {
      if (this.store.messages.length >= this.limit) return false;
      const t = clock.toContext(m.time);
      this.store.add(Math.max(0, where(t)), m.data);
      this.take.add(Math.max(0, t - this.takeStart), m.data);
    }
    this.take.extend(now - this.takeStart);
    this.store.extend(where(now));
    return true;
  }

  private out(data: Uint8Array, ms: number): void {
    const type = data[0]! & 0xf0, key = ((data[0]! & 0x0f) << 7) | (data[1]! & 0x7f);
    if (type === 0x90 && data[2]! > 0) this.sounding.add(key);
    else if (type === 0x80 || type === 0x90) this.sounding.delete(key);
    this.io?.send(data, ms);
  }

  /** Note-offs for every sounding note, at context time `at`. */
  private release(at: number): void {
    for (const key of this.sounding) this.queue.push({ data: Uint8Array.of(0x80 | (key >> 7), key & 0x7f, 0), time: at });
    this.sounding.clear();
  }

  play(piece: Piece, when: number): void {
    if (!this.io) return;
    // a jump (a new pass) ends the notes the last one left sounding
    if (this.lastTo !== null && Math.abs(piece.from - this.lastTo) > 1e-9) this.releaseQueued(when);
    this.lastTo = piece.to;
    const lo = Math.min(piece.from, piece.to), hi = Math.max(piece.from, piece.to);
    const list = this.store.between(lo, hi), velocity = piece.reverse ? this.offVelocities() : null;
    for (const m of list) {
      const time = piece.reverse ? when + (piece.from - m.time) : when + (m.time - piece.from);
      this.queue.push({ data: velocity ? flip(m, velocity) : m.data, time });
    }
    this.queue.sort((a, b) => a.time - b.time);
  }

  /** Note-offs at `at` for the notes sounding then: those sent, and those queued before it. */
  private releaseQueued(at: number): void {
    const open = new Set(this.sounding);
    for (const m of this.queue) if (m.time < at) {
      const type = m.data[0]! & 0xf0, key = ((m.data[0]! & 0x0f) << 7) | (m.data[1]! & 0x7f);
      if (type === 0x90 && m.data[2]! > 0) open.add(key);
      else if (type === 0x80 || type === 0x90) open.delete(key);
    }
    for (const key of open) this.queue.push({ data: Uint8Array.of(0x80 | (key >> 7), key & 0x7f, 0), time: at - 1e-4 });
  }

  /** Each note-off's note-on velocity, for reverse playback. */
  private offVelocities(): Map<MidiMessage, number> {
    const open = new Map<number, number[]>(), out = new Map<MidiMessage, number>();
    for (const m of this.store.messages) {
      const type = m.data[0]! & 0xf0, key = ((m.data[0]! & 0x0f) << 7) | (m.data[1]! & 0x7f);
      if (type === 0x90 && m.data[2]! > 0) open.set(key, [...(open.get(key) ?? []), m.data[2]!]);
      else if (type === 0x80 || type === 0x90) out.set(m, open.get(key)?.shift() ?? 64);
    }
    return out;
  }

  halt(at: number): void {
    this.queue = [];
    this.lastTo = null;
    if (!this.io) return;
    // after what has gone out already
    this.release(Math.max(at, this.io.context.currentTime) + LEAD + 0.001);
  }

  private rowsOf(chart: 'input' | 'store', canvas: HTMLCanvasElement): Rows {
    const notes = this.notes[chart].get(), px = canvas.clientHeight - (chart === 'store' ? RULER : 0);
    if (this.rows[chart]) return this.rows[chart]!;
    const low = notes.length ? Math.min(...notes.map((n) => n.note)) : 60, high = notes.length ? Math.max(...notes.map((n) => n.note)) : 72;
    return rowsFor(low, high, px, Math.min(14, Math.max(7, px / (high - low + 5))));
  }

  scroll(chart: 'input' | 'store', dy: number): boolean {
    const rows = this.rows[chart] ?? this.lastRows[chart];
    if (!rows) return false;
    this.rows[chart] = { ...rows, top: Math.min(130, Math.max(8, rows.top + dy / rows.height)) };
    return true;
  }

  private lastRows: Record<'input' | 'store', Rows | null> = { input: null, store: null };

  drawStore(canvas: HTMLCanvasElement, view: TimeView, marks: Marks): void {
    const rows = this.lastRows.store = this.rowsOf('store', canvas);
    rollChart(canvas, this.notes.store.get(), view, rows, { ruler: true, marks });
  }

  drawTake(canvas: HTMLCanvasElement, view: TimeView): void {
    const rows = this.lastRows.input = this.rowsOf('input', canvas);
    rollChart(canvas, this.notes.input.get(), view, rows);
  }

  async load(file: File): Promise<string> {
    const { messages, duration } = readSmf(new Uint8Array(await file.arrayBuffer()));
    this.clear();
    for (const m of messages.slice(0, this.limit)) this.store.add(m.time, m.data);
    this.store.extend(duration);
    return `Loaded ${file.name} (${messages.length} messages, ${duration.toFixed(1)} s).`;
  }

  file(): { blob: Blob; name: string } {
    return { blob: new Blob([writeSmf(this.store.messages, this.store.duration) as BlobPart], { type: 'audio/midi' }), name: 'midi-recorder.mid' };
  }
}

/** A message for reverse playback: a note-on becomes its note-off and a note-off a note-on (with its note's velocity);
 * every other message is kept as it is. */
function flip(m: MidiMessage, velocity: Map<MidiMessage, number>): Uint8Array {
  const type = m.data[0]! & 0xf0, ch = m.data[0]! & 0x0f;
  if (type === 0x90 && m.data[2]! > 0) return Uint8Array.of(0x80 | ch, m.data[1]!, 0);
  if (type === 0x80 || type === 0x90) return Uint8Array.of(0x90 | ch, m.data[1]!, velocity.get(m) ?? 64);
  return m.data;
}
