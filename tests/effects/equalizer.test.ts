import { describe, expect, test } from 'bun:test';
import { equalizer } from '../../src/effects/equalizer.ts';
import { compileWasm } from '../cc.ts';
import { clickScore } from '../click.ts';
import { noise, response, same, sine, SR } from '../dsp.ts';
import { expectFixture, fixture, runCase } from '../vital.ts';

const { spec } = equalizer;
/** Absolute tolerance per recorded case (see the comment at the tests). */
const TOLERANCE: Record<string, number> = { noise: 1e-6, sweep: 1e-6, impulse: 1e-19, burst: 0 };
/** Vital's table lookups evaluate their function at ratio * 2048 / 2047. */
const SHARP = 2048 / 2047;

/** A test build of the module that exports its coefficient table (DAP_TEST_TABLE) and takes gain changes as steps at
 * the next block (DAP_EQUALIZER_GLIDE 0), as Vital's recordings feed its filters: without the gain smoother that the
 * module puts in front of Vital's equalizer. */
const testBuild = compileWasm('wasm/effects/equalizer.c', ['-msimd128', '-fno-slp-vectorize', '-DNDEBUG', '-DDAP_TEST_TABLE',
  '-DDAP_EQUALIZER_GLIDE=0']);
const testModule = new WebAssembly.Module(await Bun.file(testBuild.wasm).arrayBuffer());

/** A case's input, zero-padded to its frames. */
const padded = (f: ReturnType<typeof fixture>) =>
  f.input!.map((c) => Float32Array.from({ length: f.json.frames }, (_, i) => c[i] ?? 0));

type Complex = [number, number];
const mul = (a: Complex, b: Complex): Complex => [a[0] * b[0] - a[1] * b[1], a[0] * b[1] + a[1] * b[0]];
const div = (a: Complex, b: Complex): Complex => {
  const d = b[0] * b[0] + b[1] * b[1];
  return [(a[0] * b[0] + a[1] * b[1]) / d, (a[1] * b[0] - a[0] * b[1]) / d];
};

/** The SVF prototype n0 + n1 s + n2 s^2 over 1 + k s + s^2 through the bilinear transform prewarped at the cutoff
 * (a MIDI note), as Simper's trapezoidal SVF computes it: s = j tan(pi f / rate) / tan(pi fc / rate). */
function svf(note: number, resonance: number, [n0, n1, n2]: [number, number, number], f: number): Complex {
  const g = Math.tan((Math.PI * SHARP * 8.1757989156 * 2 ** (note / 12)) / SR);
  const s: Complex = [0, Math.tan((Math.PI * f) / SR) / g];
  const k = 1 / (0.5 + 15.5 * resonance ** 3);
  const s2 = mul(s, s);
  return div([n0 + n1 * s[0] + n2 * s2[0], n1 * s[1] + n2 * s2[1]], [1 + k * s[0] + s2[0], k * s[1] + s2[1]]);
}

