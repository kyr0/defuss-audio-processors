/** The SIMD builds of the delay-line modules against their scalar builds: delay (left and right in two lanes), chorus
 * (each voice pair's four lanes in one f32x4), flanger (two lanes), comb_filter (channels in lane groups of up to
 * four), each against the same module compiled without -msimd128, which takes the scalar path. Outputs must hold equal
 * bits wherever the scalar output is a number and a NaN wherever it is NaN: Wasm leaves a NaN result's sign and
 * payload to the engine (.vae/MEMORY.md, c/lib/simd.h). The vector line reads, dap_delay4_memory_get (a past per lane)
 * and dap_comb_filter4_get (one past for all lanes), are compared with memory.h's scalar read first. */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { chorus } from '../../src/effects/chorus.ts';
import { delay } from '../../src/effects/delay.ts';
import { flanger } from '../../src/effects/flanger.ts';
import { combFilter } from '../../src/filters/comb_filter.ts';
import { createEngine } from '../../src/offline.ts';
import { RESET, type ProcessorSpec } from '../../src/spec.ts';
import { compileWasm } from '../cc.ts';
import { noise, SR } from '../dsp.ts';

// Each build below writes tmp/delay_simd.wasm, so every build is read right after it is made.
const build = (flags: string[]) => {
  const { wasm, stderr } = compileWasm('tests/effects/delay_simd.c', flags);
  return { stderr, module: new WebAssembly.Module(readFileSync(wasm)) };
};

const isNaN32 = (bits: number) => (bits & 0x7f800000) === 0x7f800000 && (bits & 0x7fffff) !== 0;
/** Index of the first word where `v` and `s` differ (NaN equal to NaN), or -1. */
const firstDifference = (v: Uint32Array, s: Uint32Array) =>
  v.length !== s.length ? 0 : v.findIndex((x, i) => x !== s[i] && !(isNaN32(x) && isNaN32(s[i]!)));
const bits = (x: Float32Array) => new Uint32Array(x.buffer, x.byteOffset, x.length);

describe('the vector line reads and helpers equal their scalar twins bit for bit, in every lane', () => {
  const helpers = build(['-msimd128', '-fno-slp-vectorize']);
  const ex = new WebAssembly.Instance(helpers.module, {}).exports as unknown as
    Record<string, (...args: number[]) => number> & { memory: WebAssembly.Memory };
  const N = 4096, size = ex.size!();
  let seed = 3;
  const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
  // Line contents: 0, -0, subnormals, +-inf, float32's extremes, NaN, then values over a wide range of magnitudes.
  const edges = new Float32Array(new Uint32Array([0x00000000, 0x80000000, 0x00000001, 0x807fffff, 0x7f800000, 0xff800000,
    0x7f7fffff, 0xff7fffff, 0x7fc00000]).buffer);
  const value = (i: number) => edges[i] ?? (random() < 0.5 ? -1 : 1) * 2 ** (-30 + 40 * random());
  // Pasts across Vital's range [2, size - 3]: its ends, whole and half samples, then random fractions.
  const pasts = Float32Array.from({ length: N }, (_, i) =>
    [2, size - 3, 2.5, size - 3.5, 3, 10][i] ?? (i % 7 === 0 ? 2 + Math.floor(random() * (size - 4)) : 2 + random() * (size - 5)));

  test('the helper module compiles without warnings', () => expect(helpers.stderr).toBe(''));
  // The edges, then values over a wide range of magnitudes, every element in every lane over four rotations.
  const rotate = (x: Float32Array, r: number) => Float32Array.from({ length: x.length }, (_, i) => x[(i + r) % x.length]!);
  const unary = Float32Array.from({ length: N }, (_, i) => edges[i] ?? [1e-21, -1e-21, 7.9, -8.1, 5.28, -5.28][i - 9] ??
    (random() - 0.5) * 2 ** (40 * random() - 20));
  test('saturate_large', () => {
    for (let r = 0; r < 4; r++) {
      new Float32Array(ex.memory.buffer, ex.a_ptr!(), N).set(rotate(unary, r));
      ex.saturate_large!(N);
      const v = new Uint32Array(ex.memory.buffer, ex.vo_ptr!(), N), s = new Uint32Array(ex.memory.buffer, ex.so_ptr!(), N);
      expect({ r, at: firstDifference(v, s) }).toEqual({ r, at: -1 });
    }
  });
  for (const [name, words] of [['delay_get', N], ['comb_get', 4 * N]] as const)
    test(name, () => {
      for (const offset of [0, 1, 17, size - 1]) {
        // Each line's two halves hold the same samples, as memory.h writes them.
        const lines = new Float32Array(ex.memory.buffer, ex.lines_ptr!(), 4 * 2 * size);
        for (let l = 0; l < 4; l++)
          for (let i = 0; i < size; i++) lines[l * 2 * size + i] = lines[l * 2 * size + size + i] = value((l * size + i) % 97);
        new Float32Array(ex.memory.buffer, ex.a_ptr!(), N).set(pasts);
        ex[name]!(N, offset);
        const v = new Uint32Array(ex.memory.buffer, ex.vo_ptr!(), words), s = new Uint32Array(ex.memory.buffer, ex.so_ptr!(), words);
        expect({ name, offset, at: firstDifference(v, s) }).toEqual({ name, offset, at: -1 });
      }
    });
});

