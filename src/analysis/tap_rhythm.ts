/** Rhythm from tap times: free tempo proposals, a count-in clock, quantization to a grid, MIDI kick events and the
 * grouping of multi-finger rolls. Derived from defuss-drum-machine's src/tapping/rhythm.ts and gestures.ts
 * (AGPL-3.0-only there, relicensed by its author to GPL-3.0-or-later for this port, plans/2026-12-04_23-09_tapping.md
 * decision 1); the rules, constants and arithmetic are the original's. It stays in TypeScript (decision 2): it works on
 * at most 64 tap times per call. Methods after Dixon (BeatRoot, JNMR 36(1), 2007) for inter-onset tempo candidates
 * with several phases, and after Ellis (JNMR 36(1), 2007) and Cemgil and Kappen (JAIR 2003) for fitting a clock to
 * several events jointly while keeping the raw timing. src/analysis/tapping.ts re-exports its public functions and
 * types. VERIFIED: tests/analysis/tap_rhythm.test.ts runs the original's rhythm tests on this module, and on the 16
 * composite takes and the 4 held-out takes (two profiles each) of the original's evaluation its tempo candidates,
 * clocks and kick steps equal the original's (tests/analysis/tapping.test.ts). */
import type { Tap } from './tapping.ts';

export interface Pulse {
  bpm: number;
  beatTime: number;
  score: number;
  gridSupport: number;
  quarterSupport: number;
}
export interface PulseEstimate {
  state: 'insufficient' | 'ambiguous' | 'pulse';
  candidates: Pulse[];
  margin: number;
}
export interface Clock {
  bpm: number;
  downbeat: number;
  source: 'count-in' | 'transport' | 'confirmed';
}
export interface Kick {
  tap: Tap;
  time: number;
  step: number | null;
  residualMs: number;
  status: 'snapped' | 'off-grid' | 'collision';
}
/** A learned multi-finger roll: contacts closer than `gapSeconds` within `spanSeconds` of the first form one gesture. */
export interface RollModel {
  gapSeconds: number;
  spanSeconds: number;
  examples: number;
}
export interface GridOptions {
  /** Grid steps per quarter note. Default 4 (sixteenths). */
  division?: 1 | 2 | 3 | 4 | 6;
  /** 0.5 (straight) to 0.75; only with division 2 or 4. */
  swing?: number;
  /** Snap window in ms, at most 0.38 of the shortest grid spacing. Default 38. */
  windowMs?: number;
  /** 0 keeps the played time, 1 moves it onto the grid. Default 1. */
  strength?: number;
}

export const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));

/** The original's quantile: linear interpolation between order statistics of a sorted copy. */
export function quantile(values: ArrayLike<number>, q: number): number {
  if (!values.length) throw new RangeError('Empty sample');
  const sorted = Float64Array.from(values).sort();
  const k = q * (sorted.length - 1), i = Math.floor(k);
  return sorted[i]! + (k - i) * (sorted[Math.min(i + 1, sorted.length - 1)]! - sorted[i]!);
}

const mod = (n: number, d: number) => ((n % d) + d) % d;
function validateTimes(times: readonly number[]) {
  for (let i = 0; i < times.length; i++)
    if (!Number.isFinite(times[i]) || (i > 0 && times[i]! <= times[i - 1]!)) throw new RangeError('Tap times must be finite and strictly increasing');
}
const validBpm = (bpm: number) => Number.isFinite(bpm) && bpm >= 40 && bpm <= 240;

function phaseScore(t: number[], bpm: number): Pulse {
  const p = 60 / bpm, unit = p / 4, width = Math.min(0.028, 0.052 * p);
  let best: Pulse = { bpm, beatTime: t[0]!, score: -Infinity, gridSupport: 0, quarterSupport: 0 };
  // Score several actual hit positions as candidate phases, including phases with no kick on beat one.
  for (let a = 0; a < Math.min(6, t.length); a++) {
    const anchor = t[Math.round((a * (t.length - 1)) / Math.max(1, Math.min(6, t.length) - 1))]!;
    let shift = 0, weight = 0;
    for (const x of t) {
      const r = x - anchor - Math.round((x - anchor) / unit) * unit;
      if (Math.abs(r) < 1.5 * width) {
        shift += r;
        weight++;
      }
    }
    const phase = anchor + (weight ? shift / weight : 0);
    for (let sub = 0; sub < 4; sub++) {
      const origin = phase - sub * unit;
      let fit = 0, quarter = 0, metrical = 0;
      for (const x of t) {
        const k = Math.round((x - origin) / unit), e = (x - origin - k * unit) / width;
        const f = 1 / (1 + e * e), pos = mod(k, 4);
        fit += f;
        metrical += f * (pos === 0 ? 1 : pos === 2 ? 0.55 : 0.27);
        if (pos === 0) quarter += f;
      }
      const possible = Math.max(1, 1 + (t.at(-1)! - t[0]!) / p);
      const score = (0.48 * fit + 0.42 * metrical) / t.length + 0.1 * Math.min(1, quarter / possible);
      if (score > best.score)
        best = { bpm, beatTime: origin + Math.round((t[0]! - origin) / p) * p, score, gridSupport: fit / t.length, quarterSupport: quarter / t.length };
    }
  }
  return best;
}

