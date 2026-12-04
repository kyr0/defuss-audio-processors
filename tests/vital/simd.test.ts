/** c/vital/simd.h against the scalar helpers of c/vital/, and the two processors vectorized with it against their
 * scalar paths. tests/vital/simd.c runs each vector helper and its scalar helper on the same values. Every lane must
 * hold the scalar result's exact bits where that result is a number (integer results always), and a NaN where it is
 * NaN: Wasm leaves a NaN result's sign and payload to the engine. Observed 2026-12-04: JavaScriptCore (this test's
 * runtime) gave equal bits for the NaN results too; V8 26 gave -NaN for the vector clamp(-NaN, +inf, -NaN) where the
 * scalar f32.min/f32.max chain gave +NaN. The grid holds 0, -0, subnormals, the flush threshold, NaN of both signs and
 * with a payload, +-inf, values near 2^31 and float32's extremes, plus log-uniform random values; each export runs four
 * times with its inputs rotated by one element, so every value passes through every lane. */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { reverb } from '../../src/effects/reverb.ts';
import { ladderFilter } from '../../src/filters/ladder_filter.ts';
import { createEngine } from '../../src/offline.ts';
import { RESET, type ProcessorSpec } from '../../src/spec.ts';
import { compileWasm } from '../cc.ts';
import { noise, same, SR } from '../dsp.ts';

// Each build below writes tmp/simd.wasm, so every build is read right after it is made.
const build = (flags: string[]) => {
  const { wasm, stderr } = compileWasm('tests/vital/simd.c', flags);
  return { stderr, module: new WebAssembly.Module(readFileSync(wasm)) };
};
const helpers = build(['-msimd128', '-fno-slp-vectorize']);
const ex = new WebAssembly.Instance(helpers.module, {}).exports as unknown as Record<string, (...args: number[]) => number> & { memory: WebAssembly.Memory };

const N = 4096;
let seed = 1;
const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
const fromBits = (bits: number[]) => Array.from(new Float32Array(new Uint32Array(bits).buffer));
const EDGES = [
  ...fromBits([0x00000000, 0x80000000, 0x00000001, 0x80000001, 0x007fffff, 0x807fffff, 0x00800000, 0x80800000,
    0x7f7fffff, 0xff7fffff, 0x7f800000, 0xff800000, 0x7fc00000, 0xffc00000, 0x7fc00123, 0x7f800001]),
  1e-20, -1e-20, 9.9999e-21, -9.9999e-21, 0.5, -0.5, 1, -1, 1.5, -1.5, 2.5, -2.5, 0.49999997, -0.49999997, 0.66, -0.66,
  3, -3, 100, -100, 126.5, 127.5, 128, -126, -149.5, -150, 1e10, -1e10, 2147483520, 2147483648, -2147483648,
  -2147483904, 8388608, 8388609, 16777216,
];
const randomValue = () => {
  const kind = random();
  if (kind < 0.5) return (random() < 0.5 ? -1 : 1) * 2 ** (-150 + 278 * random());
  return (random() - 0.5) * (kind < 0.75 ? 8 : 400);
};
/** EDGES, then random values, N in all. */
const grid = () => Float32Array.from({ length: N }, (_, i) => (i < EDGES.length ? EDGES[i]! : randomValue()));
const shuffled = (x: Float32Array) => {
  const y = x.slice();
  for (let i = y.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [y[i], y[j]] = [y[j]!, y[i]!];
  }
  return y;
};
const A = grid();
// Binary and ternary helpers: every pair of edge values first, then random pairs; the third argument is shuffled.
const pairs = EDGES.flatMap((x) => EDGES.map((y) => [x, y] as const));
const A2 = Float32Array.from({ length: N }, (_, i) => (i < pairs.length ? pairs[i]![0] : A[i]!));
const B2 = Float32Array.from({ length: N }, (_, i) => (i < pairs.length ? pairs[i]![1] : randomValue()));
const C2 = shuffled(A);
const INTS = Int32Array.from({ length: N }, (_, i) =>
  [-2147483648, 2147483647, -1, 0, 1, -127, -126, 127, 128, -150, 255][i] ?? (random() < 0.5 ? (random() - 0.5) * 600 : (random() - 0.5) * 2 ** 32) | 0);

