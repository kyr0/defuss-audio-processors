import { describe, expect, test } from 'bun:test';
import { portamentoSlope } from '../../src/utilities/portamento_slope.ts';
import { SR } from '../dsp.ts';
import { expectFixture, fixture } from '../vital.ts';

/** Vital computes one value per 64-sample block; the port holds it from the block's first sample. */
const perBlock = (y: Float32Array) => Float32Array.from({ length: y.length / 64 }, (_, k) => y[64 * k]!);

describe('portamento_slope (Vital port)', () => {
  // Vital's arithmetic in Vital's order with the futils exp2 polynomial (no libm): equal bit for bit.
  for (const name of ['linear', 'curves', 'scale', 'legato', 'bypass'])
    test(`${name}: equals Vital's value in every block`, async () => {
      const f = fixture('utilities/portamento_slope', name);
      const { frames, params, events } = f.json;
      const [y] = await portamentoSlope.render({ sampleRate: SR, frames, params, events });
      // The value holds for the whole block.
      for (let k = 0; k < y!.length; k += 64) expect(y!.subarray(k, k + 64).every((v) => v === y![k])).toBe(true);
      await expectFixture([perBlock(y!)], f, 0);
    });

  test('a linear glide moves 64 / (time * rate) of the way per block and lands on the target', async () => {
    const time = 0.05; // 2400 samples: 37.5 blocks
    const [y] = await portamentoSlope.render({
      sampleRate: SR, frames: 64 * 40, params: { source: 48, target: 60, time, force: 1, noteOn: 1 },
    });
    // The position advances before the block's value is computed, so block k sits at (k + 1) 64 / 2400.
    for (const k of [0, 1, 10, 36])
      expect(Math.abs(y![64 * k]! - (48 + (12 * 64 * (k + 1)) / (time * SR)))).toBeLessThan(1e-4);
    expect(y![64 * 37]).toBe(60);
    expect(y![64 * 36]).toBeLessThan(60);
  });

  test('a positive slope starts fast, a negative one slow', async () => {
    const params = { source: 0, target: 1, time: 0.02, force: 1, noteOn: 1 };
    const render = async (slope: number) =>
      (await portamentoSlope.render({ sampleRate: SR, frames: 64 * 10, params: { ...params, slope } }))[0]!;
    const [fast, linear, slow] = [await render(4), await render(0), await render(-4)];
    const mid = 64 * 7; // position 0.53
    expect(fast[mid]!).toBeGreaterThan(linear[mid]!);
    expect(slow[mid]!).toBeLessThan(linear[mid]!);
  });

  test('a parameter event takes effect at the next 64-sample boundary', async () => {
    const [y] = await portamentoSlope.render({
      sampleRate: SR, frames: 256, events: [{ frame: 100, param: 'target', value: 72 }],
    });
    expect([y![100], y![127], y![128]]).toEqual([60, 60, 72]);
  });
});
