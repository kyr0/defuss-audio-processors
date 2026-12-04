import { describe, expect, test } from 'bun:test';
import { randomLfo } from '../../src/modulators/random_lfo.ts';
import { SR } from '../dsp.ts';
import { expectFixture, fixture } from '../vital.ts';

/** The inputs the recordings ran with (tools/vital-oracle/cases/modulators.cpp) where the spec's defaults, Vital's,
 * differ: a free-running rate. Every case here starts from them. */
const RECORDED = { frequency: 1, sync: 0 };

describe('random_lfo (Vital port)', () => {
  // Vital's draws (mt19937, libc++'s uniform float) and arithmetic in Vital's order; the keytrack note used here gave
  // the same powf in musl and Apple's libm: equal bit for bit.
  for (const name of ['perlin', 'hold', 'sin', 'lorenz', 'tempo', 'clock'])
    test(`${name}: equals Vital's output sample for sample`, async () => {
      const f = fixture('modulators/random_lfo', name);
      const { frames, params, events } = f.json;
      const y = await randomLfo.render({ sampleRate: SR, frames, params: { ...RECORDED, ...params }, events });
      await expectFixture(y, f, 0);
    });

  test('perlin, sampleAndHold and sinInterpolate stay in [0, 1]; stereo gives each channel its own values', async () => {
    for (const style of [0, 1, 2])
      for (const stereo of [0, 1]) {
        const [left, right] = await randomLfo.render({ sampleRate: SR, frames: 10 * SR, params: { ...RECORDED, frequency: 37, style, stereo, noteOn: 1 } });
        const inRange = [left!, right!].every((c) => c.every((v) => v >= 0 && v <= 1));
        const same = left!.every((v, i) => v === right![i]);
        expect({ style, stereo, inRange, same })
          .toEqual({ style, stereo, inRange: true, same: !stereo });
      }
  });

  test('sampleAndHold at 100 Hz changes 100 times a second, every 480 samples on average, near a block start', async () => {
    const [y] = await randomLfo.render({ sampleRate: SR, frames: SR, params: { ...RECORDED, frequency: 100, style: 1, noteOn: 1 } });
    const changes = [...y!.keys()].filter((n) => n > 0 && y![n] !== y![n - 1]);
    expect(changes.length).toBe(100);
    expect((changes.at(-1)! - changes[0]!) / (changes.length - 1)).toBeCloseTo(480, 0);
    // Vital divides the cycle's overshoot by a whole block's phase step, so a change lands on sample 1 or 2 of a block.
    expect(new Set(changes.map((n) => n % 64))).toEqual(new Set([1, 2]));
  });

  test('a seed event restarts the sequence: after it, a note-on plays what a fresh instance with that seed plays', async () => {
    const [moved] = await randomLfo.render({
      sampleRate: SR, frames: 8192, params: { ...RECORDED, frequency: 90 },
      events: [{ frame: 2048, param: 'seed', value: 5 }, { frame: 2048, param: 'noteOn', value: 1 }],
    });
    const [fresh] = await randomLfo.render({ sampleRate: SR, frames: 8192 - 2048, params: { ...RECORDED, frequency: 90, seed: 5, noteOn: 1 } });
    expect(moved!.subarray(2048)).toEqual(fresh!);
    const [other] = await randomLfo.render({ sampleRate: SR, frames: 8192 - 2048, params: { ...RECORDED, frequency: 90, seed: 6, noteOn: 1 } });
    expect(other).not.toEqual(fresh!);
  });

  test('with clockSync on, note-ons change nothing and the first block stays 0', async () => {
    const params = { ...RECORDED, frequency: 90, clockSync: 1 };
    const [plain] = await randomLfo.render({ sampleRate: SR, frames: 8192, params });
    const [noted] = await randomLfo.render({ sampleRate: SR, frames: 8192, params: { ...params, noteOn: 1 }, events: [{ frame: 3000, param: 'noteOn', value: 1 }] });
    expect(noted).toEqual(plain!);
    expect(plain!.subarray(0, 64).every((v) => v === 0)).toBe(true);
    expect(plain![64]).not.toBe(0);
  });

  test('a reset returns to the seeded initial state: a note-on after it plays what a fresh instance plays', async () => {
    const params = { ...RECORDED, frequency: 90, style: 2, stereo: 1, noteOn: 1 };
    const [left] = await randomLfo.render({
      sampleRate: SR, frames: 8192, params,
      events: [{ frame: 2048, reset: true }, { frame: 2048, param: 'noteOn', value: 1 }],
    });
    const [fresh] = await randomLfo.render({ sampleRate: SR, frames: 8192 - 2048, params });
    expect(left!.subarray(2048)).toEqual(fresh!);
  });
});
