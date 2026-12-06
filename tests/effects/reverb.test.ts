import { describe, expect, test } from 'bun:test';
import { copyFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { reverb } from '../../src/effects/reverb.ts';
import { defineProcessor } from '../../src/processor.ts';
import { compileWasm } from '../cc.ts';
import { clickScore } from '../click.ts';
import { impulse, noise, same, SR } from '../dsp.ts';
import { expectFixture, fixture } from '../vital.ts';

/** The module with parameter changes as Vital's recordings make them (DAP_REVERB_VITAL_CHANGES): the chorus amount
 * unsmoothed and ramped as Vital ramps it, the size stepped. Copied to its own file, as render() caches by URL. */
const vitalBuild = (() => {
  const { wasm, stderr } = compileWasm('wasm/effects/reverb.c', ['-msimd128', '-fno-slp-vectorize', '-DNDEBUG',
    '-DDAP_REVERB_VITAL_CHANGES=1']);
  const file = wasm.replace(/reverb\.wasm$/, 'reverb-vital.wasm');
  copyFileSync(wasm, file);
  return { stderr, processor: defineProcessor({ ...reverb.spec, wasm: pathToFileURL(file) }) };
})();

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
  // The cases run through the build that changes parameters as Vital does; those without size or chorus amount events
  // through the shipped module too.
  test('the test build compiles without warnings', () => expect(vitalBuild.stderr).toBe(''));
  for (const name of ['sweep', 'noise', 'burst'])
    test(`${name}: equals Vital's output within the libm differences`, async () => {
      const f = fixture('effects/reverb', name);
      const tail = (f.json.frames - f.input![0]!.length) / SR;
      const options = { sampleRate: SR, input: f.input!, params: f.json.params, events: f.json.events, tail };
      await expectFixture(await vitalBuild.processor.render(options), f, 1e-6);
      if (!f.json.events.some((e) => e.param === 'size' || e.param === 'chorusAmount'))
        await expectFixture(await reverb.render(options), f, 1e-6);
    });

  test('without events, the module computes what the build with Vital\'s changes computes', async () => {
    const input = [noise(20000, 1, 0.5), noise(20000, 2, 0.5)];
    for (const params of [{}, { size: 0.9, chorusAmount: 0.7, wet: 0.6, decay: 4 }] as Record<string, number>[]) {
      const a = await reverb.render({ sampleRate: SR, input, params });
      const b = await vitalBuild.processor.render({ sampleRate: SR, input, params });
      expect(a.every((y, c) => same(y, b[c]!))).toBe(true);
    }
  });

  test('size and chorusAmount change smoothly: click scores below 3', async () => {
    // tests/click.ts: jumps to 25% and 75% of the range, then fully wet with a 10 s decay to both ends of the range.
    // Vital's changes scored size 8.2 and 31.3, chorusAmount 2.0 and 4.7 at the defaults; the size crossfade and the
    // chorus glide measured at most 1.0 and 1.64 (chorusAmount to 1, fully wet, 10 s).
    for (const [params, targets] of [[{}, [0.25, 0.75]], [{ wet: 1, decay: 10 }, [0, 1]]] as const)
      for (const name of ['size', 'chorusAmount'])
        for (const target of targets) {
          const score = await clickScore(reverb, name, target, params);
          expect({ params, name, target, ok: score < 3 }).toEqual({ params, name, target, ok: true });
        }
  });

  test('a size change crossfades the lines for 10 ms; a change during the crossfade waits for its end', async () => {
    // Fully wet, a size event at frame 9600 (a block boundary): the output first leaves a render without the event at
    // 9603 (the predelay's minimum of 3 samples), and equals a render whose event came 10 ms (480 samples) later
    // once a second size event of the first render has waited for that end: the waiting event at 9700 and an event
    // at 10080 give the same output.
    const x = noise(24000, 4, 0.5), params = { wet: 1 };
    const render = async (events: { frame: number; param: string; value: number }[]) =>
      (await reverb.render({ sampleRate: SR, input: [x, x], params, events }))[0]!;
    const still = await render([]);
    const moved = await render([{ frame: 9600, param: 'size', value: 0.8 }]);
    expect(moved.findIndex((v, n) => v !== still[n])).toBe(9603);
    const waited = await render([{ frame: 9600, param: 'size', value: 0.8 }, { frame: 9700, param: 'size', value: 0.2 }]);
    const later = await render([{ frame: 9600, param: 'size', value: 0.8 }, { frame: 10080, param: 'size', value: 0.2 }]);
    expect(same(waited, later)).toBe(true);
    expect(same(waited, moved)).toBe(false);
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
