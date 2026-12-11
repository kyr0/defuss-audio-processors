/** An editable curve (plans/01-existing-processors-20261210-bfd26955.md A2, "Curve document"): points over one cycle
 * of phase [0, 1), each starting a segment to the next (the last one's runs to the first across the cycle's end):
 * hold, line, power (the shipped curves' bend, optionally eased by a half sine) or cubic (Bezier handles). A curve is
 * plain data, saved as JSON or DSON and checked on reading; `bakeCurve` turns it into immutable per-piece tables off
 * the audio thread, and `curveSignal` plays a baked curve on the musical clock (src/clock.ts).
 * The power flavor is volume_shaper's and synth_lfo's evaluator (c/effects/volume_shaper.h): y_i + (y_(i+1) - y_i)
 * P(t), P(t) = expm1(p u) / expm1(p) with u = t or, smooth, (1 - cos(pi t)) / 2, and P = u for |p| < 0.01; so a v1
 * custom shape keeps its sound as a curve of power segments. Two points on one x are a step, and the step's own phase
 * takes the later point's value, as the shipped shaper holds its drawn level on the step's sample.
 * Why per-piece tables rather than one table over the cycle: a step between two samples of a single table would be
 * smeared into a ramp; a piece never holds a step, so steps stay exact and the table error is the smooth part's.
 * VERIFIED: tests/curve.test.ts. */

import type { Span } from './clock.ts';

export type CurveSegment = 'hold' | 'line' | 'power' | 'cubic';

/** A handle of a cubic segment, relative to its point. */
export interface Handle {
  x: number;
  y: number;
}

export interface CurvePoint {
  /** Stable across edits, so an editor and an undo history can follow a point. */
  id: string;
  /** Phase in [0, 1]. */
  x: number;
  /** Value in the curve's domain. */
  y: number;
  /** The segment from this point to the next. */
  segment: CurveSegment;
  /** power: the bend, -20 to 20 (0 is straight). */
  power?: number;
  /** power: ease t by a half sine before the bend. */
  smooth?: boolean;
  /** cubic: the outgoing handle (default a third of the segment along x, flat). */
  out?: Handle;
  /** The incoming handle a cubic segment ending here uses (default a third back along x, flat). */
  in?: Handle;
}

export interface Curve {
  format: 'defuss-curve';
  version: 1;
  /** unipolar: values in [0, 1]; bipolar: in [-1, 1]. */
  domain: 'unipolar' | 'bipolar';
  points: CurvePoint[];
  /** One cycle per `beats` quarter notes, or `hz` cycles per second. */
  rate: { beats: number } | { hz: number };
  /** Phase added to the clock's, in [0, 1). */
  phase?: number;
  /** Phase the right channel runs ahead of the left, in [0, 1). */
  stereoPhase?: number;
  /** Envelope markers, phases in [0, 1]: the loop window held while a note sustains, the sustain and release points. */
  loop?: { start: number; end: number };
  sustain?: number;
  release?: number;
}

const SEGMENTS: readonly CurveSegment[] = ['hold', 'line', 'power', 'cubic'];
const finite = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const phase01 = (x: unknown) => finite(x) && x >= 0 && x < 1;

/** The phase segment `i` of `points` ends on: the next point's x, or the first point's x + 1 for the last. */
const endX = (points: readonly CurvePoint[], i: number) => (i + 1 < points.length ? points[i + 1]!.x : points[0]!.x + 1);
const endPoint = (points: readonly CurvePoint[], i: number) => points[(i + 1) % points.length]!;

/** A cubic segment's four control points in absolute phase and value. */
function controls(points: readonly CurvePoint[], i: number): [number, number, number, number, number, number, number, number] {
  const a = points[i]!, b = endPoint(points, i), x0 = a.x, x3 = endX(points, i), third = (x3 - x0) / 3;
  const out = a.out ?? { x: third, y: 0 }, into = b.in ?? { x: -third, y: 0 };
  return [x0, a.y, x0 + out.x, a.y + out.y, x3 + into.x, b.y + into.y, x3, b.y];
}