describe('equalizer (Vital port)', () => {
  test('the test build compiles', () => expect(testBuild.stderr).toBe(''));

  // Vital's arithmetic in Vital's order; libm in the SVF's coefficient table (tanf: musl here, Apple's in the
  // recording) and in powf (the cutoff's base frequency per block, the shelf gains). Measured: noise 7.2e-7 (frame
  // 4015) and sweep 2.4e-7 (frame 1342, while the high pass glides); impulse 1.7e-20 in the flushed tail; burst 0.
  // With Vital's recorded table (below) noise drops to 7.8e-21, the flush; sweep keeps its 2.4e-7, which the same C
  // core compiled natively with Apple's libm and that table removes (0, a probe of 2026-12-04): powf's last bit.
  // The cases run through the test build; impulse and burst, without gain events, through the shipped module too.
  for (const [name, tolerance] of Object.entries(TOLERANCE))
    test(`${name}: matches Vital's output within ${tolerance}`, async () => {
      const f = fixture('effects/equalizer', name);
      await expectFixture(runCase(spec, testModule, { ...f, input: padded(f) }), f, tolerance);
      if (!f.json.events.some((e) => e.param.endsWith('Gain')))
        await expectFixture(runCase(spec, await equalizer.load(), { ...f, input: padded(f) }), f, tolerance);
    });

  test("with Vital's recorded coefficient table, the noise case matches down to its flushed tail", async () => {
    const table = fixture('filters/svf_filter', 'coefficient_table').output[1]!;
    const f = fixture('effects/equalizer', 'noise');
    await expectFixture(runCase(spec, testModule, { ...f, input: padded(f) }, table), f, 1e-20);
  });

  test('a gain change reaches the output smoothly: click scores below 3', async () => {
    // tests/click.ts: jumps from 0 dB to -7.5 and +7.5 dB (25% and 75% of the range). Vital ramps a gain linearly
    // across one 64-sample block; that alone scored up to 7.3 (bandGain) and 6.1 (lowGain).
    for (const name of ['lowGain', 'bandGain', 'highGain'])
      for (const target of [-7.5, 7.5])
        expect({ name, target, ok: (await clickScore(equalizer, name, target)) < 3 }).toEqual({ name, target, ok: true });
  });

  test('a gain glides with a 10 ms time constant, one step per block', async () => {
    // The high shelf's gain at 16 kHz, far above its 2637 Hz corner, follows its setting within a fraction of a dB;
    // the level per 64-sample block crosses 63% of its change 10 ms after the event, within the block's 1.3 ms.
    const at = 24000, x = sine(at + 9600, 16000, 0.25);
    const [y] = await equalizer.render({ sampleRate: SR, input: [x], events: [{ frame: at, param: 'highGain', value: 12 }] });
    const level = (k: number) => {
      let e = 0;
      for (let i = at + 64 * k; i < at + 64 * k + 64; i++) e += y![i]! ** 2;
      return 10 * Math.log10(e / 64);
    };
    const before = level(-10), after = level(140);
    let k = 0;
    while (level(k) - before < 0.632 * (after - before)) k++;
    expect(Math.abs((64 * k + 32) / SR - 0.01)).toBeLessThan(0.0014);
    expect(after - before).toBeGreaterThan(11);
  });

  // Each voice mixes the SVF's low, band and high outputs, which makes it low LP + band BP + high HP, the prototype
  // (low + band s + high s^2) / (1 + k s + s^2) with k = 1 / Q, Q = 0.5 + 15.5 resonance^3 and A the gain in dB as an
  // amplitude: low shelf A, k sqrt A, 1; peak 1, k A, 1; high shelf 1, k sqrt A, A; high pass 0, 0, 1; notch 1, 0, 1;
  // low pass 1, 0, 0. A shelf or peak at 0 dB is exactly flat, so one band at a time shows. The impulse comes after the
  // first block, whose gains ramp in from 0, at the default cutoffs, which do not glide. Measured: 2.3e-7 to 3.6e-6 of
  // the complex response; without the table's 2048 / 2047 the same comparison gives 3.9e-4 to 3.9e-3.
  const A = (db: number) => 10 ** (db / 20);
  const cases: [string, Record<string, number>, number, number, [number, number, number]][] = [
    ['low shelf +9 dB', { lowGain: 9, lowResonance: 0.5 }, 40, 0.5, [A(9), Math.sqrt(A(9)) / (0.5 + 15.5 / 8), 1]],
    ['peak -12 dB', { bandGain: -12, bandResonance: 0.7 }, 80, 0.7, [1, A(-12) / (0.5 + 15.5 * 0.343), 1]],
    ['high shelf +15 dB', { highGain: 15 }, 100, 0.1, [1, Math.sqrt(A(15)) / (0.5 + 15.5 * 0.001), A(15)]],
    ['high pass', { lowMode: 1, lowResonance: 0.8 }, 40, 0.8, [0, 0, 1]],
    ['notch', { bandMode: 1 }, 80, 0.2, [1, 0, 1]],
    ['low pass', { highMode: 1, highResonance: 0.6 }, 100, 0.6, [1, 0, 0]],
  ];
  for (const [mode, params, note, resonance, numerator] of cases)
    test(`${mode}: the response of the SVF prototype`, async () => {
      const at = 1024, x = new Float32Array(at + 32768);
      x[at] = 1;
      const [y] = await equalizer.render({ sampleRate: SR, input: [x], params });
      const ir = y!.subarray(at);
      for (const f of [20, 41.2, 100, 415.3, 1000, 2637, 6000, 15000]) {
        const [re, im] = response(ir, f);
        const [er, ei] = svf(note, resonance, numerator, f);
        const error = Math.hypot(re - er, im - ei) / Math.max(1, Math.hypot(er, ei));
        expect({ mode, f, ok: error < 2e-5 }).toEqual({ mode, f, ok: true });
      }
    });

  test('every channel runs its own equalizer with the same settings', async () => {
    const input = [noise(3000, 1, 0.5), noise(3000, 2, 0.5), noise(3000, 3, 0.5)];
    const params = { lowGain: 6, bandMode: 1, highMode: 1 };
    const all = await equalizer.render({ sampleRate: SR, input, params });
    for (let c = 0; c < 3; c++) {
      const [one] = await equalizer.render({ sampleRate: SR, input: [input[c]!], params });
      expect(same(all[c]!, one!)).toBe(true);
    }
  });
});
