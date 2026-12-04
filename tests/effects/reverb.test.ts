import { describe, expect, test } from 'bun:test';
import { reverb } from '../../src/effects/reverb.ts';
import { impulse, noise, SR } from '../dsp.ts';
import { expectFixture, fixture } from '../vital.ts';

/** RT60 from the -5 to -35 dB span of the Schroeder backward integral of the stereo energy. */
function rt60(l: Float32Array, r: Float32Array, sampleRate: number): number {
  const tail = new Float64Array(l.length);
  let acc = 0;
  for (let i = l.length - 1; i >= 0; i--) tail[i] = acc += l[i]! ** 2 + r[i]! ** 2;
  const at = (dB: number) => tail.findIndex((e) => 10 * Math.log10(e / tail[0]!) <= dB);
  return ((at(-35) - at(-5)) / sampleRate) * 2;
}

// Vital's line lengths in samples: the allpasses' (at 44.1 kHz times the buffer scale) and the feedback delays' (at
// 44.1 kHz times 2^(4 size - 3)).
const ALLPASS = [1001, 799, 933, 876, 895, 807, 907, 853, 957, 1019, 711, 567, 833, 779, 663, 997];
const FEEDBACK = [6753.2, 9278.4, 7704.5, 11328.5, 9701.12, 5512.5, 8480.45, 5638.65, 3120.73, 3429.5, 3626.37, 7713.52,
  4521.54, 6518.97, 5265.56, 5630.25];
const mean = (a: number[]) => a.reduce((s, v) => s + v, 0) / a.length;

/** Vital gives each line the gain 0.001^(t_line / decay) for its feedback delay t_line alone, so the allpass in front
 * of it adds time without loss: a pass takes t_feedback + t_allpass on average and the tail decays 60 dB in
 * decay * (1 + t_allpass / t_feedback). The allpass lengths scale by the power of two at or above rate / 44.1 kHz,
 * the feedback delays by the exact ratio, so the factor depends on the sample rate. */
function expectedRt60(decay: number, size: number, sampleRate: number): number {
  let scale = 1;
  while (scale < sampleRate / 44100) scale *= 2;
  const allpass = (mean(ALLPASS) * scale) / sampleRate;
  const feedback = (mean(FEEDBACK) * 2 ** (4 * size - 3)) / 44100;
  return decay * (1 + allpass / feedback);
}

const OPEN = { wet: 1, preHighCutoff: 130, highCutoff: 130, highGain: 0, lowGain: 0, chorusAmount: 0 };

describe('reverb (Vital port)', () => {
  // Measured: 3.0e-7 at most (sweep), 6.0e-8 on noise and the burst. musl's cosf, sinf, powf and tanf (the chorus
  // oscillator, decay gains, cutoffs and filter coefficients) round differently from the Apple libm the oracle
  // links, and the network carries those 1-ULP differences along; the same C core compiled natively with Apple's
  // libm equals all three recordings bit for bit.
  for (const name of ['sweep', 'noise', 'burst'])
    test(`${name}: equals Vital's output within the libm differences`, async () => {
      const f = fixture('effects/reverb', name);
      const tail = (f.json.frames - f.input![0]!.length) / SR;
      const out = await reverb.render({ sampleRate: SR, input: f.input!, params: f.json.params, events: f.json.events, tail });
      await expectFixture(out, f, 1e-6);
    });

  // Measured on 2026-12-04: within 5.8% at every point below (worst: size 0.5, decay 3 s, 96 kHz).
  for (const sampleRate of [44100, 48000, 96000])
    for (const size of [0.5, 1])
      for (const decay of [3, 10])
        test(`RT60 at ${sampleRate} Hz, size ${size}, decay ${decay} s: decay * (1 + t_allpass / t_feedback) within 8%`, async () => {
          const expected = expectedRt60(decay, size, sampleRate);
          const x = impulse(Math.round(sampleRate * (1.5 * expected + 0.3)), 256);
          const [l, r] = await reverb.render({ sampleRate, input: [x, x], params: { ...OPEN, decay, size } });
          expect(Math.abs(rt60(l!, r!, sampleRate) / expected - 1)).toBeLessThan(0.08);
        });

  test('wet 0 passes the input unchanged once the first block has ramped the dry gain to 1', async () => {
    const x = noise(4096, 3, 0.5);
    const [l, r] = await reverb.render({ sampleRate: SR, input: [x, x], params: { wet: 0 } });
    expect(Array.from(l!.subarray(64))).toEqual(Array.from(x.subarray(64)));
    expect(Array.from(r!.subarray(64))).toEqual(Array.from(x.subarray(64)));
  });

  test("the first block's input never reaches the network, as in Vital", async () => {
    // Vital's pre-filters run the first block on their initial coefficients, 0.1 both, and output their difference.
    const peak = async (at: number) => {
      const x = impulse(SR / 2, at);
      const [l] = await reverb.render({ sampleRate: SR, input: [x, x], params: OPEN });
      return Math.max(...Array.from(l!, Math.abs));
    };
    expect(await peak(0)).toBeLessThan(1e-6);
    expect(await peak(64)).toBeGreaterThan(1e-2);
  });
});
