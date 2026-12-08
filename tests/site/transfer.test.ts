// The transfer views (site/transfer.ts) read a waveshaper's static curve from held levels
// (plans/2026-12-05_22-48_card-ux.md, decision 3 and M3).
import { describe, expect, test } from 'bun:test';
import { adaaSaturate } from '../../src/effects/adaa_saturate.ts';
import { clipper } from '../../src/effects/clipper.ts';
import { LEVELS, measureTransfer } from '../../src/ui/transfer.ts';
import { SR } from '../dsp.ts';

const worst = (out: Float64Array, f: (x: number) => number) => Math.max(...LEVELS.map((x, i) => Math.abs(out[i]! - f(x))));

describe('transfer views', () => {
  test("adaa_saturate's tanh shape reads as tanh, and its output and mix as the header defines them", async () => {
    expect(worst(await measureTransfer(adaaSaturate, { shape: 0, drive: 0 }, SR), Math.tanh)).toBeLessThan(1e-4);
    // mix 0.5 at -6 dB output: half the input plus half of tanh at half the level
    const g = 10 ** (-6 / 20);
    expect(worst(await measureTransfer(adaaSaturate, { shape: 0, drive: 0, output: -6, mix: 0.5 }, SR), (x) => 0.5 * x + 0.5 * g * Math.tanh(x))).toBeLessThan(1e-4);
  });

  test('the clipper at its defaults reads as a clamp at full scale', async () => {
    expect(worst(await measureTransfer(clipper, {}, SR), (x) => Math.max(-1, Math.min(1, x)))).toBeLessThan(1e-3);
  });
});