const view = <T extends Float32Array | Int32Array | Uint32Array>(make: new (b: ArrayBuffer, o: number, n: number) => T, ptr: string, n: number) =>
  new make(ex.memory.buffer as ArrayBuffer, ex[ptr]!(), n);
const rotate = <T extends Float32Array | Int32Array>(x: T, r: number): T => {
  const y = x.slice() as T;
  y.set(x.subarray(r));
  y.set(x.subarray(0, r), x.length - r);
  return y;
};
const hex = (v: number) => `0x${v.toString(16).padStart(8, '0')}`;

const isNaN32 = (bits: number) => (bits & 0x7f800000) === 0x7f800000 && (bits & 0x7fffff) !== 0;

/** Runs export `name` four times on inputs rotated by 0 to 3 elements; vo and so must hold the same `words` words, or
 * NaN in both where the words are floats. */
function expectLanes(name: string, words: number, inputs: { a?: Float32Array; b?: Float32Array; c?: Float32Array; ia?: Int32Array }, ints = false) {
  for (let r = 0; r < 4; r++) {
    if (inputs.a) view(Float32Array, 'a_ptr', N).set(rotate(inputs.a, r));
    if (inputs.b) view(Float32Array, 'b_ptr', N).set(rotate(inputs.b, r));
    if (inputs.c) view(Float32Array, 'c_ptr', N).set(rotate(inputs.c, r));
    if (inputs.ia) view(Int32Array, 'ia_ptr', N).set(rotate(inputs.ia, r));
    ex[name]!(N);
    const v = view(Uint32Array, 'vo_ptr', words), s = view(Uint32Array, 'so_ptr', words);
    const at = v.findIndex((x, i) => x !== s[i] && (ints || !(isNaN32(x) && isNaN32(s[i]!))));
    const where = at < 0 ? {} : { at, vector: hex(v[at]!), scalar: hex(s[at]!), a: inputs.a && rotate(inputs.a, r)[at % N] };
    expect({ name, rotation: r, at, ...where }).toEqual({ name, rotation: r, at: -1 });
  }
}

test('the helper module compiles without warnings', () => expect(helpers.stderr).toBe(''));

describe('every vector helper equals its scalar helper bit for bit, in every lane', () => {
  const unary = ['abs', 'trunc', 'floor', 'ceil', 'round', 'mod', 'sqrt', 'flush', 'exp2', 'log2', 'exp', 'exp_half',
    'midi_offset_to_ratio', 'db_to_magnitude', 'quick_tanh', 'tanh', 'hard_tanh', 'algebraic_sat'];
  for (const name of unary) test(name, () => expectLanes(name, N, { a: A }));
  for (const name of ['to_int', 'floor_to_int', 'round_to_int']) test(name, () => expectLanes(name, N, { a: A }, true));

  // musl's sinf, cosf and tanf run per lane, so the lanes equal the scalar calls.
  for (const name of ['sin', 'cos', 'tan']) test(`${name} (libm per lane)`, () => expectLanes(name, N, { a: A }));

  for (const name of ['to_float', 'pow2_to_float']) test(name, () => expectLanes(name, N, { ia: INTS }));

  for (const name of ['min', 'max', 'pow', 'fast_pow', 'clamp', 'mul_add', 'mul_sub', 'interpolate', 'mask_load'])
    test(name, () => expectLanes(name, N, { a: A2, b: B2, c: C2 }));

  test('sum in poly_float order', () => expectLanes('sum', N / 4, { a: A }));
  test('transpose and broadcast', () => expectLanes('transpose', 2 * N, { a: A }));
  test('polynomial weights', () => expectLanes('polynomial_weights', 4 * N, { a: A }));
  test("Lagrange read of the reverb's feedback lines", () => expectLanes('lagrange', N, { a: A, b: shuffled(A), ia: INTS }));

  // Four filters with coefficients from 0.01 to 1.3 on loud noise that stops at frame 256, so the states decay through
  // the flush threshold. The vector filter takes over the scalar states at frame 512; their final states must agree.
  const input = Float32Array.from({ length: N }, (_, i) => (i < 1024 ? 4 * (random() - 0.5) : 0));
  const coefficients = Float32Array.from({ length: N }, (_, i) => [0.01, 0.2, 0.7, 1.3][i] ?? 0);
  for (const [mode, name] of ['tick_basic', 'tick with algebraic_sat', 'tick with quick_tanh', 'tick with tanh'].entries())
    test(`one-pole ${name}, gather and scatter`, () => {
      view(Float32Array, 'a_ptr', N).set(input);
      view(Float32Array, 'c_ptr', N).set(coefficients);
      ex.one_pole!(mode, N);
      const v = view(Uint32Array, 'vo_ptr', N + 12), s = view(Uint32Array, 'so_ptr', N + 12);
      expect({ mode, at: v.findIndex((x, i) => x !== s[i]) }).toEqual({ mode, at: -1 });
      expect(view(Float32Array, 'so_ptr', N).subarray(4 * 1000).some((x) => x === 0)).toBe(true); // flushed to 0
    });
});

