/** Editing a curve (plans/01-existing-processors-20261210-bfd26955.md A2, "Editor"): the operations a curve editor
 * offers, as pure functions from a curve to a new one that checkCurve accepts, so a view only maps pointer and key
 * input onto them, and the same edits run headless and in tests. Points keep their ids across edits (a new point gets
 * the smallest free `p<n>`), so a selection and an undo history can follow them.
 * Ordering: a dragged point stays between its neighbours (it folds onto one, a step, rather than passing it), at most
 * two points share an x, and a cubic segment's handles are clamped so its x stays monotone (x0 <= cx1 <= cx2 <= x1),
 * which the evaluator's x-solve needs; amplitude may overshoot between points within the domain's bounds only at the
 * points themselves (handles may bend past them).
 * Reverse and invert are exact: reversed, the curve's value at phase x is the original's at 1 - x (a power bend p
 * becomes -p, a cubic's handles mirror), inverted it is 1 - y (unipolar) or -y (bipolar); on a step's own phase,
 * where two points meet, the reversed curve takes the other point's value. Duplicate repeats the cycle twice in one.
 * Why pure functions over a mutable editor model: every gesture ends in a whole curve, which the history stores and the
 * rack takes as one curve event (A2: an edit of many points lands on one frame), and tests compare values, not state.
 * VERIFIED: tests/ui/curve-edit.test.ts. */
import { checkCurve, evaluateCurve, type Curve, type CurvePoint, type CurveSegment, type Handle } from '../curve.ts';

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const low = (c: Curve) => (c.domain === 'bipolar' ? -1 : 0);
const copy = (p: CurvePoint): CurvePoint => ({ ...p, ...(p.out ? { out: { ...p.out } } : {}), ...(p.in ? { in: { ...p.in } } : {}) });
const withPoints = (c: Curve, points: CurvePoint[]): Curve => checkCurve({ ...c, points: tidy(points) });

/** The smallest `p<n>` no point of `points` uses. */
export function freeId(points: readonly CurvePoint[]): string {
  const used = new Set(points.map((p) => p.id));
  let n = 1;
  while (used.has(`p${n}`)) n++;
  return `p${n}`;
}

/** Every cubic segment's handles clamped into its span, so x stays monotone. */
function tidy(points: CurvePoint[]): CurvePoint[] {
  points.forEach((a, i) => {
    if (a.segment !== 'cubic') return;
    const b = points[(i + 1) % points.length]!, x0 = a.x, x3 = i + 1 < points.length ? b.x : points[0]!.x + 1, span = x3 - x0;
    if (a.out) a.out = { x: clamp(a.out.x, 0, span), y: a.out.y };
    if (b.in) {
      const out = a.out?.x ?? span / 3;
      b.in = { x: clamp(b.in.x, out - span, 0), y: b.in.y };
    }
  });
  return points;
}

/** Where point `index` may go along x: between its neighbours, inside [0, 1], never a third on one x. */
function xRange(points: readonly CurvePoint[], index: number): [number, number] {
  let lo = index > 0 ? points[index - 1]!.x : 0, hi = index + 1 < points.length ? points[index + 1]!.x : 1;
  // folding onto a neighbour that already shares its x with another point would make three
  if (index > 1 && points[index - 2]!.x === lo) lo += 1e-9;
  if (index + 2 < points.length && points[index + 2]!.x === hi) hi -= 1e-9;
  return [lo, Math.max(lo, hi)];
}

/** `x` on a grid of `step` (phase), unchanged without one. */
export const quantize = (x: number, step?: number): number => (step && step > 0 ? Math.round(x / step) * step : x);

/** Point `id` moved to (x, y): x on the grid `snap` if given, held between its neighbours, y inside the domain. */
export function movePoint(curve: Curve, id: string, x: number, y: number, snap?: number): Curve {
  const points = curve.points.map(copy), i = points.findIndex((p) => p.id === id);
  if (i < 0) throw new RangeError(`curve edit: no point ${id}`);
  const [lo, hi] = xRange(points, i);
  points[i] = { ...points[i]!, x: clamp(quantize(x, snap), lo, hi), y: clamp(y, low(curve), 1) };
  return withPoints(curve, points);
}