/** Tactus suggestions in constant-tempo phrases from the last 32 contacts; a pause restarts the phrase. Keeps half- and
 * double-time candidates within 40-240 BPM. A free performance never supplies a bar origin, and the score and margin
 * describe relative fit, not a probability. */
export function estimatePulse(times: readonly number[]): PulseEstimate {
  validateTimes(times);
  let t = times.slice(-32);
  if (t.length >= 4) {
    const gaps = t.slice(1).map((v, i) => v - t[i]!);
    const pause = Math.max(2.5, 5 * quantile(gaps, 0.5));
    for (let i = gaps.length - 1; i >= 0; i--)
      if (gaps[i]! > pause) {
        t = t.slice(i + 1);
        break;
      }
  }
  if (t.length < 4 || t.at(-1)! - t[0]! < 0.72) return { state: 'insufficient', candidates: [], margin: 0 };
  const seeds = new Map<number, number>();
  // All nearby inter-onset intervals can represent several sixteenth-note spans.
  for (let i = 1; i < t.length; i++)
    for (let j = Math.max(0, i - 6); j < i; j++) {
      const dt = t[i]! - t[j]!;
      for (let units = 1; units <= Math.min(64, Math.floor(dt * 16 + 0.001)); units++) {
        const bpm = (15 * units) / dt;
        if (!validBpm(bpm)) continue;
        const bin = Math.round(bpm);
        const metrical = units % 4 === 0 ? 1 : units % 2 === 0 ? 0.55 : 0.25;
        seeds.set(bin, (seeds.get(bin) ?? 0) + metrical / Math.sqrt(i - j));
      }
    }
  const ranked = [...seeds].sort((a, b) => b[1] - a[1]).slice(0, 32);
  const coarse = ranked.map(([bpm]) => phaseScore(t, bpm)).sort((a, b) => b.score - a.score);
  const peaks: Pulse[] = [];
  for (const item of coarse) {
    if (peaks.some((p) => Math.abs(Math.log(p.bpm / item.bpm)) < 0.035)) continue;
    let best = item;
    for (let off = -1; off <= 1.001; off += 0.1) {
      const bpm = item.bpm + off;
      if (validBpm(bpm)) {
        const p = phaseScore(t, bpm);
        if (p.score > best.score) best = p;
      }
    }
    peaks.push(best);
    if (peaks.length === 5) break;
  }
  peaks.sort((a, b) => b.score - a.score);
  const first = peaks[0];
  if (!first) return { state: 'insufficient', candidates: [], margin: 0 };
  for (const ratio of [0.5, 2])
    if (validBpm(first.bpm * ratio) && !peaks.some((x) => Math.abs(x.bpm / (first.bpm * ratio) - 1) < 0.035)) peaks.push(phaseScore(t, first.bpm * ratio));
  peaks.sort((a, b) => b.score - a.score);
  const margin = peaks[0]!.score - (peaks[1]?.score ?? 0);
  return {
    state: t.length >= 6 && peaks[0]!.gridSupport > 0.8 && peaks[0]!.quarterSupport > 0.44 && margin > 0.09 ? 'pulse' : 'ambiguous',
    candidates: peaks,
    margin,
  };
}

/** A clock from a known tempo and the time of a known downbeat, in the taps' timebase (seconds). */
export function anchoredClock(bpm: number, downbeat: number, source: 'transport' | 'confirmed' = 'transport'): Clock {
  if (!validBpm(bpm) || !Number.isFinite(downbeat)) throw new RangeError('A clock needs 40–240 BPM and a finite downbeat time');
  return { bpm, downbeat, source };
}

function line(x: number[], y: number[], w: number[]) {
  let sw = 0, sx = 0, sy = 0;
  for (let i = 0; i < x.length; i++) {
    sw += w[i]!;
    sx += x[i]! * w[i]!;
    sy += y[i]! * w[i]!;
  }
  const mx = sx / sw, my = sy / sw;
  let xy = 0, xx = 0;
  for (let i = 0; i < x.length; i++) {
    xy += w[i]! * (x[i]! - mx) * (y[i]! - my);
    xx += w[i]! * (x[i]! - mx) ** 2;
  }
  const slope = xy / xx;
  return { slope, offset: my - slope * mx };
}

