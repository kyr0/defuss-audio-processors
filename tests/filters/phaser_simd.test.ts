/** The SIMD paths of phaser_filter (channels in four lanes, dap_phaser_filter4) and phaser (left and right in two lanes,
 * dap_phaser4) against their scalar paths, and the vector helpers of c/filters/phaser_filter.h against their scalar
 * twins (tests/filters/phaser_simd.c). Every lane must hold the scalar result's exact bits where that result is a
 * number, and a NaN where it is NaN: Wasm leaves a NaN result's sign and payload to the engine (.vae/MEMORY.md). */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { phaser } from '../../src/effects/phaser.ts';
import { phaserFilter } from '../../src/filters/phaser_filter.ts';
import { createEngine } from '../../src/offline.ts';
import { RESET, type ProcessorSpec } from '../../src/spec.ts';
import { compileWasm } from '../cc.ts';
import { noise, SR } from '../dsp.ts';

// Each build below writes tmp/phaser_simd.wasm, so every build is read right after it is made.
const build = (flags: string[]) => {
  const { wasm, stderr } = compileWasm('tests/filters/phaser_simd.c', flags);
  return { stderr, module: new WebAssembly.Module(readFileSync(wasm)) };
};
const helpers = build(['-msimd128', '-fno-slp-vectorize']);
const ex = new WebAssembly.Instance(helpers.module, {}).exports as unknown as Record<string, (...args: number[]) => number> & { memory: WebAssembly.Memory };
ex.init!();

const isNaN32 = (bits: number) => (bits & 0x7f800000) === 0x7f800000 && (bits & 0x7fffff) !== 0;
/** The first index where a and b differ in bits, unless both are NaN there; -1 if none. */
const firstDifference = (a: Uint32Array, b: Uint32Array) => a.findIndex((x, i) => x !== b[i] && !(isNaN32(x) && isNaN32(b[i]!)));
const bits = (x: Float32Array) => new Uint32Array(x.buffer, x.byteOffset, x.length);

const N = 4096;
let seed = 1;
const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
const fromBits = (b: number[]) => Array.from(new Float32Array(new Uint32Array(b).buffer));
const EDGES = [
  ...fromBits([0x00000000, 0x80000000, 0x00000001, 0x80000001, 0x007fffff, 0x00800000, 0x7f7fffff, 0xff7fffff,
    0x7f800000, 0xff800000, 0x7fc00000, 0xffc00000]),
  0.5, -0.5, 1, -1, 1.5, 2, 1e10, -1e10, 2147483648, -2147483904,
  // frequency ratios at and next to the table's points and ends (2048 points per unit ratio)
  1 / 2048, 2047 / 2048, -1 / 2048, -2 / 2048, 0.99999994, 1.0000001, 1e-7, -1e-7,
];
/** EDGES, then `pick()` values, N in all. */
const grid = (pick: () => number) => Float32Array.from({ length: N }, (_, i) => (i < EDGES.length ? EDGES[i]! : pick()));
const view = <T extends Float32Array | Uint32Array>(make: new (b: ArrayBuffer, o: number, n: number) => T, ptr: string, n: number) =>
  new make(ex.memory.buffer as ArrayBuffer, ex[ptr]!(), n);
const rotate = (x: Float32Array, r: number) => Float32Array.from({ length: x.length }, (_, i) => x[(i + r) % x.length]!);

/** Runs export `name` on inputs rotated by 0 to 3 elements, so every value passes through every lane. */
function expectLanes(name: string, words: number, inputs: { a: Float32Array; b?: Float32Array; c?: Float32Array }) {
  for (let r = 0; r < 4; r++) {
    view(Float32Array, 'a_ptr', N).set(rotate(inputs.a, r));
    if (inputs.b) view(Float32Array, 'b_ptr', N).set(rotate(inputs.b, r));
    if (inputs.c) view(Float32Array, 'c_ptr', N).set(rotate(inputs.c, r));
    ex[name]!(N);
    const at = firstDifference(view(Uint32Array, 'vo_ptr', words), view(Uint32Array, 'so_ptr', words));
    expect({ name, rotation: r, at }).toEqual({ name, rotation: r, at: -1 });
  }
}

test('the helper module compiles without warnings', () => expect(helpers.stderr).toBe(''));

