import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import {
  basicPitch, FRAMES, HOP, LOWEST_MIDI, NOTES, noteActivations, SAMPLE_RATE, SAMPLES, sliceActivation, sliceOffset,
} from '../../src/analysis/basic_pitch.ts';

/** onnxruntime 1.32.0's output StatefulPartitionedCall:1 of nmp.onnx on each case, one thread, recorded by
 * scripts/basic-pitch-reference.py fixtures (provenance in cases.json; inputs and outputs in cases.f32). */
const fixtures = new URL('../fixtures/analysis/basic_pitch/', import.meta.url);
const index = JSON.parse(readFileSync(new URL('cases.json', fixtures), 'utf8')) as {
  cases: { name: string; length: number; offset: number; input: number; output: number; activation: number; kind: string }[];
};
const bytes = readFileSync(new URL('cases.f32', fixtures));
const blob = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
const cases = index.cases.map((c) => ({
  ...c,
  samples: blob.slice(c.input, c.input + c.length),
  ort: blob.subarray(c.output, c.output + FRAMES * NOTES),
  /** chords.neural's pooled vector before its fold, computed by numpy from `ort` */
  pooled: blob.subarray(c.activation, c.activation + NOTES),
}));
const real = (c: { name: string }) => c.name.startsWith('c-major');

/** Tolerances, max abs error against onnxruntime, from one measured cause: float32 rounding in near-silent CQT bins,
 * which the model's log normalization amplifies. Measured 2026-12-05: 5.1e-4 on the 440 Hz sine and 9.8e-5 on the
 * square wave, at most 3.3e-5 on the c-major recording. onnxruntime is no closer to the exact graph: against a
 * float64 evaluation (scripts/basic-pitch-reference.py float64) it is off by 4.6e-4 and 1.2e-4 on those two tones, the
 * port by 2.6e-4 and 3.2e-5, and the port is the closer one on 12 of the 13 fixtures (scripts/basic-pitch-eval.mjs). */
const TOL = { tones: 1e-3, recording: 1e-4 };
const maxError = (a: ArrayLike<number>, b: ArrayLike<number>) => {
  let e = 0;
  for (let i = 0; i < a.length; i++) e = Math.max(e, Math.abs(a[i]! - b[i]!));
  return e;
};

/** The raw exports, for the rewrite switch and the frame count the TS API does not expose. */
interface Exports {
  memory: WebAssembly.Memory;
  basic_pitch_init(): number;
  basic_pitch_input(): number;
  basic_pitch_output(): number;
  basic_pitch_rewrites(mask: number): void;
  basic_pitch_notes(n: number): number;
  basic_pitch_slice(n: number): number;
  basic_pitch_finite(n: number): number;
}
const raw = async () => {
  const ex = new WebAssembly.Instance(await basicPitch.load(), {}).exports as unknown as Exports;
  expect(ex.basic_pitch_init()).toBe(0);
  const input = new Float32Array(ex.memory.buffer, ex.basic_pitch_input(), SAMPLES);
  const output = new Float32Array(ex.memory.buffer, ex.basic_pitch_output(), FRAMES * NOTES);
  return { ex, input, output };
};
/** Rewrite bits of c/analysis/basic_pitch.h: frames only, sparse CQT kernels, merged harmonic kernel, its FFT. */
const REWRITES = { plain: 0, frames: 1, sparse: 2, merge: 4, fft: 8, all: 15 };

/** chords.neural's pooling in float32: frames t with offset <= 256 t < offset + length, max(a - 0.1, 0), summed in
 * frame order, divided by the frame count. */
function pool(roll: ArrayLike<number>, length: number): Float32Array {
  const offset = sliceOffset(length), out = new Float32Array(NOTES);
  const first = Math.ceil(offset / HOP), last = Math.min(FRAMES, Math.ceil((offset + length) / HOP));
  for (let g = 0; g < NOTES; g++) {
    let sum = 0;
    for (let t = first; t < last; t++) sum = Math.fround(sum + Math.max(Math.fround(roll[t * NOTES + g]! - Math.fround(0.1)), 0));
    out[g] = Math.fround(sum / (last - first));
  }
  return out;
}

