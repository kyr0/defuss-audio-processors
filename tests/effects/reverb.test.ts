import { describe, expect, test } from 'bun:test';
import { copyFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { reverb } from '../../src/effects/reverb.ts';
import { defineProcessor } from '../../src/processor.ts';
import { compileWasm } from '../cc.ts';
import { clickScore, jumpScores } from '../click.ts';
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
  // The cases run through the build that changes parameters as Vital does; those whose events change only parameters the
  // shipped module changes as Vital does (chorusFrequency) through the shipped module too.
  test('the test build compiles without warnings', () => expect(vitalBuild.stderr).toBe(''));
  for (const name of ['sweep', 'noise', 'burst'])
    test(`${name}: equals Vital's output within the libm differences`, async () => {
      const f = fixture('effects/reverb', name);
      const tail = (f.json.frames - f.input![0]!.length) / SR;
      const options = { sampleRate: SR, input: f.input!, params: f.json.params, events: f.json.events, tail };
      await expectFixture(await vitalBuild.processor.render(options), f, 1e-6);
      if (f.json.events.every((e) => e.param === 'chorusFrequency'))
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
    // chorus glide measured at most 1.0 and 1.0 (2026-12-06, the two-stage glide; 1.64 with the one-pole before it).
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

  // c/dap.h dap_flush: Wasm has no flush-to-zero mode, so a decaying network would otherwise end in subnormal values
  test('the tail ends in exact zeros, never in subnormal numbers', async () => {
    const [l, r] = await reverb.render({ sampleRate: SR, input: [impulse(SR / 10), impulse(SR / 10)], tail: 8, params: { decay: 0.2, wet: 1 } });
    for (const y of [l!, r!]) {
      expect(y.some((v) => v !== 0 && Math.abs(v) < 2 ** -126)).toBe(false);
      expect(y.subarray(y.length - SR).every((v) => v === 0)).toBe(true);
    }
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

describe("reverb: this port's glides", () => {
  // Requested 2026-12-06 (plans/2026-12-06_22-30_clicks-everywhere.md): no parameter jump or slow turn clicks. Each case
  // below clicked through 3d87fea's build, which took wet, decay, the high shelf and the chorus amount through Vital's
  // ramp across one 64-sample block, stepped the pre-filters and the low shelf one block late and glided the predelay
  // as Vital does (tests/click.ts' jumpScores, worst [jump, turn] of the six cases, measured on 2026-12-06): wet
  // [25.75, 1.10] and at a 10 s decay [20.48, 1.42]; delay [5.70, 256.36] and fully wet [5.84, 1287.54]; preLowCutoff
  // [18.34, 1.18] and fully wet [66.36, 2.28]; preHighCutoff [17.86, 1.25] and fully wet [62.60, 2.41]; lowGain [13.82,
  // 1.30] and at lowCutoff 80 [22.80, 56.29]; lowCutoff at lowGain -24 [73.88, 2.56]; highCutoff at highGain -24 [14.63,
  // 1.50]; highGain at highCutoff 40 [14.79, 1.65]; decay fully wet [4.06, 2.88] and at size 0 [4.03, 3.32];
  // chorusAmount at a 10 s decay [5.09, 1.78] and at size 1 [14.43, 2.42]. tests/clicks.test.ts holds every parameter
  // to the same bound at the defaults.
  const WET = { wet: 1 }, cases = [
    ['wet', {}], ['wet', { decay: 10 }], ['delay', {}], ['delay', WET], ['preLowCutoff', {}], ['preLowCutoff', WET],
    ['preHighCutoff', {}], ['preHighCutoff', WET], ['lowGain', {}], ['lowGain', { lowCutoff: 80, wet: 1 }],
    ['lowCutoff', { lowGain: -24, wet: 1 }], ['highCutoff', { highGain: -24, wet: 1 }],
    ['highGain', { highCutoff: 40, wet: 1 }], ['decay', WET], ['decay', { wet: 1, size: 0 }],
    ['chorusAmount', { wet: 1, decay: 10 }], ['chorusAmount', { wet: 1, decay: 10, size: 1 }],
  ] as const;
  for (const [name, params] of cases)
    test(`${name} jumps and turns below 3 at ${JSON.stringify(params)}`, async () => {
      const q = reverb.spec.params.find((p) => p.name === name)!, at = (f: number) => q.min + f * (q.max - q.min);
      for (const [from, to] of [[q.default, at(0)], [q.default, at(0.25)], [q.default, at(0.75)], [q.default, at(1)], [at(0), at(1)], [at(1), at(0)]]) {
        if (from === to) continue;
        const { jump, turn } = await jumpScores(reverb, name, from!, to!, { params });
        expect({ from, to, smooth: jump < 3 && turn < 3 }).toEqual({ from, to, smooth: true });
      }
    });

  test('a predelay change crossfades from the gliding read to a read at the new length over 10 ms', async () => {
    // Fully wet, so the output is the predelay's read (wet gain 1, dry 0). A change from 10 to 20 ms at frame 9600 (a
    // block boundary), while Vital's glide from 3 samples toward 10 ms is still under way: from 9600 the output is
    // old + g (new - old) in float, old the render held at 10 ms (its glide runs on), new a read 960 samples back (the
    // render at the 3-sample minimum, 957 samples later), g the smoothstep 3 t^2 - 2 t^3 at t = (n - 9599) / 480; from
    // 10080 on the read 960 samples back alone, bit for bit.
    const x = noise(24000, 4, 0.5), f = Math.fround;
    const render = async (delay: number, events: { frame: number; param: string; value: number }[] = []) =>
      (await reverb.render({ sampleRate: SR, input: [x, x], params: { wet: 1, delay }, events }))[0]!;
    const still = await render(0.01), base = await render(0);
    const moved = await render(0.01, [{ frame: 9600, param: 'delay', value: 0.02 }]);
    expect(same(moved.subarray(0, 9600), still.subarray(0, 9600))).toBe(true);
    const model = Float32Array.from(moved.subarray(9600), (_, i) => {
      const n = 9600 + i, t = f(Math.min(i + 1, 480) / 480), g = f(f(t * t) * f(3 - f(2 * t)));
      return n < 10080 ? f(still[n]! + f(g * f(base[n - 957]! - still[n]!))) : base[n - 957]!;
    });
    expect(same(moved.subarray(9600), model)).toBe(true);
  });

  test('a predelay change during its crossfade waits for its end and the next block', async () => {
    // The crossfade from 9600 runs through 10079; the next block begins at 10112. A change at 9700 or 10100 starts its
    // crossfade there, one at 10113 a block later.
    const x = noise(16000, 6, 0.5);
    const render = async (frame: number) => (await reverb.render({ sampleRate: SR, input: [x, x], params: { wet: 1 }, events: [
      { frame: 9600, param: 'delay', value: 0.01 }, { frame, param: 'delay', value: 0.02 }] }))[0]!;
    const waited = await render(9700);
    expect(same(waited, await render(10100))).toBe(true);
    expect(same(waited, await render(10113))).toBe(false);
  });
});
