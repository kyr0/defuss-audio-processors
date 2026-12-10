import { l as load } from '../offline-Cso5SrRk.js';
import '../engine-DzR_yWgX.js';
import '../spec-Bbndk8nJ.js';

const QUALITIES = ["fast", "high"];
const wasm = new URL("../../wasm/utilities/resampler.wasm", import.meta.url);
const MIN_RATE = 1e3;
const MAX_RATE = 768e3;
function resampledLength(frames, from, to) {
  return Math.floor(frames * to / from + 0.5);
}
function checkRate(rate, what) {
  if (!(rate >= MIN_RATE && rate <= MAX_RATE)) throw new RangeError(`resample: ${what} ${rate} outside [${MIN_RATE}, ${MAX_RATE}]`);
}
class Resampler {
  quality;
  /** Samples of the lower rate that the kernel spans on each side of an output sample. */
  half;
  ex;
  input;
  output;
  block;
  constructor(module, quality = "high") {
    const index = QUALITIES.indexOf(quality);
    if (index < 0) throw new RangeError(`resample: unknown quality "${quality}"; use ${QUALITIES.join(" or ")}`);
    this.ex = new WebAssembly.Instance(module, {}).exports;
    const status = this.ex.resampler_init(index);
    if (status !== 0) throw new RangeError(`resample: init failed (${status})`);
    this.quality = quality;
    this.half = this.ex.resampler_half();
    this.block = this.ex.resampler_block();
    this.input = new Float32Array(this.ex.memory.buffer, this.ex.resampler_input(), this.block);
    this.output = new Float32Array(this.ex.memory.buffer, this.ex.resampler_output(), this.block);
  }
  /** `recording` at `sampleRate`: the same channels, resampledLength(...) frames each. Equal rates return copies. */
  resample(recording, sampleRate) {
    const { channels } = recording;
    checkRate(recording.sampleRate, "recording sample rate");
    checkRate(sampleRate, "target sample rate");
    if (channels.length < 1 || channels.some((c) => c.length !== channels[0].length))
      throw new RangeError("resample: a recording has at least one channel, all of equal length");
    if (sampleRate === recording.sampleRate) return { sampleRate, channels: channels.map((c) => c.slice()) };
    const length = resampledLength(channels[0].length, recording.sampleRate, sampleRate);
    return { sampleRate, channels: channels.map((x) => this.channel(x, recording.sampleRate, sampleRate, length)) };
  }
  channel(x, from, to, length) {
    const { ex, input, output, block } = this;
    if (ex.resampler_start(from, to) !== 0) throw new RangeError(`resample: ${from} Hz to ${to} Hz rejected`);
    const y = new Float32Array(length);
    let read = 0;
    let written = 0;
    while (written < length) {
      const end = Math.min(read + block, x.length);
      if (read < end) input.set(x.subarray(read, end));
      input.fill(0, Math.max(0, end - read));
      if (ex.resampler_write(block) !== block) throw new Error("resample: the history overflowed");
      read += block;
      for (let n = ex.resampler_read(); n > 0 && written < length; n = ex.resampler_read()) {
        y.set(output.subarray(0, Math.min(n, length - written)), written);
        written += n;
      }
    }
    return y;
  }
}
const resampler = {
  wasm,
  /** Compiles (once) and returns the resampler's Wasm module. */
  load: () => load({ wasm }),
  /** A converter of one quality in its own Wasm instance. */
  create: async (quality = "high") => new Resampler(await load({ wasm }), quality),
  /** `recording` converted to `sampleRate` by a fresh converter. */
  resample: async (recording, sampleRate, options = {}) => new Resampler(await load({ wasm }), options.quality).resample(recording, sampleRate)
};
const { create, resample } = resampler;

export { Resampler, create, resample, resampledLength, resampler };
