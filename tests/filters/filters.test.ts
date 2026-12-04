import { describe, expect, test } from 'bun:test';
import { onepoleFilter } from '../../src/filters/onepole_filter.ts';
import { trapezoidalSvf } from '../../src/filters/trapezoidal_svf.ts';
import { biquadResponse, cookbook, db, impulse, response, SR } from '../dsp.ts';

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
