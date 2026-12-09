// The distortion card's knobs (requested 2026-12-05: every distortion type with its own controls) set the module's
// drive through driveFor; these renders check that each knob means what its unit says.
import { describe, expect, test } from 'bun:test';
import { distortion } from '../../src/effects/distortion.ts';
import { driveFor, MODES } from '../../src/ui/distortion-modes.ts';

const SR = 48000;
const ramp = (n: number, from = -1, to = 1) => Float32Array.from({ length: n }, (_, i) => from + ((to - from) * i) / (n - 1));
const run = async (type: number, value: number, x: Float32Array) =>
  (await distortion.render({ sampleRate: SR, input: [x, x], params: { type, drive: driveFor(type, value), oversampling: 0 } }))[0]!; // 1x: the raw steps

describe('distortion card knobs', () => {
  test('bit crush at b bits leaves 2^b + 1 levels across a full-scale ramp', async () => {
    for (const bits of [2, 4, 8]) {
      const levels = new Set(await run(4, bits, ramp(SR))).size;
      expect(levels).toBe(2 ** bits + 1);
    }
  });

  test('down sample at f Hz refreshes its hold f times per second, within 2%', async () => {
    for (const rate of [500, 2000, 8000]) {
      const y = await run(5, rate, ramp(SR));
      let changes = 0;
      for (let i = 1; i < y.length; i++) if (y[i] !== y[i - 1]) changes++;
      expect(Math.abs(changes / rate - 1)).toBeLessThan(0.02);
    }
  });

  test('fold gain g is the module gain within 0.5%, measured through hard clip, which shares the drive gain', async () => {
    const x = new Float32Array(256).fill(0.01);
    for (const g of [1, 3, 10, 30]) {
      const [y] = await distortion.render({ sampleRate: SR, input: [x, x], params: { type: 1, drive: driveFor(2, g), oversampling: 0 } });
      expect(Math.abs(y![200]! / (0.01 * g) - 1)).toBeLessThan(0.005);
    }
  });

  test('every knob default converts into the module range', () => {
    for (const m of MODES) {
      const d = driveFor(m.type, m.amount.default);
      expect(d).toBeGreaterThanOrEqual(-30);
      expect(d).toBeLessThanOrEqual(30);
    }
  });
});
