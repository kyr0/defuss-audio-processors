import { describe, expect, test } from 'bun:test';
import { createEngine } from '../../src/offline.ts';
import { decimator } from '../../src/filters/decimator.ts';
import { upsampler } from '../../src/filters/upsampler.ts';
import { RESET } from '../../src/spec.ts';
import { noise, response, same, sine, SR } from '../dsp.ts';

/** Amplitude of `hz` in `x`, whole cycles of every integer frequency when x is a second long. */
const level = (x: Float32Array, hz: number) => { const [re, im] = response(x, hz, SR); return 20 * Math.log10((2 * Math.hypot(re, im)) / x.length); };

// Vital's Upsampler repeats each sample (tests/fixtures/filters/upsampler records it); this port interpolates since
// 2026-12-07, when the repeated output aliased audibly at 4x and 8x (c/filters/upsampler.h).
describe('upsampler', () => {
  test('oversampling 0 passes the input through', async () => {
    const x = noise(1024, 3, 0.5);
    const [y] = await upsampler.render({ sampleRate: SR, input: [x], params: { oversampling: 0 } });
    expect(same(y!, x)).toBe(true);
  });

  test('the output depends only on every 2^oversampling-th input sample', async () => {
    const x = noise(1024, 3, 0.5);
    for (const oversampling of [1, 2, 3]) {
      const F = 2 ** oversampling, other = Float32Array.from(x, (v, n) => (n % F ? -v : v));
      const [a] = await upsampler.render({ sampleRate: SR, input: [x], params: { oversampling } });
      const [b] = await upsampler.render({ sampleRate: SR, input: [other], params: { oversampling } });
      expect({ F, same: same(a!, b!) }).toEqual({ F, same: true });
    }
  });

  // The low-rate signal is the input at every F-th frame: a tone below 0.45 of that rate comes out at its level and
  // every image of it at k 48 kHz / F +- f stays 90 dB below it (repetition left 6 to 24 dB).
  test('it interpolates a tone of the low-rate band without images', async () => {
    for (const [oversampling, hz] of [[1, 1000], [1, 9000], [2, 1000], [2, 4000], [3, 1000], [3, 2000]] as const) {
      const F = 2 ** oversampling;
      const [y] = await upsampler.render({ sampleRate: SR, input: [sine(2 * SR, hz, 0.5)], params: { oversampling } });
      const tail = y!.subarray(SR), tone = level(tail, hz);
      expect({ F, hz, tone: Math.abs(tone - 20 * Math.log10(0.5)) < 0.01 }).toEqual({ F, hz, tone: true });
      for (let k = 1; k < F; k++)
        for (const image of [(k * SR) / F - hz, (k * SR) / F + hz].filter((f) => f < SR / 2))
          expect({ F, hz, image, below: level(tail, image) < tone - 90 }).toEqual({ F, hz, image, below: true });
    }
  });

  test('a reset gives what a fresh instance gives for input that is silent before it', async () => {
    const x = noise(1024, 9, 0.5);
    for (const at of [101, 104]) {
      const engine = createEngine(upsampler.spec, await upsampler.load(), SR, 1, { oversampling: 3 });
      engine.schedule(at, RESET, 0);
      const out = new Float32Array(1024);
      for (let b = 0; b < 1024; b += 256) {
        engine.inputs[0]!.set(x.subarray(b, b + 256));
        engine.process(256);
        out.set(engine.outputs[0]!.subarray(0, 256), b);
      }
      const silent = x.slice();
      silent.fill(0, 0, at);
      const [fresh] = await upsampler.render({ sampleRate: SR, input: [silent], params: { oversampling: 3 } });
      expect({ at, same: same(out.subarray(at), fresh!.subarray(at)) }).toEqual({ at, same: true });
      if (at === 101) expect([...out.subarray(101, 104)]).toEqual([0, 0, 0]);
    }
  });

  test('oversampling takes effect at the next 64-sample boundary', async () => {
    const x = noise(512, 5, 0.5);
    const [y] = await upsampler.render({ sampleRate: SR, input: [x], events: [{ frame: 100, param: 'oversampling', value: 0 }] });
    expect(y![127] === x[127]).toBe(false);
    expect(same(y!.subarray(128), x.subarray(128))).toBe(true);
  });

  // The site's live oversampling card plays a decimator then an upsampler at one rate (site/demos.ts): the input band-
  // limited to the decimated rate, then interpolated back.
  test('after a decimator at the same factor a tone in the decimated band passes and one above it does not', async () => {
    for (const [oversampling, inside, outside] of [[1, 4000, 14000], [2, 1000, 9000], [3, 1000, 5000]] as const) {
      const F = 2 ** oversampling, run = async (hz: number) => {
        const [down] = await decimator.render({ sampleRate: SR, input: [sine(2 * SR, hz, 0.5)], params: { oversampling } });
        const [up] = await upsampler.render({ sampleRate: SR, input: [down!], params: { oversampling } });
        return up!.subarray(SR);
      };
      const pass = await run(inside), stop = await run(outside), tone = level(pass, inside);
      expect({ F, pass: Math.abs(tone - 20 * Math.log10(0.5)) < 0.05 }).toEqual({ F, pass: true });
      expect({ F, stop: level(stop, outside) < tone - 90 }).toEqual({ F, stop: true });
      for (let k = 1; k < F; k++)
        for (const image of [(k * SR) / F - inside, (k * SR) / F + inside].filter((f) => f < SR / 2))
          expect({ F, image, below: level(pass, image) < tone - 90 }).toEqual({ F, image, below: true });
    }
  });
});
