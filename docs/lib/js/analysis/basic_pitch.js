import { l as load$1 } from '../offline-Cso5SrRk.js';
import '../engine-DzR_yWgX.js';
import '../spec-Bbndk8nJ.js';

const SAMPLE_RATE = 22050;
const SAMPLES = 43844;
const FRAMES = 172;
const HOP = 256;
const NOTES = 88;
const LOWEST_MIDI = 21;
const wasm = new URL("../../wasm/analysis/basic_pitch.wasm", import.meta.url);
const sliceOffset = (length) => Math.floor((SAMPLES - length) / 2 / HOP) * HOP;
class BasicPitch {
  ex;
  input;
  output;
  constructor(module) {
    this.ex = new WebAssembly.Instance(module, {}).exports;
    const status = this.ex.basic_pitch_init();
    if (status !== 0) throw new Error(`basic_pitch: init failed (${status})`);
    this.input = new Float32Array(this.ex.memory.buffer, this.ex.basic_pitch_input(), SAMPLES);
    this.output = new Float32Array(this.ex.memory.buffer, this.ex.basic_pitch_output(), FRAMES * NOTES);
  }
  put(samples, sampleRate) {
    if (!(samples instanceof Float32Array)) throw new TypeError("Expected Float32Array audio");
    if (sampleRate !== SAMPLE_RATE) throw new RangeError(`Basic Pitch needs ${SAMPLE_RATE} Hz audio; resample it first`);
    if (samples.length < 1 || samples.length > SAMPLES) throw new RangeError(`Basic Pitch slice must contain 1..${SAMPLES} samples`);
    this.input.set(samples);
    if (this.ex.basic_pitch_finite(samples.length) !== samples.length) throw new RangeError("Audio samples must be finite");
    return samples.length;
  }
  /** The note activations of every frame of the batch, row-major: [frame * 88 + note], note 0 = MIDI 21; frame t
   * centres on sample t * 256 of the batch, which holds `samples` from sliceOffset(samples.length) on. */
  noteActivations(samples, sampleRate = SAMPLE_RATE) {
    const n = this.put(samples, sampleRate);
    this.ex.basic_pitch_notes(n);
    return this.output.slice();
  }
  /** The prototype's slice evidence before its fold: per note, the mean over the frames that start inside the slice
   * of max(activation - 0.1, 0). */
  sliceActivation(slice, sampleRate = SAMPLE_RATE) {
    const n = this.put(slice, sampleRate);
    this.ex.basic_pitch_slice(n);
    return this.output.slice(0, NOTES);
  }
}
const load = () => load$1({ wasm });
let shared;
const instance = () => shared ??= load().then((m) => new BasicPitch(m)).catch((error) => {
  shared = void 0;
  throw error;
});
async function noteActivations(samples, sampleRate = SAMPLE_RATE) {
  return (await instance()).noteActivations(samples, sampleRate);
}
async function sliceActivation(slice, sampleRate = SAMPLE_RATE) {
  return (await instance()).sliceActivation(slice, sampleRate);
}
const basicPitch = {
  wasm,
  load,
  /** A model in its own Wasm instance. */
  create: async () => new BasicPitch(await load()),
  /** The instance the one-shot functions use, for callers that run synchronously on it too (the chord ranker), so a
   * page holds one 7.5 MB instance instead of two. */
  shared: instance
};

export { BasicPitch, FRAMES, HOP, LOWEST_MIDI, NOTES, SAMPLES, SAMPLE_RATE, basicPitch, noteActivations, sliceActivation, sliceOffset };
