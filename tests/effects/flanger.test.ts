import { describe, expect, test } from 'bun:test';
import { copyFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { flanger } from '../../src/effects/flanger.ts';
import { defineProcessor } from '../../src/processor.ts';
import { compileWasm } from '../cc.ts';
import { jumpScores } from '../click.ts';
import { response, SR } from '../dsp.ts';
import { expectFixture, fixture, runCase } from '../vital.ts';

const { spec } = flanger;

/** The module with parameter changes applied as in Vital's recordings (DAP_DELAY_VITAL_CHANGES: wet and feedback step
 * at the next block, center and phaseOffset changes glide instead of crossfading), copied to its own file, as render()
 * caches modules by URL. */
const vitalBuild = (() => {
  const { wasm, stderr } = compileWasm('wasm/effects/flanger.c', ['-msimd128', '-fno-slp-vectorize', '-DNDEBUG',
    '-DDAP_DELAY_VITAL_CHANGES=1']);
  const file = wasm.replace(/flanger\.wasm$/, 'flanger-vital.wasm');
  copyFileSync(wasm, file);
  return { stderr, processor: defineProcessor({ ...spec, wasm: pathToFileURL(file) }) };
})();

const replay = async (name: string) => {
  const f = fixture('effects/flanger', name);
  const tail = (f.json.frames - f.input![0]!.length) / SR;
  return { f, out: await vitalBuild.processor.render({ sampleRate: SR, input: f.input!, params: f.json.params, events: f.json.events, tail }) };
};

/** Vital's utils::midiNoteToFrequency in double. */
const hz = (note: number) => 8.1757989156 * 2 ** (note / 12);

describe('flanger (Vital port)', () => {
  test('the test build compiles without warnings', () => expect(vitalBuild.stderr).toBe(''));

  // Vital's arithmetic in Vital's order on Vital's StereoDelay; libm only in powf (the center note's frequency), which
  // agrees on these cases: equal bit for bit, including feedback 1 into the hard tanh. Both cases change wet, feedback,
  // center or phaseOffset, so they replay through the build with Vital's changes.
  for (const name of ['noise', 'sweep'])
    test(`${name}: equals Vital's output`, async () => {
      const { f, out } = await replay(name);
      await expectFixture(out, f, 0);
    });

  test("burst: equals Vital's output through a reset, through both builds", async () => {
    // render() takes no reset event, so the case runs on the module's exports in the oracle's 64-sample blocks. Its
    // modDepth change glides as in Vital in the shipped module too.
    const f = fixture('effects/flanger', 'burst');
    const input = f.input!.map((c) => Float32Array.from({ length: f.json.frames }, (_, i) => c[i] ?? 0));
    await expectFixture(runCase(spec, await flanger.load(), { ...f, input }), f, 0);
    await expectFixture(runCase(spec, await vitalBuild.processor.load(), { ...f, input }), f, 0);
  });

  // Depth 0 holds the delay at 1 / f(center): at note 64, 3.0337 ms, a period of P = 145.62 samples, and the echo
  // arrives P + 1 samples after its input. An equal mix without feedback is 1 + z^-(P + 1) up to the interpolation,
  // so it nulls the odd multiples of rate / (2 (P + 1)): 163.69, 491.06 and 818.43 Hz. A delay of P samples alone would
  // put them 0.69% higher. The impulse comes a second in, after the period's glide from Vital's initial 2 Hz.
  const settled = async (params: Record<string, number>) => {
    const x = new Float32Array(SR + 4096);
    x[SR] = 0.5; // inside hardTanh's linear range (+-0.66)
    const [l] = await flanger.render({ sampleRate: SR, input: [x, x], params: { modDepth: 0, wet: 0.5, ...params } });
    return l!.subarray(SR).map((v) => v / 0.5);
  };
  const magnitude = (ir: Float32Array, f: number) => Math.hypot(...response(ir, f));

  test('a fixed delay nulls the odd multiples of rate / (2 (period + 1))', async () => {
    const ir = await settled({ feedback: 0 });
    const period = SR / hz(64);
    for (const k of [0, 1, 2]) {
      const notch = ((2 * k + 1) * SR) / (2 * (period + 1));
      let best = notch, least = Infinity;
      for (let f = notch * 0.99; f <= notch * 1.01; f += notch * 1e-4) {
        const m = magnitude(ir, f);
        if (m < least) [least, best] = [m, f];
      }
      // Measured: on the prediction to the 1e-4 search grid, depths 2.0e-6, 7.5e-6 and 1.8e-5.
      expect(Math.abs(best / notch - 1)).toBeLessThan(2e-4);
      expect(least).toBeLessThan(1e-4); // against 1.416 between the notches
      expect(Math.abs(magnitude(ir, (k * SR) / (period + 1) + (k ? 0 : 1)) - 1.416)).toBeLessThan(0.01);
    }
  });

  test('positive feedback puts resonant peaks at the multiples of rate / (period + 1)', async () => {
    // (g + (g - 0.5 g) z^-D) / (1 - 0.5 z^-D) with g = 0.708: 2 g (1 - 0.25) / 0.5 = 2.12 at the peaks.
    const ir = await settled({ feedback: 0.5 });
    const period = SR / hz(64);
    for (const k of [1, 2, 3]) {
      const peak = (k * SR) / (period + 1);
      let best = peak, most = 0;
      for (let f = peak * 0.99; f <= peak * 1.01; f += peak * 1e-4) {
        const m = magnitude(ir, f);
        if (m > most) [most, best] = [m, f];
      }
      expect(Math.abs(best / peak - 1)).toBeLessThan(2e-4);
      expect(Math.abs(most - 2.12)).toBeLessThan(0.01); // measured 2.1240
    }
  });

  test('the triangle LFO sweeps the delay from 0.5 ms to 0.5 ms + (1 / f(center) - 0.5 ms) (1 + modDepth)', async () => {
    // Full depth at 1/32 Hz, channels in phase: phase 1/4 (8 s) is the longest delay, 2 * 3.0337 - 0.5 = 5.5674 ms
    // (267.2 samples), phase 3/4 (24 s) the shortest, 0.5 ms (24 samples). Clicks every 1024 samples; the slow sweep
    // keeps the period's 20 ms glide from rounding the triangle's corners.
    const spacing = 1024, frames = 25 * SR;
    const x = new Float32Array(frames);
    for (let t = SR; t < frames - spacing; t += spacing) x[t] = 0.5;
    const [l] = await flanger.render({
      sampleRate: SR, input: [x, x], params: { modDepth: 1, frequency: 1 / 32, feedback: 0, phaseOffset: 0 },
    });
    const arrivals: [number, number][] = [];
    for (let t = SR; t < frames - spacing; t += spacing) {
      let best = t + 10;
      for (let i = t + 10; i < t + 300; i++) if (l![i]! > l![best]!) best = i;
      arrivals.push([t / SR, best - t]);
    }
    const longest = arrivals.reduce((a, b) => (b[1] > a[1] ? b : a));
    const shortest = arrivals.reduce((a, b) => (b[1] < a[1] ? b : a));
    const max = SR * (2 / hz(64) - 0.0005) + 1, min = SR * 0.0005 + 1;
    expect(Math.abs(longest[1] - max)).toBeLessThan(1);
    expect(Math.abs(shortest[1] - min)).toBeLessThan(1);
    expect(Math.abs(longest[0] - 8)).toBeLessThan(0.2);
    expect(Math.abs(shortest[0] - 24)).toBeLessThan(0.2);
  });

  // A center or phaseOffset change crossfades (c/effects/delay.h, dap_multi_delay_fade): the reads go on along their
  // glide toward the old targets, new reads start at the new ones, and each channel's read is old + g (new - old) for
  // 480 samples (10 ms), g = 3 t^2 - 2 t^3. At depth 0 without feedback the memory holds the input and the reads hold
  // still, so the output is the crossfade of the outputs held at the old and the new center, then the new one's.
  test('a center change crossfades the output held at the old center into the one held at the new center', async () => {
    const at = 48000, frames = at + 2000; // a second in: the period's glide from Vital's initial 2 Hz has settled
    const x = Float32Array.from({ length: frames }, (_, i) => 0.5 * Math.sin((2 * Math.PI * 220 * i) / SR));
    const run = (center: number, events: { frame: number; param: string; value: number }[] = []) =>
      flanger.render({ sampleRate: SR, input: [x, x], params: { modDepth: 0, feedback: 0, center }, events });
    const [jump, from, to] = await Promise.all([run(64, [{ frame: at, param: 'center', value: 40 }]), run(64), run(40)]);
    let worst = 0;
    for (let c = 0; c < 2; c++)
      for (let k = 0; k < 1500; k++) {
        const t = Math.min(1, (k + 1) / 480), g = t * t * (3 - 2 * t);
        const i = at + k, expected = from[c]![i]! + g * (to[c]![i]! - from[c]![i]!);
        worst = Math.max(worst, Math.abs(jump[c]![i]! - expected));
      }
    expect(worst).toBeLessThan(1e-6); // measured 4.7e-8 (2026-12-07): float rounding of old + g (new - old)
    for (let c = 0; c < 2; c++) expect(jump[c]!.subarray(0, at)).toEqual(from[c]!.subarray(0, at));
  });

  // Requested 2026-12-06 (plans/2026-12-06_22-30_clicks-everywhere.md): no click when a parameter jumps or turns. On
  // 3d87fea Vital's glide of a center jump read the delay up to 29 samples per sample (center 67.42 / 10.76 in
  // tests/clicks.test.ts), wet and feedback ramped per block (12.29, 3.37), and at full depth and 0.5 Hz a phaseOffset
  // jump scored 8.95 and a center turn 44.87. Wet and feedback now glide in two stages over 10 ms, center and
  // phaseOffset changes crossfade. Measured 2026-12-07, jump / turn at worst: wet 1.05 / 1.00, feedback 1.00 / 1.00,
  // center 2.00 / 1.13, phaseOffset 1.11 / 1.36; at full depth and 0.5 Hz center 1.30 / 1.04, phaseOffset 1.00 / 1.00.
  test('jumps and 100 ms turns of every parameter score below 3 (jumpScores), also at full depth and 0.5 Hz', async () => {
    for (const params of [{}, { modDepth: 1, frequency: 0.5 }] as Record<string, number>[])
      for (const q of spec.params) {
        if (q.name in params) continue;
        const at = (u: number) => q.min + u * (q.max - q.min);
        for (const [from, to] of [[q.default, at(0)], [q.default, at(0.25)], [q.default, at(0.75)], [q.default, at(1)], [at(0), at(1)], [at(1), at(0)]]) {
          if (from === to) continue;
          const { jump, turn } = await jumpScores(flanger, q.name, from!, to!, { params });
          expect({ param: q.name, params, from, to, jump: jump < 3, turn: turn < 3 }).toEqual({ param: q.name, params, from, to, jump: true, turn: true });
        }
      }
  });
});
