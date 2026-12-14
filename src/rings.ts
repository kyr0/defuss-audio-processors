/** Ring layouts every thread shares: float32 audio rings per channel and float64 control records. The ringbuf.js
 * SharedArrayBuffer layout is the contract, so a producer in any thread needs only ringbuf.js to feed a processor.
 * VERIFIED: tests/runtime.test.ts reads the control records back through a plain ringbuf.js consumer. */

import { RingBuffer } from 'ringbuf.js';
import { paramId, ramp, RESET, type ProcessorSpec } from './spec.ts';

/** Doubles per control record: [frame, code, value]; frame -1 = next processed sample, code = param id or RESET. */
export const RECORD = 3;

/** One single-producer single-consumer ringbuf.js queue of float32 samples per channel. */
export function audioRings(channels: number, frames = 8192): SharedArrayBuffer[] {
  if (!(Number.isInteger(channels) && channels >= 1)) throw new RangeError(`channels ${channels} must be a positive integer`);
  return Array.from({ length: channels }, () => RingBuffer.getStorageForCapacity(frames, Float32Array));
}

/** A ringbuf.js queue of float64 control records. 4096 hold a ramp of 2.7 s at 48 kHz in 32-frame steps. */
export function controlRing(records = 4096): SharedArrayBuffer {
  return RingBuffer.getStorageForCapacity(records * RECORD, Float64Array);
}

/** The status slots a worklet node shares with the main thread: 0 frames (its position), 1 lost frames, 2 busy
 * milliseconds, 3 closed (set by close(): the node's process() returns false from its next quantum on, so the audio
 * thread stops running it), 4 the context frame of a graph input's first frame, plus one (0 before it has one). */
export const STATUS_SLOTS = 5, CLOSED = 3, FIRST_FRAME = 4;

/** The slots a node shares with other threads (STATUS_SLOTS): the counters it publishes and the closed flag. */
export function statusBuffer(): SharedArrayBuffer {
  return new SharedArrayBuffer(STATUS_SLOTS * Float64Array.BYTES_PER_ELEMENT);
}

/** Producer side of a processor's control ring. Any thread may own it, one at a time. */
/** What follows a Control (Control.follow): a main-thread copy of its module that runs ahead of it (the arp's MIDI out,
 * src/ui/patch/arp-out.ts). `at` picks the frame a change lands on, given the frame asked for (-1: the next one), so
 * both apply it on the same frame; `heard` gets each change the ring took. */
export interface ControlFollower {
  at(frame: number): number;
  heard(frame: number, code: number, value: number): void;
}

export class Control {
  private follower: ControlFollower | null = null;
  private readonly ring: RingBuffer;
  private readonly status: Float64Array;
  private readonly record = new Float64Array(RECORD);
  private readonly last = new Map<string, number>();

  constructor(
    private readonly spec: Pick<ProcessorSpec, 'name' | 'params'>,
    ring: SharedArrayBuffer,
    status: SharedArrayBuffer,
    /** The values the processor started with, so the first ramp starts there. */
    initial: Readonly<Record<string, number>> = {},
  ) {
    this.ring = new RingBuffer(ring, Float64Array);
    this.status = new Float64Array(status);
    for (const p of spec.params) this.last.set(p.name, initial[p.name] ?? p.default);
  }

  /** The value last set for `name` (its initial value before any set). */
  value(name: string): number {
    paramId(this.spec, name, 0);
    return this.last.get(name)!;
  }

  /** Frames the processor has consumed so far: the clock that `frame` arguments refer to. */
  get position(): number {
    return this.status[0]!;
  }

  /** Milliseconds the audio thread has spent in the processor so far: its control records, the module and its rings.
   * The AudioWorklet scope has no high-resolution clock (VERIFIED 2026-12-07 in Chromium: `performance` is
   * undefined there), so each quantum adds the whole Date.now() ticks its work spans. A call shorter than a tick spans
   * one with a probability equal to its length in ticks, so the sum is the time spent on average: exact in the long
   * run, noisy over a few quanta. */
  get busy(): number {
    return this.status[2]!;
  }

  /** Sets `name` at absolute input frame `frame` (default: the next processed sample). False if the ring is full. */
  set(name: string, value: number, frame = -1): boolean {
    const ok = this.push(frame, paramId(this.spec, name, value), value);
    if (ok) this.last.set(name, value);
    return ok;
  }

  /** Steps `name` from its last set value to `to` over `frames` frames from now, one event every `step` frames. All or
   * nothing: false if the ring lacks room for every step. */
  ramp(name: string, to: number, frames: number, step = 32): boolean {
    paramId(this.spec, name, to);
    const events = ramp(name, this.last.get(name)!, to, Math.ceil(this.position), frames, step);
    if (this.ring.available_write() < events.length * RECORD) return false;
    for (const e of events) this.set(e.param, e.value, e.frame);
    return true;
  }

  /** Clears the processor's internal state (filter memory, delay lines, reverb tail) at `frame`. */
  reset(frame = -1): boolean {
    return this.push(frame, RESET, 0);
  }

  /** Hands every later change (set, ramp, reset) to `follower` too, at the frame it picks; null stops. */
  follow(follower: ControlFollower | null): void {
    this.follower = follower;
  }

  /** Sends one record; an instrument's control (src/instrument.ts) sends it to the instrument instead. */
  protected push(frame: number, code: number, value: number): boolean {
    // A record is written whole or not at all, so the consumer always reads complete records.
    if (this.ring.available_write() < RECORD) return false;
    if (this.follower) frame = this.follower.at(frame);
    this.record[0] = frame;
    this.record[1] = code;
    this.record[2] = value;
    const sent = this.ring.push(this.record, RECORD) === RECORD;
    if (sent) this.follower?.heard(frame, code, value);
    return sent;
  }
}

/** Pops every frame waiting in output rings on the main thread (moved from the docs site on 2026-12-09, for the patch
 * engine's meters); the last frames hold a meter's latest readings. */
export class RingReader {
  private readonly rings: RingBuffer[];
  private buffer = new Float32Array(0);
  constructor(rings: SharedArrayBuffer[]) {
    this.rings = rings.map((r) => new RingBuffer(r, Float32Array));
  }
  /** One array per ring with the frames read now (all rings read the same count). */
  read(): Float32Array[] {
    const n = Math.min(...this.rings.map((r) => r.available_read()));
    if (this.buffer.length < n * this.rings.length) this.buffer = new Float32Array(n * this.rings.length * 2);
    return this.rings.map((r, c) => {
      const out = this.buffer.subarray(c * n, (c + 1) * n);
      r.pop(out, n);
      return out;
    });
  }
}