/** Point `id`'s outgoing (`out`) or incoming (`in`) handle set to `h`, clamped to keep its segment monotone in x. */
export function moveHandle(curve: Curve, id: string, which: 'out' | 'in', h: Handle): Curve {
  const points = curve.points.map(copy), p = points.find((q) => q.id === id);
  if (!p) throw new RangeError(`curve edit: no point ${id}`);
  p[which] = { x: h.x, y: h.y };
  return withPoints(curve, points);
}

/** A point at phase `x` (on the grid `snap` if given), at the curve's value there unless `y` is given, starting a
 * segment of the kind the segment it splits has: a line or a hold keeps its shape, a power or cubic segment bends anew
 * on each side. Returns the curve and the new point's id. */
export function insertPoint(curve: Curve, x: number, y?: number, snap?: number): { curve: Curve; id: string } {
  const points = curve.points.map(copy), at = clamp(quantize(x, snap), 0, 1);
  let i = points.length;
  while (i > 0 && points[i - 1]!.x > at) i--;
  if (i >= 2 && points[i - 1]!.x === at && points[i - 2]!.x === at) throw new RangeError('curve edit: two points already share this x');
  const split = points[(i - 1 + points.length) % points.length]!, id = freeId(points);
  const value = clamp(y ?? evaluateCurve(curve, at), low(curve), 1);
  const point: CurvePoint = { id, x: at, y: value, segment: split.segment };
  if (split.power !== undefined) point.power = split.power;
  if (split.smooth !== undefined) point.smooth = split.smooth;
  points.splice(i, 0, point);
  return { curve: withPoints(curve, points), id };
}

/** Point `id` removed; the last point stays. */
export function deletePoint(curve: Curve, id: string): Curve {
  if (curve.points.length <= 1) throw new RangeError('curve edit: a curve keeps at least one point');
  const points = curve.points.filter((p) => p.id !== id).map(copy);
  if (points.length === curve.points.length) throw new RangeError(`curve edit: no point ${id}`);
  return withPoints(curve, points);
}

/** Point `id`'s segment changed; a power segment takes `power` (default 0) and `smooth`. */
export function setSegment(curve: Curve, id: string, segment: CurveSegment, options: { power?: number; smooth?: boolean } = {}): Curve {
  const points = curve.points.map(copy), p = points.find((q) => q.id === id);
  if (!p) throw new RangeError(`curve edit: no point ${id}`);
  p.segment = segment;
  delete p.power;
  delete p.smooth;
  if (segment === 'power') {
    p.power = options.power ?? 0;
    if (options.smooth !== undefined) p.smooth = options.smooth;
  }
  return withPoints(curve, points);
}

/** The curve played backwards: its value at x becomes the original's at 1 - x. */
export function reverseX(curve: Curve): Curve {
  const src = curve.points, n = src.length;
  const points: CurvePoint[] = src.map((_, j): CurvePoint => {
    const p = src[n - 1 - j]!, seg = src[(n - 2 - j + n) % n]!;
    const q: CurvePoint = { id: p.id, x: 1 - p.x, y: p.y, segment: seg.segment };
    if (seg.power !== undefined) q.power = seg.segment === 'power' ? -seg.power : seg.power;
    if (seg.smooth !== undefined) q.smooth = seg.smooth;
    // the reversed segment from p runs where the original ran into p: p's handles swap sides, mirrored in x
    if (p.in) q.out = { x: -p.in.x, y: p.in.y };
    if (p.out) q.in = { x: -p.out.x, y: p.out.y };
    return q;
  });
  // A hold keeps its start's value, which reversed is the original segment's end: the reversed hold needs that value
  // at its new start, so it becomes a step there (or takes the step's later value where one already sits).
  for (let j = 0; j < points.length; j++) {
    const q = points[j]!, original = src.find((p) => p.id === q.id)!, k = src.indexOf(original), from = src[(k - 1 + n) % n]!;
    // a hold of no length (the first point of a step) holds nothing
    if (q.segment !== 'hold' || from.segment !== 'hold' || q.y === from.y || from.x === original.x) continue;
    if (j > 0 && points[j - 1]!.x === q.x) {
      q.y = from.y;
    } else {
      const twin: CurvePoint = { id: freeId(points), x: q.x, y: from.y, segment: 'hold' };
      points.splice(j + 1, 0, twin);
      j++;
    }
  }
  const out: Curve = { ...curve, points: [] };
  if (curve.loop) out.loop = { start: 1 - curve.loop.end, end: 1 - curve.loop.start };
  if (curve.sustain !== undefined) out.sustain = 1 - curve.sustain;
  if (curve.release !== undefined) out.release = 1 - curve.release;
  return withPoints(out, points);
}

