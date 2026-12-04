import { describe, expect, test } from 'bun:test';
import { createEngine } from '../../src/offline.ts';
import { RESET } from '../../src/spec.ts';
import { svfFilter } from '../../src/filters/svf_filter.ts';
import { compileWasm } from '../cc.ts';
import { biquadResponse, cookbook, impulse, noise, response, SR } from '../dsp.ts';
import { expectFixture, fixture, type Fixture } from '../vital.ts';

const { spec } = svfFilter;
const CASES = ['styles', 'modulation', 'shelving', 'resonance'];
/** Vital's table lookups evaluate their function at ratio * 2048 / 2047. */
const SHARP = 2048 / 2047;

/** A test build of the module that exports its coefficient table (DAP_TEST_TABLE). */
const testBuild = compileWasm('wasm/filters/svf_filter.c', ['-msimd128', '-fno-slp-vectorize', '-DNDEBUG', '-DDAP_TEST_TABLE']);

interface Exports {
  memory: WebAssembly.Memory;
  [name: string]: unknown;
}

/** Runs a recorded case through one module instance in 64-frame blocks: the case's params, then each event before its
 * block ("reset" as a reset). `table`, for the test build, replaces the port's coefficient table. */
function runCase(module: WebAssembly.Module, f: Fixture, table?: Float32Array): Float32Array[] {
  const ex = new WebAssembly.Instance(module, {}).exports as Exports & Record<string, (...a: number[]) => number>;
  expect(ex.dap_init!(SR, 2, 0)).toBe(0);
  if (table) new Float32Array(ex.memory.buffer, ex.dap_test_table!(), table.length).set(table);
  const id = (name: string) => spec.params.findIndex((p) => p.name === name);
  for (const [name, value] of Object.entries(f.json.params)) ex.dap_set!(id(name), value);
  const out = [0, 1].map(() => new Float32Array(f.json.frames));
  for (let b = 0; b < f.json.frames; b += 64) {
    for (const e of f.json.events) if (e.frame === b) e.param === 'reset' ? ex.dap_reset!() : ex.dap_set!(id(e.param), e.value);
    for (let c = 0; c < 2; c++) new Float32Array(ex.memory.buffer, ex.dap_input!(c), 64).set(f.input![c]!.subarray(b, b + 64));
    ex.dap_process!(0, 64);
    for (let c = 0; c < 2; c++) out[c]!.set(new Float32Array(ex.memory.buffer, ex.dap_output!(c), 64), b);
  }
  return out;
}

const ulps = (a: number, b: number) => {
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat32(0, a);
  view.setFloat32(4, b);
  return Math.abs(view.getInt32(0) - view.getInt32(4));
};

