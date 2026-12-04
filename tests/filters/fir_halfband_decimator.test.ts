import { describe, expect, test } from 'bun:test';
import { createEngine } from '../../src/offline.ts';
import { firHalfbandDecimator } from '../../src/filters/fir_halfband_decimator.ts';
import { RESET } from '../../src/spec.ts';
import { noise, response, same, sine, SR } from '../dsp.ts';
import { expectFixture, fixture } from '../vital.ts';

/** The decimated stream: frame 2m + 1 of the held output carries y[m]. */
const decimated = (y: Float32Array) => Float32Array.from({ length: y.length >> 1 }, (_, m) => y[2 * m + 1]!);

const HALF = [
  0.000088228877315364, 0.000487010018128278, 0.000852264975437944, -0.001283563593466774, -0.010130591831925894,
  -0.025688727779244691, -0.036346596505004387, -0.024088355516718698, 0.012246773417129486, 0.040021434054637831,
  0.017771298164062477, -0.046866403416502632, -0.075597513455990611, 0.013331126342402619, 0.20288988819140491,
  0.36261517376944408,
];
const C = [...HALF, ...[...HALF].reverse()].map(Math.fround);

/** |C(f)| in dB at 48 kHz. */
const gainDb = (hz: number) => {
  let re = 0, im = 0;
  C.forEach((c, n) => {
    re += c * Math.cos((2 * Math.PI * hz * n) / SR);
    im -= c * Math.sin((2 * Math.PI * hz * n) / SR);
  });
  return 20 * Math.log10(Math.hypot(re, im));
};

describe('fir_halfband_decimator (Vital port)', () => {
  // Vital's two lane sums in Vital's order: equal bit for bit.
  for (const name of ['sweep', 'impulse', 'noise'])
    test(`${name}: every decimated sample equals Vital's`, async () => {
      const f = fixture('filters/fir_halfband_decimator', name);
      const out = await firHalfbandDecimator.render({ sampleRate: SR, input: f.input! });
      await expectFixture(out.map(decimated), f, 0);
    });

  test('y[m] = sum of c[k] x[2m - 30 + k] in double precision, within float rounding', async () => {
    const x = noise(8192, 3, 0.5);
    const [y] = await firHalfbandDecimator.render({ sampleRate: SR, input: [x] });
    let worst = 0;
    decimated(y!).forEach((v, m) => {
      let sum = 0;
      C.forEach((c, k) => (sum += c * (x[2 * m - 30 + k] ?? 0)));
      worst = Math.max(worst, Math.abs(v - sum));
    });
    expect(worst).toBeLessThan(1e-6); // measured 7.6e-8 on noise at 0.5
  });

  test("the response is Vital's coefficients': -1.30 dB at DC, +1.1 dB at 2.3 kHz, -14 dB at 10 kHz, below -100 dB from 14 kHz", async () => {
    // Tones of whole cycles per second, measured on the decimated stream after half a second of settling.
    const measure = async (hz: number) => {
      const [y] = await firHalfbandDecimator.render({ sampleRate: SR, input: [sine(2 * SR, hz)] });
      const [re, im] = response(decimated(y!).subarray(SR / 2), hz, SR / 2);
      return 20 * Math.log10((2 * Math.hypot(re, im)) / (SR / 2));
    };
    for (const hz of [100, 1000, 2300, 5000, 8000, 10000, 11000])
      expect({ hz, delta: Math.abs((await measure(hz)) - gainDb(hz)) < 0.01 }).toEqual({ hz, delta: true });
    for (const hz of [14000, 18000, 23000]) expect({ hz, below: (await measure(hz)) < -100 }).toEqual({ hz, below: true });
    expect([gainDb(0), gainDb(2300), gainDb(10000)].map((v) => +v.toFixed(1))).toEqual([-1.3, 1.1, -14]);
  });

  test('the output holds each decimated sample for two frames, from the frame that completes its pair', async () => {
    const [y] = await firHalfbandDecimator.render({ sampleRate: SR, input: [noise(512, 5, 0.5)] });
    expect(y![0]).toBe(0);
    for (let m = 0; 2 * m + 2 < y!.length; m++) expect(y![2 * m + 2]).toBe(y![2 * m + 1]!);
  });

  test('a reset at frame f gives what a fresh instance gives for input that is silent before f', async () => {
    const x = noise(1024, 9, 0.5);
    for (const at of [300, 301]) {
      const engine = createEngine(firHalfbandDecimator.spec, await firHalfbandDecimator.load(), SR, 1);
      engine.schedule(at, RESET, 0);
      const out = new Float32Array(1024);
      for (let b = 0; b < 1024; b += 256) {
        engine.inputs[0]!.set(x.subarray(b, b + 256));
        engine.process(256);
        out.set(engine.outputs[0]!.subarray(0, 256), b);
      }
      const silent = x.slice();
      silent.fill(0, 0, at);
      const [fresh] = await firHalfbandDecimator.render({ sampleRate: SR, input: [silent] });
      expect(same(out.subarray(at), fresh!.subarray(at))).toBe(true);
    }
  });
});
