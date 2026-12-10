/** Editing a curve (src/ui/curve-edit.ts; plans/01-existing-processors-20261210-bfd26955.md A2, "Editor"): every
 * edit gives a curve checkCurve accepts, and the whole-curve edits are checked against the evaluator. */
import { describe, expect, test } from 'bun:test';
import { checkCurve, evaluateCurve, type Curve } from '../../src/curve.ts';
import { CurveHistory, deletePoint, duplicate, factoryShape, insertPoint, invertY, moveHandle, movePoint, normalize, reverseX, setSegment } from '../../src/ui/curve-edit.ts';

/** Every kind of segment: a power bend with smoothing, a cubic with handles, a step (two points on 0.5), a hold. */
const mixed = (domain: Curve['domain'] = 'unipolar'): Curve => checkCurve({
  format: 'defuss-curve', version: 1, domain, rate: { beats: 1 }, loop: { start: 0.1, end: 0.4 }, sustain: 0.3,
  points: [
    { id: 'a', x: 0.05, y: 0.2, segment: 'power', power: 4, smooth: true },
    { id: 'b', x: 0.3, y: 0.9, segment: 'cubic', out: { x: 0.1, y: 0.4 } },
    { id: 'c', x: 0.5, y: 0.6, segment: 'line', in: { x: -0.05, y: -0.3 } },
    { id: 'd', x: 0.5, y: 0.1, segment: 'line' },
    { id: 'e', x: 0.8, y: 0.7, segment: 'hold' },
  ],
});
/** Phases away from the points, where a step's own phase cannot decide. */
const phases = Array.from({ length: 1000 }, (_, k) => (k + 0.5) / 1000);

describe('curve edits', () => {
  test('reversed, the value at x is the original\'s at 1 - x, for every kind of segment; twice gives the curve back', () => {
    const c = mixed(), r = reverseX(c);
    for (const x of phases) expect(Math.abs(evaluateCurve(r, x) - evaluateCurve(c, 1 - x))).toBeLessThan(1e-9);
    expect(r.loop).toEqual({ start: 0.6, end: 0.9 });
    expect(r.sustain).toBeCloseTo(0.7, 12);
    const back = reverseX(r);
    for (const x of phases) expect(Math.abs(evaluateCurve(back, x) - evaluateCurve(c, x))).toBeLessThan(1e-9);
  });

  test('inverted, the value is 1 - y (unipolar) or -y (bipolar); duplicated, the value at x is the original\'s at 2x', () => {
    const c = mixed(), b = checkCurve({ ...mixed('bipolar'), points: mixed().points.map((p) => ({ ...p, y: 2 * p.y - 1 })) });
    for (const x of phases) {
      expect(Math.abs(evaluateCurve(invertY(c), x) - (1 - evaluateCurve(c, x)))).toBeLessThan(1e-9);
      expect(Math.abs(evaluateCurve(invertY(b), x) + evaluateCurve(b, x))).toBeLessThan(1e-9);
      expect(Math.abs(evaluateCurve(duplicate(c), x) - evaluateCurve(c, 2 * x))).toBeLessThan(1e-9);
    }
    expect(new Set(duplicate(c).points.map((p) => p.id)).size).toBe(10);
  });

  test('a dragged point stays between its neighbours and in the domain, snaps to a grid, and never makes a third point on one x', () => {
    const c = mixed();
    const far = movePoint(c, 'a', 0.95, 1.5);
    expect(far.points.find((p) => p.id === 'a')).toMatchObject({ x: 0.3, y: 1 }); // folded onto b's x: a step
    // b cannot fold onto 0.5, where c and d already meet
    const b = movePoint(c, 'b', 0.95, 0.5).points.find((p) => p.id === 'b')!.x;
    expect(b).toBeLessThan(0.5);
    expect(b).toBeGreaterThan(0.4999);
    expect(movePoint(c, 'b', 0.27, 0.5, 0.0625).points[1]!.x).toBe(0.25);
    expect(movePoint(c, 'e', 0.1, 0.5).points.find((p) => p.id === 'e')!.x).toBeGreaterThan(0.5);
    expect(movePoint(c, 'a', -1, -1).points[0]).toMatchObject({ x: 0, y: 0 });
  });

  test('a cubic handle is held inside its segment, so the segment stays monotone in x', () => {
    const c = moveHandle(mixed(), 'b', 'out', { x: 5, y: 2 });
    expect(c.points[1]!.out).toEqual({ x: 0.2, y: 2 }); // the segment from 0.3 to 0.5
    expect(() => checkCurve(c)).not.toThrow();
  });

  test('inserting on a line or a hold keeps the curve\'s values; deleting removes the point; the last one stays', () => {
    const c = mixed(), { curve, id } = insertPoint(c, 0.65);
    expect(curve.points.map((p) => p.id)).toEqual(['a', 'b', 'c', 'd', id, 'e']);
    expect(id).toBe('p1');
    for (const x of phases) expect(Math.abs(evaluateCurve(curve, x) - evaluateCurve(c, x))).toBeLessThan(1e-12);
    expect(() => insertPoint(c, 0.5)).toThrow('two points already share this x');
    expect(deletePoint(curve, id)).toEqual(c);
    expect(() => deletePoint(factoryShape('ramp'), 'p1')).not.toThrow();
    expect(() => deletePoint(deletePoint(factoryShape('ramp'), 'p1'), 'p2')).toThrow('at least one point');
  });

  test('normalize stretches the points to the domain; setSegment changes a segment; the four factory shapes', () => {
    const n = normalize(mixed());
    expect(Math.min(...n.points.map((p) => p.y))).toBe(0);
    expect(Math.max(...n.points.map((p) => p.y))).toBe(1);
    expect(setSegment(mixed(), 'e', 'power', { power: -3 }).points[4]).toMatchObject({ segment: 'power', power: -3 });
    expect(evaluateCurve(factoryShape('ramp'), 0.25)).toBeCloseTo(0.75, 12);
    expect(evaluateCurve(factoryShape('triangle'), 0.25)).toBeCloseTo(0.5, 12);
    expect([0.2, 0.7].map((x) => evaluateCurve(factoryShape('square', { domain: 'bipolar', rate: { hz: 2 } }), x))).toEqual([1, -1]);
    expect(evaluateCurve(factoryShape('duck'), 0)).toBe(0);
    expect(evaluateCurve(factoryShape('duck'), 0.8)).toBe(1);
  });

  test('history: undo and redo by committed gesture; a new commit drops what was undone', () => {
    const h = new CurveHistory(mixed()), first = h.current;
    const moved = h.commit(movePoint(first, 'b', 0.35, 0.5));
    const inverted = h.commit(invertY(moved));
    expect(h.undo()).toBe(moved);
    expect(h.undo()).toBe(first);
    expect(h.undo()).toBe(first);
    expect(h.redo()).toBe(moved);
    h.commit(reverseX(moved));
    expect(h.canRedo).toBe(false);
    expect(h.current).not.toBe(inverted);
  });
});
