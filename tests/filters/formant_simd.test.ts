/** The Wasm SIMD128 paths of formant_filter (its four formants in the lanes of one vector core) and svf_filter (its
 * channels in lanes) against their scalar paths, bit for bit. tests/filters/formant_simd.c builds formant_filter.h's
 * vector helpers next to their scalar twins, and each module without -msimd128, where it takes its scalar path. Outputs
 * must hold the scalar result's exact bits where that result is a number and a NaN where it is NaN: Wasm leaves a NaN
 * result's sign and payload to the engine (.vae/MEMORY.md, c/vital/simd.h). */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { formantFilter } from '../../src/filters/formant_filter.ts';
import { svfFilter } from '../../src/filters/svf_filter.ts';
import { createEngine } from '../../src/offline.ts';
import { RESET, type ProcessorSpec } from '../../src/spec.ts';
import { compileWasm } from '../cc.ts';
import { noise, SR } from '../dsp.ts';

// Each build below writes tmp/formant_simd.wasm, so every build is read right after it is made.
const build = (flags: string[]) => {
  const { wasm, stderr } = compileWasm('tests/filters/formant_simd.c', flags);
  return { stderr, module: new WebAssembly.Module(readFileSync(wasm)) };
};

const isNaN32 = (bits: number) => (bits & 0x7f800000) === 0x7f800000 && (bits & 0x7fffff) !== 0;
const hex = (v: number) => `0x${v.toString(16).padStart(8, '0')}`;
/** The first index where a and b differ, NaN counting as equal to NaN; -1 if none. */
const firstDifference = (a: Uint32Array, b: Uint32Array) => a.findIndex((x, i) => x !== b[i] && !(isNaN32(x) && isNaN32(b[i]!)));

describe('the vector helpers of formant_filter.h equal their scalar twins bit for bit, in every lane', () => {
  const helpers = build(['-msimd128', '-fno-slp-vectorize']);
  const ex = new WebAssembly.Instance(helpers.module, {}).exports as unknown as Record<string, (...args: number[]) => number> & { memory: WebAssembly.Memory };
  const N = 4096;
  let seed = 3;
  const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
  const fromBits = (bits: number[]) => Array.from(new Float32Array(new Uint32Array(bits).buffer));
  // 0, -0, subnormals, NaN of both signs, +-inf, float32's extremes, the table's ends and values beyond them.
  const EDGES = [
    ...fromBits([0x00000000, 0x80000000, 0x00000001, 0x80000001, 0x7f7fffff, 0xff7fffff, 0x7f800000, 0xff800000,
      0x7fc00000, 0xffc00000]),
    1, -1, 0.5, 0.49999997, 0.99999994, 1.0000001, 2, -2, 1 / 2048, -1 / 2048, 2047 / 2048, 1e10, -1e10, 3e9, -3e9,
  ];
  /** EDGES, then `value()` N - EDGES.length times. */
  const grid = (value: () => number) => Float32Array.from({ length: N }, (_, i) => (i < EDGES.length ? EDGES[i]! : value()));
  const wide = () => (random() < 0.5 ? -1 : 1) * 2 ** (-30 + 60 * random());

  /** Runs export `name` four times, its input rotated by 0 to 3 elements so every value passes through every lane. */
  function expectLanes(name: string, words: number, input: Float32Array) {
    for (let r = 0; r < 4; r++) {
      const rotated = Float32Array.from({ length: N }, (_, i) => input[(i + r) % N]!);
      new Float32Array(ex.memory.buffer, ex.a_ptr!(), N).set(rotated);
      ex[name]!(N);
      const v = new Uint32Array(ex.memory.buffer, ex.vo_ptr!(), words), s = new Uint32Array(ex.memory.buffer, ex.so_ptr!(), words);
      const at = firstDifference(v, s);
      const where = at < 0 ? {} : { at, vector: hex(v[at]!), scalar: hex(s[at]!), a: rotated[at % N] };
      expect({ name, rotation: r, at, ...where }).toEqual({ name, rotation: r, at: -1 });
    }
  }

  test('the helper module compiles without warnings', () => expect(helpers.stderr).toBe(''));
  // The weights of a lookup's position t in [0, 1) between two points, and of any other value.
  test('catmull_weights', () => expectLanes('catmull_weights', 4 * N, grid(() => (random() < 0.75 ? random() : wide()))));
  // The SVF table read at frequency ratios across and beyond its [0, 1] range, where the index clamps unsigned.
  test('lookup_cubic', () => expectLanes('lookup_cubic', N, grid(() => (random() < 0.75 ? 1.2 * random() - 0.1 : wide()))));
});

type Event = { frame: number; param: string; value: number };

