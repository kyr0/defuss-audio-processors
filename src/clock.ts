/** Musical time for a rack (plans/01-existing-processors-20261210-bfd26955.md A2, "Transport"): a tempo map in
 * quarter-note beats with constant or linearly ramping segments, a meter map for bars, and a clock that maps the
 * absolute stream frame to project beats through play, stop, seek, tempo changes and a loop. Pure: no audio, no I/O.
 * Grid frames are rounded once from absolute time relative to the latest discontinuity (play, seek, loop wrap, tempo
 * change), never accumulated from rounded periods, so ten minutes at 123.45 BPM stay within half a frame.
 * Why a clock of its own rather than the recorders' Transport: that one cuts a recording's passes into pieces in
 * context seconds; this one maps every stream frame to a beat for clocked devices and the rack.
 * VERIFIED: tests/clock.test.ts. */

/** A tempo segment: from `beat` on, the tempo starts at `bpm` and changes by `slope` BPM per elapsed second until the
 * next segment starts (0, the default, holds it). */
export interface TempoSegment {
  beat: number;
  bpm: number;
  slope?: number;
}

/** Seconds to advance `db` beats from a segment point at `bpm` with `slope`: the root of the tempo's integral, written
 * so it stays exact for a slope of 0 and loses no digits for either sign. */
const segmentSeconds = (bpm: number, slope: number, db: number) => (120 * db) / (bpm + Math.sqrt(bpm * bpm + 120 * slope * db));

export class TempoMap {
  private readonly beats: number[];
  private readonly bpms: number[];
  private readonly slopes: number[];
  /** Seconds from beat 0 to each segment's start. */
  private readonly starts: number[];

  constructor(segments: readonly TempoSegment[]) {
    if (!segments.length || segments[0]!.beat !== 0) throw new RangeError('tempo map: the first segment starts at beat 0');
    this.beats = segments.map((s) => s.beat);
    this.bpms = segments.map((s) => s.bpm);
    this.slopes = segments.map((s) => s.slope ?? 0);
    this.starts = [0];
    segments.forEach((s, i) => {
      const slope = this.slopes[i]!, next = segments[i + 1];
      if (!(Number.isFinite(s.beat) && Number.isFinite(s.bpm) && s.bpm > 0 && Number.isFinite(slope)))
        throw new RangeError(`tempo map: segment ${i} needs a finite beat, a positive bpm and a finite slope`);
      if (!next) {
        if (slope < 0) throw new RangeError('tempo map: the last segment cannot slow down for ever');
        return;
      }
      const db = next.beat - s.beat;
      if (!(db > 0)) throw new RangeError(`tempo map: segment ${i + 1} must start after segment ${i}`);
      if (!(s.bpm * s.bpm + 120 * slope * db > 0)) throw new RangeError(`tempo map: segment ${i} stops before beat ${next.beat}`);
      this.starts.push(this.starts[i]! + segmentSeconds(s.bpm, slope, db));
    });
  }

  /** Index of the segment holding `x` in `points` (beats or seconds), the last one at or before it. */
  private segment(points: readonly number[], x: number): number {
    if (!(x >= 0)) throw new RangeError(`tempo map: ${x} is before the project's start`);
    let lo = 0, hi = points.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (points[mid]! <= x) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }

  /** Seconds from beat 0 to `beat`. */
  secondsAt(beat: number): number {
    const i = this.segment(this.beats, beat);
    return this.starts[i]! + segmentSeconds(this.bpms[i]!, this.slopes[i]!, beat - this.beats[i]!);
  }

  /** The beat reached `seconds` after beat 0. */
  beatAt(seconds: number): number {
    const i = this.segment(this.starts, seconds), t = seconds - this.starts[i]!;
    return this.beats[i]! + (this.bpms[i]! * t + 0.5 * this.slopes[i]! * t * t) / 60;
  }