/** Checks a curve read from anywhere and returns it with only the fields it knows. Throws RangeError with the reason. */
export function checkCurve(input: Curve): Curve {
  const c = input as Partial<Curve>;
  if (c.format !== 'defuss-curve' || c.version !== 1) throw new RangeError('curve: not a defuss-curve of version 1');
  if (c.domain !== 'unipolar' && c.domain !== 'bipolar') throw new RangeError(`curve: domain ${String(c.domain)}`);
  const low = c.domain === 'bipolar' ? -1 : 0;
  if (!Array.isArray(c.points) || c.points.length < 1 || c.points.length > 256) throw new RangeError('curve: 1 to 256 points');
  const ids = new Set<string>();
  const points = c.points.map((p, i): CurvePoint => {
    if (typeof p.id !== 'string' || !p.id || ids.has(p.id)) throw new RangeError(`curve: point ${i} needs an id of its own`);
    ids.add(p.id);
    if (!(finite(p.x) && p.x >= 0 && p.x <= 1)) throw new RangeError(`curve: point ${p.id}: x ${p.x} outside [0, 1]`);
    if (!(finite(p.y) && p.y >= low && p.y <= 1)) throw new RangeError(`curve: point ${p.id}: y ${p.y} outside [${low}, 1]`);
    if (!SEGMENTS.includes(p.segment)) throw new RangeError(`curve: point ${p.id}: segment ${String(p.segment)}`);
    if (p.power !== undefined && !(finite(p.power) && Math.abs(p.power) <= 20)) throw new RangeError(`curve: point ${p.id}: power outside [-20, 20]`);
    if (p.smooth !== undefined && typeof p.smooth !== 'boolean') throw new RangeError(`curve: point ${p.id}: smooth is a boolean`);
    for (const h of [p.out, p.in]) if (h !== undefined && !(finite(h.x) && finite(h.y))) throw new RangeError(`curve: point ${p.id}: a handle needs finite x and y`);
    const q: CurvePoint = { id: p.id, x: p.x, y: p.y, segment: p.segment };
    if (p.power !== undefined) q.power = p.power;
    if (p.smooth !== undefined) q.smooth = p.smooth;
    if (p.out) q.out = { x: p.out.x, y: p.out.y };
    if (p.in) q.in = { x: p.in.x, y: p.in.y };
    return q;
  });
  points.forEach((p, i) => {
    const next = points[i + 1];
    if (next && next.x < p.x) throw new RangeError(`curve: point ${next.id} lies left of ${p.id}`);
    if (next && points[i + 2] && points[i + 2]!.x === p.x) throw new RangeError(`curve: three points on x ${p.x}`);
    if (p.segment === 'cubic' && endX(points, i) > p.x) {
      const [x0, , x1, , x2, , x3] = controls(points, i);
      if (!(x0 <= x1 && x1 <= x2 && x2 <= x3)) throw new RangeError(`curve: point ${p.id}: handles must keep x in order (x0 <= cx1 <= cx2 <= x1)`);
    }
  });
  const rate = c.rate as { beats?: number; hz?: number } | undefined;
  if (!rate || !((finite(rate.beats) && rate.beats > 0) !== (finite(rate.hz) && rate.hz > 0)))
    throw new RangeError('curve: rate is { beats } or { hz }, positive');
  const curve: Curve = { format: 'defuss-curve', version: 1, domain: c.domain, points, rate: rate.beats !== undefined ? { beats: rate.beats } : { hz: rate.hz! } };
  for (const key of ['phase', 'stereoPhase'] as const) {
    if (c[key] === undefined) continue;
    if (!phase01(c[key])) throw new RangeError(`curve: ${key} outside [0, 1)`);
    curve[key] = c[key];
  }
  for (const key of ['sustain', 'release'] as const) {
    if (c[key] === undefined) continue;
    if (!(finite(c[key]) && c[key] >= 0 && c[key] <= 1)) throw new RangeError(`curve: ${key} outside [0, 1]`);
    curve[key] = c[key];
  }
  if (c.loop) {
    if (!(finite(c.loop.start) && finite(c.loop.end) && c.loop.start >= 0 && c.loop.start < c.loop.end && c.loop.end <= 1))
      throw new RangeError('curve: loop needs 0 <= start < end <= 1');
    curve.loop = { start: c.loop.start, end: c.loop.end };
  }
  return curve;
}