/** Renders `input` through `module` in random block splits, with `events` (param 'reset' for a reset). */
function run(spec: ProcessorSpec, module: WebAssembly.Module, input: Float32Array[], events: Event[], sampleRate = SR): Float32Array[] {
  const engine = createEngine(spec, module, sampleRate, input.length);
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

/** Renders 1 to 5 channels through the shipped SIMD build and the scalar build; every channel must agree. */
async function expectScalarEqual(spec: ProcessorSpec, simd: WebAssembly.Module, scalar: WebAssembly.Module, events: Event[], length: number, sampleRate = SR) {
  for (let channels = 1; channels <= 5; channels++) {
    const input = Array.from({ length: channels }, (_, c) => noise(length, c + 1, 2));
    const vector = run(spec, simd, input, events, sampleRate);
    const reference = run(spec, scalar, input, events, sampleRate);
    reference.forEach((r, c) => {
      const at = firstDifference(new Uint32Array(vector[c]!.buffer), new Uint32Array(r.buffer));
      expect({ channels, c, at }).toEqual({ channels, c, at: -1 });
    });
  }
}

describe('the SIMD builds equal the scalar builds bit for bit', () => {
  // Without -msimd128 formant_filter runs one scalar core per channel, svf_filter too (with the style hoisted out of
  // its sample loop, as the SIMD build's one-lane groups run it).
  const scalarFormant = build([`-DSIMD_MODULE="../../wasm/filters/formant_filter.c"`, '-DNDEBUG']);
  const scalarSvf = build([`-DSIMD_MODULE="../../wasm/filters/svf_filter.c"`, '-DNDEBUG']);
  test('the scalar builds compile without warnings', () => expect([scalarFormant.stderr, scalarSvf.stderr]).toEqual(['', '']));

  // Every parameter and a reset, then spread changes every 70 frames: each moves the spread glide's target, so most
  // blocks from frame 6,000 on take the per-sample path (note, frequency ratio and table lookup per formant lane).
  const formantEvents: Event[] = [
    { frame: 500, param: 'x', value: 1 }, { frame: 1000, param: 'y', value: 1 }, { frame: 1500, param: 'transpose', value: 7 },
    { frame: 2000, param: 'resonance', value: 1 }, { frame: 2500, param: 'spread', value: 1 }, { frame: 2600, param: 'spread', value: -1 },
    { frame: 3000, param: 'style', value: 1 }, { frame: 3500, param: 'reset', value: 0 }, { frame: 3500, param: 'spread', value: -0.6 },
    { frame: 4000, param: 'transpose', value: -12 }, { frame: 4100, param: 'spread', value: 1 }, { frame: 5000, param: 'x', value: 0.3 },
    { frame: 5000, param: 'y', value: 0.7 }, { frame: 5500, param: 'resonance', value: 0 },
    ...Array.from({ length: 50 }, (_, k) => ({ frame: 6000 + 70 * k, param: 'spread', value: Math.sin(k * 1.7) })),
    { frame: 7000, param: 'resonance', value: 0.9 }, { frame: 8000, param: 'reset', value: 0 }, { frame: 9000, param: 'transpose', value: 12 },
  ];
  test('formant_filter: 1 to 5 channels, every parameter, spread glides, resets', async () =>
    expectScalarEqual(formantFilter.spec, await formantFilter.load(), scalarFormant.module, formantEvents, 10000));

  // At 16 kHz, transpose 12 and spread -1 put the highest formants above the sample rate's Nyquist ratio, so the
  // frequency ratio clamps to 1 on the per-sample path too.
  test('formant_filter at 16 kHz: the frequency ratio clamps', async () =>
    expectScalarEqual(formantFilter.spec, await formantFilter.load(), scalarFormant.module, [
      { frame: 0, param: 'transpose', value: 12 }, { frame: 0, param: 'x', value: 0 }, { frame: 0, param: 'y', value: 0 },
      ...Array.from({ length: 30 }, (_, k) => ({ frame: 200 + 90 * k, param: 'spread', value: k % 2 ? -1 : 0.2 })),
    ], 3200, 16000));

  // Each of the six styles in turn with glides of every parameter, a reset in the middle.
  const svfEvents: Event[] = [0, 1, 2, 3, 4, 5].flatMap((style, k) => [
    { frame: 1500 * k, param: 'style', value: style }, { frame: 1500 * k + 200, param: 'resonance', value: (k % 3) / 2 },
    { frame: 1500 * k + 400, param: 'drive', value: 6 * k }, { frame: 1500 * k + 600, param: 'blend', value: (2 * k) / 5 },
    { frame: 1500 * k + 800, param: 'cutoff', value: 100 * 2 ** k }, { frame: 1500 * k + 1000, param: 'gain', value: 5 * k - 12 },
  ]).concat([{ frame: 4600, param: 'reset', value: 0 }, { frame: 8600, param: 'cutoff', value: 21000 }]);
  test('svf_filter: 1 to 5 channels (one scalar core, lane groups of 2 to 4), all six styles, glides, a reset', async () =>
    expectScalarEqual(svfFilter.spec, await svfFilter.load(), scalarSvf.module, svfEvents, 9600));
});
