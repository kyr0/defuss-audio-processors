/** c/lib/halfband.h: its port of HIIR's design procedure against an independent double-precision port
 * (tests/lib/halfband_reference.ts), the realized filters' passband and stopband against the design's attenuation
 * formula, its up/downsampling cascades against the double-precision polyphase model, sample for sample, and the
 * cascades' DC group delay as c/lib/halfband.h states it. */
import { describe, expect, test } from 'bun:test';
import { compileWasm } from '../cc.ts';
import { noise } from '../dsp.ts';
import { attenuation, design, groupDelayDc, magnitude, Oversampler, STAGES } from './halfband_reference.ts';

const { wasm, stderr } = compileWasm('tests/lib/halfband.c', ['-msimd128', '-fno-slp-vectorize']);
const ex = new WebAssembly.Instance(new WebAssembly.Module(await Bun.file(wasm).arrayBuffer()), {}).exports as unknown as
  Record<string, (...args: number[]) => number> & { memory: WebAssembly.Memory };
const f32 = (ptr: number, n: number) => new Float32Array(ex.memory.buffer, ptr, n);

describe('halfband', () => {
  test('the helper module compiles without warnings', () => expect(stderr).toBe(''));

  test('the C design equals the reference port of HIIR, and the attenuation formula too', () => {
    for (const [n, tbw] of [[9, 0.025], [5, 0.1375], [4, 0.19375], [2, 0.1], [12, 0.01], [7, 0.3]] as const) {
      ex.design!(n, tbw);
      const c = new Float64Array(ex.memory.buffer, ex.coefs_ptr!(), n), want = design(n, tbw);
      want.forEach((v, i) => expect(Math.abs(c[i]! - v)).toBeLessThan(1e-14));
      expect(ex.attenuation!(n, tbw)).toBeCloseTo(attenuation(n, tbw), 10);
    }
    // The stages of dap_oversampler: 97.6, 100.7 and 98.2 dB.
    expect(STAGES.map(([n, t]) => Math.round(attenuation(n, t) * 10) / 10)).toEqual([97.6, 100.7, 98.2]);
  });

  test('the stages pass to 0.45 fs within 1e-6 dB and reject from 0.55 fs at the designed attenuation, in float', () => {
    for (const [s, [n, tbw]] of STAGES.entries()) {
      const coefs = design(n, tbw).map(Math.fround), high = 2 ** (s + 1); // cycles per high-rate sample = f / (high fs)
      for (let i = 0; i <= 400; i++) {
        const pass = (0.45 / high) * (i / 400), stop = 0.5 - pass; // mirror image around 1/4
        expect(Math.abs(20 * Math.log10(magnitude(coefs, pass)))).toBeLessThan(1e-6);
        expect(-20 * Math.log10(magnitude(coefs, Math.max(stop, 0.25 + tbw)))).toBeGreaterThan(attenuation(n, tbw) - 0.5);
      }
    }
  });

  test('cascades by 2, 4 and 8 equal the double-precision polyphase model, in every lane', () => {
    const n = 4096, x = noise(n, 5, 0.5);
    for (const stages of [1, 2, 3]) {
      const f = 2 ** stages;
      f32(ex.a_ptr!(), n).set(x);
      ex.up!(stages, n);
      const up = f32(ex.o_ptr!(), n * f).slice();
      const model = new Oversampler(stages, Math.fround);
      const want = Array.from(x).flatMap((v) => model.up(v));
      let e = 0;
      want.forEach((v, i) => (e = Math.max(e, Math.abs(up[i]! - v))));
      expect(e).toBeLessThan(2e-6);
      const lanes = [0, 1, 2].map((l) => f32(ex.lane_ptr!(l), n * f).slice());
      up.forEach((v, i) => expect([lanes[0]![i], lanes[1]![i], lanes[2]![i]]).toEqual([Math.fround(2 * v), -v, 0]));
      // Down: the upsampled stream back, against the model's downsampler.
      f32(ex.a_ptr!(), n * f).set(up);
      ex.down!(stages, n);
      const down = f32(ex.o_ptr!(), n).slice();
      const back = new Oversampler(stages, Math.fround);
      e = 0;
      for (let i = 0; i < n; i++) e = Math.max(e, Math.abs(down[i]! - back.down(Array.from(up.subarray(i * f, (i + 1) * f)))));
      expect(e).toBeLessThan(2e-6);
    }
  });

  test('up then down has the stated DC group delay: 3.114, 4.356 and 4.881 base samples', () => {
    // Stage s (1-based) delays by d_s high-rate samples on the way up and d_s - 1 on the way down, because the
    // downsampler keeps the odd high-rate sample of each pair: (2 d_s - 1) / 2^s base samples.
    const delays = STAGES.map(([n, t]) => groupDelayDc(design(n, t)));
    const chain = (stages: number) => delays.slice(0, stages).reduce((s, d, i) => s + (2 * d - 1) / 2 ** (i + 1), 0);
    expect([1, 2, 3].map((s) => Math.round(chain(s) * 1000) / 1000)).toEqual([3.114, 4.356, 4.881]);
    // Measured: the phase slope of the up-down impulse response at 20 Hz (48 kHz).
    const n = 8192;
    for (const stages of [1, 2, 3]) {
      const f = 2 ** stages, x = new Float32Array(n);
      x[0] = 1;
      f32(ex.a_ptr!(), n).set(x);
      ex.up!(stages, n);
      const up = f32(ex.o_ptr!(), n * f).slice();
      f32(ex.a_ptr!(), n * f).set(up);
      ex.down!(stages, n);
      const h = f32(ex.o_ptr!(), n);
      const phase = (w: number) => {
        let re = 0, im = 0;
        h.forEach((v, k) => { re += v * Math.cos(w * k); im -= v * Math.sin(w * k); });
        return Math.atan2(im, re);
      };
      const w1 = (2 * Math.PI * 10) / 48000, w2 = (2 * Math.PI * 20) / 48000;
      expect(-(phase(w2) - phase(w1)) / (w2 - w1)).toBeCloseTo(chain(stages), 2);
    }
  });
});