type Event = { frame: number; param: string; value: number };

/** Renders `input` through `module` in random block splits, with `events` (param 'reset' for a reset). */
function run(spec: ProcessorSpec, module: WebAssembly.Module, input: Float32Array[], events: Event[], capacity?: number,
  sampleRate = SR): Float32Array[] {
  const engine = createEngine(spec, module, sampleRate, input.length, {}, capacity);
  for (const e of events) engine.schedule(e.frame, e.param === 'reset' ? RESET : spec.params.findIndex((p) => p.name === e.param), e.value);
  const length = input[0]!.length;
  const out = engine.outputs.map(() => new Float32Array(length));
  let s = 7;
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

const LENGTH = 60000;
/** Stereo noise that stops at frame 40,000, so feedback paths decay through the flush threshold. */
const stereo = () => [1, 2].map((s) => noise(LENGTH, s, 1.5).map((x, i) => (i < 40000 ? x : 0)));

describe('the SIMD builds equal the scalar builds bit for bit', () => {
  const stereoCases: [string, { spec: ProcessorSpec; load: () => Promise<WebAssembly.Module> }, Event[], number?][] = [
    // Every style in turn (each runs 4,000 frames), the frequencies gliding, feedback at both extremes, resets on and off
    // the 64-sample grid.
    ['delay', delay, [
      { frame: 0, param: 'frequency', value: 40 }, { frame: 0, param: 'frequencyAux', value: 25 },
      { frame: 0, param: 'feedback', value: 0.9 }, { frame: 0, param: 'wet', value: 0.7 },
      ...Array.from({ length: 7 }, (_, k) => ({ frame: 1000 + 4000 * k, param: 'style', value: k })),
      { frame: 3000, param: 'frequency', value: 900 }, { frame: 7100, param: 'feedback', value: -1 },
      { frame: 9000, param: 'filterCutoff', value: 100 }, { frame: 9500, param: 'filterSpread', value: 0.2 },
      { frame: 13000, param: 'damping', value: 0.7 }, { frame: 15000, param: 'reset', value: 0 },
      { frame: 17000, param: 'frequencyAux', value: 3000 }, { frame: 21037, param: 'reset', value: 0 },
      { frame: 26000, param: 'feedback', value: 1 }, { frame: 29000, param: 'style', value: 2 },
      { frame: 33000, param: 'style', value: 3 }, { frame: 36000, param: 'style', value: 0 },
      { frame: 41000, param: 'feedback', value: 0.3 },
    ], 0.25],
    // Voice pairs switched down and back up (the idle pairs keep their state), every parameter, two resets.
    ['chorus', chorus, [
      { frame: 0, param: 'feedback', value: 0.9 }, { frame: 2000, param: 'voices', value: 2 },
      { frame: 4000, param: 'frequency', value: 6 }, { frame: 6000, param: 'voices', value: 4 },
      { frame: 8000, param: 'modDepth', value: 1 }, { frame: 10000, param: 'delay1', value: 0.02 },
      { frame: 12000, param: 'delay2', value: 0.0009765625 }, { frame: 14000, param: 'filterCutoff', value: 120 },
      { frame: 16000, param: 'filterSpread', value: 0.1 }, { frame: 18000, param: 'voices', value: 1 },
      { frame: 20011, param: 'reset', value: 0 }, { frame: 22000, param: 'voices', value: 3 },
      { frame: 24000, param: 'feedback', value: -0.95 }, { frame: 26000, param: 'wet', value: 1 },
      { frame: 30000, param: 'reset', value: 0 }, { frame: 32000, param: 'voices', value: 4 },
    ]],
    // Center and phaseOffset changes crossfade (the scalar path in both builds): one waits for the end of another, one
    // ends in a reset.
    ['flanger', flanger, [
      { frame: 0, param: 'feedback', value: 0.95 }, { frame: 3000, param: 'frequency', value: 0.5 },
      { frame: 6000, param: 'center', value: 100 }, { frame: 6130, param: 'center', value: 70 },
      { frame: 9000, param: 'modDepth', value: 1 }, { frame: 10007, param: 'phaseOffset', value: 0.9 },
      { frame: 12000, param: 'phaseOffset', value: 0.25 }, { frame: 15013, param: 'reset', value: 0 },
      { frame: 18000, param: 'feedback', value: -1 }, { frame: 21000, param: 'wet', value: 0 },
      { frame: 24000, param: 'wet', value: 0.5 }, { frame: 27000, param: 'center', value: 20 },
      { frame: 27201, param: 'reset', value: 0 }, { frame: 30000, param: 'reset', value: 0 },
    ]],
  ];
  for (const [name, processor, events, capacity] of stereoCases)
    test(`${name}: every parameter, resets, random block splits`, async () => {
      const scalar = build([`-DSIMD_MODULE="../../wasm/effects/${name}.c"`]);
      expect(scalar.stderr).toBe('');
      const input = stereo();
      const vector = run(processor.spec, await processor.load(), input, events, capacity);
      const reference = run(processor.spec, scalar.module, input, events, capacity);
      reference.forEach((r, c) => expect({ name, c, at: firstDifference(bits(vector[c]!), bits(r)) }).toEqual({ name, c, at: -1 }));
      expect(reference.some((r) => r.subarray(1000, 40000).some((x) => x !== 0))).toBe(true);
    });

  test('comb_filter: 1 to 5 channels (lane groups of 1 to 4), every style and parameter, resets', async () => {
    const scalar = build(['-DSIMD_MODULE="../../wasm/filters/comb_filter.c"']);
    expect(scalar.stderr).toBe('');
    const events: Event[] = [
      { frame: 0, param: 'resonance', value: 0.95 },
      ...Array.from({ length: 6 }, (_, k) => ({ frame: 1000 + 5000 * k, param: 'style', value: k })),
      { frame: 2500, param: 'cutoff', value: 80 }, { frame: 4000, param: 'blend', value: 1.5 },
      { frame: 7000, param: 'transpose', value: -24 }, { frame: 9031, param: 'reset', value: 0 },
      { frame: 12000, param: 'cutoff', value: 5000 }, { frame: 14000, param: 'resonance', value: 0 },
      { frame: 17000, param: 'resonance', value: 1 }, { frame: 20000, param: 'reset', value: 0 },
      { frame: 17000, param: 'blend', value: 0.4 }, { frame: 18000, param: 'cutoff', value: 2000 },
      { frame: 23000, param: 'cutoff', value: 12.978272438049316 }, { frame: 27000, param: 'transpose', value: 84 },
      { frame: 28030, param: 'blend', value: 1.8 }, { frame: 28100, param: 'cutoff', value: 900 },
      { frame: 33000, param: 'style', value: 0 }, { frame: 36000, param: 'cutoff', value: 300 },
    ];
    const module = await combFilter.load();
    for (let channels = 1; channels <= 5; channels++) {
      const input = Array.from({ length: channels }, (_, c) => noise(LENGTH, c + 1, 1.5).map((x, i) => (i < 40000 ? x : 0)));
      const vector = run(combFilter.spec, module, input, events);
      const reference = run(combFilter.spec, scalar.module, input, events);
      reference.forEach((r, c) =>
        expect({ channels, c, at: firstDifference(bits(vector[c]!), bits(r)) }).toEqual({ channels, c, at: -1 }));
    }
  });
});