  /** The tempo at `beat`, in BPM. */
  bpmAt(beat: number): number {
    const i = this.segment(this.beats, beat);
    return this.bpms[i]! + this.slopes[i]! * segmentSeconds(this.bpms[i]!, this.slopes[i]!, beat - this.beats[i]!);
  }
}

/** A meter from bar `bar` (counted from 0) on: `numerator` notes of 1/`denominator` per bar. */
export interface MeterChange {
  bar: number;
  numerator: number;
  denominator: number;
}

export class MeterMap {
  private readonly changes: readonly MeterChange[];
  /** The beat each change's first bar starts on. */
  private readonly beats: number[] = [0];

  constructor(changes: readonly MeterChange[] = [{ bar: 0, numerator: 4, denominator: 4 }]) {
    if (!changes.length || changes[0]!.bar !== 0) throw new RangeError('meter map: the first change is at bar 0');
    this.changes = changes;
    changes.forEach((c, i) => {
      if (!(Number.isInteger(c.bar) && Number.isInteger(c.numerator) && c.numerator > 0 && [1, 2, 4, 8, 16, 32].includes(c.denominator)))
        throw new RangeError(`meter map: change ${i} needs a whole bar, a positive numerator and a denominator 1 to 32, a power of two`);
      const next = changes[i + 1];
      if (next && !(next.bar > c.bar)) throw new RangeError(`meter map: change ${i + 1} must come after change ${i}`);
      if (next) this.beats.push(this.beats[i]! + (next.bar - c.bar) * this.length(i));
    });
  }

  /** Quarter notes in a bar of change `i`: 3.5 for 7/8. */
  private length(i: number): number {
    const c = this.changes[i]!;
    return (c.numerator * 4) / c.denominator;
  }

  /** The beat bar `bar` starts on. */
  beatOfBar(bar: number): number {
    let i = this.changes.length - 1;
    while (this.changes[i]!.bar > bar) i--;
    return this.beats[i]! + (bar - this.changes[i]!.bar) * this.length(i);
  }

  /** The bar holding `beat`, the beat's offset in it (quarter notes) and the bar's length. */
  barAt(beat: number): { bar: number; beat: number; length: number } {
    let i = this.beats.length - 1;
    while (i > 0 && this.beats[i]! > beat) i--;
    const length = this.length(i), k = Math.floor((beat - this.beats[i]!) / length);
    return { bar: this.changes[i]!.bar + k, beat: beat - this.beats[i]! - k * length, length };
  }
}

/** Loop bounds in beats: the clock jumps from `end` back to `start` while it plays inside them. */
export interface Loop {
  start: number;
  end: number;
}

/** What the clock does at a stream frame. A frame already processed means the next one. */
export type ClockCommand =
  | { frame: number; kind: 'play' }
  | { frame: number; kind: 'stop' }
  | { frame: number; kind: 'seek'; beat: number }
  | { frame: number; kind: 'loop'; loop: Loop | null }
  | { frame: number; kind: 'tempo'; tempo: TempoMap };

/** Stream frames [frame, frame + frames) with one anchor: project seconds `seconds` at stream frame `anchor`. Its
 * grid holds the beats in [from, to). `epoch` changes at every play, seek while playing and loop wrap: a device that
 * chases the project restarts its phase there. */
export interface Span {
  readonly frame: number;
  readonly frames: number;
  readonly sampleRate: number;
  readonly playing: boolean;
  readonly epoch: number;
  readonly tempo: TempoMap;
  readonly anchor: number;
  readonly seconds: number;
  /** The beat while stopped; the first beat the grid may hold while playing. */
  readonly from: number;
  readonly to: number;
}

/** A grid point: the stream frame on which `beat` starts. */
export interface GridPoint {
  frame: number;
  beat: number;
  epoch: number;
}