/** CurveSegment `i` at local t in [0, 1] (t = 1 is the segment's left limit at its end). */
function segmentValue(points: readonly CurvePoint[], i: number, t: number): number {
  const a = points[i]!, b = endPoint(points, i);
  switch (a.segment) {
    case 'hold':
      return a.y;
    case 'line':
      return a.y + (b.y - a.y) * t;
    case 'power': {
      const u = a.smooth ? (1 - Math.cos(Math.PI * t)) / 2 : t, p = a.power ?? 0;
      return a.y + (b.y - a.y) * (Math.abs(p) < 0.01 ? u : Math.expm1(p * u) / Math.expm1(p));
    }
    case 'cubic': {
      const [x0, y0, x1, y1, x2, y2, x3, y3] = controls(points, i);
      const bez = (u: number, p0: number, p1: number, p2: number, p3: number) => {
        const v = 1 - u;
        return v * v * v * p0 + 3 * v * v * u * p1 + 3 * v * u * u * p2 + u * u * u * p3;
      };
      const x = x0 + t * (x3 - x0);
      // Newton from the linear guess, falling back to bisection, which x's monotone order makes safe
      let u = t;
      for (let k = 0; k < 8; k++) {
        const v = 1 - u, f = bez(u, x0, x1, x2, x3) - x;
        if (Math.abs(f) < 1e-14) return bez(u, y0, y1, y2, y3);
        const d = 3 * v * v * (x1 - x0) + 6 * v * u * (x2 - x1) + 3 * u * u * (x3 - x2);
        if (!(d > 1e-12)) break;
        u = Math.min(1, Math.max(0, u - f / d));
      }
      let lo = 0, hi = 1;
      for (let k = 0; k < 64; k++) {
        u = (lo + hi) / 2;
        if (bez(u, x0, x1, x2, x3) < x) lo = u;
        else hi = u;
      }
      return bez((lo + hi) / 2, y0, y1, y2, y3);
    }
  }
}

/** The curve's value at `phase` (any real; the cycle repeats), in double precision. */
export function evaluateCurve(curve: Curve, phase: number): number {
  const { points } = curve;
  let p = phase - Math.floor(phase);
  // the last point at or before p starts its segment; before the first point the wrap segment holds p + 1
  let i = points.length - 1;
  while (i >= 0 && points[i]!.x > p) i--;
  if (i < 0) {
    i = points.length - 1;
    p += 1;
  }
  const x0 = points[i]!.x, x1 = endX(points, i);
  return segmentValue(points, i, x1 > x0 ? (p - x0) / (x1 - x0) : 0);
}

/** `curve` (unipolar) as the custom shape volume_shaper and synth_lfo play (their `customShape`: up to 100 points, a
 * power bend each and one smooth flag for all), for an editor that draws a Curve and drives the shipped modules
 * (plans/01 A2: "legacy assets retain their evaluator"; here the other way round). A power segment maps exactly when its
 * smooth flag is the one chosen for all (on only when every line or power segment is smooth), a line is a power of 0, a
 * hold becomes a step at its end; any other segment (a cubic, a power whose smoothing differs) is cut into straight
 * pieces, a piece halved until it is within `maxError` of the curve at nine points along it, so the pieces gather where
 * the segment bends.
 * Throws for a bipolar curve, or when the pieces would pass 100 points. */
export function curveShape(curve: Curve, maxError = 1e-3): { points: { x: number; y: number; power: number }[]; smooth: boolean } {
  return powerPoints(curve, maxError, 100, 20, true, 'curveShape');
}

/** The power points of `curve` (curveShape's rules): at most `limit` points, bends within `maxPower` (a steeper power
 * segment is cut into pieces like a cubic), smoothing allowed only when `smoothing`. */
function powerPoints(curve: Curve, maxError: number, limit: number, maxPower: number, smoothing: boolean, name: string): { points: { x: number; y: number; power: number }[]; smooth: boolean } {
  if (curve.domain !== 'unipolar') throw new RangeError(`${name}: the modules play unipolar curves`);
  const { points } = curve, n = points.length;
  const smooth = smoothing && points.some((p) => p.segment === 'power' && p.smooth) && points.every((p) => p.segment === 'hold' || p.segment === 'cubic' || (p.segment === 'power' && p.smooth));
  const ease = (t: number) => (smooth ? (1 - Math.cos(Math.PI * t)) / 2 : t);
  const main: { x: number; y: number; power: number }[] = [], wrap: typeof main = [];
  const put = (x: number, y: number, power: number) => (x >= 1 && n > 0 ? wrap : main).push({ x: x >= 1 ? x - 1 : x, y, power });
  const full = () => new RangeError(`${name}: the curve needs more than ${limit} points at this error`);
  for (let i = 0; i < n; i++) {
    const a = points[i]!, x0 = a.x, x1 = endX(points, i), b = endPoint(points, i);
    if (x1 === x0 || a.segment === 'line' || (a.segment === 'power' && !!a.smooth === smooth && Math.abs(a.power ?? 0) <= maxPower)) {
      put(x0, a.y, a.segment === 'power' ? a.power ?? 0 : 0);
      continue;
    }
    if (a.segment === 'hold') {
      put(x0, a.y, 0);
      if (b.y !== a.y) put(x1, a.y, 0); // the step at the segment's end, before the next point's own value
      continue;
    }
    // straight (or eased) pieces through the curve, each halved until it is within maxError
    const value = (x: number) => segmentValue(points, i, (x - x0) / (x1 - x0)), starts: number[] = [];
    const split = (xa: number, xb: number, depth: number): void => {
      const ya = value(xa), yb = value(xb);
      let worst = 0;
      for (let j = 1; j < 10; j++) worst = Math.max(worst, Math.abs(ya + (yb - ya) * ease(j / 10) - value(xa + ((xb - xa) * j) / 10)));
      if (worst <= maxError || depth >= 16) return void starts.push(xa);
      split(xa, (xa + xb) / 2, depth + 1);
      split((xa + xb) / 2, xb, depth + 1);
    };
    split(x0, x1, 0);
    if (main.length + wrap.length + starts.length > limit) throw full();
    for (const x of starts) put(x, value(x), 0);
  }
  const out = [...wrap, ...main];
  if (out.length > limit) throw full();
  return { points: out.map((p) => ({ x: Math.min(1, Math.max(0, p.x)), y: p.y, power: p.power })), smooth };
}

