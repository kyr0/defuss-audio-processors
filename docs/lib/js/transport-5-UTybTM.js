const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
function span(p) {
  if (!p.region) return { start: 0, end: p.length };
  const start = clamp(Math.min(p.region.start, p.region.end), 0, p.length), end = clamp(Math.max(p.region.start, p.region.end), 0, p.length);
  return end > start ? { start, end } : { start: 0, end: p.length };
}
function startAt(p, playhead, position = null) {
  const s = span(p);
  if (position !== null) return s.start + clamp(position, 0, 1) * (s.end - s.start);
  const at = clamp(playhead, s.start, s.end);
  return p.reverse && at <= s.start ? s.end : !p.reverse && at >= s.end ? s.start : at;
}
function passFrom(p, at) {
  const s = span(p), from = clamp(at, s.start, s.end), to = p.reverse ? s.start : s.end;
  return Math.abs(to - from) > 1e-9 ? { from, to, reverse: p.reverse } : null;
}
function nextPass(p, position = null) {
  if (!p.loop) return null;
  const s = span(p);
  return passFrom(p, position !== null ? startAt(p, 0, position) : p.reverse ? s.end : s.start);
}
const positionIn = (pass, elapsed) => pass.reverse ? Math.max(pass.to, pass.from - elapsed) : Math.min(pass.to, pass.from + elapsed);

class Transport {
  /** `piece`: the longest piece, in units. */
  constructor(piece) {
    this.piece = piece;
  }
  piece;
  pieces = [];
  pass = null;
  cursor = 0;
  next = 0;
  live = false;
  /** Whether a pass is playing or scheduled. */
  get playing() {
    return this.live;
  }
  /** Starts playing at context time `when`: the first pass from the playhead, or with positional playback (a share
   * `position`) from that share of the span. False when there is nothing to play. */
  start(when, plan, playhead, position = null) {
    this.pieces = [];
    this.next = when;
    this.pass = passFrom(plan, startAt(plan, playhead, position));
    this.cursor = this.pass?.from ?? 0;
    this.live = this.pass !== null;
    return this.live;
  }
  /** Stops: what is scheduled is dropped (the caller stops its sources). */
  stop() {
    this.live = false;
    this.pass = null;
    this.pieces = [];
  }
  /** The pieces to start before context time `until`, in order. At a pass's end the plan's next pass follows (Loop,
   * at `position()` when positional), else the transport ends once its last piece has played (`ended`). */
  schedule(until, plan, position = () => null) {
    const out = [];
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
  ended(now) {
    return this.live && !this.pass && now >= this.next;
  }
  /** The store position the playhead has at context time `t`, null where no piece plays. */
  at(t) {
    for (let k = this.pieces.length - 1; k >= 0; k--) {
      const p = this.pieces[k], d = Math.abs(p.to - p.from);
      if (t >= p.when && t < p.when + d) return p.reverse ? p.from - (t - p.when) : p.from + (t - p.when);
    }
    return null;
  }
  /** Forgets pieces that ended before `t` (their positions are no longer asked for). */
  prune(t) {
    this.pieces = this.pieces.filter((p) => p.when + Math.abs(p.to - p.from) > t);
  }
}

export { Transport as T, positionIn as a, startAt as b, nextPass as n, passFrom as p, span as s };