export class MusicalClock {
  /** The next stream frame `advance` covers. */
  position = 0;
  private tempo: TempoMap;
  private loop: Loop | null = null;
  private playing = false;
  private epoch = 0;
  private anchor = 0;
  private seconds = 0;
  /** The beat at the anchor: a loop wraps only an epoch that reaches its end from inside. */
  private anchorBeat = 0;
  /** The beat while stopped. */
  private held = 0;
  /** The grid's lower bound for the next span: the previous span's upper bound, or the epoch's first beat. */
  private carry = 0;
  private readonly queue: ClockCommand[] = [];

  constructor(readonly sampleRate: number, tempo: TempoMap, readonly meter = new MeterMap()) {
    if (!(sampleRate > 0)) throw new RangeError(`clock: sample rate ${sampleRate} must be positive`);
    this.tempo = tempo;
  }

  /** Queues a command, after any queued for the same frame. Rejects a seek before beat 0 or a loop without length. */
  schedule(command: ClockCommand): void {
    if (!Number.isFinite(command.frame)) throw new RangeError(`clock: frame ${command.frame} is not finite`);
    if (command.kind === 'seek' && !(command.beat >= 0)) throw new RangeError(`clock: cannot seek to beat ${command.beat}`);
    if (command.kind === 'loop' && command.loop && !(command.loop.start >= 0 && command.loop.end > command.loop.start))
      throw new RangeError('clock: a loop needs 0 <= start < end');
    let i = this.queue.length;
    while (i > 0 && this.queue[i - 1]!.frame > command.frame) i--;
    this.queue.splice(i, 0, command);
  }

  /** The beat at stream frame `frame` of `span`. */
  beatAt(span: Span, frame: number): number {
    return span.playing ? span.tempo.beatAt(span.seconds + (frame - span.anchor) / this.sampleRate) : span.from;
  }

  /** The frames where multiples of `division` beats (shifted by `offset`) start inside `span`. */
  grid(span: Span, division: number, offset = 0): GridPoint[] {
    if (!(division > 0)) throw new RangeError(`clock: grid division ${division} must be positive`);
    const points: GridPoint[] = [];
    if (!span.playing) return points;
    const last = span.frame + span.frames - 1;
    for (let k = Math.ceil((span.from - offset) / division); ; k++) {
      const beat = offset + k * division;
      if (beat >= span.to) break;
      if (beat < span.from) continue;
      const frame = span.anchor + Math.round((span.tempo.secondsAt(beat) - span.seconds) * this.sampleRate);
      points.push({ frame: Math.min(last, Math.max(span.frame, frame)), beat, epoch: span.epoch });
    }
    return points;
  }

  /** The spans covering the next `frames` stream frames, applying queued commands and loop wraps on their frames. */
  advance(frames: number): Span[] {
    const spans: Span[] = [];
    const end = this.position + frames;
    let wrapsHere = 0;
    while (this.position < end) {
      while (this.queue.length && this.queue[0]!.frame <= this.position) this.apply(this.queue.shift()!);
      const wrap = this.wrapFrame();
      if (wrap !== null && wrap <= this.position) {
        if (++wrapsHere > 1) throw new RangeError('clock: the loop is shorter than a frame');
        this.wrap();
        continue;
      }
      wrapsHere = 0;
      const stop = Math.min(end, this.queue[0]?.frame ?? Infinity, wrap ?? Infinity);
      spans.push(this.span(stop));
      this.position = stop;
    }
    return spans;
  }

  private beatNow(): number {
    return this.playing ? this.tempo.beatAt(this.seconds + (this.position - this.anchor) / this.sampleRate) : this.held;
  }

  /** Starts an epoch at the current frame on `beat`. */
  private restart(beat: number): void {
    this.anchor = this.position;
    this.seconds = this.tempo.secondsAt(beat);
    this.anchorBeat = beat;
    this.carry = beat;
    this.epoch++;
  }

