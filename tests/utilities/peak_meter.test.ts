import { describe, expect, test } from 'bun:test';
import { createEngine } from '../../src/offline.ts';
import { RESET } from '../../src/spec.ts';
import { peakMeter } from '../../src/utilities/peak_meter.ts';
import { impulse, sine, SR } from '../dsp.ts';
import { expectFixture, fixture } from '../vital.ts';

/** The reading after each 64-sample block: the port updates it on the block's last sample. */
const perBlock = (y: Float32Array) => Float32Array.from({ length: y.length / 64 }, (_, k) => y[64 * k + 63]!);

describe('peak_meter (Vital port)', () => {
  // Vital's arithmetic in Vital's order, no libm call but sqrt (exact): equal bit for bit.
  for (const name of ['sine', 'noise', 'impulse', 'burst'])
    test(`${name}: every reading equals Vital's, block for block`, async () => {
      const f = fixture('utilities/peak_meter', name);
      const tail = (f.json.frames - f.input![0]!.length) / SR;
      const y = await peakMeter.render({ sampleRate: SR, input: f.input!, tail });
      await expectFixture(y.map(perBlock), f, 0);
    });

  test('readings change only on the last sample of each 64-sample block', async () => {
    // The impulse at frame 70 lies in block 1 (frames 64 to 127): its reading appears at 127 and holds to 190.
    const [peak] = await peakMeter.render({ sampleRate: SR, input: [impulse(256, 70), impulse(256, 70)] });
    expect([peak![62], peak![63], peak![126], peak![127], peak![190]]).toEqual([0, 0, 0, 1, 1]);
    expect(peak![191]).toBeLessThan(1);
  });

  test('a steady sine reads its amplitude as peak and amplitude / sqrt 2 as RMS', async () => {
    const x = sine(SR, 1000, 0.5);
    const [peak, , rms] = await peakMeter.render({ sampleRate: SR, input: [x, x] });
    // After 1 s (about 6 time constants) the 8096-sample window has settled; its ripple at 1 kHz stays below 1e-3.
    expect(Math.abs(rms![SR - 1]! - 0.5 / Math.SQRT2)).toBeLessThan(1e-3);
    expect(peak![SR - 1]!).toBeLessThanOrEqual(0.5);
    expect(peak![SR - 1]!).toBeGreaterThan(0.5 * Math.cos((Math.PI * 1000) / SR));
  });

  test('the peak decays with a time constant of 8096 samples', async () => {
    const [peak] = await peakMeter.render({ sampleRate: SR, input: [impulse(64 * 1000), impulse(64 * 1000)] });
    // Block k's reading is m^(64 k) with m = 8095/8096 rounded to float32 (time constant 8096 samples within 0.01%),
    // multiplied once per sample in float32: within 1e-5 of the exact power.
    const m = Math.fround(8095 / 8096);
    expect(Math.abs(-1 / Math.log(m) / 8096 - 1)).toBeLessThan(1e-4);
    for (const k of [10, 126, 500]) expect(Math.abs(peak![64 * k + 63]! / m ** (64 * k) - 1)).toBeLessThan(1e-5);
  });

  test('the remembered peak holds for 50,000 samples, then decays by 19999/20000 per sample', async () => {
    const frames = 64 * 800;
    const [, , , , memory] = await peakMeter.render({ sampleRate: SR, input: [impulse(frames), impulse(frames)] });
    // The hold counts whole blocks: blocks 1 to 781 have counted fewer than 50,000 samples (781 * 64 = 49,984).
    const m = Math.fround(19999 / 20000);
    expect(memory![64 * 782 - 1]).toBe(1);
    expect(Math.abs(memory![64 * 783 - 1]! / m ** 64 - 1)).toBeLessThan(1e-5);
    expect(Math.abs(memory![64 * 790 - 1]! / m ** (64 * 8) - 1)).toBeLessThan(1e-5);
  });

  test('a reset clears the readings on its sample', async () => {
    const x = sine(1024, 1000, 0.5);
    const y = await peakMeter.render({ sampleRate: SR, input: [x, x] });
    expect(y[0]![199]).toBeGreaterThan(0);
    const engine = createEngine(peakMeter.spec, await peakMeter.load(), SR, 2);
    engine.inputs.forEach((b) => b.set(x.subarray(0, 256)));
    engine.schedule(200, RESET, 0);
    engine.process(256);
    expect([engine.outputs[0]![199], engine.outputs[0]![200], engine.outputs[4]![200]]).toEqual([y[0]![199]!, 0, 0]);
  });
});