/** parameter_producer's envelope (plans/01 A2: "preserve 16-point curve/arp, migrate editor via a lossless adapter"):
 * its points (a time in beats, a value in [0, 1], a curve in [-1, 1] for the segment that leaves it) over a loop of
 * `loop` beats. */
export interface Envelope {
  loop: number;
  points: { time: number; value: number; curve?: number }[];
}

/** The envelope as a Curve, without loss: a point at time t sits at phase t / loop (in order, as the module places a
 * point set before its predecessor on it, and at most at the loop's end), and its segment is a power segment of bend
 * -8 curve, since the module's segment shape (1 - e^(-8 c u)) / (1 - e^(-8 c)) is the power flavor's
 * expm1(p u) / expm1(p) at p = -8 c; the rate is the loop in beats. envelopeOf gives the points back exactly, except
 * a point between two others on one time, which the module never plays and the curve leaves out. Two differences in
 * sound, both below 0.0013 of a segment's change: the curve draws a bend under 0.01 straight where the module bends
 * from 1e-4, and it evaluates in double where the module rounds to float.
 * VERIFIED: tests/curve.test.ts renders parameter_producer against evaluateCurve of the converted curve. */
export function envelopeCurve({ loop, points }: Envelope): Curve {
  if (!(loop > 0) || points.length < 1 || points.length > 16) throw new RangeError('envelopeCurve: a loop above 0 and 1 to 16 points');
  const at: number[] = [];
  points.forEach((p, i) => at.push(Math.min(Math.max(p.time, i ? at[i - 1]! : p.time), loop)));
  return checkCurve({
    format: 'defuss-curve', version: 1, domain: 'unipolar', rate: { beats: loop },
    points: points.flatMap((p, i) => {
      // a point between two others on its time is never heard (both its segments have no length): a Curve holds two
      if (i > 0 && i + 1 < points.length && at[i - 1] === at[i] && at[i + 1] === at[i]) return [];
      const c = p.curve ?? 0;
      return [{ id: `p${i + 1}`, x: at[i]! / loop, y: p.value, segment: 'power' as const, power: c === 0 ? 0 : -8 * c }];
    }),
  });
}

/** A unipolar curve in beats as parameter_producer's envelope: envelopeCurve's mapping the other way, exact for power
 * segments without smoothing and with bends within 8, lines and holds (a hold as a step: two points at one time);
 * other segments are cut into straight pieces within `maxError` (curveShape's rule). Throws past 16 points, for a
 * bipolar curve and for a rate in Hz. */
export function envelopeOf(curve: Curve, maxError = 1e-3): Envelope {
  if (!('beats' in curve.rate)) throw new RangeError('envelopeOf: the envelope runs in beats');
  const loop = curve.rate.beats, { points } = powerPoints(curve, maxError, 16, 8, false, 'envelopeOf');
  return { loop, points: points.map((p) => ({ time: p.x * loop, value: p.y, curve: p.power === 0 ? 0 : -p.power / 8 })) };
}

/** A curve baked for playback: pieces of phase [start, start + length), each a table of evenly spaced values. */
export interface BakedCurve {
  readonly curve: Curve;
  readonly starts: Float64Array;
  readonly lengths: Float64Array;
  /** Values of piece k: table[offsets[k]] to table[offsets[k + 1] - 1], the first at its start, the last at its end. */
  readonly offsets: Uint32Array;
  readonly table: Float32Array;
}