  private apply(c: ClockCommand): void {
    switch (c.kind) {
      case 'play':
        if (this.playing) return;
        this.playing = true;
        this.restart(this.held);
        return;
      case 'stop':
        if (!this.playing) return;
        this.held = this.beatNow();
        this.playing = false;
        return;
      case 'seek':
        if (this.playing) this.restart(c.beat);
        else this.held = c.beat;
        return;
      case 'loop':
        this.loop = c.loop;
        return;
      case 'tempo': {
        // the beat stays where it is; later beats follow the new map
        const beat = this.beatNow();
        this.tempo = c.tempo;
        this.anchor = this.position;
        this.seconds = c.tempo.secondsAt(beat);
        this.anchorBeat = beat;
        return;
      }
    }
  }

  /** The stream frame on which the playing clock reaches the loop's end, or null without a wrap ahead. */
  private wrapFrame(): number | null {
    const loop = this.loop;
    if (!this.playing || !loop || !(this.anchorBeat < loop.end)) return null;
    return this.anchor + Math.round((this.tempo.secondsAt(loop.end) - this.seconds) * this.sampleRate);
  }

  private wrap(): void {
    this.restart(this.loop!.start);
  }

  private span(stop: number): Span {
    const frames = stop - this.position;
    if (!this.playing) {
      const beat = this.held;
      return { frame: this.position, frames, sampleRate: this.sampleRate, playing: false, epoch: this.epoch, tempo: this.tempo, anchor: this.position, seconds: 0, from: beat, to: beat };
    }
    // The grid's upper bound sits half a frame before the span's end, where rounding hands a beat to the next frame.
    let to = this.tempo.beatAt(this.seconds + (stop - 0.5 - this.anchor) / this.sampleRate);
    if (this.loop && this.anchorBeat < this.loop.end) to = Math.min(to, this.loop.end);
    const span: Span = {
      frame: this.position, frames, sampleRate: this.sampleRate, playing: true, epoch: this.epoch, tempo: this.tempo,
      anchor: this.anchor, seconds: this.seconds, from: this.carry, to,
    };
    this.carry = to;
    return span;
  }
}

/** The frame of a grid line near `frame` (plans/01 A6: "quantized press/release"): with the transport playing from
 * beat 0 at `start` on the tempo map `tempo`, the line of `beats` (0.25 a sixteenth) at or after `frame` (`next`, the
 * default), at or before it (`previous`) or the closer one (`nearest`), rounded once from the line's time, as the
 * clock's grid is. A host moves a press of a stutter or a tape stop there, so it captures the slice that starts on the
 * line, not the click just before it. */
export function gridFrame(tempo: TempoMap, sampleRate: number, frame: number, beats: number, mode: 'next' | 'previous' | 'nearest' = 'next', start = 0): number {
  if (!(beats > 0)) throw new RangeError(`gridFrame: beats ${beats} must be positive`);
  const at = (beat: number) => start + Math.round(tempo.secondsAt(beat) * sampleRate);
  const beat = tempo.beatAt(Math.max(0, frame - start) / sampleRate), k = Math.floor(beat / beats + 1e-9);
  // before the transport's start the first line is both the previous and the next one
  const before = at(k * beats) <= frame || k === 0 ? at(k * beats) : at((k - 1) * beats), after = at(k * beats) >= frame ? at(k * beats) : at((k + 1) * beats);
  return mode === 'previous' ? before : mode === 'next' ? after : frame - before <= after - frame ? before : after;
}

/** A tempo from taps (plans/01 A6: "tap timing"): `taps` are times in seconds; the BPM is 60 over the median of the
 * intervals between them, leaving out intervals more than half again or less than half the median (a missed or a
 * double tap). Throws with fewer than three taps. */
export function tapTempo(taps: readonly number[]): number {
  if (taps.length < 3) throw new RangeError('tapTempo: at least three taps');
  const gaps = taps.slice(1).map((t, i) => t - taps[i]!).filter((g) => g > 0);
  const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2; };
  const first = median(gaps), kept = gaps.filter((g) => g > first / 2 && g < first * 1.5);
  return 60 / median(kept.length ? kept : gaps);
}