describe('svf_filter (Vital port)', () => {
  test('the test build compiles', () => expect(testBuild.stderr).toBe(''));

  // The arithmetic is Vital's in Vital's order. Its table is filled with tanf: musl's here, Apple's in the recording.
  // On these cases the lookups read identical entries and powf(10, dB / 20) agrees, so the outputs are equal.
  for (const name of CASES)
    test(`${name}: equals Vital's output`, async () => {
      const f = fixture('filters/svf_filter', name);
      await expectFixture(runCase(await svfFilter.load(), f), f, 0);
    });

  test("with Vital's recorded coefficient table, every case equals Vital's output", async () => {
    const table = fixture('filters/svf_filter', 'coefficient_table').output[1]!;
    const module = new WebAssembly.Module(await Bun.file(testBuild.wasm).arrayBuffer());
    for (const name of CASES) {
      const f = fixture('filters/svf_filter', name);
      await expectFixture(runCase(module, f, table), f, 0);
    }
  });

  test("the coefficient table is within 1 ULP of Vital's, entry for entry", async () => {
    const [x, recorded] = fixture('filters/svf_filter', 'coefficient_table').output as [Float32Array, Float32Array];
    const ex = new WebAssembly.Instance(new WebAssembly.Module(await Bun.file(testBuild.wasm).arrayBuffer()), {})
      .exports as Exports & Record<string, (...a: number[]) => number>;
    ex.dap_init!(SR, 1, 0);
    const ours = new Float32Array(ex.memory.buffer, ex.dap_test_table!(), recorded.length);
    expect(x.length).toBe(2052);
    expect(Math.max(...Array.from(recorded, (v, i) => ulps(v, ours[i]!)))).toBeLessThanOrEqual(1);
  });

  // The 12 dB style is Simper's trapezoidal SVF with g = tan(pi f / fs) and damping 1 / Q: the bilinear transform of
  // 1 / (s^2 + s / Q + 1) prewarped at the cutoff, which is the RBJ cookbook biquad. Q = 0.5 + 15.5 resonance^3, the
  // input gain at 0 dB drive is 1 / (1 + 2 resonance^3), and a 1e-3 impulse keeps the hard tanh in its linear range.
  // Vital's table lookup reads its function at ratio * 2048 / 2047 (lookup_table.h), so the cutoff sits 0.85 cent sharp.
  for (const [blend, mode, scale] of [[0, 'lowpass', 1], [1, 'bandpass', 0], [2, 'highpass', 1]] as const)
    test(`12 dB, blend ${blend}: the ${mode} response of the bilinear SVF prototype`, async () => {
      const cutoff = 1000, resonance = 0.5, q = 0.5 + 15.5 * resonance ** 3, gain = 1e-3 / (1 + 2 * resonance ** 3);
      const [ir] = await svfFilter.render({
        sampleRate: SR, input: [impulse(8192)].map((x) => x.map((v) => v * 1e-3)), params: { cutoff, resonance, blend },
      });
      const [b, a] = cookbook(mode, SHARP * cutoff, q, 0);
      for (const hz of [50, 300, 1000, 3000, 12000]) {
        const [re, im] = response(ir!, hz);
        const [er, ei] = biquadResponse(b, a, hz);
        const k = gain * (scale || q); // the band output is Q times the 0 dB-peak bandpass
        expect(Math.hypot(re - k * er, im - k * ei) / (k * Math.hypot(er, ei))).toBeLessThan(1e-4);
      }
    });

  test('24 dB lowpass: an unresonant (Q 1) lowpass stage, then the resonant one', async () => {
    const cutoff = 2000, resonance = 0.7, q = 0.5 + 15.5 * resonance ** 3, gain = 1e-3 / (1 + 2 * resonance ** 3);
    const [ir] = await svfFilter.render({
      sampleRate: SR, input: [impulse(8192).map((v) => v * 1e-3)], params: { cutoff, resonance, style: 1 },
    });
    const [b1, a1] = cookbook('lowpass', SHARP * cutoff, 1, 0), [b2, a2] = cookbook('lowpass', SHARP * cutoff, q, 0);
    for (const hz of [100, 1000, 2000, 6000]) {
      const [re, im] = response(ir!, hz);
      const [r1, i1] = biquadResponse(b1, a1, hz), [r2, i2] = biquadResponse(b2, a2, hz);
      const [er, ei] = [gain * (r1 * r2 - i1 * i2), gain * (r1 * i2 + i1 * r2)];
      expect(Math.hypot(re - er, im - ei) / Math.hypot(er, ei)).toBeLessThan(1e-4);
    }
  });

  test('a parameter event takes effect at the next 64-sample boundary', async () => {
    const input = [noise(512, 3, 0.5)];
    const [base] = await svfFilter.render({ sampleRate: SR, input });
    const [moved] = await svfFilter.render({ sampleRate: SR, input, events: [{ frame: 100, param: 'cutoff', value: 5000 }] });
    expect(moved!.subarray(0, 128)).toEqual(base!.subarray(0, 128));
    expect(moved![128]).not.toBe(base![128]);
  });

  test('a reset clears the state at its sample: silence after it stays exactly 0', async () => {
    const engine = createEngine(spec, await svfFilter.load(), SR, 1, { resonance: 1 });
    const x = noise(256, 5, 0.5).fill(0, 100);
    engine.inputs[0]!.set(x);
    engine.schedule(100, RESET, 0);
    engine.process(256);
    expect(engine.outputs[0]![99]).not.toBe(0);
    expect(engine.outputs[0]!.subarray(100).every((v) => v === 0)).toBe(true);
  });
});
