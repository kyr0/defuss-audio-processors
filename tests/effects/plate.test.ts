import { describe, expect, test } from 'bun:test';
import { plate } from '../../src/effects/plate.ts';
import { impulse, noise, same, SR } from '../dsp.ts';

const DRY = { damping: 20000, bandwidth: 20000, modDepth: 0, predelay: 0 };

/** RT60 from the -5 to -35 dB span of the Schroeder backward integral of the stereo energy. */
function rt60(l: Float32Array, r: Float32Array, sampleRate = SR): number {
  const tail = new Float64Array(l.length);
  let acc = 0;
  for (let i = l.length - 1; i >= 0; i--) tail[i] = acc += l[i]! ** 2 + r[i]! ** 2;
  const at = (dB: number) => tail.findIndex((e) => 10 * Math.log10(e / tail[0]!) <= dB);
  return ((at(-35) - at(-5)) / sampleRate) * 2;
}

describe('plate', () => {
  for (const decay of [0.1, 0.5, 1, 3, 10])
    test(`decay ${decay} s measures as RT60 ${decay} s within max(0.08 s, 4%)`, async () => {
      const [l, r] = await plate.render({ sampleRate: SR, input: [impulse(SR / 10)], tail: decay * 3, params: { ...DRY, decay } });
      // Observed 0.175, 0.56, 1.074, 3.10 and 9.73 s: modes near the allpasses' group-delay peaks ring longer.
      expect(Math.abs(rt60(l!, r!) - decay)).toBeLessThan(Math.max(0.08, 0.04 * decay));
    });

  test('predelay shifts the whole response by exactly its length', async () => {
    const base = await plate.render({ sampleRate: SR, input: [impulse(SR / 2)], params: DRY });
    const late = await plate.render({ sampleRate: SR, input: [impulse(SR / 2)], params: { ...DRY, predelay: 0.1 } });
    for (const c of [0, 1]) {
      expect(late[c]!.subarray(0, 4800).every((v) => v === 0)).toBe(true);
      expect(same(late[c]!.subarray(4800), base[c]!.subarray(0, SR / 2 - 4800))).toBe(true);
    }
  });

  test('the tail ends in exact zeros, never in subnormal numbers', async () => {
    const [l, r] = await plate.render({ sampleRate: SR, input: [impulse(SR / 10)], tail: 4, params: { decay: 0.2 } });
    for (const y of [l!, r!]) {
      expect(y.some((v) => v !== 0 && Math.abs(v) < 2 ** -126)).toBe(false);
      expect(y.subarray(y.length - SR).every((v) => v === 0)).toBe(true);
    }
  });

  for (const sampleRate of [22050, 44100, 96000, 192000])
    test(`at ${sampleRate} Hz the decay time holds (1 s within 0.1 s)`, async () => {
      const [l, r] = await plate.render({ sampleRate, input: [impulse(sampleRate / 10)], tail: 3, params: { ...DRY, decay: 1 } });
      // Observed 1.086, 1.085, 1.024 and 1.002 s.
      expect(Math.abs(rt60(l!, r!, sampleRate) - 1)).toBeLessThan(0.1);
    });

  test('takes exactly one input channel', async () => {
    await expect(plate.render({ sampleRate: SR, input: [impulse(8), impulse(8)] })).rejects.toThrow(/1 input/);
  });
});

describe('plate: mix', () => {
  // 4803 frames: the last block ends in samples the scalar tick computes after the groups of four.
  const x = noise(4803, 9, 0.5);

  test('mix 0 passes the input to both channels bit for bit', async () => {
    const [l, r] = await plate.render({ sampleRate: SR, input: [x], params: { mix: 0, decay: 5 } });
    expect(same(l!, x)).toBe(true);
    expect(same(r!, x)).toBe(true);
  });

  test('mix 0.5 and 0.2 are the blends of the input and each wet channel', async () => {
    const wet = await plate.render({ sampleRate: SR, input: [x] });
    for (const mix of [0.5, 0.2]) {
      const y = await plate.render({ sampleRate: SR, input: [x], params: { mix } });
      for (const c of [0, 1]) {
        const expected = Float32Array.from(x, (v, i) => mix * wet[c]![i]! + (1 - mix) * v);
        // Observed at most 3.0e-8: float rounding.
        expect(y[c]!.reduce((m, v, i) => Math.max(m, Math.abs(v - expected[i]!)), 0)).toBeLessThan(1e-6);
        // The groups of four (SIMD) and the scalar tail both compute mix * wet + (1 - mix) * x in float, bit for bit.
        const f = Math.fround, m = f(mix), d = f(1 - m);
        expect(same(y[c]!, Float32Array.from(x, (v, i) => f(f(m * wet[c]![i]!) + f(d * v))))).toBe(true);
      }
    }
  });

  test('the input is not delayed; the wet starts at the shortest output tap (266 and 353 samples at 29761 Hz)', async () => {
    const [l, r] = await plate.render({ sampleRate: SR, input: [impulse(SR / 10)], params: { predelay: 0, mix: 0.5 } });
    const first = (y: Float32Array) => y.findIndex((v, i) => i > 0 && v !== 0);
    expect([l![0], r![0]]).toEqual([0.5, 0.5]);
    expect([first(l!), first(r!)]).toEqual([Math.round((266 * SR) / 29761), Math.round((353 * SR) / 29761)]);
  });

  test('at mix 0 the tank keeps running: raising the mix brings in the tail already under way', async () => {
    const events = [{ frame: 0, param: 'mix', value: 0 }, { frame: 2001, param: 'mix', value: 1 }];
    const wet = await plate.render({ sampleRate: SR, input: [x] });
    const y = await plate.render({ sampleRate: SR, input: [x], events });
    for (const c of [0, 1]) {
      expect(same(y[c]!.subarray(0, 2001), x.subarray(0, 2001))).toBe(true);
      expect(same(y[c]!.subarray(2001), wet[c]!.subarray(2001))).toBe(true);
    }
  });
});
