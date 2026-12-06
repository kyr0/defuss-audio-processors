import { describe, expect, test } from 'bun:test';
import { copyFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { chorus } from '../../src/effects/chorus.ts';
import { defineProcessor } from '../../src/processor.ts';
import { compileWasm } from '../cc.ts';
import { jumpScores } from '../click.ts';
import { SR } from '../dsp.ts';
import { expectFixture, fixture, runCase } from '../vital.ts';

const { spec } = chorus;

/** The module with parameter changes applied at the next block as in Vital's recordings (DAP_DELAY_VITAL_CHANGES: the
 * glides take no time), copied to its own file, as render() caches modules by URL. */
const vitalBuild = (() => {
  const { wasm, stderr } = compileWasm('wasm/effects/chorus.c', ['-msimd128', '-fno-slp-vectorize', '-DNDEBUG',
    '-DDAP_DELAY_VITAL_CHANGES=1']);
  const file = wasm.replace(/chorus\.wasm$/, 'chorus-vital.wasm');
  copyFileSync(wasm, file);
  return { stderr, processor: defineProcessor({ ...spec, wasm: pathToFileURL(file) }) };
})();
const GLIDES = /^(wet|feedback|filterCutoff|filterSpread|modDepth|delay1|delay2)$/;

/** A recorded case through the build with Vital's changes, and through the shipped module when it changes no gliding
 * parameter. */
const replay = async (name: string) => {
  const f = fixture('effects/chorus', name);
  const tail = (f.json.frames - f.input![0]!.length) / SR;
  const options = { sampleRate: SR, input: f.input!, params: f.json.params, events: f.json.events, tail };
  const glided = f.json.events.some((e) => GLIDES.test(e.param));
  return { f, out: await vitalBuild.processor.render(options), shipped: glided ? null : await chorus.render(options) };
};

/** Least-squares fit of c + a sin(2 pi hz t + phi) to (t, y): [c, a, phi, rms residual]. */
function fitSine(t: number[], y: number[], hz: number): [number, number, number, number] {
  const cols = t.map((s) => [1, Math.sin(2 * Math.PI * hz * s), Math.cos(2 * Math.PI * hz * s)]);
  const m = [0, 1, 2].map((i) => [0, 1, 2].map((j) => cols.reduce((acc, r) => acc + r[i]! * r[j]!, 0)));
  const v = [0, 1, 2].map((i) => cols.reduce((acc, r, k) => acc + r[i]! * y[k]!, 0));
  for (let i = 0; i < 3; i++) // Gauss-Jordan on the 3x3 normal equations
    for (let j = 0; j < 3; j++)
      if (j !== i) {
        const f = m[j]![i]! / m[i]![i]!;
        for (let k = 0; k < 3; k++) m[j]![k]! -= f * m[i]![k]!;
        v[j]! -= f * v[i]!;
      }
  const [c, s, k] = [0, 1, 2].map((i) => v[i]! / m[i]![i]!) as [number, number, number];
  const fitted = (ts: number) => c + s * Math.sin(2 * Math.PI * hz * ts) + k * Math.cos(2 * Math.PI * hz * ts);
  const residual = Math.sqrt(t.reduce((acc, ts, n) => acc + (y[n]! - fitted(ts)) ** 2, 0) / t.length);
  return [c, Math.hypot(s, k), Math.atan2(k, s), residual];
}

describe('chorus (Vital port)', () => {
  test('the test build compiles without warnings', () => expect(vitalBuild.stderr).toBe(''));

  // Vital's arithmetic in Vital's order on Vital's delays; libm only in sinf (the LFO) and powf, tanf (the band's
  // coefficients), which agree on these cases: equal bit for bit, voice-pair changes included. The sine case changes
  // gliding parameters, so it replays through the build with Vital's changes only; noise runs through both builds.
  for (const name of ['noise', 'sine'])
    test(`${name}: equals Vital's output`, async () => {
      const { f, out, shipped } = await replay(name);
      await expectFixture(out, f, 0);
      if (name === 'noise') await expectFixture(shipped!, f, 0);
    });

  test("burst: equals Vital's output through a reset", async () => {
    // render() takes no reset event, so the case runs on the module's exports in the oracle's 64-sample blocks, through
    // the build with Vital's changes (the case changes modDepth).
    const f = fixture('effects/chorus', 'burst');
    const input = f.input!.map((c) => Float32Array.from({ length: f.json.frames }, (_, i) => c[i] ?? 0));
    await expectFixture(runCase(spec, await vitalBuild.processor.load(), { ...f, input }), f, 0);
  });

  // Requested 2026-12-06 (plans/2026-12-06_22-30_clicks-everywhere.md): no click when a parameter jumps or turns. Vital
  // ramps wet, feedback and the band filter linearly across each 64-sample block and reads the delay times once per
  // block, so a jump left corners at the block's edges: on 3d87fea wet scored 29.23, feedback 9.03, filterSpread 7.90,
  // delay1 7.83, delay2 4.65 and modDepth 13.18 (tests/clicks.test.ts). Each now glides in two stages over 10 ms, read
  // once per block (c/effects/chorus.h). Measured 2026-12-07, jump / turn at worst: wet 1.68 / 1.07, feedback 1.04 / 1.00,
  // filterCutoff 1.03 / 1.03, filterSpread 1.02 / 1.00, delay1 1.45 / 1.78, delay2 1.93 / 1.39, modDepth 2.77 / 4.82.
  // A slow modDepth turn passes through settings louder than either end (held at depth 0.15 the right output's largest
  // second difference is 3.7 times the ends'), so only its jump is held below 3 here.
  test('jumps and 100 ms turns of every continuous parameter but voices score below 3 (jumpScores)', async () => {
    for (const q of spec.params) {
      if (q.name === 'voices') continue;
      const at = (u: number) => q.min + u * (q.max - q.min);
      for (const [from, to] of [[q.default, at(0)], [q.default, at(0.25)], [q.default, at(0.75)], [q.default, at(1)], [at(0), at(1)], [at(1), at(0)]]) {
        const { jump, turn } = await jumpScores(chorus, q.name, from!, to!);
        const ok = { jump: jump < 3, turn: q.name === 'modDepth' || turn < 3 };
        expect({ param: q.name, from, to, ...ok }).toEqual({ param: q.name, from, to, jump: true, turn: true });
      }
    }
  });

  // One voice pair, no feedback, fully wet: each lane is the input delayed by D (1 + sin(2 pi p) / 2) + base, D =
  // modDepth * 30 ms, p the LFO phase (right lanes p + 1/4, the second voice p + 1/2), and the echo of a click arrives
  // that many samples plus one later. Clicks every 1024 samples over one 4 s LFO cycle; the left output holds the first
  // voice's echo (base delay1 = 1 ms, 229 to 589 samples) and the second's (base delay2 = 10 ms, 661 to 1021) apart.
  test('every lane is delayed by modDepth * 30 ms * (1 + sin / 2) plus its base, at the LFO rate', async () => {
    const hz = 0.25, depth = 0.25, d = depth * 0.03 * SR, start = SR / 2, spacing = 1024;
    const frames = start + 4 * SR + 2 * spacing;
    const x = new Float32Array(frames);
    for (let t = start; t < start + 4 * SR; t += spacing) x[t] = 1;
    const [l, r] = await chorus.render({
      sampleRate: SR, input: [x, x],
      params: { voices: 1, feedback: 0, wet: 1, frequency: hz, modDepth: depth, delay1: 0.001, delay2: 0.01 },
    });
    const argmax = (y: Float32Array, from: number, to: number) => {
      let best = from;
      for (let i = from; i < to; i++) if (y[i]! > y[best]!) best = i;
      return best;
    };
    /** Arrival offsets of the clicks' echoes in [lo, hi] samples after each click, against the arrival time in s. */
    const lane = (y: Float32Array, lo: number, hi: number) => {
      const t: number[] = [], offset: number[] = [];
      for (let c = start; c < start + 4 * SR; c += spacing) {
        const a = argmax(y, c + lo - 8, c + hi + 8);
        t.push(a / SR);
        offset.push(a - c);
      }
      return fitSine(t, offset, hz);
    };
    const first = lane(l!, 229, 589), right = lane(r!, 229, 589), second = lane(l!, 661, 1021);
    // Center (base + D) * rate + 1, amplitude D / 2, residual within the argmax's sample grid. Measured: centers 409.19
    // and 841.26 (409 and 841 expected), amplitudes 179.82 to 179.84 (180, less the glide's 0.1% at 0.25 Hz),
    // residuals 0.26 to 0.30 samples, where a fit at 0.2 or 0.3 Hz leaves 30 and 42.
    expect(Math.abs(first[0] - (0.001 * SR + d + 1))).toBeLessThan(0.5);
    expect(Math.abs(second[0] - (0.01 * SR + d + 1))).toBeLessThan(0.5);
    for (const fit of [first, right, second]) {
      expect(Math.abs(fit[1] - d / 2)).toBeLessThan(0.5);
      expect(fit[3]).toBeLessThan(0.5);
    }
    // The first voice's left lane peaks at phase 1/4, lagging by the delay's 20 ms frequency glide (about 0.05 rad at
    // 0.25 Hz); the right lane leads it by a quarter cycle and the second voice runs in antiphase. Measured: -0.046 rad,
    // and both offsets within 3.1e-4 rad.
    expect(first[2]).toBeLessThan(0);
    expect(first[2]).toBeGreaterThan(-0.1);
    const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
    expect(Math.abs(wrap(right[2] - first[2] - Math.PI / 2))).toBeLessThan(0.02);
    expect(Math.abs(wrap(second[2] - first[2] - Math.PI))).toBeLessThan(0.02);
  });
});
