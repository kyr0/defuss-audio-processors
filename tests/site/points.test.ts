import { describe, expect, test } from 'bun:test';
import { envelopePoints, parameterProducer } from '../../src/producers/parameter_producer.ts';
import { envelopeAt, mapped, placed, rangeValues, type Point } from '../../src/ui/points.ts';

const SR = 48000, BPM = 120, BEAT = (SR * 60) / BPM;

/** Two loops of the module's envelope at 120 bpm. */
const render = async (points: Point[], params: Record<string, number>, loop = 4) =>
  (await parameterProducer.render({ sampleRate: SR, frames: Math.round(2 * loop * BEAT), params: { modulationType: 1, bpm: BPM, loop, ...params }, events: envelopePoints(points) }))[0]!;

// Requested 2026-12-07: the parametric envelope's editor draws what the module plays (site/points.ts).
describe('the envelope editor model', () => {
  const sets: [string, Point[], number][] = [
    ['the default triangle', [{ time: 0, value: 0, curve: 0 }, { time: 2, value: 1, curve: 0 }], 4],
    ['curved segments and a wrap before the first point', [{ time: 0.5, value: 0.2, curve: 0.7 }, { time: 1.5, value: 0.9, curve: -0.4 }, { time: 3, value: 0.1, curve: 1 }], 4],
    ['a step, a point before its predecessor, a point past the loop', [{ time: 0, value: 0, curve: 0 }, { time: 1, value: 0.3, curve: 0 }, { time: 1, value: 0.8, curve: -1 }, { time: 0.5, value: 0.6, curve: 0.2 }, { time: 9, value: 1, curve: 0 }], 3],
    ['one point', [{ time: 1, value: 0.4, curve: 0 }], 2],
  ];
  test('equals the module, quantize off, on every sample of two loops', async () => {
    for (const [name, points, loop] of sets) {
      const y = await render(points, { from: -2, to: 10, quantize: 0 }, loop);
      let worst = 0;
      for (let i = 0; i < y.length; i++) worst = Math.max(worst, Math.abs(y[i]! - mapped(envelopeAt(points, loop, i / BEAT), -2, 10, 1, false)));
      expect({ name, close: worst < 2e-5 }).toEqual({ name, close: true });
    }
  });

  test('quantized, it plays the range value the model picks, except next to a midpoint', async () => {
    const points = sets[1]![1];
    const y = await render(points, { from: 48, to: 72, step: 7, quantize: 1 });
    expect(new Set(y)).toEqual(new Set(rangeValues(48, 72, 7)));
    let differ = 0;
    for (let i = 0; i < y.length; i++) if (y[i] !== mapped(envelopeAt(points, 4, i / BEAT), 48, 72, 7, true)) differ++;
    expect(differ).toBeLessThan(10);
  });

  test('points sit in order within the loop; the range never passes its end', () => {
    expect(placed([{ time: 2, value: 0, curve: 0 }, { time: 1, value: 0, curve: 0 }, { time: 9, value: 0, curve: 0 }], 4)).toEqual([2, 2, 4]);
    expect(rangeValues(3, 4, 1)).toEqual([3, 4]);
    expect(rangeValues(1, 1, 1)).toEqual([1]);
    expect(rangeValues(48, 72, 7)).toEqual([48, 55, 62, 69]);
    expect(rangeValues(4, 3, 1)).toEqual([4, 3]);
  });
});
