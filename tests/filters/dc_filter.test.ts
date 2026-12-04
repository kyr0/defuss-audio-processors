import { describe, expect, test } from 'bun:test';
import { dcFilter } from '../../src/filters/dc_filter.ts';
import { SR } from '../dsp.ts';
import { expectFixture, fixture } from '../vital.ts';

describe('dc_filter (Vital port)', () => {
  // Same operations in the same order as Vital, without fused multiply-adds on either side: equal bit for bit.
  for (const name of ['step', 'noise', 'impulse'])
    test(`${name}: equals Vital's output`, async () => {
      const f = fixture('filters/dc_filter', name);
      await expectFixture(await dcFilter.render({ sampleRate: SR, input: f.input! }), f, 0);
    });

  test('a step decays with a one-second time constant, within the float32 rounding of the coefficient', async () => {
    // c = 1 - 1/48000 rounds to float32 by up to 3e-8, which compounds over 48,000 samples to about 0.15%.
    const [y] = await dcFilter.render({ sampleRate: SR, input: [new Float32Array(SR).fill(1)] });
    expect(Math.abs(y![SR - 1]! / Math.exp(-1) - 1)).toBeLessThan(2e-3);
  });
});
