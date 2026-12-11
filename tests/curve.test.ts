/** The editable curve (plans/01-existing-processors-20261210-bfd26955.md A2, "Curve document" and "Release checks"):
 * its evaluator against the segment formulas and the shipped volume_shaper, its baked tables against the evaluator,
 * and its playback on the musical clock across a seek, a tempo change and a loop. */
import { describe, expect, test } from 'bun:test';
import { MusicalClock, TempoMap } from '../src/clock.ts';
import { bakeCurve, checkCurve, curveShape, curveSignal, envelopeCurve, envelopeOf, evaluateCurve, lookupCurve, type Curve, type CurvePoint, type Envelope } from '../src/curve.ts';
import { envelopePoints, parameterProducer } from '../src/producers/parameter_producer.ts';
import { customShape, volumeShaper } from '../src/effects/volume_shaper.ts';

const SR = 48000;
const curve = (points: CurvePoint[], rest: Partial<Curve> = {}): Curve =>
  ({ format: 'defuss-curve', version: 1, domain: 'unipolar', rate: { beats: 1 }, points, ...rest });
const pt = (id: string, x: number, y: number, rest: Partial<CurvePoint> = {}): CurvePoint => ({ id, x, y, segment: 'line', ...rest });

describe('evaluateCurve', () => {
  test('lines, holds and the wrap segment from the last point to the first', () => {
    const c = curve([pt('a', 0.25, 0), pt('b', 0.5, 1, { segment: 'hold' }), pt('c', 0.75, 0.5)]);
    expect(evaluateCurve(c, 0.375)).toBe(0.5);
    expect(evaluateCurve(c, 0.6)).toBe(1);
    // from c (0.75, 0.5) across the cycle's end to a (1.25, 0): halfway at phase 0
    expect(evaluateCurve(c, 0)).toBeCloseTo(0.25, 15);
    expect(evaluateCurve(c, 1.375)).toBe(evaluateCurve(c, 0.375));
  });

  test('two points on one x are a step whose own phase takes the later value', () => {
    const c = curve([pt('a', 0, 1), pt('b', 0.5, 1), pt('c', 0.5, 0), pt('d', 1, 0)]);
    expect(evaluateCurve(c, 0.5 - 1e-12)).toBe(1);
    expect(evaluateCurve(c, 0.5)).toBe(0);
    expect(evaluateCurve(c, 0)).toBe(1);
  });

  test('a power segment bends t by expm1(p t) / expm1(p), after a half-sine ease when smooth', () => {
    const c = curve([pt('a', 0, 0, { segment: 'power', power: 3 }), pt('b', 0.5, 1, { segment: 'power', power: -2, smooth: true })]);
    expect(evaluateCurve(c, 0.25)).toBeCloseTo(Math.expm1(1.5) / Math.expm1(3), 14);
    const h = (1 - Math.cos(Math.PI * 0.5)) / 2;
    expect(evaluateCurve(c, 0.75)).toBeCloseTo(1 - Math.expm1(-2 * h) / Math.expm1(-2), 14);
  });

  test('a cubic segment solves its x for the phase and returns its y', () => {
    // handles relative to their points: (0, 0) out to (0.4, 0); (end - 0.1, 1) in to (end, 1)
    const end = 0.999999;
    const c = curve([pt('a', 0, 0, { segment: 'cubic', out: { x: 0.4, y: 0 } }), pt('b', end, 1, { in: { x: -0.1, y: 0 } })]);
    for (const u of [0.1, 0.37, 0.5, 0.9]) {
      const x = 3 * (1 - u) ** 2 * u * 0.4 + 3 * (1 - u) * u * u * (end - 0.1) + u ** 3 * end;
      const y = 3 * (1 - u) * u * u + u ** 3;
      expect(evaluateCurve(c, x)).toBeCloseTo(y, 12);
    }
  });

  test('round-trips a v1 power curve: the shipped volume_shaper plays the same levels', async () => {
    for (const smooth of [false, true]) {
      const shape = [{ x: 0.1, y: 0.2, power: 3 }, { x: 0.5, y: 0.9, power: -4 }, { x: 0.8, y: 0.4, power: 0 }];
      const c = curve(shape.map((p, i) => pt(`p${i}`, p.x, p.y, { segment: 'power', power: p.power, smooth })));
      // 120 BPM, division 1/16: a cycle of exactly 6,000 samples; depth 1 plays the level itself on a DC input
      const [out] = await volumeShaper.render({
        sampleRate: SR, input: [new Float32Array(12000).fill(1)],
        params: { bpm: 120, division: 0, depth: 1 }, events: customShape(shape, 0, smooth),
      });
      let worst = 0;
      for (let n = 0; n < 12000; n++) worst = Math.max(worst, Math.abs(out![n]! - evaluateCurve(c, (n % 6000) / 6000)));
      expect(worst).toBeLessThan(2e-6);
    }
  });
});

