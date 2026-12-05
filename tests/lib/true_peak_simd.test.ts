/** dap_true_peak4_tick (the four interpolator phases in the lanes of an f32x4) against the scalar dap_true_peak_tick,
 * and the SIMD builds of the two modules that call it, limiter and loudness_meter, against their scalar builds (the
 * same modules compiled without -msimd128). Readings and outputs must hold equal bits wherever the scalar result is a
 * number and a NaN wherever it is NaN: Wasm leaves a NaN result's sign and payload to the engine (.vae/MEMORY.md,
 * c/lib/simd.h). */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { loudnessMeter } from '../../src/analysis/loudness_meter.ts';
import { limiter } from '../../src/effects/limiter.ts';
import { createEngine } from '../../src/offline.ts';
import { RESET, type ProcessorSpec } from '../../src/spec.ts';
import { compileWasm } from '../cc.ts';
import { noise } from '../dsp.ts';

// Each build below writes tmp/true_peak_simd.wasm, so every build is read right after it is made.
const build = (flags: string[]) => {
  const { wasm, stderr } = compileWasm('tests/lib/true_peak_simd.c', flags);
  return { stderr, module: new WebAssembly.Module(readFileSync(wasm)) };
};
const isNaN32 = (bits: number) => (bits & 0x7f800000) === 0x7f800000 && (bits & 0x7fffff) !== 0;
const firstDifference = (v: Uint32Array, s: Uint32Array) =>
  v.length !== s.length ? 0 : v.findIndex((x, i) => x !== s[i] && !(isNaN32(x) && isNaN32(s[i]!)));
const bits = (x: Float32Array) => new Uint32Array(x.buffer, x.byteOffset, x.length);

describe('dap_true_peak4_tick equals dap_true_peak_tick bit for bit', () => {
  const helpers = build(['-msimd128', '-fno-slp-vectorize']);
  const ex = new WebAssembly.Instance(helpers.module, {}).exports as unknown as
    Record<string, (...args: number[]) => number> & { memory: WebAssembly.Memory };
  const N = 8192;
  let seed = 9;
  const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
  // Noise at three levels, runs of 0 and -0, subnormals, float32's extremes (whose products overflow), +-inf and NaN,
  // each special value alone among noise and in runs as long as the interpolator, so every phase sees it at every tap.
  const specials = new Float32Array(new Uint32Array([0x00000000, 0x80000000, 0x00000001, 0x807fffff, 0x7f7fffff,
    0xff7fffff, 0x7f800000, 0xff800000, 0x7fc00000, 0xffc00000]).buffer);
  const input = Float32Array.from({ length: N }, (_, i) => {
    const block = Math.floor(i / 256), k = i % 256;
    if (block % 2 === 0) return (random() - 0.5) * [2, 1e-3, 3e4][block % 3]!;
    const special = specials[(block >> 1) % specials.length]!;
    return k < 12 || k === 100 ? special : (random() - 0.5) * 2;
  });

  test('the helper module compiles without warnings', () => expect(helpers.stderr).toBe(''));
  for (const rate of [44100, 48000, 88200, 96000, 192000])
    test(`${rate} Hz (${rate >= 176400 ? 1 : rate >= 88200 ? 2 : 4}x)`, () => {
      new Float32Array(ex.memory.buffer, ex.a_ptr!(), N).set(input);
      ex.ticks!(N, rate);
      const v = new Uint32Array(ex.memory.buffer, ex.vo_ptr!(), N), s = new Uint32Array(ex.memory.buffer, ex.so_ptr!(), N);
      expect({ rate, at: firstDifference(v, s) }).toEqual({ rate, at: -1 });
      expect(new Float32Array(s.buffer, s.byteOffset, N).some((x) => Number.isNaN(x))).toBe(true);
    });
});

type Event = { frame: number; param: string; value: number };

/** Renders `input` through `module` in random block splits, with `events` (param 'reset' for a reset). */
function run(spec: ProcessorSpec, module: WebAssembly.Module, rate: number, input: Float32Array[], events: Event[], capacity?: number) {
  const engine = createEngine(spec, module, rate, input.length, {}, capacity);
  for (const e of events) engine.schedule(e.frame, e.param === 'reset' ? RESET : spec.params.findIndex((p) => p.name === e.param), e.value);
  const length = input[0]!.length;
  const out = engine.outputs.map(() => new Float32Array(length));
  let s = 5;
  for (let at = 0; at < length; ) {
    s = (s * 1103515245 + 12345) % 2 ** 31;
    const n = Math.min(length - at, 1 + (s % engine.block));
    engine.inputs.forEach((b, c) => b.set(input[c]!.subarray(at, at + n)));
    engine.process(n);
    engine.outputs.forEach((b, c) => out[c]!.set(b.subarray(0, n), at));
    at += n;
  }
  return out;
}

describe('the SIMD builds equal the scalar builds bit for bit', () => {
  // Loud noise with quiet stretches, at the 4x, 2x and 1x rates; the ceiling, release, gain and lookahead (capacity)
  // move.
  const cases: [string, { spec: ProcessorSpec; load: () => Promise<WebAssembly.Module> }, (rate: number) => Event[], number?][] = [
    ['effects/limiter', limiter, (rate) => [
      { frame: 0, param: 'ceiling', value: -6 }, { frame: rate * 0.1, param: 'gain', value: 12 },
      { frame: rate * 0.2, param: 'release', value: 0.005 }, { frame: rate * 0.6, param: 'gain', value: -12 },
      { frame: rate * 0.4, param: 'ceiling', value: -20 }, { frame: rate * 0.5 + 3, param: 'reset', value: 0 },
      { frame: rate * 0.7, param: 'release', value: 2 }, { frame: rate * 0.8, param: 'ceiling', value: 0 },
    ], 0.01],
    ['analysis/loudness_meter', loudnessMeter, (rate) => [
      { frame: rate * 0.3, param: 'running', value: 0 }, { frame: rate * 0.5, param: 'running', value: 1 },
      { frame: rate * 0.6 + 7, param: 'reset', value: 0 },
    ]],
  ];
  for (const [path, processor, events, capacity] of cases)
    test(`${path}: 44.1, 48, 96 and 192 kHz, every parameter, a reset, random block splits`, async () => {
      const scalar = build([`-DSIMD_MODULE="../../wasm/${path}.c"`]);
      expect(scalar.stderr).toBe('');
      const module = await processor.load();
      for (const rate of [44100, 48000, 96000, 192000]) {
        const length = Math.round(rate * 1.2);
        const input = [1, 2].map((s) => noise(length, s, 3).map((x, i) => (i % 20000 < 15000 ? x : x * 1e-3)));
        const vector = run(processor.spec, module, rate, input, events(rate), capacity);
        const reference = run(processor.spec, scalar.module, rate, input, events(rate), capacity);
        reference.forEach((r, c) => expect({ path, rate, c, at: firstDifference(bits(vector[c]!), bits(r)) }).toEqual({ path, rate, c, at: -1 }));
      }
    });
});
