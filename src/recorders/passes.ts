/** The playback plan of a recorder (plans/2026-12-09_17-05_recorders.md R2, R7 to R9): what part of the store a pass
 * plays, from where and in which direction. A pass plays inside the loop region when one is set, else the whole
 * store; it starts at the playhead, or with positional playback at the position input's share of that span, and
 * runs to the span's end (reverse: its start). Looping starts each next pass the same way, so the position input
 * moves every pass. Pure, so the sample and the MIDI recorder schedule alike.
 * VERIFIED: tests/recorders/passes.test.ts. */

export interface Playback {
  /** Seconds stored. */
  length: number;
  /** The loop region in seconds; null plays the whole store. */
  region: { start: number; end: number } | null;
  loop: boolean;
  reverse: boolean;
}

/** One pass: the store plays from `from` toward `to`, in seconds (`to` below `from` when reverse). */
export interface Pass {
  from: number;
  to: number;
  reverse: boolean;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** The span a pass plays in: the loop region inside the store, else the whole store. */
export function span(p: Playback): { start: number; end: number } {
  if (!p.region) return { start: 0, end: p.length };
  const start = clamp(Math.min(p.region.start, p.region.end), 0, p.length), end = clamp(Math.max(p.region.start, p.region.end), 0, p.length);
  return end > start ? { start, end } : { start: 0, end: p.length };
}

/** Where a pass starts: the position input's share of the span (0 to 1) with positional playback, else the playhead
 * kept inside the span; a reverse pass from a playhead at the span's start starts at its end. */
export function startAt(p: Playback, playhead: number, position: number | null = null): number {
  const s = span(p);
  if (position !== null) return s.start + clamp(position, 0, 1) * (s.end - s.start);
  const at = clamp(playhead, s.start, s.end);
  return p.reverse && at <= s.start ? s.end : !p.reverse && at >= s.end ? s.start : at;
}

/** The pass from `at` to the span's end (reverse: its start); null when it would play nothing. */
export function passFrom(p: Playback, at: number): Pass | null {
  const s = span(p), from = clamp(at, s.start, s.end), to = p.reverse ? s.start : s.end;
  return Math.abs(to - from) > 1e-9 ? { from, to, reverse: p.reverse } : null;
}

/** The pass after one ends: with Loop, from the position input's share or the span's start (reverse: its end); else
 * none. */
export function nextPass(p: Playback, position: number | null = null): Pass | null {
  if (!p.loop) return null;
  const s = span(p);
  return passFrom(p, position !== null ? startAt(p, 0, position) : p.reverse ? s.end : s.start);
}

/** Where a pass is after `elapsed` seconds of it. */
export const positionIn = (pass: Pass, elapsed: number): number =>
  pass.reverse ? Math.max(pass.to, pass.from - elapsed) : Math.min(pass.to, pass.from + elapsed);
