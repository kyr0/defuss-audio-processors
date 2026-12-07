import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { arp } from '../../src/producers/arp.ts';
import { envelopePoints, parameterProducer, type EnvelopePoint } from '../../src/producers/parameter_producer.ts';
import { same, SR } from '../dsp.ts';

const f = Math.fround;
const ENVELOPE = 1;
type Events = { frame: number; param: string; value: number }[];
const render = (params: Record<string, number>, frames: number, events: Events = []) =>
  parameterProducer.render({ sampleRate: SR, frames, params, events }).then(([y]) => y!);

/** The header's envelope in double: the value in [0, 1] at loop phase x, from float parameters. */
function curve(points: readonly EnvelopePoint[], loop: number, x: number): number {
  const L = f(loop), t = points.map((p) => f(p.time)), y = points.map((p) => f(p.value)), m = points.length;
  if (m === 1) return y[0]!;
  const e: number[] = [];
  t.forEach((v, i) => e.push(Math.min(Math.max(v, i ? e[i - 1]! : 0), L)));
  if (x < e[0]!) x += L;
  let i = m - 1;
  while (i > 0 && x < e[i]!) i--;
  const ta = e[i]!, tb = i + 1 < m ? e[i + 1]! : L + e[0]!, k = 8 * f(points[i]!.curve ?? 0), u = (x - ta) / (tb - ta);
  const shape = Math.abs(k) < 1e-4 ? u : (1 - Math.exp(-k * u)) / (1 - Math.exp(-k));
  return y[i]! + (y[(i + 1) % m]! - y[i]!) * shape;
}
/** The range's values and the header's map of y onto it, quantized or not. */
function range(from: number, to: number, step: number) {
  const a = f(from), b = f(to), s = f(step), n = Math.floor(Math.abs(b - a) / s + 0.001) + 1;
  const value = (i: number) => f(b >= a ? Math.min(a + i * s, b) : Math.max(a - i * s, b));
  return {
    n, value,
    map: (y: number, quantize: boolean) => (quantize ? value(Math.min(Math.floor((Math.abs(b - a) * y) / s + 0.5), n - 1)) : f(a + (b - a) * y)),
    /** Distance of y from the nearest midpoint between two values, in steps: near 0 a rounding may go either way. */
    edge: (y: number) => { const r = (Math.abs(b - a) * y) / s; return Math.abs(r - Math.floor(r) - 0.5); },
  };
}
/** Loop phase at sample p for 120 bpm at 48 kHz from the start: p / B wrapped, B = 24,000 samples per beat. */
const B = 24000;
const phase = (p: number, loop: number) => { const x = p / B; return x - f(loop) * Math.floor(x / f(loop)); };

const TRIANGLE: EnvelopePoint[] = [{ time: 0, value: 0 }, { time: 2, value: 1 }];
const SHAPES: { name: string; loop: number; points: EnvelopePoint[] }[] = [
  { name: 'default triangle', loop: 4, points: TRIANGLE },
  { name: 'five curved segments', loop: 4, points: [{ time: 0, value: 0.1, curve: 1 }, { time: 0.7, value: 0.9, curve: -1 }, { time: 1.5, value: 0.3, curve: 0.5 }, { time: 2.25, value: 1, curve: -0.3 }, { time: 3, value: 0.6 }] },
  { name: 'a wrap before the first point, curved', loop: 3, points: [{ time: 1, value: 0.2, curve: 0.4 }, { time: 2.5, value: 0.8, curve: -0.7 }] },
  { name: 'a step: two points at one time', loop: 4, points: [{ time: 0, value: 0.2 }, { time: 1, value: 0.2 }, { time: 1, value: 0.9 }, { time: 3, value: 0.9, curve: 1 }] },
  { name: 'a point before its predecessor sits on it', loop: 4, points: [{ time: 0, value: 0 }, { time: 2, value: 1 }, { time: 1, value: 0.5, curve: -1 }] },
  { name: 'points past the loop sit on its end', loop: 2, points: [{ time: 0.5, value: 0 }, { time: 1.5, value: 1 }, { time: 7, value: 0.5 }] },
  { name: 'sixteen points', loop: 16, points: Array.from({ length: 16 }, (_, i) => ({ time: i * 0.9, value: (i * 7) % 16 / 15, curve: ((i % 5) - 2) / 2 })) },
];

