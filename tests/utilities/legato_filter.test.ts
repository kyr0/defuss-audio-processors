import { describe, expect, test } from 'bun:test';
import { legatoFilter } from '../../src/utilities/legato_filter.ts';
import { SR } from '../dsp.ts';
import { expectFixture, fixture } from '../vital.ts';

const ON = 2, OFF = 5;
const passed = (y: Float32Array) => [...y.keys()].filter((i) => y[i] !== 0).map((i) => [i, y[i]]);

describe('legato_filter (Vital port)', () => {
  // Pure comparisons of trigger codes: equal sample for sample.
  for (const name of ['retrigger', 'legato'])
    test(`${name}: equals Vital's retriggers`, async () => {
      const f = fixture('utilities/legato_filter', name);
      const { frames, params, events } = f.json;
      const y = await legatoFilter.render({ sampleRate: SR, frames, params, events });
      await expectFixture(y, f, 0);
    });

  test('with legato on, a note-on after a note-on is dropped until another event passes', async () => {
    const trigger = (frame: number, value: number) => ({ frame, param: 'trigger', value });
    const [y] = await legatoFilter.render({
      sampleRate: SR, frames: 1000, params: { legato: 1 },
      events: [trigger(10, ON), trigger(20, ON), trigger(30, OFF), trigger(40, ON), trigger(41, ON)],
    });
    expect(passed(y!)).toEqual([[10, ON], [30, OFF], [40, ON]]);
  });

  test('triggers land on their own sample; a legato change waits for the next 64-sample boundary', async () => {
    const trigger = (frame: number, value: number) => ({ frame, param: 'trigger', value });
    const [y] = await legatoFilter.render({
      sampleRate: SR, frames: 256,
      events: [{ frame: 70, param: 'legato', value: 1 }, trigger(80, ON), trigger(90, ON), trigger(200, ON)],
    });
    // Legato is still off at 80 and 90 (block 64 to 127); from 128 on it drops the note-on at 200.
    expect(passed(y!)).toEqual([[80, ON], [90, ON]]);
  });
});