/** Four declared quarter-note taps; the next quarter is beat one. Null when they are not about equally spaced. */
export function fitCountIn(times: readonly number[]): Clock | null {
  validateTimes(times);
  if (times.length !== 4) return null;
  const { slope, offset } = line([0, 1, 2, 3], [...times], [1, 1, 1, 1]);
  const bpm = 60 / slope, tolerance = Math.min(0.055, 0.105 * slope);
  if (!validBpm(bpm) || times.some((t, i) => Math.abs(t - offset - i * slope) > tolerance || (i > 0 && Math.abs(t - times[i - 1]! - slope) > tolerance * 1.7)))
    return null;
  return { bpm, downbeat: offset + 4 * slope, source: 'count-in' };
}

function grid(clock: Clock, opts: GridOptions) {
  if (!validBpm(clock.bpm) || !Number.isFinite(clock.downbeat)) throw new RangeError('Invalid confirmed clock');
  const division = opts.division ?? 4, swing = opts.swing ?? 0.5, windowMs = opts.windowMs ?? 38, strength = opts.strength ?? 1;
  if (![1, 2, 3, 4, 6].includes(division) || !(swing >= 0.5 && swing <= 0.75) || (swing !== 0.5 && ![2, 4].includes(division)) ||
    !(windowMs >= 0 && windowMs <= 100) || !(strength >= 0 && strength <= 1))
    throw new RangeError('Invalid quantization grid');
  const unit = 60 / clock.bpm / division;
  const at = (k: number) => clock.downbeat + (k + mod(k, 2) * (2 * swing - 1)) * unit;
  const nearest = (t: number) => {
    const center = Math.round((t - clock.downbeat) / unit);
    let k = center;
    for (const i of [center - 1, center + 1]) if (Math.abs(at(i) - t) < Math.abs(at(k) - t)) k = i;
    // A hit just before the downbeat rounds to negative zero in JavaScript.
    return { k: k === 0 ? 0 : k, at: at(k) };
  };
  return { nearest, strength, window: Math.min(windowMs / 1000, 0.38 * unit * (2 - 2 * swing)) };
}

/** Fits a narrow family of tempo and phase hypotheses around a declared count-in (±4% in period, ±48 ms in phase),
 * scoring the count-in and the taps' grid agreement jointly, then refits the close inliers. Returns the count-in's
 * own clock when the taps do not support a refit, null when the count-in itself is irregular. */
export function refineCountIn(countIn: readonly number[], taps: readonly Tap[], options: GridOptions = {}): Clock | null {
  const initial = fitCountIn(countIn);
  if (!initial || taps.length < 4) return initial;
  validateTimes(taps.map((t) => t.time));
  grid(initial, options);
  const division = options.division ?? 4, swing = options.swing ?? 0.5, old = 60 / initial.bpm;
  const times = taps.length <= 64 ? taps.map((t) => t.time) : Array.from({ length: 64 }, (_, i) => taps[Math.round((i * (taps.length - 1)) / 63)]!.time);
  if (times.at(-1)! - times[0]! < old * 1.5) return initial;
  let best = -Infinity, origin = initial.downbeat, period = old;
  const width = Math.min(0.022, (old / division) * 0.2), similarity = (e: number) => 1 / (1 + (e / width) ** 2);
  const offsetUnits = (k: number) => k + mod(k, 2) * (2 * swing - 1);
  function closest(t: number, a: number, p: number) {
    const u = ((t - a) / p) * division, k = Math.round(u);
    if (swing === 0.5) return k;
    let best = k;
    for (const x of [k - 1, k + 1]) if (Math.abs(offsetUnits(x) - u) < Math.abs(offsetUnits(best) - u)) best = x;
    return best;
  }
  // Avoid committing to a wrong subdivision after a slightly rushed fourth count-in beat.
  for (let delta = -40; delta <= 40; delta++) {
    const p = old * (1 + delta * 0.001);
    if (!validBpm(60 / p)) continue;
    for (let shift = -48; shift <= 48; shift += 4) {
      const a = initial.downbeat + shift * 0.001;
      let anchors = 0, fit = 0;
      for (let i = 0; i < 4; i++) anchors += similarity(countIn[i]! - (a + (i - 4) * p));
      for (const t of times) {
        const k = closest(t, a, p);
        fit += similarity(t - (a + (p * offsetUnits(k)) / division));
      }
      const score = (0.33 * anchors) / 4 + (0.67 * fit) / times.length;
      if (score > best) {
        best = score;
        origin = a;
        period = p;
      }
    }
  }
  const x = [-4, -3, -2, -1], y = [...countIn], w = [2, 2, 2, 2];
  for (const t of times) {
    const beat = offsetUnits(closest(t, origin, period)) / division;
    const e = t - (origin + beat * period);
    if (Math.abs(e) <= Math.min(0.045, (0.36 * period) / division)) {
      x.push(beat);
      y.push(t);
      w.push(similarity(e));
    }
  }
  if (x.length < 8 || (x.length - 4) / times.length < 0.55) return initial;
  const fit = line(x, y, w), bpm = 60 / fit.slope;
  if (!validBpm(bpm) || Math.abs(fit.slope / old - 1) > 0.041 || Math.abs(fit.offset - initial.downbeat) > 0.056) return initial;
  return { bpm, downbeat: fit.offset, source: 'count-in' };
}