describe('basic_pitch', () => {
  test('the fixtures are the recorded cases: 13, with the prototype offsets', () => {
    expect(cases.length).toBe(13);
    for (const c of cases) expect(c.offset).toBe(sliceOffset(c.length));
    expect(cases.map((c) => c.length)).toContain(SAMPLES);
    expect(cases.map((c) => c.length)).toContain(1);
  });

  test('noteActivations equals onnxruntime on every fixture: tones within 1e-3, the recording within 1e-4', async () => {
    for (const c of cases) {
      const e = maxError(await noteActivations(c.samples), c.ort);
      expect({ name: c.name, ok: e <= (real(c) ? TOL.recording : TOL.tones) }).toEqual({ name: c.name, ok: true });
    }
  });

  test('every exact rewrite alone, all of them and none equal onnxruntime within the same tolerances', async () => {
    const { ex, input, output } = await raw();
    for (const [name, mask] of Object.entries(REWRITES)) {
      ex.basic_pitch_rewrites(mask);
      for (const c of cases) {
        input.set(c.samples);
        expect(ex.basic_pitch_notes(c.length)).toBe(c.offset);
        const e = maxError(output, c.ort);
        expect({ name, c: c.name, ok: e <= (real(c) ? TOL.recording : TOL.tones) }).toEqual({ name, c: c.name, ok: true });
      }
    }
  });

  test('the rewrites only regroup float sums: all of them against the plain graph within 1e-6', async () => {
    // Measured 2026-12-05: at most 7.5e-7 over the 13 fixtures, far below the distance of either to onnxruntime.
    const a = await raw(), b = await raw();
    a.ex.basic_pitch_rewrites(REWRITES.plain);
    b.ex.basic_pitch_rewrites(REWRITES.all);
    for (const c of cases) {
      for (const m of [a, b]) {
        m.input.set(c.samples);
        m.ex.basic_pitch_notes(c.length);
      }
      const e = maxError(a.output, b.output);
      expect({ c: c.name, ok: e <= 1e-6 }).toEqual({ c: c.name, ok: true });
    }
  });

  test('sliceActivation is chords.neural before its fold: numpy\'s pooled vector within 1e-3 on tones, 1e-5 on the recording', async () => {
    // Measured 2026-12-05: 1.1e-4 on the sine, 1.1e-5 on the square wave, at most 3.2e-6 on the recording.
    for (const c of cases) {
      const e = maxError(await sliceActivation(c.samples), c.pooled);
      expect({ name: c.name, ok: e <= (real(c) ? 1e-5 : TOL.tones) }).toEqual({ name: c.name, ok: true });
    }
  });

  test('the pooling semantics: float32 floor-and-mean over in-slice frames gives numpy\'s vector bit for bit from the same roll, and the Wasm pooling equals it on its own roll', async () => {
    const model = await basicPitch.create();
    for (const c of cases) {
      expect({ c: c.name, v: Array.from(pool(c.ort, c.length)) }).toEqual({ c: c.name, v: Array.from(c.pooled) });
      // The frame-restricted slice path computes only the frames it pools, bit for bit as the full roll has them.
      const mine = model.sliceActivation(c.samples), roll = model.noteActivations(c.samples);
      expect({ c: c.name, v: Array.from(mine) }).toEqual({ c: c.name, v: Array.from(pool(roll, c.length)) });
    }
  });

  test('the frame window: frames t with offset <= 256 t < offset + length', async () => {
    const { ex, input } = await raw();
    const frames = (n: number) => (input.fill(0, 0, n), ex.basic_pitch_slice(n));
    expect(sliceOffset(12128)).toBe(15616); // 0.55 s: frames 61..108
    expect(frames(12128)).toBe(48);
    expect(sliceOffset(6615)).toBe(18432); // 0.30 s, a Cantoria window: frames 72..97
    expect(frames(6615)).toBe(26);
    expect(sliceOffset(1)).toBe(21760); // one sample: frame 85 alone
    expect(frames(1)).toBe(1);
    expect(sliceOffset(257)).toBe(21760); // samples 21,760 to 22,016: frames 85 and 86 start inside
    expect(frames(257)).toBe(2);
    expect(sliceOffset(SAMPLES)).toBe(0); // the whole batch: every frame starts inside it
    expect(frames(SAMPLES)).toBe(FRAMES);
  });

  test('the activation floor: a note at or below 0.1 in every in-slice frame pools to exactly 0, any other above 0', async () => {
    const model = await basicPitch.create();
    for (const c of cases) {
      const roll = model.noteActivations(c.samples), mine = model.sliceActivation(c.samples);
      const first = Math.ceil(c.offset / HOP), last = Math.min(FRAMES, Math.ceil((c.offset + c.length) / HOP));
      for (let g = 0; g < NOTES; g++) {
        let below = true;
        for (let t = first; t < last; t++) below &&= roll[t * NOTES + g]! <= Math.fround(0.1);
        expect({ c: c.name, g, zero: mine[g] === 0 }).toEqual({ c: c.name, g, zero: below });
      }
    }
    // Silence is not silent to the model: its bias pattern reaches 0.16 (onnxruntime), and numpy's pooled vector keeps
    // 6 of 88 notes above zero; the port's vector has its zeros on the same notes.
    const silence = cases.find((c) => c.name === 'silence')!;
    const zeros = (v: Float32Array) => Array.from(v, (x, g) => (x === 0 ? g : -1)).filter((g) => g >= 0);
    expect(zeros(silence.pooled).length).toBe(82);
    expect(zeros(model.sliceActivation(silence.samples))).toEqual(zeros(silence.pooled));
  });

  test('note index g is MIDI 21 + g: the slice activation of a sine peaks at its note, 110 to 880 Hz', async () => {
    // Measured 2026-12-05 at amplitude 0.5 over 0.55 s: peaks 0.457 (110 Hz) to 0.521 (440 and 880 Hz).
    for (const [hz, midi] of [[110, 45], [220, 57], [440, 69], [880, 81]] as const) {
      const sine = Float32Array.from({ length: 12128 }, (_, i) => 0.5 * Math.sin((2 * Math.PI * hz * i) / SAMPLE_RATE));
      const v = await sliceActivation(sine);
      expect(LOWEST_MIDI + v.indexOf(Math.max(...v))).toBe(midi);
      expect(Math.max(...v)).toBeGreaterThan(0.4);
    }
  });

  test('input validation: type, empty, too long, wrong rate, non-finite samples', async () => {
    await expect(noteActivations([0.1] as unknown as Float32Array)).rejects.toThrow(TypeError);
    await expect(noteActivations(new Float32Array(0))).rejects.toThrow('1..43844');
    await expect(sliceActivation(new Float32Array(SAMPLES + 1))).rejects.toThrow('1..43844');
    await expect(sliceActivation(new Float32Array(100), 44100)).rejects.toThrow('22050 Hz');
    await expect(noteActivations(Float32Array.of(0, NaN))).rejects.toThrow('finite');
    await expect(sliceActivation(Float32Array.of(Infinity))).rejects.toThrow('finite');
    const { ex } = await raw();
    expect(ex.basic_pitch_notes(0)).toBe(-2);
    expect(ex.basic_pitch_slice(SAMPLES + 1)).toBe(-2);
    expect(ex.basic_pitch_init()).toBe(-1); // once per instance
  });

  test('a call leaves no state behind: the same slice gives the same bits after another one', async () => {
    const model = await basicPitch.create();
    const [a, b] = [cases[0]!, cases[9]!];
    const first = model.sliceActivation(a.samples);
    model.noteActivations(b.samples);
    expect(Array.from(model.sliceActivation(a.samples))).toEqual(Array.from(first));
  });

  test('the module imports nothing', async () => {
    expect(WebAssembly.Module.imports(await basicPitch.load())).toEqual([]);
  });
});
