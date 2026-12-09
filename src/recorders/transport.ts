/** A recorder's transport (plans/2026-12-09_17-05_recorders.md R2, R7 to R9, R13, D2): the passes of passes.ts cut
 * into pieces of at most `piece` units, each with the context time it starts at, scheduled a little ahead of the
 * clock; and the store position the playhead has at any context time those pieces cover, which places an overdub
 * where the playback was when its input arrived (a looper pedal's dub, wrapping inside the loop region).
 * Units are the caller's: frames for the sample recorder, so every piece starts on a whole frame and pieces join
 * without a gap; seconds for the MIDI recorder. A pass is read from the plan when it starts, so Loop, Reverse, the
 * region and the position input take effect from the next pass; pieces of a pass already scheduled keep playing.
 * Why pieces rather than one source per pass: an overdub is heard from the next piece rather than the next pass, and a
 * long pass never copies the whole store at once.
 * VERIFIED: tests/recorders/transport.test.ts. */
import { nextPass, passFrom, startAt, type Pass, type Playback } from './passes.ts';

/** A piece: the store from `from` toward `to` (down when reverse), started at context time `when`, all in units. */
export interface Piece {
  when: number;
  from: number;
  to: number;
  reverse: boolean;
}

export class Transport {
  private pieces: Piece[] = [];
  private pass: Pass | null = null;
  private cursor = 0;
  private next = 0;
  private live = false;

  /** `piece`: the longest piece, in units. */
  constructor(private readonly piece: number) {}

  /** Whether a pass is playing or scheduled. */
  get playing(): boolean {
    return this.live;
  }

  /** Starts playing at context time `when`: the first pass from the playhead, or with positional playback (a share
   * `position`) from that share of the span. False when there is nothing to play. */
  start(when: number, plan: Playback, playhead: number, position: number | null = null): boolean {
    this.pieces = [];
    this.next = when;
    this.pass = passFrom(plan, startAt(plan, playhead, position));
    this.cursor = this.pass?.from ?? 0;
    this.live = this.pass !== null;
    return this.live;
  }

  /** Stops: what is scheduled is dropped (the caller stops its sources). */
  stop(): void {
    this.live = false;
    this.pass = null;
    this.pieces = [];
  }

  /** The pieces to start before context time `until`, in order. At a pass's end the plan's next pass follows (Loop,
   * at `position()` when positional), else the transport ends once its last piece has played (`ended`). */
  schedule(until: number, plan: Playback, position: () => number | null = () => null): Piece[] {
    const out: Piece[] = [];
    while (this.live && this.pass && this.next < until) {
      const left = Math.abs(this.pass.to - this.cursor);
      if (left <= 1e-9) {
        this.pass = nextPass(plan, position());
        this.cursor = this.pass?.from ?? 0;
        continue;
      }
      const d = Math.min(this.piece, left), to = this.pass.reverse ? this.cursor - d : this.cursor + d;
      const piece = { when: this.next, from: this.cursor, to, reverse: this.pass.reverse };
      out.push(piece);
      this.pieces.push(piece);
      this.cursor = to;
      this.next += d;
    }
    return out;
  }

  /** Whether the last pass has played out by context time `now`. */
  ended(now: number): boolean {
    return this.live && !this.pass && now >= this.next;
  }

  /** The store position the playhead has at context time `t`, null where no piece plays. */
  at(t: number): number | null {
    for (let k = this.pieces.length - 1; k >= 0; k--) {
      const p = this.pieces[k]!, d = Math.abs(p.to - p.from);
      if (t >= p.when && t < p.when + d) return p.reverse ? p.from - (t - p.when) : p.from + (t - p.when);
    }
    return null;
  }

  /** Forgets pieces that ended before `t` (their positions are no longer asked for). */
  prune(t: number): void {
    this.pieces = this.pieces.filter((p) => p.when + Math.abs(p.to - p.from) > t);
  }
}
