import { describe, expect, test } from 'bun:test';
import { onepoleFilter } from '../../src/filters/onepole_filter.ts';
import { trapezoidalSvf } from '../../src/filters/trapezoidal_svf.ts';
import { biquadResponse, cookbook, db, impulse, noise, response, SR } from '../dsp.ts';
import { clickTests } from './clicks.ts';
import { glide } from './glide.ts';

const FREQS = [20, 50, 100, 200, 500, 1000, 2000, 4000, 8000, 12000, 16000, 20000];

describe('svf', () => {
  const modes = trapezoidalSvf.spec.params[0]!.values!;
  const cases = [
    { cutoff: 1000, q: Math.SQRT1_2, gain: 6 },
    { cutoff: 100, q: 4, gain: -12 },
    { cutoff: 9000, q: 0.5, gain: 18 },
  ];
  for (const [mode, name] of modes.entries())
    for (const c of cases)
      test(`${name} ${c.cutoff} Hz Q ${c.q.toFixed(2)} ${c.gain} dB equals the RBJ cookbook biquad`, async () => {
        const [ir] = await trapezoidalSvf.render({ sampleRate: SR, input: [impulse(SR)], params: { mode, ...c } });
        const [b, a] = cookbook(name, c.cutoff, c.q, c.gain);
        for (const hz of FREQS) {
          const [re, im] = response(ir!, hz);
          const [er, ei] = biquadResponse(b, a, hz);
          // VERIFIED requirement: the cookbook response in magnitude and phase, to float32 precision.
          expect(Math.hypot(re - er, im - ei)).toBeLessThan(2e-4 * Math.max(1, Math.hypot(er, ei)));
        }
      });

  test('a 20 Hz lowpass at Q 10 stays exact (direct-form biquads lose this in float32)', async () => {
    const [ir] = await trapezoidalSvf.render({ sampleRate: SR, input: [impulse(4 * SR)], params: { cutoff: 20, q: 10 } });
    const [b, a] = cookbook('lowpass', 20, 10, 0);
    for (const hz of [5, 20, 40]) expect(Math.abs(db(...response(ir!, hz)) - db(...biquadResponse(b, a, hz)))).toBeLessThan(0.01);
  });
});

describe('svf glides (c/filters/trapezoidal_svf.h)', () => {
  // Cutoff and Q glide in octaves, the gain in dB, each a one-pole of 10 ms (c/lib/smooth.h), and the coefficients
  // follow per sample. A bell in double precision, with the values of the float glides, follows the module within 1e-4
  // of its peak (measured 1.7e-6).
  test('a jump of cutoff, Q and gain at once glides, the coefficients per sample', async () => {
    const x = noise(8192, 2, 0.5), at = 1000;
    const [y] = await trapezoidalSvf.render({ sampleRate: SR, input: [x], params: { mode: 5, cutoff: 1000, q: Math.SQRT1_2, gain: 0 },
      events: [{ frame: at, param: 'cutoff', value: 5000 }, { frame: at, param: 'q', value: 4 }, { frame: at, param: 'gain', value: 12 }] });
    const n = x.length - at;
    const cutoff = glide(Math.log2(1000), Math.log2(5000), 0.01, 1e-4, n), q = glide(Math.log2(Math.fround(Math.SQRT1_2)), 2, 0.01, 1e-4, n);
    const gain = glide(0, 12, 0.01, 1e-3, n);
    let ic1 = 0, ic2 = 0, worst = 0, peak = 0;
    for (let i = 0; i < x.length; i++) {
      const [hz, qq, db] = i < at ? [1000, Math.SQRT1_2, 0] : [2 ** cutoff[i - at]!, 2 ** q[i - at]!, gain[i - at]!];
      const A = 10 ** (db / 40), g = Math.tan((Math.PI * hz) / SR), k = 1 / (qq * A);
      const a1 = 1 / (1 + g * (g + k)), a2 = g * a1, a3 = g * g * a1, m1 = k * (A * A - 1);
      const v3 = x[i]! - ic2, v1 = a1 * ic1 + a2 * v3, v2 = ic2 + a2 * ic1 + a3 * v3;
      ic1 = 2 * v1 - ic1;
      ic2 = 2 * v2 - ic2;
      const out = x[i]! + m1 * v1;
      worst = Math.max(worst, Math.abs(y![i]! - out));
      peak = Math.max(peak, Math.abs(out));
    }
    expect(worst / peak).toBeLessThan(1e-4);
  });

  clickTests(trapezoidalSvf, ['cutoff', 'q', 'gain']);
});

describe('onepole', () => {
  for (const [mode, name] of ['lowpass', 'highpass'].entries())
    test(`${name} equals the bilinear transform of the first-order prototype`, async () => {
      const cutoff = 700;
      const [ir] = await onepoleFilter.render({ sampleRate: SR, input: [impulse(SR)], params: { mode, cutoff } });
      const g = Math.tan((Math.PI * cutoff) / SR);
      // H(z) = g (1 + z^-1) / ((1 + g) + (g - 1) z^-1) for the lowpass; 1 - H for the highpass.
      const lp = (hz: number) => biquadResponse([g, g, 0], [1 + g, g - 1, 0], hz);
      for (const hz of FREQS) {
        const [re, im] = response(ir!, hz);
        const [lr, li] = lp(hz);
        const [er, ei] = mode === 0 ? [lr, li] : [1 - lr, -li];
        expect(Math.hypot(re - er, im - ei)).toBeLessThan(1e-4);
      }
    });
});
