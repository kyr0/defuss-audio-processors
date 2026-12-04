/** The SIMD builds of diode_filter, dirty_filter and sallen_key_filter (channels in the lanes of one f32x4, see the
 * dap_*_filter4 cores) against their scalar builds (the same modules compiled without -msimd128, one scalar core per
 * channel), and the diode filter's own vector helpers against their scalar twins. Outputs must hold equal bits wherever
 * the scalar output is a number and a NaN wherever it is NaN: Wasm leaves a NaN result's sign and payload to the engine
 * (.vae/MEMORY.md, c/vital/simd.h). */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { diodeFilter } from '../../src/filters/diode_filter.ts';
import { dirtyFilter } from '../../src/filters/dirty_filter.ts';
import { sallenKeyFilter } from '../../src/filters/sallen_key_filter.ts';
import { createEngine } from '../../src/offline.ts';
import { RESET, type ProcessorSpec } from '../../src/spec.ts';
import { compileWasm } from '../cc.ts';
import { noise, SR } from '../dsp.ts';

// Each build below writes tmp/models_simd.wasm, so every build is read right after it is made.
const build = (flags: string[]) => {
  const { wasm, stderr } = compileWasm('tests/filters/models_simd.c', flags);
  return { stderr, module: new WebAssembly.Module(readFileSync(wasm)) };
};

const isNaN32 = (bits: number) => (bits & 0x7f800000) === 0x7f800000 && (bits & 0x7fffff) !== 0;
/** Index of the first word where `v` and `s` differ (NaN equal to NaN), or -1. */
const firstDifference = (v: Uint32Array, s: Uint32Array) =>
  v.length !== s.length ? 0 : v.findIndex((x, i) => x !== s[i] && !(isNaN32(x) && isNaN32(s[i]!)));
const bits = (x: Float32Array) => new Uint32Array(x.buffer, x.byteOffset, x.length);

describe("the diode filter's vector helpers equal their scalar twins bit for bit, in every lane", () => {
  const helpers = build(['-msimd128', '-fno-slp-vectorize']);
  const ex = new WebAssembly.Instance(helpers.module, {}).exports as unknown as Record<string, (n?: number) => number> & { memory: WebAssembly.Memory };
  const N = 4096;
  const view = (ptr: string) => new Uint32Array(ex.memory.buffer, ex[ptr]!(), N);
  // 0, -0, subnormals, the clip bounds and their neighbours, NaN of both signs and with a payload, +-inf, float32's
  // extremes, then random values within +-4.
  const edges = new Float32Array(new Uint32Array([0x00000000, 0x80000000, 0x00000001, 0x80000001, 0x3f800000, 0xbf800000,
    0x3f800001, 0xbf800001, 0x3f7fffff, 0xbf7fffff, 0x7f7fffff, 0xff7fffff, 0x7f800000, 0xff800000, 0x7fc00000, 0xffc00000,
    0x7fc00123]).buffer);
  let seed = 1;
  const input = Float32Array.from({ length: N }, (_, i) => edges[i] ?? ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 29 - 4));

  test('the helper module compiles without warnings', () => expect(helpers.stderr).toBe(''));
  for (const name of ['pass', 'clip'])
    test(name, () => {
      // Four rotations of the input, so every value passes through every lane.
      for (let r = 0; r < 4; r++) {
        new Float32Array(ex.memory.buffer, ex.a_ptr!(), N).set([...input.subarray(r), ...input.subarray(0, r)]);
        ex[name]!(N);
        expect({ name, r, at: firstDifference(view('vo_ptr'), view('so_ptr')) }).toEqual({ name, r, at: -1 });
      }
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

// Every parameter moves, the drive saturates, the resonance self-oscillates, every style runs, a reset lands mid-block,
// the cutoff reaches the top of its range. After frame 20,000 the input is silent and the resonance 0, so the states
// decay through the flush threshold and the outputs end in exact zeros.
const LENGTH = 40000;
const events = (styles: number): Event[] => [
  { frame: 1000, param: 'resonance', value: 1 }, { frame: 2000, param: 'drive', value: 30 },
  { frame: 3000, param: 'cutoff', value: 5000 }, { frame: 4000, param: 'blend', value: 1.3 },
  { frame: 5000, param: 'reset', value: 0 }, { frame: 6000, param: 'blend', value: 0.4 },
  ...Array.from({ length: styles }, (_, k) => ({ frame: 7000 + 1500 * k, param: 'style', value: k })),
  { frame: 7000 + 1500 * styles, param: 'cutoff', value: 21096.16015625 },
  { frame: 8000 + 1500 * styles, param: 'blend', value: 2 },
  { frame: 9000 + 1500 * styles, param: 'cutoff', value: 80 },
  { frame: 20000, param: 'resonance', value: 0 }, { frame: 20000, param: 'drive', value: 0 },
  { frame: 20000, param: 'cutoff', value: 1000 }, { frame: 20033, param: 'reset', value: 0 },
];

describe('the SIMD builds equal the scalar builds bit for bit', () => {
  const cases = [
    ['diode_filter', diodeFilter, 2],
    ['dirty_filter', dirtyFilter, 5],
    ['sallen_key_filter', sallenKeyFilter, 5],
  ] as const;
  for (const [name, processor, styles] of cases)
    test(`${name}: 1 to 5 channels (lane groups of 1 to 4), every parameter and style, resets`, async () => {
      const scalar = build([`-DSIMD_MODULE="../../wasm/filters/${name}.c"`, '-DNDEBUG']);
      expect(scalar.stderr).toBe('');
      const vectorModule = await processor.load();
      for (let channels = 1; channels <= 5; channels++) {
        const input = Array.from({ length: channels }, (_, c) => noise(LENGTH, c + 1, 2).map((x, i) => (i < 20000 ? x : 0)));
        const vector = run(processor.spec, vectorModule, input, events(styles));
        const reference = run(processor.spec, scalar.module, input, events(styles));
        reference.forEach((r, c) =>
          expect({ channels, c, at: firstDifference(bits(vector[c]!), bits(r)) }).toEqual({ channels, c, at: -1 }));
        expect(vector.every((x) => x.subarray(LENGTH - 1000).every((v) => v === 0))).toBe(true); // flushed to exact zeros
      }
    });
});
