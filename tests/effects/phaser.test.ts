import { describe, expect, test } from 'bun:test';
import { phaser } from '../../src/effects/phaser.ts';
import { db, impulse, response, SR } from '../dsp.ts';
import { expectFixture, fixture } from '../vital.ts';

// The stage model of tests/filters/phaser_filter.test.ts: g from Vital's table (read at 2048 / 2047 times the ratio),
// and the frequencies where n allpass stages turn an odd (notch) or even (peak) multiple of pi.
function stageG(note: number, sampleRate = SR): number {
  const ratio = (Math.min((440 * 2 ** ((note - 69) / 12)) / sampleRate, 1) * 2048) / 2047;
  const w = Math.PI * ratio;
  const c = Math.tan(Math.min(0.499 * Math.PI, w / (w + 1)));
  return c / (1 - c);
}
function crossings(n: number, g: number, odd: boolean, sampleRate = SR): number[] {
  const hz: number[] = [];
  for (let k = odd ? 1 : 2; k < n; k += 2) hz.push((sampleRate / Math.PI) * Math.atan(g / Math.tan((k * Math.PI) / (2 * n))));
  return hz;
}

describe('phaser (Vital port)', () => {
  test("sweep: equals Vital's output", async () => {
    const f = fixture('effects/phaser', 'sweep');
    await expectFixture(await phaser.render({ sampleRate: SR, input: f.input!, params: f.json.params, events: f.json.events }), f, 0);
  });

  test("noise: equals Vital's output within the libm differences", async () => {
    // The fast LFO sweeps the cutoff across many values, and on some of them musl's powf (the cutoff's frequency) or
    // tanf (the coefficient table) rounds differently from Apple's libm that the oracle links. Measured: 6.0e-7 at
    // most, from frame 1280; the same C core compiled natively with Apple's libm equals the recording bit for bit.
    const f = fixture('effects/phaser', 'noise');
    await expectFixture(await phaser.render({ sampleRate: SR, input: f.input!, params: f.json.params, events: f.json.events }), f, 2e-6);
  });

  // With the LFO stopped (rate 0, phase 0) the left channel's phase is +phaseOffset / 2 of a cycle and the right's
  // -phaseOffset / 2; the triangle is symmetric, so both sit at modulation 2 phaseOffset - 1 and the cutoff at
  // center + (2 phaseOffset - 1) modDepth. Depth and offset ramp in over the first block; the impulse comes after.
  for (const phaseOffset of [0, 0.25, 0.5, 0.75])
    test(`a stopped LFO at phase offset ${phaseOffset}: four notches and three peaks at the swept cutoff`, async () => {
      const [center, modDepth] = [72, 12];
      const x = impulse(16384, 256);
      const out = await phaser.render({
        sampleRate: SR, input: [x, x], params: { mix: 1, rate: 0, feedback: 0, center, modDepth, phaseOffset, blend: 1 },
      });
      const g = stageG(center + (2 * phaseOffset - 1) * modDepth);
      for (const y of out) {
        const h = y.subarray(256);
        for (const hz of crossings(8, g, true)) expect(db(...response(h, hz))).toBeLessThan(-100);
        for (const hz of crossings(8, g, false)) expect(Math.abs(db(...response(h, hz)))).toBeLessThan(0.01);
      }
    });

  test("phase offset 1 keeps Vital's fold quirk: the right channel's phase 2^31 reads modulation -3", async () => {
    // Left: +2^31 saturates to 2^31 - 1, modulation 1 - 2^-30. Right: -2^31 is the most negative integer, which the
    // triangle's negation leaves negative: modulation -3.
    const x = impulse(16384, 256);
    const [l, r] = await phaser.render({
      sampleRate: SR, input: [x, x], params: { mix: 1, rate: 0, feedback: 0, center: 72, modDepth: 12, phaseOffset: 1, blend: 0 },
    });
    for (const [y, note] of [[l!, 84], [r!, 36]] as const)
      for (const hz of crossings(4, stageG(note), true)) expect(db(...response(y.subarray(256), hz))).toBeLessThan(-100);
  });

  test('mix 0 passes the input unchanged', async () => {
    const x = impulse(1024, 300);
    const [l, r] = await phaser.render({ sampleRate: SR, input: [x, x], params: { mix: 0 } });
    expect([l![300], r![300], l![301]]).toEqual([1, 1, 0]);
  });
});