/** Bakes `curve` into per-piece tables whose linear interpolation stays within `maxError` of `evaluateCurve`, doubling
 * a piece's table until it does. Throws RangeError when the tables would exceed `budget` values. Runs off the audio
 * thread: it allocates. */
export function bakeCurve(input: Curve, maxError = 1e-3, budget = 1 << 16): BakedCurve {
  const curve = checkCurve(input), { points } = curve, n = points.length;
  // pieces: each segment of positive length, the last one split at the cycle's end
  const pieces: { start: number; length: number; segment: number; t0: number; t1: number }[] = [];
  for (let i = 0; i < n; i++) {
    const x0 = points[i]!.x, x1 = endX(points, i);
    if (!(x1 > x0)) continue;
    if (x1 <= 1) pieces.push({ start: x0, length: x1 - x0, segment: i, t0: 0, t1: 1 });
    else {
      const split = (1 - x0) / (x1 - x0);
      if (x0 < 1) pieces.push({ start: x0, length: 1 - x0, segment: i, t0: 0, t1: split });
      if (x1 - 1 > 0) pieces.push({ start: 0, length: x1 - 1, segment: i, t0: split, t1: 1 });
    }
  }
  pieces.sort((a, b) => a.start - b.start);
  const tables: Float32Array[] = [];
  let used = 0;
  for (const piece of pieces) {
    const at = (t: number) => segmentValue(points, piece.segment, piece.t0 + (piece.t1 - piece.t0) * t);
    for (let size = 1; ; size *= 2) {
      if (used + size + 1 > budget) throw new RangeError(`curve: ${maxError} needs more than ${budget} table values`);
      const values = Float32Array.from({ length: size + 1 }, (_, k) => at(k / size));
      let worst = 0;
      for (let k = 0; k < size && worst <= maxError; k++)
        for (let s = 1; s < 8; s++) {
          const v = values[k]! + (values[k + 1]! - values[k]!) * (s / 8);
          worst = Math.max(worst, Math.abs(v - at((k + s / 8) / size)));
        }
      for (let k = 0; k <= size && worst <= maxError; k++) worst = Math.max(worst, Math.abs(values[k]! - at(k / size)));
      if (worst <= maxError) {
        tables.push(values);
        used += size + 1;
        break;
      }
    }
  }
  const offsets = new Uint32Array(pieces.length + 1);
  tables.forEach((t, k) => (offsets[k + 1] = offsets[k]! + t.length));
  const table = new Float32Array(used);
  tables.forEach((t, k) => table.set(t, offsets[k]));
  return {
    curve, offsets, table,
    starts: Float64Array.from(pieces, (p) => p.start),
    lengths: Float64Array.from(pieces, (p) => p.length),
  };
}

/** A baked curve's value at `phase` (any real). Allocation-free, for the audio thread. */
export function lookupCurve(baked: BakedCurve, phase: number): number {
  const p = phase - Math.floor(phase), { starts } = baked;
  let lo = 0, hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid]! <= p) lo = mid;
    else hi = mid - 1;
  }
  const first = baked.offsets[lo]!, size = baked.offsets[lo + 1]! - first - 1;
  const local = Math.min(size, Math.max(0, ((p - starts[lo]!) / baked.lengths[lo]!) * size));
  const k = Math.min(size - 1, Math.floor(local)), table = baked.table;
  if (size === 0) return table[first]!;
  return table[first + k]! + (table[first + k + 1]! - table[first + k]!) * (local - k);
}

/** Writes the curve's value for every frame of `spans` into `out` (out[0] is stream frame `offset`), following the
 * project: the phase is the beat over `rate.beats` (or the project's seconds times `rate.hz`) plus `phase`, so it
 * restarts with every seek and loop wrap and keeps its place across a tempo change. While stopped it holds. */
export function curveSignal(baked: BakedCurve, spans: readonly Span[], out: Float32Array, offset: number, right = false): void {
  const { rate } = baked.curve, shift = (baked.curve.phase ?? 0) + (right ? baked.curve.stereoPhase ?? 0 : 0);
  for (const s of spans) {
    for (let f = s.frame; f < s.frame + s.frames; f++) {
      const seconds = s.playing ? s.seconds + (f - s.anchor) / s.sampleRate : s.tempo.secondsAt(s.from);
      const cycles = 'beats' in rate ? (s.playing ? s.tempo.beatAt(seconds) : s.from) / rate.beats : seconds * rate.hz;
      out[f - offset] = lookupCurve(baked, cycles + shift);
    }
  }
}
