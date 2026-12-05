/** Basic Pitch note activations: Spotify's polyphonic note model (ICASSP 2022, Apache-2.0, weights in
 * c/analysis/basic_pitch/) ported from its ONNX export to C/Wasm (c/analysis/basic_pitch.h). Input is mono audio at
 * 22,050 Hz, at most 43,844 samples (about 2 s): one model batch, into which a shorter slice is zero-padded at the
 * offset the chord-ranking prototype uses ((43,844 - length) / 2, rounded down to a whole hop of 256 samples). A
 * tool, not a processor, in its own Wasm module of 167 KB, 116 KB of it weights; an instance holds 7.5 MB of
 * memory. VERIFIED: tests/analysis/basic_pitch.test.ts compares both functions with onnxruntime 1.32.0 on committed
 * fixtures: activations within 5.1e-4 on a pure tone and 3.3e-5 on a recording (float32 rounding that the model's log
 * normalization amplifies; onnxruntime is as far from a float64 evaluation). */
import { load as loadWasm } from '../offline.ts';

/** The model's sample rate in Hz. */
export const SAMPLE_RATE = 22050;
/** Samples in one model batch. */
export const SAMPLES = 43844;
/** Frames per batch, one every HOP samples. */
export const FRAMES = 172;
export const HOP = 256;
/** Notes per frame, MIDI LOWEST_MIDI (A0) to LOWEST_MIDI + 87 (C8). */
export const NOTES = 88;
export const LOWEST_MIDI = 21;

interface Exports {
  memory: WebAssembly.Memory;
  basic_pitch_init(): number;
  basic_pitch_input(): number;
  basic_pitch_output(): number;
  basic_pitch_finite(n: number): number;
  basic_pitch_rewrites(mask: number): void;
  basic_pitch_notes(n: number): number;
  basic_pitch_slice(n: number): number;
}

const wasm = new URL('../../wasm/analysis/basic_pitch.wasm', import.meta.url);

/** The batch offset of a slice of `length` samples, as the prototype's chords.neural places it. */
export const sliceOffset = (length: number): number => Math.floor((SAMPLES - length) / 2 / HOP) * HOP;

/** One Wasm instance; calls run one at a time on it. */
export class BasicPitch {
  private readonly ex: Exports;
  private readonly input: Float32Array;
  private readonly output: Float32Array;

  constructor(module: WebAssembly.Module) {
    this.ex = new WebAssembly.Instance(module, {}).exports as unknown as Exports;
    const status = this.ex.basic_pitch_init();
    if (status !== 0) throw new Error(`basic_pitch: init failed (${status})`);
    // Memory grows only inside basic_pitch_init, so these views stay valid for the instance's life.
    this.input = new Float32Array(this.ex.memory.buffer, this.ex.basic_pitch_input(), SAMPLES);
    this.output = new Float32Array(this.ex.memory.buffer, this.ex.basic_pitch_output(), FRAMES * NOTES);
  }

  private put(samples: Float32Array, sampleRate: number): number {
    if (!(samples instanceof Float32Array)) throw new TypeError('Expected Float32Array audio');
    if (sampleRate !== SAMPLE_RATE) throw new RangeError(`Basic Pitch needs ${SAMPLE_RATE} Hz audio; resample it first`);
    if (samples.length < 1 || samples.length > SAMPLES) throw new RangeError(`Basic Pitch slice must contain 1..${SAMPLES} samples`);
    this.input.set(samples);
    if (this.ex.basic_pitch_finite(samples.length) !== samples.length) throw new RangeError('Audio samples must be finite');
    return samples.length;
  }

  /** The note activations of every frame of the batch, row-major: [frame * 88 + note], note 0 = MIDI 21; frame t
   * centres on sample t * 256 of the batch, which holds `samples` from sliceOffset(samples.length) on. */
  noteActivations(samples: Float32Array, sampleRate = SAMPLE_RATE): Float32Array {
    const n = this.put(samples, sampleRate);
    this.ex.basic_pitch_notes(n);
    return this.output.slice();
  }

  /** The prototype's slice evidence before its fold: per note, the mean over the frames that start inside the slice
   * of max(activation - 0.1, 0). */
  sliceActivation(slice: Float32Array, sampleRate = SAMPLE_RATE): Float32Array {
    const n = this.put(slice, sampleRate);
    this.ex.basic_pitch_slice(n);
    return this.output.slice(0, NOTES);
  }
}

/** Compiles (once) and returns the Basic Pitch Wasm module. */
const load = () => loadWasm({ wasm });

let shared: Promise<BasicPitch> | undefined;
/** One instance for the one-shot functions: each call runs synchronously on it, so calls never interleave. A failed
 * load or init is not kept, so the next call retries, as load() itself does. */
const instance = () =>
  (shared ??= load().then((m) => new BasicPitch(m)).catch((error: unknown) => {
    shared = undefined;
    throw error;
  }));

/** Note activations of one batch (see BasicPitch.noteActivations): Float32Array(172 * 88). */
export async function noteActivations(samples: Float32Array, sampleRate = SAMPLE_RATE): Promise<Float32Array> {
  return (await instance()).noteActivations(samples, sampleRate);
}

/** Slice evidence of one slice (see BasicPitch.sliceActivation): Float32Array(88), MIDI 21 to 108. */
export async function sliceActivation(slice: Float32Array, sampleRate = SAMPLE_RATE): Promise<Float32Array> {
  return (await instance()).sliceActivation(slice, sampleRate);
}

export const basicPitch = {
  wasm,
  load,
  /** A model in its own Wasm instance. */
  create: async () => new BasicPitch(await load()),
  /** The instance the one-shot functions use, for callers that run synchronously on it too (the chord ranker), so a
   * page holds one 7.5 MB instance instead of two. */
  shared: instance,
};