type Event = { frame: number; param: string; value: number };

/** Renders `input` through `module` in random block splits, with `events` (param 'reset' for a reset). */
function run(spec: ProcessorSpec, module: WebAssembly.Module, input: Float32Array[], events: Event[]): Float32Array[] {
  const engine = createEngine(spec, module, SR, input.length);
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

describe('the SIMD builds equal the scalar builds bit for bit', () => {
  // Without -msimd128 the modules take their scalar path: one dap_ladder_filter per channel, dap_reverb_tick.
  test('ladder_filter: 1 to 5 channels (lane groups of 1 to 4), every parameter, a reset', async () => {
    const scalar = build([`-DSIMD_MODULE="../../wasm/filters/ladder_filter.c"`]);
    expect(scalar.stderr).toBe('');
    const events: Event[] = [
      { frame: 1000, param: 'resonance', value: 0.95 }, { frame: 2000, param: 'drive', value: 24 },
      { frame: 3000, param: 'cutoff', value: 5000 }, { frame: 4000, param: 'blend', value: 1.3 },
      { frame: 5000, param: 'style', value: 1 }, { frame: 6000, param: 'reset', value: 0 },
      { frame: 7000, param: 'style', value: 2 }, { frame: 8000, param: 'style', value: 3 },
      { frame: 9000, param: 'style', value: 4 }, { frame: 10000, param: 'cutoff', value: 80 },
    ];
    for (let channels = 1; channels <= 5; channels++) {
      const input = Array.from({ length: channels }, (_, c) => noise(12000, c + 1, 2));
      const vector = run(ladderFilter.spec, await ladderFilter.load(), input, events);
      const reference = run(ladderFilter.spec, scalar.module, input, events);
      reference.forEach((r, c) => expect({ channels, c, same: same(vector[c]!, r) }).toEqual({ channels, c, same: true }));
    }
  });

  test('reverb: every parameter, a reset, and a tail through the flush threshold', async () => {
    const scalar = build([`-DSIMD_MODULE="../../wasm/effects/reverb.c"`, '-DNDEBUG']);
    expect(scalar.stderr).toBe('');
    // After the reset at frame 20,000 a 1,000-frame burst at size 0 and decay 0.1 s decays below 1e-20 within 7 s.
    const length = 360000;
    const input = [1, 2].map((s) => noise(length, s, 0.8).map((x, i) => (i < 8000 || (i > 20000 && i < 21000) ? x : 0)));
    const events: Event[] = [
      { frame: 0, param: 'wet', value: 1 }, { frame: 1000, param: 'chorusAmount', value: 0.9 },
      { frame: 1500, param: 'chorusFrequency', value: 5 }, { frame: 2000, param: 'size', value: 0.9 },
      { frame: 3000, param: 'delay', value: 0.02 }, { frame: 4000, param: 'lowCutoff', value: 60 },
      { frame: 4100, param: 'lowGain', value: -12 }, { frame: 4200, param: 'highCutoff', value: 80 },
      { frame: 4300, param: 'highGain', value: -6 }, { frame: 5000, param: 'preLowCutoff', value: 40 },
      { frame: 5100, param: 'preHighCutoff', value: 100 }, { frame: 6000, param: 'decay', value: 0.1 },
      { frame: 20000, param: 'reset', value: 0 }, { frame: 20000, param: 'size', value: 0 },
    ];
    const vector = run(reverb.spec, await reverb.load(), input, events);
    const reference = run(reverb.spec, scalar.module, input, events);
    reference.forEach((r, c) => expect({ c, same: same(vector[c]!, r) }).toEqual({ c, same: true }));
    expect(vector.every((x) => x.subarray(length - 10000).every((v) => v === 0))).toBe(true); // flushed to exact zeros
  });
});
