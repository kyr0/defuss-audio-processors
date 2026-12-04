import { describe, expect, test } from 'bun:test';
import { create, FFT, fft } from '../../src/analysis/fft.ts';
import { dft, noise } from '../dsp.ts';

describe('fft', () => {
  for (const size of [32, 96, 512, 1024, 2048, 4096])
    test(`size ${size}: forward equals a double-precision DFT, inverse(forward(x)) = size * x`, async () => {
      const t = await create(size);
      const x = noise(size, size, 0.5);
      t.time.set(x);
      const X = t.forward();
      const [re, im] = dft(x);
      const peak = Math.max(...re.map((r, k) => Math.hypot(r, im[k]!)));
      let err = Math.max(Math.abs(X[0]! - re[0]!), Math.abs(X[1]! - re[size / 2]!));
      for (let k = 1; k < size / 2; k++) err = Math.max(err, Math.abs(X[2 * k]! - re[k]!), Math.abs(X[2 * k + 1]! - im[k]!));
      expect(err / peak).toBeLessThan(1e-5);
      expect(t.time).toEqual(x); // forward keeps the input
      const spectrum = X.slice();
      const y = t.inverse();
      expect(t.spectrum).toEqual(spectrum); // inverse keeps the spectrum
      expect(Math.max(...y.map((v, i) => Math.abs(v / size - x[i]!)))).toBeLessThan(1e-6);
    });

  test('sizes PFFFT cannot transform are rejected', async () => {
    const module = await fft.load();
    for (const size of [0, 16, 100, 1.5, 2 ** 27]) expect(() => new FFT(module, size)).toThrow(RangeError);
  });
});