describe('checkCurve', () => {
  const bad: [string, Curve][] = [
    ['unordered points', curve([pt('a', 0.5, 0), pt('b', 0.25, 1)])],
    ['three points on one x', curve([pt('a', 0.5, 0), pt('b', 0.5, 1), pt('c', 0.5, 0)])],
    ['a value outside the domain', curve([pt('a', 0, 1.5)])],
    ['a duplicate id', curve([pt('a', 0, 0), pt('a', 0.5, 1)])],
    ['a power beyond 20', curve([pt('a', 0, 0, { segment: 'power', power: 21 })])],
    ['a handle that turns back in x', curve([pt('a', 0, 0, { segment: 'cubic', out: { x: 0.6, y: 0 } }), pt('b', 0.5, 1, { in: { x: 0, y: 0 } })])],
    ['no points', curve([])],
    ['a rate of 0 beats', curve([pt('a', 0, 0)], { rate: { beats: 0 } })],
  ];
  for (const [name, c] of bad) test(`rejects ${name}`, () => expect(() => checkCurve(c)).toThrow(RangeError));

  test('a bipolar curve takes values down to -1, and a saved curve reads back equal', () => {
    const c = curve([pt('a', 0, -1, { segment: 'cubic' }), pt('b', 0.5, 1)], { domain: 'bipolar', phase: 0.25 });
    expect(checkCurve(JSON.parse(JSON.stringify(c)))).toEqual(c);
  });
});

describe('bakeCurve', () => {
  const c = curve([
    pt('a', 0, 0, { segment: 'power', power: 6, smooth: true }), pt('b', 0.3, 1, { segment: 'cubic', out: { x: 0.05, y: 0.4 } }),
    pt('c', 0.6, 0.2, { in: { x: -0.2, y: -0.3 } }), pt('d', 0.8, 0.7, { segment: 'hold' }), pt('e', 0.8, 0.1, { segment: 'power', power: -9 }),
  ]);

  for (const maxError of [1e-3, 1e-5]) {
    test(`tables stay within ${maxError} of the evaluator, and steps stay exact`, () => {
      const baked = bakeCurve(c, maxError);
      let worst = 0;
      for (let i = 0; i < 100000; i++) worst = Math.max(worst, Math.abs(lookupCurve(baked, i / 100000) - evaluateCurve(c, i / 100000)));
      expect(worst).toBeLessThanOrEqual(maxError);
      expect(lookupCurve(baked, 0.8 - 1e-9)).toBeCloseTo(0.7, 6);
      expect(lookupCurve(baked, 0.8)).toBe(Math.fround(0.1));
    });
  }

  test('reports a curve the budget cannot hold', () => {
    expect(() => bakeCurve(c, 1e-9, 256)).toThrow(RangeError);
  });
});

describe('curveSignal', () => {
  test('plays on the clock at its phase across a seek, a tempo change and a loop', () => {
    const c = curve([pt('a', 0, 0, { segment: 'power', power: 4 }), pt('b', 0.7, 1), pt('c', 0.9, 0.3)], { rate: { beats: 2 }, phase: 0.1 });
    const baked = bakeCurve(c, 1e-4);
    const clock = new MusicalClock(SR, new TempoMap([{ beat: 0, bpm: 128 }]));
    clock.schedule({ frame: 0, kind: 'play' });
    clock.schedule({ frame: 20000, kind: 'seek', beat: 7.3 });
    clock.schedule({ frame: 50000, kind: 'tempo', tempo: new TempoMap([{ beat: 0, bpm: 90, slope: 1 }]) });
    clock.schedule({ frame: 60000, kind: 'loop', loop: { start: 9, end: 11.5 } });
    const frames = 4 * SR, signal = new Float32Array(frames), reference = new Float64Array(frames);
    for (let at = 0; at < frames; at += 300) {
      const spans = clock.advance(Math.min(300, frames - at));
      curveSignal(baked, spans, signal.subarray(at), at);
      for (const s of spans) for (let f = s.frame; f < s.frame + s.frames; f++) reference[f] = evaluateCurve(c, clock.beatAt(s, f) / 2 + 0.1);
    }
    let worst = 0;
    for (let f = 0; f < frames; f++) worst = Math.max(worst, Math.abs(signal[f]! - reference[f]!));
    expect(worst).toBeLessThanOrEqual(1e-4 + 1e-7);
    // the seek lands on its frame: beat 7.3 is phase 0.75 of the 2-beat cycle, plus 0.1
    expect(signal[20000]).toBeCloseTo(evaluateCurve(c, 0.75), 4);
  });
});

