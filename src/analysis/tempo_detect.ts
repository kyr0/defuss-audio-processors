// SPDX-License-Identifier: GPL-3.0-or-later
/** Tempo detection: the BPM of a recording with a steady beat, the time of its first beat, a confidence and the
 * runner-up tempi, from a logarithmic spectral-flux onset envelope at about 100 frames per second, its
 * autocorrelation under a log-Gaussian tempo prior around 128 BPM, and pulse trains that decide between a tempo, its
 * half and its double. The signal path and the estimate run in Wasm (c/analysis/tempo_detect.h). A tool, not a
 * processor: it turns audio into a tempo. VERIFIED: tests/analysis/tempo_detect.test.ts finds synthesized
 * four-on-the-floor loops at 120, 128, 138 and 174 BPM within 0.1 BPM. */
import type { Recording } from '../engine.ts';
import { load as loadWasm } from '../offline.ts';

export type { Recording };

export interface TempoOptions {
  /** Slowest tempo considered, BPM (default 60; 30-300). */
  min?: number;
  /** Fastest tempo considered, BPM (default 200; 30-300, above min). */
  max?: number;
  /** Center of the one-octave log-Gaussian tempo prior, BPM (default 128; 30-300). */
  prior?: number;
}
export interface TempoCandidate {
  bpm: number;
  /** Pulse-train score times the prior, relative to the best candidate (1). */
  score: number;
}
export interface Tempo {
  /** Beats per minute; 0 when the recording has no tempo (silence, a constant signal, or shorter than two beats at `max`, about
   * 0.6 s at the default 200 BPM). */
  bpm: number;
  /** Autocorrelation of the onset envelope one beat apart over its value at lag 0, in [0, 1]. */
  confidence: number;
  /** Seconds from the start of the recording to the first beat, in [-1/8, 7/8) of a beat; a few ms negative when the
   * recording starts on the beat. */
  beatOffset: number;
  /** The tempi compared, best first; the first is `bpm`. */
  candidates: TempoCandidate[];
}

interface Exports {
  memory: WebAssembly.Memory;
  tempo_init(rate: number): number;
  tempo_input(): number;
  tempo_block(): number;
  tempo_store(): number;
  tempo_length(): number;
  tempo_result(): number;
  tempo_fps(): number;
  tempo_size(): number;
  tempo_hop(): number;
  tempo_bands(): number;
  tempo_finite(n: number): number;
  tempo_begin(): void;
  tempo_push(n: number): number;
  tempo_end(): number;
  tempo_estimate(min: number, max: number, prior: number): number;
}

const wasm = new URL('../../wasm/analysis/tempo_detect.wasm', import.meta.url);
const DEFAULTS: Required<TempoOptions> = { min: 60, max: 200, prior: 128 };

function checkOptions(options: TempoOptions): Required<TempoOptions> {
  const o = { min: options.min ?? DEFAULTS.min, max: options.max ?? DEFAULTS.max, prior: options.prior ?? DEFAULTS.prior };
  for (const [name, v] of Object.entries(o))
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 30 || v > 300) throw new RangeError(`${name} must be a number from 30 to 300 BPM`);
  if (o.min >= o.max) throw new RangeError('min must be below max');
  return o;
}

function checkRate(rate: number): void {
  if (!Number.isInteger(rate) || rate < 8000 || rate > 192000) throw new RangeError('Sample rate must be an integer from 8000 to 192000 Hz');
}

/** The mono signal of a recording: one channel as is, several averaged in float32. */
function mono(channels: readonly Float32Array[]): Float32Array {
  if (!Array.isArray(channels) || !channels.length || !channels.every((c) => c instanceof Float32Array && c.length === channels[0]!.length))
    throw new TypeError('Expected one or more Float32Array channels of equal length');
  if (channels.length === 1) return channels[0]!;
  const out = new Float32Array(channels[0]!.length);
  for (let i = 0; i < out.length; i++) {
    let sum = 0;
    for (const c of channels) sum = Math.fround(sum + c[i]!);
    out[i] = sum / channels.length;
  }
  return out;
}

/** One Wasm instance: the front end at one rate and the envelope store. Memory grows for the store and the estimate's
 * scratch; every read renews the views when it has. */
class Kernel {
  readonly fps: number;
  private readonly ex: Exports;
  private readonly block: number;

  constructor(module: WebAssembly.Module, readonly rate: number) {
    this.ex = new WebAssembly.Instance(module, {}).exports as unknown as Exports;
    const status = this.ex.tempo_init(rate);
    if (status !== 0) throw new Error(`tempo_detect: init failed (${status})`);
    this.fps = this.ex.tempo_fps();
    this.block = this.ex.tempo_block();
  }

  begin(): void {
    this.ex.tempo_begin();
  }

  /** Feeds PCM block by block. Rejects PCM with a non-finite sample before feeding any of it. */
  feed(pcm: Float32Array): void {
    const { ex, block } = this, at = ex.tempo_input() >> 2;
    const copy = (i: number) => {
      const n = Math.min(block, pcm.length - i);
      new Float32Array(ex.memory.buffer).set(pcm.subarray(i, i + n), at);
      return n;
    };
    if (pcm.length > block)
      for (let i = 0; i < pcm.length; i += block) {
        const n = copy(i);
        if (ex.tempo_finite(n) !== n) throw new RangeError('PCM must be finite');
      }
    for (let i = 0; i < pcm.length; i += block) {
      const status = ex.tempo_push(copy(i));
      if (status === -2) throw new RangeError('PCM must be finite');
      if (status !== 0) throw new Error('tempo_detect: out of memory');
    }
  }

