import { describe, expect, test } from 'bun:test';
import { decimator } from '../../src/filters/decimator.ts';
import { iirHalfbandDecimator } from '../../src/filters/iir_halfband_decimator.ts';
import { upsampler } from '../../src/filters/upsampler.ts';
import { noise, same, SR } from '../dsp.ts';
import { expectFixture, fixture } from '../vital.ts';

describe('upsampler (Vital port)', () => {
  // The recording feeds Vital every 2^oversampling-th input sample, the samples this port reads: equal bit for bit.
  for (const name of ['sine_2x', 'sweep_8x', 'switch'])
    test(`${name}: equals Vital's output frame for frame`, async () => {
      const f = fixture('filters/upsampler', name);
      const out = await upsampler.render({ sampleRate: SR, input: f.input!, params: f.json.params, events: f.json.events });
      await expectFixture(out, f, 0);
    });

  test('out[n] = x[F floor(n / F)] with F = 2^oversampling, and 0 passes the input through', async () => {
    const x = noise(1024, 3, 0.5);
    for (const oversampling of [0, 1, 2, 3]) {
      const F = 2 ** oversampling;
      const [y] = await upsampler.render({ sampleRate: SR, input: [x], params: { oversampling } });
      expect(same(y!, Float32Array.from(x, (_, n) => x[F * Math.floor(n / F)]!))).toBe(true);
    }
  });

  test('a reset off a group start gives 0 until the next group start, then the input again', async () => {
    const x = noise(512, 7, 0.5);
    const [y] = await upsampler.render({ sampleRate: SR, input: [x], params: { oversampling: 3 }, events: [{ frame: 101, reset: true }] });
    expect([y![100], y![101], y![103], y![104]]).toEqual([x[96]!, 0, 0, x[104]!]);
  });

  test('oversampling takes effect at the next 64-sample boundary', async () => {
    const x = noise(512, 5, 0.5);
    const [y] = await upsampler.render({ sampleRate: SR, input: [x], events: [{ frame: 100, param: 'oversampling', value: 0 }] });
    expect([y![126], y![127], y![128], y![129]]).toEqual([x[126]!, x[126]!, x[128]!, x[129]!]);
  });

  test("after a decimator at the same factor it delays the decimator's held output by one frame", async () => {
    const input = [noise(2048, 7, 0.5)];
    const cases = [
      [iirHalfbandDecimator, { sharp: 1 }, 1],
      [decimator, { oversampling: 3 }, 3],
    ] as const;
    for (const [down, params, oversampling] of cases) {
      const [held] = await down.render({ sampleRate: SR, input, params });
      const [up] = await upsampler.render({ sampleRate: SR, input: [held!], params: { oversampling } });
      expect(up![0]).toBe(0);
      expect(same(up!.subarray(1), held!.subarray(0, -1))).toBe(true);
    }
  });
});
