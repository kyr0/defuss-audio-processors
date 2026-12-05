// The docs page's overload guard (site/audio.ts): the delay line card on groove peaks at 1.04 with its dry signal, and
// the volume reaches +6 dB, so the master can pass full scale (2026-12-05: crackle reported on that card).
import { expect, test } from 'bun:test';
import { guardCurve } from '../../site/audio.ts';

test('the guard passes levels up to -0.9 dBFS unchanged and never passes full scale for inputs up to +12 dB', () => {
  const curve = guardCurve(), n = curve.length;
  for (let i = 0; i < n; i++) {
    const x = 4 * (-1 + (2 * i) / (n - 1));
    if (Math.abs(x) <= 0.9) expect(Math.abs(curve[i]! - x)).toBeLessThan(1e-6);
    expect(Math.abs(curve[i]!)).toBeLessThanOrEqual(1);
    if (i) expect(curve[i]!).toBeGreaterThanOrEqual(curve[i - 1]!);
  }
});