  end(): void {
    if (this.ex.tempo_end() < 0) throw new Error('tempo_detect: out of memory');
  }

  /** Onset strengths (even entries) and kick strengths (odd entries), two per frame, of the last `last` frames. */
  envelope(last = Infinity): Float32Array {
    const at = this.ex.tempo_store() >> 2, n = this.ex.tempo_length(), from = n - Math.min(n, Math.max(0, last));
    return new Float32Array(this.ex.memory.buffer).slice(at + 2 * from, at + 2 * n);
  }

  estimate(o: Required<TempoOptions>): Tempo {
    const count = this.ex.tempo_estimate(o.min, o.max, o.prior);
    if (count < 0) throw new Error('tempo_detect: out of memory');
    if (!count) return { bpm: 0, confidence: 0, beatOffset: 0, candidates: [] };
    const r = new Float64Array(this.ex.memory.buffer, this.ex.tempo_result(), 5 + 2 * count);
    const best = r[6]! > 0 ? r[6]! : 1;
    return {
      bpm: r[0]!, confidence: r[1]!, beatOffset: r[2]!,
      candidates: Array.from({ length: count }, (_, i) => ({ bpm: r[5 + 2 * i]!, score: r[6 + 2 * i]! / best })),
    };
  }
}

const load = () => loadWasm({ wasm });

/** Idle instances per sample rate; each call takes one and returns it when done. */
const idle = new Map<number, Kernel[]>();
async function acquire(rate: number): Promise<Kernel> {
  checkRate(rate);
  const module = await load();
  return idle.get(rate)?.pop() ?? new Kernel(module, rate);
}
function release(k: Kernel): void {
  const list = idle.get(k.rate) ?? [];
  list.push(k);
  idle.set(k.rate, list);
}

/** The tempo of a recording (c/analysis/tempo_detect.h). Several channels are averaged first. */
export async function detectTempo(recording: Recording, options: TempoOptions = {}): Promise<Tempo> {
  const o = checkOptions(options), pcm = mono(recording.channels), k = await acquire(recording.sampleRate);
  try {
    k.begin();
    k.feed(pcm);
    k.end();
    return k.estimate(o);
  } finally {
    release(k);
  }
}

/** Tempo of a stream: push blocks as they arrive, read the estimate at any time; finish() adds the last frames and
 * releases the instance. Any split of the audio into blocks gives the envelope of the whole. */
export class TempoDetector {
  private kernel: Kernel | null;

  private constructor(kernel: Kernel, private readonly options: Required<TempoOptions>, private readonly channels: number | null) {
    this.kernel = kernel;
  }

  /** `sampleRate`: integer Hz, 8,000-192,000. `channels`: when given, push() takes that many channels per block and
   * averages them; otherwise mono blocks. */
  static async open(options: TempoOptions & { sampleRate: number; channels?: number }): Promise<TempoDetector> {
    const { sampleRate, channels, ...rest } = options;
    const o = checkOptions(rest);
    if (channels !== undefined && (!Number.isInteger(channels) || channels < 1)) throw new RangeError('channels must be a positive integer');
    const k = await acquire(sampleRate);
    k.begin();
    return new TempoDetector(k, o, channels ?? null);
  }

  private get k(): Kernel {
    if (!this.kernel) throw new Error('TempoDetector already finished');
    return this.kernel;
  }

  /** Onset envelope frames per second: sampleRate / round(sampleRate / 100). */
  get fps(): number {
    return this.k.fps;
  }

  /** Appends a block: a Float32Array for a mono stream, or one Float32Array per channel. */
  push(block: Float32Array | readonly Float32Array[]): void {
    const k = this.k;
    if (block instanceof Float32Array) {
      if (this.channels !== null && this.channels !== 1) throw new TypeError(`Expected ${this.channels} channels`);
      k.feed(block);
    } else {
      if (this.channels !== null && block.length !== this.channels) throw new TypeError(`Expected ${this.channels} channels`);
      k.feed(mono(block));
    }
  }

  /** The envelopes so far, one value per frame each; frame t belongs to time t / fps. `onset`: the logarithmic
   * spectral flux the tempo comes from; `kick`: the spectral flux below 150 Hz that places the beat. `last` keeps the
   * newest frames only: a screen of the last seconds then copies those, not the whole session. */
  envelope(last?: number): { onset: Float32Array; kick: Float32Array } {
    const both = this.k.envelope(last), n = both.length / 2;
    return { onset: Float32Array.from({ length: n }, (_, t) => both[2 * t]!), kick: Float32Array.from({ length: n }, (_, t) => both[2 * t + 1]!) };
  }

  /** The estimate over the envelope so far. */
  result(): Tempo {
    return this.k.estimate(this.options);
  }

  /** Adds the frames centered on the last samples, estimates and releases the instance. */
  finish(): Tempo {
    const k = this.k;
    this.kernel = null;
    try {
      k.end();
      return k.estimate(this.options);
    } finally {
      release(k);
    }
  }
}
