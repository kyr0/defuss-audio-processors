import { describe, expect, test } from 'bun:test';
import { distortion } from '../../src/effects/distortion.ts';
import { same, SR } from '../dsp.ts';
import { expectFixture, fixture } from '../vital.ts';

const N = 6400;
/** A ramp from -1.5 to 1.5: the transfer curve's input, one value per sample. */
const ramp = Float32Array.from({ length: N }, (_, i) => -1.5 + (3 * i) / (N - 1));
const gain = (db: number) => 10 ** (db / 20);
const curve = async (type: number, drive: number, input = ramp) =>
  (await distortion.render({ sampleRate: SR, input: [input], params: { type, drive } }))[0]!;
/** Largest |y - f(x)| over the ramp, where `where(x)` holds (everywhere by default). */
const worst = (y: Float32Array, f: (x: number) => number, where?: (x: number) => boolean) =>
  Math.max(...Array.from(ramp, (x, i) => (!where || where(x) ? Math.abs(y[i]! - f(x)) : 0)));

describe('distortion (Vital port)', () => {
  // Vital's arithmetic in Vital's order with the futils polynomials (no libm): equal bit for bit.
  for (const name of ['soft_clip_sine', 'hard_clip_sine', 'linear_fold_sweep', 'sin_fold_sweep', 'bit_crush_noise',
    'down_sample_sweep', 'types_noise'])
    test(`${name}: equals Vital's output`, async () => {
      const f = fixture('effects/distortion', name);
      const y = await distortion.render({ sampleRate: SR, input: f.input!, params: f.json.params, events: f.json.events });
      await expectFixture(y, f, 0);
    });

  const drives = [-30, -12, 0, 12, 24, 30];

  test('soft clip is tanh(g x) within Vital rational fit, which tends to 1.0081 instead of 1', async () => {
    for (const drive of drives) {
      const y = await curve(0, drive);
      // Measured: at most 4.4e-4 from tanh while |g x| <= 6. Beyond, the fit dips by about 1e-4 near 6, then rises
      // past 1 toward the ratio of its leading coefficients, 0.8212 / 0.8146 = 1.00808 (1.0059 at g x = 60).
      expect(worst(y, (x) => Math.tanh(gain(drive) * x), (x) => Math.abs(gain(drive) * x) <= 6)).toBeLessThan(5e-4);
      expect(Math.max(...y.map(Math.abs))).toBeLessThan(1.00808);
    }
  });

  test('hard clip is g x clamped to [-1, 1]', async () => {
    // g comes from Vital's exp2 polynomial: measured within 2.8e-7 of the exact clamp.
    for (const drive of drives)
      expect(worst(await curve(1, drive), (x) => Math.max(-1, Math.min(1, gain(drive) * x)))).toBeLessThan(5e-7);
  });

  test('linear fold is a triangle of g x with period 4: g x within [-1, 1], folded back at +-1', async () => {
    // Measured up to 9.6e-6 at 30 dB, where g x reaches 47 and float32 keeps about 6 digits of the folded phase.
    const triangle = (v: number) => (2 / Math.PI) * Math.asin(Math.sin((Math.PI * v) / 2));
    for (const drive of drives) expect(worst(await curve(2, drive), (x) => triangle(gain(drive) * x))).toBeLessThan(2e-5);
  });

  test('sine fold is sin(pi g x / 2) within Vital parabolic sine', async () => {
    // futils::sin1 is a parabola refined once: measured at most 9.3e-4 from sin.
    for (const drive of drives)
      expect(worst(await curve(3, drive), (x) => Math.sin((Math.PI * gain(drive) * x) / 2))).toBeLessThan(1e-3);
  });

  test('bit crush rounds x to the nearest multiple of ((drive + 30) / 60)^2', async () => {
    // The step is computed in float32: measured within 3e-7 of the multiple of the exact step.
    for (const drive of drives) {
      const q = Math.max(((drive + 30) / 60) ** 2, 32 / 2 ** 31);
      expect(worst(await curve(4, drive), (x) => q * Math.round(x / q))).toBeLessThan(5e-7);
    }
  });

  test('down sample holds the first sample of a pair every P = max(0.99 / (1 - d)^2, 1) rate / 88200 pairs', async () => {
    const x = Float32Array.from({ length: 8192 }, (_, i) => -1 + (2 * i) / 8192); // every sample distinct
    for (const drive of [-30, -12, 0, 6, 12, 24, 29]) {
      const y = await curve(5, drive, x);
      const d = (drive + 30) / 60;
      const P = (Math.max(0.99 / (1 - d) ** 2, 1) * SR) / 88200;
      // The hold takes x at an even index, so it changes only on even samples; every update is a change.
      const updates: number[] = [];
      y.forEach((v, n) => {
        if (n === 0 ? v !== 0 : v !== y[n - 1]) updates.push(n);
      });
      for (const n of updates) expect({ n, held: y[n] }).toEqual({ n, held: x[n]! });
      expect(updates.every((n) => n % 2 === 0)).toBe(true);
      // The counter adds 1 per pair and drops by P per update: floor(pairs / P) updates, ceil or floor P pairs apart.
      // Below one pair (P 0.54 at -30 dB) the counter never falls below P again, so every pair updates.
      expect(updates.length).toBe(P < 1 ? 4096 : Math.floor(4096 / P));
      for (let k = 1; k < updates.length; k++) {
        const pairs = (updates[k]! - updates[k - 1]!) / 2;
        expect(pairs === Math.max(1, Math.floor(P)) || pairs === Math.ceil(P)).toBe(true);
      }
    }
  });

  test('a type or drive event takes effect at the next 64-sample boundary', async () => {
    const x = ramp.subarray(0, 512);
    const base = await distortion.render({ sampleRate: SR, input: [x] });
    for (const event of [{ frame: 100, param: 'drive', value: 12 }, { frame: 100, param: 'type', value: 1 }]) {
      const [moved] = await distortion.render({ sampleRate: SR, input: [x], events: [event] });
      expect(same(moved!.subarray(0, 128), base[0]!.subarray(0, 128))).toBe(true);
      expect(moved![128]).not.toBe(base[0]![128]);
    }
  });
});