/** Snaps each tap within min(windowMs, 0.38 grid spacing) of a grid step onto it (by `strength`), keeping the signed
 * residual and the tap; two taps on one step are both kept at their played times as a collision. */
export function quantizeKicks(taps: readonly Tap[], clock: Clock, options: GridOptions = {}): Kick[] {
  validateTimes(taps.map((t) => t.time));
  const g = grid(clock, options);
  const grouped = new Map<number, Kick[]>();
  const result = taps.map((tap) => {
    const s = g.nearest(tap.time), delta = tap.time - s.at, snap = Math.abs(delta) <= g.window + 1e-10;
    const k: Kick = { tap, time: snap ? tap.time - delta * g.strength : tap.time, step: snap ? s.k : null, residualMs: delta * 1000, status: snap ? 'snapped' : 'off-grid' };
    if (snap) {
      const old = grouped.get(s.k);
      if (old) old.push(k);
      else grouped.set(s.k, [k]);
    }
    return k;
  });
  for (const group of grouped.values())
    if (group.length > 1)
      for (const k of group) {
        k.status = 'collision';
        k.step = null;
        k.time = k.tap.time;
      }
  return result;
}

/** MIDI note-ons of the kicks from `clipStart` seconds on (kick 36 on channel 10, the tap's velocity), at frames of
 * `sampleRate`. */
export function kickEvents(kicks: readonly Kick[], sampleRate: number, clipStart: number) {
  if (!Number.isInteger(sampleRate) || sampleRate <= 0 || !Number.isFinite(clipStart)) throw new RangeError('Invalid output timebase');
  return kicks
    .filter((k) => k.time >= clipStart - 1e-10)
    .map((k) => ({ frame: Math.max(0, Math.round((k.time - clipStart) * sampleRate)), bytes: Uint8Array.of(0x99, 36, k.tap.velocity) }));
}

/** The roll model learnTaps keeps: from the taps found in each calibration window, when at least three windows and
 * 65% of them hold 2-6 contacts within 0.24 s and no gap above 0.145 s; else undefined. Each window is one gesture. */
export function rollModel(windows: readonly (readonly Tap[])[]): RollModel | undefined {
  const spans: number[] = [], gaps: number[] = [];
  for (const hits of windows) {
    if (hits.length < 2 || hits.length > 6) continue;
    const intervals = hits.slice(1).map((t, i) => t.time - hits[i]!.time), span = hits.at(-1)!.time - hits[0]!.time;
    // Widely separated strikes are distinct examples. This model is for a short clustered gesture.
    if (span > 0.24 || intervals.some((x) => x > 0.145)) continue;
    spans.push(span);
    gaps.push(...intervals);
  }
  if (spans.length < Math.max(3, Math.ceil(0.65 * windows.length))) return undefined;
  return {
    gapSeconds: clamp(quantile(gaps, 0.95) + 0.025, 0.06, 0.155),
    spanSeconds: clamp(quantile(spans, 0.95) + 0.04, 0.08, 0.25),
    examples: spans.length,
  };
}

/** Stateful optional grouping. The first contact timestamps the kick; accept() is false for a roll's later contacts. */
export class TapGestureGrouper {
  private first = -Infinity;
  private last = -Infinity;
  constructor(private model?: RollModel) {}
  accept(tap: Tap): boolean {
    const t = tap.time;
    if (!Number.isFinite(t) || t <= this.last) throw new RangeError('Tap contacts must be ordered');
    const continuation = this.model && t - this.last <= this.model.gapSeconds && t - this.first <= this.model.spanSeconds;
    this.last = t;
    if (continuation) return false;
    this.first = t;
    return true;
  }
}

/** The first contact of every learned roll and every other contact. */
export function groupTaps(taps: readonly Tap[], model: RollModel): Tap[] {
  const grouper = new TapGestureGrouper(model);
  return taps.filter((t) => grouper.accept(t));
}
