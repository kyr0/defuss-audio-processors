import { describe, expect, test } from 'bun:test';
import { copyFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { phaser } from '../../src/effects/phaser.ts';
import { defineProcessor } from '../../src/processor.ts';
import { compileWasm } from '../cc.ts';
import { db, impulse, noise, response, same, sine, SR } from '../dsp.ts';
import { expectFixture, fixture } from '../vital.ts';
import { jumpTests } from '../filters/clicks.ts';

/** The module without its smoothers (every glide 0): a change jumps at the next block, as Vital's recordings feed the
 * phaser. Copied to its own file, as render() caches modules by URL. */
const unsmoothedBuild = (() => {
  const { wasm, stderr } = compileWasm('wasm/effects/phaser.c', ['-msimd128', '-fno-slp-vectorize', '-DNDEBUG',
    '-DDAP_PHASER_GLIDE=0', '-DDAP_PHASER_BLEND_GLIDE=0', '-DDAP_PHASER_CENTER_GLIDE=0']);
  const file = wasm.replace(/phaser\.wasm$/, 'phaser-unsmoothed.wasm');
  copyFileSync(wasm, file);
  return { stderr, processor: defineProcessor({ ...phaser.spec, wasm: pathToFileURL(file) }) };
})();
const unsmoothed = unsmoothedBuild.processor;

// The stage model of tests/filters/phaser_filter.test.ts: g from Vital's table (read at 2048 / 2047 times the ratio),
// and the frequencies where n allpass stages turn an odd (notch) or even (peak) multiple of pi.
function stageG(note: number, sampleRate = SR): number {
  const ratio = (Math.min((440 * 2 ** ((note - 69) / 12)) / sampleRate, 1) * 2048) / 2047;
  const w = Math.PI * ratio;
  const c = Math.tan(Math.min(0.499 * Math.PI, w / (w + 1)));
  return c / (1 - c);
}
function crossings(n: number, g: number, odd: boolean, sampleRate = SR): number[] {
  const hz: number[] = [];
  for (let k = odd ? 1 : 2; k < n; k += 2) hz.push((sampleRate / Math.PI) * Math.atan(g / Math.tan((k * Math.PI) / (2 * n))));
  return hz;
}

describe('phaser (Vital port)', () => {
  test('the test build compiles without warnings', () => expect(unsmoothedBuild.stderr).toBe(''));

  // Vital's recordings feed the phaser unsmoothed: the cases run through the build without the module's smoothers.
  test("sweep: equals Vital's output", async () => {
    const f = fixture('effects/phaser', 'sweep');
    await expectFixture(await unsmoothed.render({ sampleRate: SR, input: f.input!, params: f.json.params, events: f.json.events }), f, 0);
  });

  test("reset: equals Vital's output, through the shipped module too (no parameter changes)", async () => {
    const f = fixture('effects/phaser', 'reset');
    const events = f.json.events.map((e) => ({ frame: e.frame, reset: true as const }));
    for (const p of [unsmoothed, phaser])
      await expectFixture(await p.render({ sampleRate: SR, input: f.input!, params: f.json.params, events }), f, 2e-6);
  });

  test("noise: equals Vital's output within the libm differences", async () => {
    // The fast LFO sweeps the cutoff across many values, and on some of them musl's powf (the cutoff's frequency) or
    // tanf (the coefficient table) rounds differently from Apple's libm that the oracle links. Measured: 6.0e-7 at
    // most, from frame 1280; the same C core compiled natively with Apple's libm equals the recording bit for bit.
    const f = fixture('effects/phaser', 'noise');
    await expectFixture(await unsmoothed.render({ sampleRate: SR, input: f.input!, params: f.json.params, events: f.json.events }), f, 2e-6);
  });

  test('without events, the module computes what the build without smoothers computes', async () => {
    const input = [noise(20000, 1, 0.5), noise(20000, 2, 0.5)];
    for (const params of [{}, { mix: 0.4, center: 60, blend: 1.7, phaseOffset: 0.9, feedback: 0.9, rate: 3 }] as Record<string, number>[]) {
      const a = await phaser.render({ sampleRate: SR, input, params }), b = await unsmoothed.render({ sampleRate: SR, input, params });
      expect(a.every((y, c) => same(y, b[c]!))).toBe(true);
    }
  });

  test('mix glides from block to block along the 10 ms two-stage glide, linearly within each block', async () => {
    // y = x + m (wet - x), and the wet path does not depend on the mix: m per sample from a render at mix 1. The block
    // after the event ramps from the old mix to the glide's first point, and so on: two one-poles in series, each of
    // 5 ms (c/lib/smooth.h, dap_smooth2), sampled every 64 samples (c/lib/vital_filter.h, dap_vital_glide_next). With
    // c = exp(-1 / (0.005 s 48 kHz)), A = c^64 and B = 64 (1 - c) A, m at the end of block k is
    // t + (m0 - t) A^k (A + (k + 1) B).
    const at = 6400, x = sine(at + 6400, 440, 0.5);
    const params = { mix: 1, rate: 0, modDepth: 0, center: 69 };
    const [wet] = await phaser.render({ sampleRate: SR, input: [x, x], params });
    const [y] = await phaser.render({ sampleRate: SR, input: [x, x], params, events: [{ frame: at, param: 'mix', value: 0.2 }] });
    const c = Math.exp(-1 / (0.005 * SR)), A = c ** 64, B = 64 * (1 - c) * A;
    let worst = 0;
    for (let n = at; n < x.length; n++) {
      const k = Math.floor((n - at) / 64), t = ((n - at) % 64 + 1) / 64;
      const end = (j: number) => 0.2 + 0.8 * A ** j * (A + (j + 1) * B);
      const model = (k === 0 ? 1 : end(k - 1)) + t * (end(k) - (k === 0 ? 1 : end(k - 1)));
      if (Math.abs(wet![n]! - x[n]!) > 0.1) worst = Math.max(worst, Math.abs((y![n]! - x[n]!) / (wet![n]! - x[n]!) - model));
    }
    expect(worst).toBeLessThan(1e-5);
  });

  // With the LFO stopped (rate 0, phase 0) the left channel's phase is +phaseOffset / 2 of a cycle and the right's
  // -phaseOffset / 2; the triangle is symmetric, so both sit at modulation 2 phaseOffset - 1 and the cutoff at
  // center + (2 phaseOffset - 1) modDepth. Depth and offset ramp in over the first block; the impulse comes after.
  for (const phaseOffset of [0, 0.25, 0.5, 0.75])
    test(`a stopped LFO at phase offset ${phaseOffset}: four notches and three peaks at the swept cutoff`, async () => {
      const [center, modDepth] = [72, 12];
      const x = impulse(16384, 256);
      const out = await phaser.render({
        sampleRate: SR, input: [x, x], params: { mix: 1, rate: 0, feedback: 0, center, modDepth, phaseOffset, blend: 1 },
      });
      const g = stageG(center + (2 * phaseOffset - 1) * modDepth);
      for (const y of out) {
        const h = y.subarray(256);
        for (const hz of crossings(8, g, true)) expect(db(...response(h, hz))).toBeLessThan(-100);
        for (const hz of crossings(8, g, false)) expect(Math.abs(db(...response(h, hz)))).toBeLessThan(0.01);
      }
    });

  test("phase offset 1 keeps Vital's fold quirk: the right channel's phase 2^31 reads modulation -3", async () => {
    // Left: +2^31 saturates to 2^31 - 1, modulation 1 - 2^-30. Right: -2^31 is the most negative integer, which the
    // triangle's negation leaves negative: modulation -3.
    const x = impulse(16384, 256);
    const [l, r] = await phaser.render({
      sampleRate: SR, input: [x, x], params: { mix: 1, rate: 0, feedback: 0, center: 72, modDepth: 12, phaseOffset: 1, blend: 0 },
    });
    for (const [y, note] of [[l!, 84], [r!, 36]] as const)
      for (const hz of crossings(4, stageG(note), true)) expect(db(...response(y.subarray(256), hz))).toBeLessThan(-100);
  });

  test('mix 0 passes the input unchanged', async () => {
    const x = impulse(1024, 300);
    const [l, r] = await phaser.render({ sampleRate: SR, input: [x, x], params: { mix: 0 } });
    expect([l![300], r![300], l![301]]).toEqual([1, 1, 0]);
  });
});

// tests/click.ts' jumpScores at the defaults. Mix, phaseOffset, feedback and modDepth glide 10 ms, blend 20 ms
// (two-stage glides stepped per block, c/effects/phaser.h), center as Vital's 5 Hz SmoothValue. A change of center,
// modDepth or phaseOffset moves the right channel's notches off the test tone, which grows from 0.14 to 0.6 to 0.8
// whether the knob jumps or turns (c/effects/phaser.h): for them the jump alone must stay below 3.
describe('phaser: parameter jumps', () => jumpTests(phaser, ['mix', 'rate', 'feedback', 'blend'], ['center', 'modDepth', 'phaseOffset']));
