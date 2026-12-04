import { describe, expect, test } from 'bun:test';
import { triggerRandom } from '../../src/modulators/trigger_random.ts';
import { SR } from '../dsp.ts';
import { expectFixture, fixture } from '../vital.ts';

/** Vital computes one value per 64-sample block; the port holds it from the block's first sample. */
const perBlock = (y: Float32Array) => Float32Array.from({ length: y.length / 64 }, (_, k) => y[64 * k]!);
const noteOns = (frames: number[]) => frames.map((frame) => ({ frame, param: 'noteOn', value: 1 }));

describe('trigger_random (Vital port)', () => {
  // Vital's draws: mt19937 through libc++'s uniform_real_distribution<float>, no libm: equal bit for bit.
  for (const name of ['seed0', 'seed42'])
    test(`${name}: equals Vital's value in every block`, async () => {
      const f = fixture('modulators/trigger_random', name);
      const { frames, params, events } = f.json;
      const [y] = await triggerRandom.render({ sampleRate: SR, frames, params, events });
      for (let k = 0; k < y!.length; k += 64) expect(y!.subarray(k, k + 64).every((v) => v === y![k])).toBe(true);
      await expectFixture([perBlock(y!)], f, 0);
    });

  test('1,000 note-ons draw values in [0, 1) with mean 0.5 and variance 1/12', async () => {
    const [y] = await triggerRandom.render({ sampleRate: SR, frames: 64 * 1000, events: noteOns(Array.from({ length: 1000 }, (_, k) => 64 * k)) });
    const values = perBlock(y!);
    const mean = values.reduce((a, v) => a + v, 0) / values.length;
    const variance = values.reduce((a, v) => a + (v - mean) ** 2, 0) / values.length;
    expect(values.every((v) => v >= 0 && v < 1)).toBe(true);
    expect(Math.abs(mean - 0.5)).toBeLessThan(0.03); // 3.3 standard errors of 0.0091
    expect(Math.abs(variance - 1 / 12)).toBeLessThan(0.01);
    expect(new Set(values).size).toBe(1000);
  });

  test('the value is 0 before the first note-on and changes at the next 64-sample boundary after one', async () => {
    const [y] = await triggerRandom.render({ sampleRate: SR, frames: 512, events: noteOns([100, 300]) });
    expect(y!.subarray(0, 128).every((v) => v === 0)).toBe(true);
    expect(y![128]).toBeGreaterThan(0);
    expect(y!.subarray(128, 320).every((v) => v === y![128])).toBe(true);
    expect(y![320]).not.toBe(y![128]);
  });

  test('the same seed gives the same values, another seed others', async () => {
    const run = async (seed: number) => perBlock((await triggerRandom.render({ sampleRate: SR, frames: 6400, params: { seed }, events: noteOns([0, 640, 1280, 3200]) }))[0]!);
    expect(await run(7)).toEqual(await run(7));
    expect(await run(8)).not.toEqual(await run(7));
  });

  test('a reset returns the value to 0 and restarts the sequence from the seed', async () => {
    const [y] = await triggerRandom.render({
      sampleRate: SR, frames: 2560, params: { noteOn: 1 },
      events: [...noteOns([640]), { frame: 1000, reset: true }, ...noteOns([2048])],
    });
    expect(y![640]).not.toBe(y![0]);
    expect(y!.subarray(1000, 2048).every((v) => v === 0)).toBe(true);
    expect(y![2048]).toBe(y![0]!);
  });
});
