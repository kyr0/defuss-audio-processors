import { describe, expect, test } from 'bun:test';
import { plate } from '../../src/effects/plate.ts';
import { impulse, same, SR } from '../dsp.ts';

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
