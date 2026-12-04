/** c/lib/k_weighting.h against ITU-R BS.1770-4 (10/2015) Annex 1, Tables 1 and 2, and against libebur128's
 * coefficients for other rates (jiixyj/libebur128, ebur128/ebur128.c, ebur128_init_filter, fetched 2026-12-04). */
import { describe, expect, test } from 'bun:test';
import { compileWasm } from '../cc.ts';
import { biquadResponse, db, noise } from '../dsp.ts';
import { KW48, kWeight48 } from './loudness_reference.ts';

const { wasm, stderr } = compileWasm('tests/lib/loudness.c');
const ex = new WebAssembly.Instance(new WebAssembly.Module(await Bun.file(wasm).arrayBuffer()), {}).exports as unknown as {
  memory: WebAssembly.Memory;
  kw_coeffs(sr: number): number;
  kw_run(sr: number, n: number): void;
  input(): number;
  output(): number;
};

/** [stage 1, stage 2] as {b, a} from the C derivation at `sr`. */
function stages(sr: number) {
  const c = new Float64Array(ex.memory.buffer, ex.kw_coeffs(sr), 10);
  return [0, 5].map((o) => ({ b: [c[o]!, c[o + 1]!, c[o + 2]!], a: [1, c[o + 3]!, c[o + 4]!] }));
}

/** Gain in dB of both stages at `hz`. */
function gain(st: { b: number[]; a: number[] }[], hz: number, sr: number) {
  return st.reduce((sum, s) => sum + db(...biquadResponse(s.b, s.a, hz, sr)), 0);
}

/** libebur128's filter design with its fitted constants. */
function libebur128(sr: number) {
  let K = Math.tan((Math.PI * 1681.974450955533) / sr), Q = 0.7071752369554196;
  const Vh = 10 ** (3.999843853973347 / 20), Vb = Vh ** 0.4996667741545416, a0 = 1 + K / Q + K * K;
  const s1 = { b: [(Vh + (Vb * K) / Q + K * K) / a0, (2 * (K * K - Vh)) / a0, (Vh - (Vb * K) / Q + K * K) / a0], a: [1, (2 * (K * K - 1)) / a0, (1 - K / Q + K * K) / a0] };
  K = Math.tan((Math.PI * 38.13547087602444) / sr);
  Q = 0.5003270373238773;
  const d = 1 + K / Q + K * K;
  return [s1, { b: [1, -2, 1], a: [1, (2 * (K * K - 1)) / d, (1 - K / Q + K * K) / d] }];
}

const maxDiff = (p: number[], q: number[]) => Math.max(...p.map((v, i) => Math.abs(v - q[i]!)));

test('the test module compiles without warnings', () => expect(stderr).toBe(''));

describe('K-weighting', () => {
  test('at 48 kHz the derived coefficients are the Recommendation\'s Tables 1 and 2', () => {
    const [s1, s2] = stages(48000);
    const diff = Math.max(maxDiff(s1!.b, KW48.s1.b), maxDiff(s1!.a, KW48.s1.a), maxDiff(s2!.b, KW48.s2.b), maxDiff(s2!.a, KW48.s2.a));
    expect(diff).toBeLessThan(1e-15); // measured 4.4e-16
  });

  test('the gain at 997 Hz is +0.691 dB, the constant -0.691 of BS.1770 cancels it', () => {
    expect(Math.abs(gain(stages(48000), 997, 48000) - 0.691)).toBeLessThan(5e-4);
  });

  test('at 44.1 to 192 kHz the response stays within 0.01 dB of the 48 kHz filter from 20 Hz to 10 kHz', () => {
    const at48 = stages(48000);
    for (const sr of [44100, 88200, 96000, 176400, 192000]) {
      const st = stages(sr);
      for (const hz of [20, 50, 100, 200, 500, 997, 2000, 5000, 10000])
        expect({ sr, hz, ok: Math.abs(gain(st, hz, sr) - gain(at48, hz, 48000)) < 0.01 }).toEqual({ sr, hz, ok: true });
    }
  });

  test('stage 1 and stage 2\'s poles equal libebur128\'s design at other rates; stage 2 keeps its passband gain', () => {
    for (const sr of [44100, 96000, 192000, 8000]) {
      const [s1, s2] = stages(sr), [r1, r2] = libebur128(sr);
      expect(Math.max(maxDiff(s1!.b, r1!.b), maxDiff(s1!.a, r1!.a), maxDiff(s2!.a, r2!.a))).toBeLessThan(1e-12);
    }
    // libebur128 keeps stage 2's numerator at [1, -2, 1], whose passband gain grows as the rate falls; the prototype's
    // constant gain keeps the 100 Hz response of 48 kHz at 8 kHz, where the fixed numerator adds 0.21 dB.
    const at48 = gain(stages(48000), 100, 48000);
    expect(Math.abs(gain(stages(8000), 100, 8000) - at48)).toBeLessThan(0.01);
    expect(gain(libebur128(8000), 100, 8000) - at48).toBeGreaterThan(0.2);
  });

  test('the filter in C equals a double-precision direct-form reference within 1e-12 on noise', () => {
    const x = noise(48000, 3, 0.5);
    new Float32Array(ex.memory.buffer, ex.input(), x.length).set(x);
    ex.kw_run(48000, x.length);
    const y = new Float64Array(ex.memory.buffer, ex.output(), x.length);
    const ref = kWeight48(x);
    expect(maxDiff(Array.from(y), Array.from(ref))).toBeLessThan(1e-12);
  });
});