describe('curveShape: a curve as the modules\' custom shape (plans/01 A2)', () => {
  /** A hold with a step after it, a line, a cubic with handles and a power bend; the wrap segment is a line. */
  const mixed = checkCurve(curve([
    pt('a', 0.05, 0.3, { segment: 'hold' }),
    pt('b', 0.2, 0.8, { segment: 'line' }),
    pt('c', 0.4, 0.2, { segment: 'cubic', out: { x: 0.1, y: 0.9 } }),
    pt('d', 0.7, 0.6, { segment: 'power', power: -5, in: { x: -0.05, y: -0.4 } }),
    pt('e', 0.9, 1, { segment: 'line' }),
  ]));
  test('volume_shaper plays the converted curve within maxError of it, away from its step', async () => {
    const { points, smooth } = curveShape(mixed, 1e-3);
    expect(smooth).toBe(false);
    expect(points.length).toBeLessThanOrEqual(100);
    // 120 BPM, division 1/16: a cycle of 6,000 samples; depth 1 plays the level itself on a DC input; the shortest edge
    const [out] = await volumeShaper.render({ sampleRate: SR, input: [new Float32Array(12000).fill(1)], params: { bpm: 120, division: 0, depth: 1, edge: 0.0005 }, events: customShape(points, 0, smooth) });
    let worst = 0;
    for (let n = 0; n < 12000; n++) {
      const phase = (n % 6000) / 6000;
      if (Math.abs(phase - 0.2) < 0.01) continue; // the hold's step, which edge softens over 24 samples
      worst = Math.max(worst, Math.abs(out![n]! - evaluateCurve(mixed, phase)));
    }
    expect(worst).toBeLessThan(1e-3 + 2e-6);
  });
  test('power segments that share their smoothing map exactly, one point each; a bipolar curve and one past 100 points are refused', () => {
    const p = checkCurve(curve([pt('a', 0, 0.2, { segment: 'power', power: 3, smooth: true }), pt('b', 0.5, 0.9, { segment: 'power', power: -2, smooth: true })]));
    expect(curveShape(p)).toEqual({ points: [{ x: 0, y: 0.2, power: 3 }, { x: 0.5, y: 0.9, power: -2 }], smooth: true });
    expect(() => curveShape(checkCurve(curve([pt('a', 0, -0.5)], { domain: 'bipolar' })))).toThrow('unipolar');
    expect(() => curveShape(mixed, 1e-9)).toThrow('more than 100 points');
  });
});

// plans/01 A2: "preserve 16-point curve/arp, migrate editor via a lossless adapter"
describe('parameter_producer envelopes as curves', () => {
  const envelope: Envelope = { loop: 4, points: [
    { time: 0, value: 0.1, curve: 0.5 }, { time: 0.75, value: 0.9, curve: -1 }, { time: 1.5, value: 0.4 },
    { time: 2, value: 0.4 }, { time: 2, value: 1, curve: 0.25 }, { time: 3.5, value: 0.2, curve: -0.3 },
  ] };
  test('the module plays what the converted curve draws: within 1e-6 at every sample of two loops', async () => {
    const rate = 48000, bpm = 120, frames = Math.round((2 * envelope.loop * 60 / bpm) * rate);
    const params = { modulationType: 1, from: 0, to: 1, step: 1e-6, quantize: 0, bpm, loop: envelope.loop };
    const [y] = await parameterProducer.render({ sampleRate: rate, frames, params, events: envelopePoints(envelope.points) });
    const curve = envelopeCurve(envelope);
    let worst = 0;
    for (let n = 0; n < frames; n++) {
      const beat = (n / rate) * (bpm / 60), phase = (beat / envelope.loop) % 1;
      if (Math.abs(phase * envelope.loop - 2) < 1e-3) continue; // the step at beat 2: one sample either side
      worst = Math.max(worst, Math.abs(y![n]! - evaluateCurve(curve, phase)));
    }
    expect(worst).toBeLessThan(1e-6);
  });
  test('envelopeOf gives the points back exactly, curves and the step included', () => {
    const back = envelopeOf(envelopeCurve(envelope));
    expect(back.loop).toBe(4);
    expect(back.points).toEqual(envelope.points.map((p) => ({ time: p.time, value: p.value, curve: p.curve ?? 0 })));
  });
  test('a point between two others on its time is left out, as the module never plays it; points set early sit on their predecessor', () => {
    const c = envelopeCurve({ loop: 4, points: [{ time: 0, value: 0 }, { time: 4, value: 1 }, { time: 4, value: 0.5 }, { time: 4, value: 0 }, { time: 1, value: 0.3 }] });
    expect(c.points.map((p) => [p.id, p.x])).toEqual([['p1', 0], ['p2', 1], ['p5', 1]]);
  });
  test('a cubic or a steep power is cut into pieces within the error; past 16 points, in Hz or bipolar it throws', () => {
    const cubic = checkCurve({ format: 'defuss-curve', version: 1, domain: 'unipolar', rate: { beats: 2 }, points: [
      { id: 'a', x: 0, y: 0, segment: 'cubic', out: { x: 0.1, y: 0.5 } }, { id: 'b', x: 0.5, y: 1, segment: 'power', power: 10 } ] });
    const env = envelopeOf(cubic, 0.02);
    expect(env.points.length).toBeLessThanOrEqual(16);
    const back = envelopeCurve(env);
    for (let k = 0; k < 400; k++) expect(Math.abs(evaluateCurve(back, k / 400) - evaluateCurve(cubic, k / 400))).toBeLessThan(0.02 + 1e-9);
    expect(() => envelopeOf(cubic, 1e-6)).toThrow(/16 points/);
    expect(() => envelopeOf({ ...cubic, rate: { hz: 1 } })).toThrow(/beats/);
    expect(() => envelopeOf({ ...cubic, domain: 'bipolar' })).toThrow(/unipolar/);
  });
});