// Requested 2026-12-07: "parameter_producer ... produces periodic numeric values in ranges ... arp is the default
// modulation_type ... can also be set to parametric_envelope - in which the parametric_envelope itself produces the
// values based on a defined curve over time", with a circuit breaker against a recursive producer and interpolator.
describe('parameter_producer', () => {
  test('arp mode, the default, is the arp module sample for sample', async () => {
    const cases: [Record<string, number>, Events][] = [
      [{}, []],
      [{ type: 10, from: 7, to: -5, step: 2, bpm: 140, division: 15 }, [{ frame: 9000, param: 'bpm', value: 97 }, { frame: 20000, param: 'type', value: 7 }]],
      [{ type: 13, to: 99, seed: 77, division: 17 }, [{ frame: 5000, param: 'restart', value: 1 }, { frame: 30000, param: 'seed', value: 4 }]],
      [{ type: 14, to: 12, step: 0.5, division: 4 }, [{ frame: 60000, param: 'division', value: 16 }]],
    ];
    for (const [params, events] of cases) {
      const [a] = await arp.render({ sampleRate: SR, frames: 4 * SR, params, events });
      const y = await render(params, 4 * SR, events);
      expect({ params, same: same(y, a!) }).toEqual({ params, same: true });
    }
  });

  test('the envelope follows its points, curves and loop: the double model per sample, quantize off', async () => {
    for (const { name, loop, points } of SHAPES) {
      const r = range(-2, 10, 1), frames = 2 * Math.ceil(loop * B) + 100;
      const y = await render({ modulationType: ENVELOPE, quantize: 0, bpm: 120, from: -2, to: 10, loop }, frames, envelopePoints(points));
      let worst = 0;
      for (let p = 0; p < frames; p++) worst = Math.max(worst, Math.abs(y[p]! - r.map(curve(points, loop, phase(p, loop)), false)));
      expect({ name, worst: worst < 2e-6 }).toEqual({ name, worst: true });
    }
  });

  test('the shapes in numbers: the default triangle, a step, a point set early, one point', async () => {
    const off = { modulationType: ENVELOPE, quantize: 0, bpm: 120 };
    const tri = await render({ ...off, from: 0, to: 1 }, 4 * B + 1);
    expect([tri[0], tri[B / 2], tri[B], tri[2 * B], tri[3 * B], tri[4 * B]]).toEqual([0, 0.25, 0.5, 1, 0.5, 0]);
    const step = await render({ ...off, from: 0, to: 1 }, 2 * B, envelopePoints(SHAPES[3]!.points));
    expect([step[B - 1], step[B]]).toEqual([f(0.2), f(0.9)]); // the jump on one sample
    const early = await render({ ...off, from: 0, to: 1 }, 3 * B, envelopePoints(SHAPES[4]!.points));
    expect(early[2 * B - 1]! > 0.999 && early[2 * B] === 0.5).toBe(true);
    const one = await render({ ...off, from: 3, to: 5, points: 1, point1Value: 0.25 }, SR);
    expect(one.every((v) => v === 3.5)).toBe(true);
    // a curve of 1 is fast first, -1 slow first, as the interpolator's glide and the site's chart draw it
    const fast = await render({ ...off, from: 0, to: 1, point1Curve: 1 }, B), slow = await render({ ...off, from: 0, to: 1, point1Curve: -1 }, B);
    const at = 0.5 * B, u = 0.25; // a quarter of the rising segment
    expect(Math.abs(fast[at]! - (1 - Math.exp(-8 * u)) / (1 - Math.exp(-8)))).toBeLessThan(1e-7);
    expect(Math.abs(slow[at]! - (1 - Math.exp(8 * u)) / (1 - Math.exp(8)))).toBeLessThan(1e-7);
  });

  test('quantize on (the default) outputs only values of the range, the nearest to the curve', async () => {
    for (const [from, to, step] of [[0, 3, 1], [3, 4, 1], [10, -2, 0.5], [0, 0.7, 0.1], [1, 1, 1]] as const) {
      const r = range(from, to, step), { loop, points } = SHAPES[1]!, frames = Math.ceil(loop * B);
      const y = await render({ modulationType: ENVELOPE, bpm: 120, from, to, step, loop }, frames, envelopePoints(points));
      const values = new Set(Array.from({ length: r.n }, (_, i) => r.value(i)));
      let off = 0, outside = 0;
      for (let p = 0; p < frames; p++) {
        const c = curve(points, loop, phase(p, loop));
        if (!values.has(y[p]!)) outside++;
        if (y[p] !== r.map(c, true) && r.edge(c) > 1e-9) off++;
      }
      expect({ from, to, step, outside, off }).toEqual({ from, to, step, outside: 0, off: 0 });
    }
    // 3..4 in steps of 1: the triangle plays 3 below its midpoint, 4 above, and nothing else
    const y = await render({ modulationType: ENVELOPE, bpm: 120, from: 3, to: 4 }, 4 * B);
    expect([...new Set(y)].sort()).toEqual([3, 4]);
  });

  test('a bpm or loop change keeps the phase; the clock does not drift', async () => {
    const loop = 4, { points } = SHAPES[1]!, at = 61000; // phase 2.541667 at 120 bpm
    const x0 = at / B;
    const bpm = await render({ modulationType: ENVELOPE, quantize: 0, bpm: 120 }, 3 * SR, [...envelopePoints(points), { frame: at, param: 'bpm', value: 60 }]);
    const shrink = await render({ modulationType: ENVELOPE, quantize: 0, bpm: 120 }, 3 * SR, [...envelopePoints(points), { frame: at, param: 'loop', value: 2 }]);
    let worst = 0;
    for (let p = at; p < 3 * SR; p++) {
      const x = x0 + (p - at) / (2 * B), w = x - loop * Math.floor(x / loop); // 60 bpm: a beat is 2 B
      worst = Math.max(worst, Math.abs(bpm[p]! - f(curve(points, loop, w) * 3)));
      const s0 = x0 - 2 * Math.floor(x0 / 2), s = s0 + (p - at) / B, v = s - 2 * Math.floor(s / 2); // wrapped into 2 beats
      worst = Math.max(worst, Math.abs(shrink[p]! - f(curve(points, 2, v) * 3)));
    }
    expect(worst).toBeLessThan(1e-6);
    // five minutes at 44.1 kHz in a loop of a 16th beat at 999 bpm: the phase at the end is the formula's
    const sampleRate = 44100, frames = 300 * sampleRate, beat = (sampleRate * 60) / f(999);
    const [long] = await parameterProducer.render({ sampleRate, frames, params: { modulationType: ENVELOPE, quantize: 0, bpm: 999, loop: 0.0625, to: 1 } });
    const end = frames - 1, x = end / beat, w = x - 0.0625 * Math.floor(x / 0.0625);
    expect(Math.abs(long![end]! - curve(TRIANGLE, 0.0625, w))).toBeLessThan(1e-5);
  }, 120_000);

  test('a restart starts both clocks on its sample; a mode switch finds the other mode where it would be', async () => {
    const params = { modulationType: ENVELOPE, quantize: 0, bpm: 133, type: 13, to: 9, loop: 3 }, at = 30001, frames = 4 * SR;
    const shape = envelopePoints(SHAPES[2]!.points);
    const restarted = await render(params, frames, [...shape, { frame: at, param: 'restart', value: 1 }]);
    const fresh = await render(params, frames - at, shape);
    expect(same(restarted.subarray(at), fresh)).toBe(true);
    const toArp = await render(params, frames, [...shape, { frame: at, param: 'modulationType', value: 0 }]);
    const asArp = await render({ ...params, modulationType: 0 }, frames, shape);
    const toEnvelope = await render({ ...params, modulationType: 0 }, frames, [...shape, { frame: at, param: 'modulationType', value: 1 }]);
    const asEnvelope = await render(params, frames, shape);
    expect([same(toArp.subarray(at), asArp.subarray(at)), same(toEnvelope.subarray(at), asEnvelope.subarray(at))]).toEqual([true, true]);
  });

  // The circuit breaker (requested 2026-12-07): a producer never contains or calls an interpolator, so the chain
  // producer -> interpolator stays one-way. The cores include nothing else.
  test('the cores include only c/dap.h and arp.h, and name no interpolator', async () => {
    for (const [file, includes] of [['parameter_producer.h', ['arp.h']], ['arp.h', ['../dap.h']]] as const) {
      const text = await Bun.file(join(import.meta.dir, '../../c/producers', file)).text();
      expect({ file, includes: [...text.matchAll(/^\s*#\s*include\s+"([^"]+)"/gm)].map((m) => m[1]) }).toEqual({ file, includes: [...includes] });
      const code = text.replace(/\/\*[\s\S]*?\*\//g, ''); // the header comment names the interpolator to explain this
      expect({ file, interpolator: /interpolator/i.test(code) }).toEqual({ file, interpolator: false });
    }
  });
});
