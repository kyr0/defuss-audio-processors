/** Sample-rate conversion of a whole recording, in Wasm: bandlimited interpolation with a Kaiser-windowed sinc
 * (c/utilities/resampler.h), for any two rates from 1 kHz to 768 kHz. A tool, not a processor: the engine keeps one
 * output frame per input frame, so `resample` takes a `Recording` and returns one at the new rate. Output sample k is
 * the input at time k / sampleRate, so both cover the same time; the length is round(frames * to / from).
 * VERIFIED: tests/utilities/resampler.test.ts compares it with a double-precision reference of the same kernel. */
import type { Recording } from '../engine.ts';
import { load as loadWasm } from '../offline.ts';

export type { Recording } from '../engine.ts';

interface Exports {
  memory: WebAssembly.Memory;
  resampler_init(quality: number): number;
  resampler_input(): number;
  resampler_output(): number;
  resampler_block(): number;
  resampler_half(): number;
  resampler_start(inRate: number, outRate: number): number;
  resampler_write(frames: number): number;
  resampler_read(): number;
}

/** `fast`: passband to 0.80 of the lower rate's Nyquist frequency, at least 80 dB stopband attenuation from it,
 * 52 taps of the lower rate. `high`: passband to 0.90, at least 120 dB, 158 taps. */
export type Quality = 'fast' | 'high';
const QUALITIES: readonly Quality[] = ['fast', 'high'];

export interface ResampleOptions {
  /** Default `high`. */
  quality?: Quality;
}

const wasm = new URL('../../wasm/utilities/resampler.wasm', import.meta.url);
const MIN_RATE = 1000;
const MAX_RATE = 768000;

/** Output frames for `frames` input frames: round(frames * to / from), halves up, in double precision. */
export function resampledLength(frames: number, from: number, to: number): number {
  return Math.floor((frames * to) / from + 0.5);
}

function checkRate(rate: number, what: string): void {
  if (!(rate >= MIN_RATE && rate <= MAX_RATE)) throw new RangeError(`resample: ${what} ${rate} outside [${MIN_RATE}, ${MAX_RATE}]`);
}

/** One converter in its own Wasm instance; its kernel table is built once, for one quality, and serves every
 * conversion. Keep one to convert many recordings. */
export class Resampler {
  readonly quality: Quality;
  /** Samples of the lower rate that the kernel spans on each side of an output sample. */
  readonly half: number;
  private readonly ex: Exports;
  private readonly input: Float32Array;
  private readonly output: Float32Array;
  private readonly block: number;

  constructor(module: WebAssembly.Module, quality: Quality = 'high') {
    const index = QUALITIES.indexOf(quality);
    if (index < 0) throw new RangeError(`resample: unknown quality "${quality}"; use ${QUALITIES.join(' or ')}`);
    this.ex = new WebAssembly.Instance(module, {}).exports as unknown as Exports;
    const status = this.ex.resampler_init(index);
    if (status !== 0) throw new RangeError(`resample: init failed (${status})`);
    this.quality = quality;
    this.half = this.ex.resampler_half();
    this.block = this.ex.resampler_block();
    // Memory grows only inside resampler_init, so these views stay valid for the instance's life.
    this.input = new Float32Array(this.ex.memory.buffer, this.ex.resampler_input(), this.block);
    this.output = new Float32Array(this.ex.memory.buffer, this.ex.resampler_output(), this.block);
  }

  /** `recording` at `sampleRate`: the same channels, resampledLength(...) frames each. Equal rates return copies. */
  resample(recording: Recording, sampleRate: number): Recording {
    const { channels } = recording;
    checkRate(recording.sampleRate, 'recording sample rate');
    checkRate(sampleRate, 'target sample rate');
    if (channels.length < 1 || channels.some((c) => c.length !== channels[0]!.length))
      throw new RangeError('resample: a recording has at least one channel, all of equal length');
    if (sampleRate === recording.sampleRate) return { sampleRate, channels: channels.map((c) => c.slice()) };
    const length = resampledLength(channels[0]!.length, recording.sampleRate, sampleRate);
    return { sampleRate, channels: channels.map((x) => this.channel(x, recording.sampleRate, sampleRate, length)) };
  }

  private channel(x: Float32Array, from: number, to: number, length: number): Float32Array {
    const { ex, input, output, block } = this;
    if (ex.resampler_start(from, to) !== 0) throw new RangeError(`resample: ${from} Hz to ${to} Hz rejected`);
    const y = new Float32Array(length);
    let read = 0;
    let written = 0;
    // Past the input's end the kernel reads zeros, so blocks of zeros complete the last outputs.
    while (written < length) {
      const end = Math.min(read + block, x.length);
      if (read < end) input.set(x.subarray(read, end));
      input.fill(0, Math.max(0, end - read));
      if (ex.resampler_write(block) !== block) throw new Error('resample: the history overflowed');
      read += block;
      for (let n = ex.resampler_read(); n > 0 && written < length; n = ex.resampler_read()) {
        y.set(output.subarray(0, Math.min(n, length - written)), written);
        written += n;
      }
    }
    return y;
  }
}

export const resampler = {
  wasm,
  /** Compiles (once) and returns the resampler's Wasm module. */
  load: () => loadWasm({ wasm }),
  /** A converter of one quality in its own Wasm instance. */
  create: async (quality: Quality = 'high') => new Resampler(await loadWasm({ wasm }), quality),
  /** `recording` converted to `sampleRate` by a fresh converter. */
  resample: async (recording: Recording, sampleRate: number, options: ResampleOptions = {}) =>
    new Resampler(await loadWasm({ wasm }), options.quality).resample(recording, sampleRate),
};
export const { create, resample } = resampler;
