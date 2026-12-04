/** The SIMD build of synth_lfo (left and right in two lanes of one f32x4) against its scalar build (the same module
 * compiled without -msimd128). Outputs must hold equal bits wherever the scalar output is a number and a NaN wherever
 * it is NaN: Wasm leaves a NaN result's sign and payload to the engine (.vae/MEMORY.md, c/lib/simd.h). */
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { synthLfo } from '../../src/modulators/synth_lfo.ts';
import { createEngine } from '../../src/offline.ts';
import { RESET } from '../../src/spec.ts';
import { compileWasm } from '../cc.ts';
import { SR } from '../dsp.ts';

const isNaN32 = (bits: number) => (bits & 0x7f800000) === 0x7f800000 && (bits & 0x7fffff) !== 0;
const firstDifference = (v: Uint32Array, s: Uint32Array) =>
  v.length !== s.length ? 0 : v.findIndex((x, i) => x !== s[i] && !(isNaN32(x) && isNaN32(s[i]!)));
const bits = (x: Float32Array) => new Uint32Array(x.buffer, x.byteOffset, x.length);

type Event = { frame: number; param: string; value: number };

/** Renders `length` frames through `module` in random block splits, with `events` (param 'reset' for a reset). */
function run(module: WebAssembly.Module, length: number, events: Event[]): Float32Array[] {
  const { spec } = synthLfo;
  const engine = createEngine(spec, module, SR, 2);
  for (const e of events) engine.schedule(e.frame, e.param === 'reset' ? RESET : spec.params.findIndex((p) => p.name === e.param), e.value);
  const out = engine.outputs.map(() => new Float32Array(length));
  let s = 11;
  for (let at = 0; at < length; ) {
    s = (s * 1103515245 + 12345) % 2 ** 31;
    const n = Math.min(length - at, 1 + (s % engine.block));
    engine.process(n);
    engine.outputs.forEach((b, c) => out[c]!.set(b.subarray(0, n), at));
    at += n;
  }
  return out;
}

// Each mode runs 12,000 frames with gates on and off, a stereo offset, delay and fade, both smoothing settings, every
// default shape and a custom one, tempo sync, and a reset.
test('synth_lfo: every mode, shape and parameter, gates and resets, random block splits', async () => {
  const { wasm, stderr } = compileWasm('tests/modulators/synth_lfo_simd.c', ['-DSIMD_MODULE="../../wasm/modulators/synth_lfo.c"']);
  expect(stderr).toBe('');
  const scalar = new WebAssembly.Module(readFileSync(wasm));
  const events: Event[] = [
    { frame: 0, param: 'sync', value: 0 }, { frame: 0, param: 'frequency', value: 7 },
    { frame: 0, param: 'stereo', value: 0.3 }, { frame: 0, param: 'phase', value: 0.2 },
    { frame: 0, param: 'smoothTime', value: 0.01 },
  ];
  for (let mode = 0; mode < 6; mode++) {
    const t = 12000 * mode;
    events.push(
      { frame: t, param: 'mode', value: mode }, { frame: t + 100, param: 'gate', value: 1 },
      { frame: t + 1000, param: 'delay', value: 0.02 }, { frame: t + 1000, param: 'fade', value: 0.03 },
      { frame: t + 1500, param: 'gate', value: 1 }, { frame: t + 3000, param: 'shape', value: (mode + 2) % 6 },
      { frame: t + 4000, param: 'smoothMode', value: 0 }, { frame: t + 5000, param: 'frequency', value: 300 },
      { frame: t + 6000, param: 'gate', value: 0 }, { frame: t + 7000, param: 'stereo', value: -0.5 },
      { frame: t + 7500, param: 'gate', value: 1 }, { frame: t + 8000, param: 'smoothMode', value: 1 },
      { frame: t + 8000, param: 'smoothTime', value: 0 }, { frame: t + 9000, param: 'sync', value: 1 },
      { frame: t + 9500, param: 'reset', value: 0 }, { frame: t + 10000, param: 'gate', value: 0 },
      { frame: t + 11000, param: 'sync', value: 0 }, { frame: t + 11000, param: 'frequency', value: 7 },
      { frame: t + 11000, param: 'delay', value: 0 }, { frame: t + 11000, param: 'fade', value: 0 },
      { frame: t + 11000, param: 'stereo', value: 0.3 }, { frame: t + 11000, param: 'smoothTime', value: 0.01 },
    );
  }
  // A custom shape of four points with curved segments for the last 12,000 frames.
  const c = 72000;
  events.push({ frame: c, param: 'shape', value: 6 }, { frame: c, param: 'customPoints', value: 4 });
  [[0, 0, 3], [0.3, 1, -5], [0.7, 0.2, 0], [1, 0, 0]].forEach(([x, y, power], i) =>
    events.push({ frame: c, param: 'customIndex', value: i }, { frame: c, param: 'customX', value: x! },
      { frame: c, param: 'customY', value: y! }, { frame: c, param: 'customPower', value: power! }));
  events.push({ frame: c + 100, param: 'gate', value: 1 }, { frame: c + 6000, param: 'customSmooth', value: 1 });
  const length = c + 12000;
  const vector = run(await synthLfo.load(), length, events);
  const reference = run(scalar, length, events);
  reference.forEach((r, ch) => expect({ ch, at: firstDifference(bits(vector[ch]!), bits(r)) }).toEqual({ ch, at: -1 }));
  expect(new Set(reference[0]).size).toBeGreaterThan(1000);
});