describe('the vector helpers equal their scalar twins bit for bit, in every lane', () => {
  test('Catmull-Rom weights', () => expectLanes('catmull_weights', 4 * N, { a: grid(() => (random() - 0.5) * 4) }));

  test('coefficient table lookup, ratios inside and outside [0, 1]', () =>
    expectLanes('lookup_cubic', N, { a: grid(() => (random() < 0.9 ? random() : (random() - 0.5) * 8)) }));

  test('stage coefficient of a cutoff against a base cutoff', () => {
    const note = () => 8 + 128 * random();
    const base = grid(note);
    const ratio = Float32Array.from(base, (m) => (random() < 0.9 ? (440 * 2 ** ((m - 69) / 12)) / SR : random() * 2));
    expectLanes('coefficient', N, { a: grid(() => note() + (random() - 0.5) * 100), b: base, c: ratio });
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
  // Without -msimd128 the modules take their scalar path: one dap_phaser_filter per channel, dap_phaser.
  test('phaser_filter: 1 to 5 channels (one or two groups of four lanes), every parameter, NaN, subnormals, a reset', async () => {
    const scalar = build([`-DSIMD_MODULE="../../wasm/filters/phaser_filter.c"`]);
    expect(scalar.stderr).toBe('');
    const events: Event[] = [
      { frame: 1000, param: 'resonance', value: 0.95 }, { frame: 2000, param: 'drive', value: 30 },
      { frame: 3000, param: 'cutoff', value: 100 }, { frame: 4000, param: 'blend', value: 1.3 },
      { frame: 5000, param: 'style', value: 1 }, { frame: 6000, param: 'clean', value: 1 },
      { frame: 7000, param: 'blend', value: 2 }, { frame: 8000, param: 'reset', value: 0 },
      { frame: 8000, param: 'cutoff', value: 20 }, { frame: 10000, param: 'clean', value: 0 },
      { frame: 11000, param: 'cutoff', value: 136 },
    ];
    for (let channels = 1; channels <= 5; channels++) {
      // Channel c: noise; a NaN and an infinity at frames 7500 and 7600, which the reset at 8000 clears; subnormal
      // noise from 9000 to 10000.
      const input = Array.from({ length: channels }, (_, c) =>
        noise(12000, c + 1, 2).map((x, i) => (i === 7500 + c ? NaN : i === 7600 ? -Infinity : i >= 9000 && i < 10000 ? x * 1e-39 : x)));
      const vector = run(phaserFilter.spec, await phaserFilter.load(), input, events);
      const reference = run(phaserFilter.spec, scalar.module, input, events);
      reference.forEach((r, c) => expect({ channels, c, at: firstDifference(bits(vector[c]!), bits(r)) }).toEqual({ channels, c, at: -1 }));
      expect(vector[0]!.subarray(7600, 8000).some(Number.isNaN)).toBe(true); // the NaN went through the feedback
      expect(vector[0]!.subarray(8100).every(Number.isFinite)).toBe(true); // and the reset cleared it
    }
  });

  test('phaser: every parameter, the phase quirk, NaN, a reset, and a tail through the flush threshold', async () => {
    const scalar = build([`-DSIMD_MODULE="../../wasm/effects/phaser.c"`]);
    expect(scalar.stderr).toBe('');
    // Noise until frame 30,000 with a NaN at 20,000 (cleared by the reset at 22,000), then silence. The blend ramp at
    // 10,000 mixes all three taps.
    const length = 150000;
    const input = [1, 2].map((s) => noise(length, s, 0.8).map((x, i) => (i === 20000 ? NaN : i < 30000 ? x : 0)));
    const events: Event[] = [
      { frame: 0, param: 'rate', value: 12 }, { frame: 1000, param: 'mix', value: 0.7 },
      { frame: 2000, param: 'feedback', value: 0.95 }, { frame: 3000, param: 'center', value: 40 },
      { frame: 4000, param: 'modDepth', value: 48 }, { frame: 5000, param: 'phaseOffset', value: 1 },
      { frame: 6000, param: 'rate', value: 0 }, { frame: 8000, param: 'blend', value: 0.5 },
      { frame: 10000, param: 'blend', value: 1.5 }, { frame: 12000, param: 'rate', value: 3 },
      { frame: 14000, param: 'phaseOffset', value: 0.25 }, { frame: 16000, param: 'center', value: 120 },
      { frame: 22000, param: 'reset', value: 0 }, { frame: 22000, param: 'mix', value: 1 },
    ];
    const vector = run(phaser.spec, await phaser.load(), input, events);
    const reference = run(phaser.spec, scalar.module, input, events);
    reference.forEach((r, c) => expect({ c, at: firstDifference(bits(vector[c]!), bits(r)) }).toEqual({ c, at: -1 }));
    expect(vector.every((x) => x.subarray(20000, 22000).some(Number.isNaN))).toBe(true);
    expect(vector.every((x) => x.subarray(length - 10000).every((v) => v === 0))).toBe(true); // flushed to exact zeros
  });
});