/** The curve upside down: 1 - y unipolar, -y bipolar. */
export function invertY(curve: Curve): Curve {
  const flip = (y: number) => (curve.domain === 'bipolar' ? -y : 1 - y);
  return withPoints(curve, curve.points.map((p) => {
    const q = copy(p);
    q.y = flip(p.y);
    if (q.out) q.out.y = -q.out.y;
    if (q.in) q.in.y = -q.in.y;
    return q;
  }));
}

/** The points' values stretched to the domain: unipolar from [min, max] to [0, 1], bipolar scaled until the largest
 * |y| is 1. A flat curve stays as it is. Handles scale with their segment. */
export function normalize(curve: Curve): Curve {
  const ys = curve.points.map((p) => p.y), min = Math.min(...ys), max = Math.max(...ys);
  const bipolar = curve.domain === 'bipolar', scale = bipolar ? Math.max(Math.abs(min), Math.abs(max)) : max - min;
  if (!(scale > 0)) return curve;
  const map = (y: number) => (bipolar ? y / scale : (y - min) / scale);
  return withPoints(curve, curve.points.map((p) => {
    const q = copy(p);
    q.y = clamp(map(p.y), low(curve), 1);
    if (q.out) q.out.y /= scale;
    if (q.in) q.in.y /= scale;
    return q;
  }));
}

/** Two cycles of the curve in one: its value at x becomes the original's at 2x (mod 1). */
export function duplicate(curve: Curve): Curve {
  if (curve.points.length > 128) throw new RangeError('curve edit: duplicating would pass 256 points');
  const half = (p: CurvePoint, shift: number, id: string): CurvePoint => {
    const q = copy(p);
    q.id = id;
    q.x = p.x / 2 + shift;
    if (q.out) q.out.x /= 2;
    if (q.in) q.in.x /= 2;
    return q;
  };
  const first = curve.points.map((p) => half(p, 0, p.id)), taken = [...first];
  const second = curve.points.map((p) => {
    const q = half(p, 0.5, freeId(taken));
    taken.push(q);
    return q;
  });
  // the first half's last segment now ends on the second half's first point, as the cycle's wrap did
  return withPoints(curve, [...first, ...second]);
}

/** Four shapes to start from, as plans/01 A2 asks: a ramp down (saw), a triangle, a square and a sidechain duck. */
export function factoryShape(kind: 'ramp' | 'triangle' | 'square' | 'duck', base: Pick<Curve, 'domain' | 'rate'> = { domain: 'unipolar', rate: { beats: 1 } }): Curve {
  const top = 1, bottom = base.domain === 'bipolar' ? -1 : 0;
  const pts: Record<typeof kind, [number, number, CurveSegment, number?][]> = {
    ramp: [[0, top, 'line'], [1, bottom, 'hold']],
    triangle: [[0, bottom, 'line'], [0.5, top, 'line']],
    square: [[0, top, 'hold'], [0.5, bottom, 'hold']],
    duck: [[0, bottom, 'power', 2], [0.7, top, 'hold']],
  };
  return checkCurve({
    format: 'defuss-curve', version: 1, domain: base.domain, rate: base.rate,
    points: pts[kind].map(([x, y, segment, power], k) => ({ id: `p${k + 1}`, x, y, segment, ...(power === undefined ? {} : { power }) })),
  });
}

/** Undo by completed gesture: `commit` after each gesture, `undo` and `redo` step through, at most `limit` back. */
export class CurveHistory {
  private past: Curve[] = [];
  private future: Curve[] = [];
  constructor(public current: Curve, private readonly limit = 100) {}
  commit(next: Curve): Curve {
    if (next === this.current) return next;
    this.past.push(this.current);
    if (this.past.length > this.limit) this.past.shift();
    this.future = [];
    return (this.current = next);
  }
  undo(): Curve {
    const prev = this.past.pop();
    if (prev) {
      this.future.push(this.current);
      this.current = prev;
    }
    return this.current;
  }
  redo(): Curve {
    const next = this.future.pop();
    if (next) {
      this.past.push(this.current);
      this.current = next;
    }
    return this.current;
  }
  get canUndo(): boolean { return this.past.length > 0; }
  get canRedo(): boolean { return this.future.length > 0; }
}
