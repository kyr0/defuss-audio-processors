// SPDX-License-Identifier: GPL-3.0-or-later
/** Key detection: the 24 major and minor keys ranked for a whole recording, each with its Camelot code, from the
 * recording's chroma correlated with rotated key profiles: Faraldo's EDM profiles (EDMA, the default, and BGATE),
 * Krumhansl and Kessler's probe-tone ratings or Temperley's Kostka-Payne profiles. The chroma is the chord ranker's
 * blend of peak and NNLS chroma (analysis/chords) summed over half-second segments. The signal path and the scores run in Wasm
 * (c/analysis/key_detect.h). A tool, not a processor: it turns audio into a ranking. VERIFIED:
 * tests/analysis/key_detect.test.ts ranks I-IV-V-I cadences of additive tones first in all 24 keys. */
import type { Recording } from '../engine.ts';
import { load as loadWasm } from '../offline.ts';

export type { Recording };

/** Key profiles: Faraldo's EDM medians (ECIR 2016) and their diatonic-gated successor (AES 2017), Krumhansl and
 * Kessler (1982), Temperley's Kostka-Payne profiles (2007). */
export type KeyProfile = 'edma' | 'bgate' | 'krumhansl' | 'temperley';
/** The chord front end's chromas: the equal blend of the other two (default), NNLS note templates, or spectral
 * peaks. */
export type ChromaEngine = 'nnls' | 'peak' | 'fusion';
export type Mode = 'major' | 'minor';

export interface KeyOptions {
  /** Key profile (default 'edma'). */
  profile?: KeyProfile;
  /** Chroma front end (default 'fusion'). */
  chroma?: ChromaEngine;
}
export interface KeyChoice {
  /** Tonic and mode, e.g. "A minor", "F# major". */
  key: string;
  /** Pitch class of the tonic, C = 0. */
  tonic: number;
  mode: Mode;
  /** Camelot wheel code: 1-12 and A (minor) or B (major); 8A is A minor, 8B is C major. */
  camelot: string;
  /** Pearson correlation of the chroma with the key's profile, in [-1, 1]. */
  score: number;
}
export interface KeyResult {
  /** All 24 keys, best first; empty when the recording has no pitch evidence (silence, or a flat chroma). */
  keys: KeyChoice[];
  /** The recording's chroma from C, scaled so that its largest bin is 1 (all 0 without evidence). */
  chroma: number[];
}

/** Tonic spellings: flats for the major keys with flat signatures, sharps for C#, F# and G# minor. */
const MAJOR_NAMES = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'] as const;
const MINOR_NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'G#', 'A', 'Bb', 'B'] as const;
const PROFILES: Record<KeyProfile, number> = { edma: 0, bgate: 1, krumhansl: 2, temperley: 3 };
const ENGINES: Record<ChromaEngine, number> = { peak: 0, nnls: 1, fusion: 2 };

/** The name of a key, e.g. keyName(9, 'minor') = "A minor". */
export function keyName(tonic: number, mode: Mode): string {
  checkKey(tonic, mode);
  return `${(mode === 'major' ? MAJOR_NAMES : MINOR_NAMES)[tonic]} ${mode}`;
}

/** The Camelot code of a key. The wheel steps by fifths: major tonic t sits at ((7 t + 7) mod 12) + 1 with B (C major
 * 8B, G major 9B, F major 7B), and a minor key shares the number of its relative major (tonic + 3) with A (A minor 8A,
 * E minor 9A, D minor 7A). */
export function camelot(tonic: number, mode: Mode): string {
  checkKey(tonic, mode);
  const major = mode === 'major' ? tonic : (tonic + 3) % 12;
  return `${((7 * major + 7) % 12) + 1}${mode === 'major' ? 'B' : 'A'}`;
}

function checkKey(tonic: number, mode: Mode): void {
  if (!Number.isInteger(tonic) || tonic < 0 || tonic > 11) throw new RangeError('tonic must be a pitch class 0-11');
  if (mode !== 'major' && mode !== 'minor') throw new RangeError("mode must be 'major' or 'minor'");
}

function checkOptions(options: KeyOptions): { profile: number; engine: number } {
  const profile = options.profile ?? 'edma', engine = options.chroma ?? 'fusion';
  if (!(profile in PROFILES)) throw new RangeError(`Unknown profile ${String(profile)}; use edma, bgate, krumhansl or temperley`);
  if (!(engine in ENGINES)) throw new RangeError(`Unknown chroma ${String(engine)}; use nnls, peak or fusion`);
  return { profile: PROFILES[profile], engine: ENGINES[engine] };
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

interface Exports {
  memory: WebAssembly.Memory;
  key_init(): number;
  key_rate(rate: number): number;
  key_input(): number;
  key_block(): number;
  key_chroma(): number;
  key_scores(): number;
  key_finite(n: number): number;
  key_begin(): void;
  key_push(n: number): number;
  key_end(): number;
  key_read(): void;
  key_rank(profile: number): number;
  key_profile(profile: number, mode: number, degree: number): number;
}

const wasm = new URL('../../wasm/analysis/key_detect.wasm', import.meta.url);

/** One Wasm instance: the chord front end (its note templates are what reuse saves), a resampler for one input rate
 * and the pending segment. Memory grows only in key_init and key_rate, so the views stay valid between them. */
class Kernel {
  rate = 0;
  private readonly ex: Exports;

  constructor(module: WebAssembly.Module) {
    this.ex = new WebAssembly.Instance(module, {}).exports as unknown as Exports;
    const status = this.ex.key_init();
    if (status !== 0) throw new Error(`key_detect: init failed (${status})`);
  }

  /** Starts a stream at `rate`. */
  begin(rate: number): void {
    if (rate !== this.rate) {
      this.rate = 0;
      const status = this.ex.key_rate(rate);
      if (status !== 0) throw new Error(`key_detect: no conversion from ${rate} Hz (${status})`);
      this.rate = rate;
    }
    this.ex.key_begin();
  }

  /** Feeds PCM block by block. Rejects PCM with a non-finite sample before feeding any of it. */
  feed(pcm: Float32Array): void {
    const { ex } = this, block = ex.key_block(), input = new Float32Array(ex.memory.buffer, ex.key_input(), block);
    if (pcm.length > block)
      for (let i = 0; i < pcm.length; i += block) {
        const n = Math.min(block, pcm.length - i);
        input.set(pcm.subarray(i, i + n));
        if (ex.key_finite(n) !== n) throw new RangeError('PCM must be finite');
      }
    for (let i = 0; i < pcm.length; i += block) {
      const n = Math.min(block, pcm.length - i);
      input.set(pcm.subarray(i, i + n));
      if (ex.key_push(n) !== 0) throw new RangeError('PCM must be finite');
    }
  }

  end(): void {
    if (this.ex.key_end() !== 0) throw new Error('key_detect: the resampler\'s finishing outputs exceed the pending buffer');
  }

  /** The ranking over the segments analyzed so far. */
  result(options: { profile: number; engine: number }): KeyResult {
    const { ex } = this;
    ex.key_read();
    const buf = new Float64Array(ex.memory.buffer, ex.key_chroma(), 38);
    const chroma = Array.from(buf.subarray(12 * options.engine, 12 * options.engine + 12));
    buf.set(chroma, 0); // key_rank scores the first 12 entries
    const any = ex.key_rank(options.profile) === 1;
    const top = Math.max(...chroma);
    const scaled = chroma.map((v) => (top > 0 ? v / top : 0));
    if (!any) return { keys: [], chroma: scaled };
    const scores = new Float64Array(ex.memory.buffer, ex.key_scores(), 24);
    const keys = Array.from({ length: 24 }, (_, i): KeyChoice => {
      const tonic = i % 12, mode: Mode = i < 12 ? 'major' : 'minor';
      return { key: keyName(tonic, mode), tonic, mode, camelot: camelot(tonic, mode), score: scores[i]! };
    });
    keys.sort((a, b) => b.score - a.score);
    return { keys, chroma: scaled };
  }

  profile(profile: number, mode: number): number[] {
    return Array.from({ length: 12 }, (_, d) => this.ex.key_profile(profile, mode, d));
  }
}

const load = () => loadWasm({ wasm });

/** Idle instances; each call takes one and returns it when done. */
const idle: Kernel[] = [];
async function acquire(rate: number): Promise<Kernel> {
  checkRate(rate);
  const module = await load();
  return idle.pop() ?? new Kernel(module);
}

/** The key profile `profile` as the module holds it: 12 weights from the tonic up, for 'major' or 'minor'. */
export async function keyProfile(profile: KeyProfile, mode: Mode): Promise<number[]> {
  const o = checkOptions({ profile });
  checkKey(0, mode);
  const k = await acquire(8000);
  try {
    return k.profile(o.profile, mode === 'major' ? 0 : 1);
  } finally {
    idle.push(k);
  }
}

/** The 24 keys ranked for a recording (c/analysis/key_detect.h). Several channels are averaged first. */
export async function detectKey(recording: Recording, options: KeyOptions = {}): Promise<KeyResult> {
  const o = checkOptions(options), pcm = mono(recording.channels), k = await acquire(recording.sampleRate);
  try {
    k.begin(recording.sampleRate);
    k.feed(pcm);
    k.end();
    return k.result(o);
  } finally {
    idle.push(k);
  }
}

/** Key of a stream: push blocks as they arrive, read the ranking at any time (over the half-second segments complete
 * so far); finish() adds the last partial segment and releases the instance. Any split of the audio into blocks gives
 * the ranking of the whole. */
export class KeyDetector {
  private kernel: Kernel | null;

  private constructor(kernel: Kernel, private readonly options: { profile: number; engine: number }, private readonly channels: number | null) {
    this.kernel = kernel;
  }

  /** `sampleRate`: integer Hz, 8,000-192,000. `channels`: when given, push() takes that many channels per block and
   * averages them; otherwise mono blocks. */
  static async open(options: KeyOptions & { sampleRate: number; channels?: number }): Promise<KeyDetector> {
    const { sampleRate, channels, ...rest } = options;
    const o = checkOptions(rest);
    if (channels !== undefined && (!Number.isInteger(channels) || channels < 1)) throw new RangeError('channels must be a positive integer');
    const k = await acquire(sampleRate);
    try {
      k.begin(sampleRate);
    } catch (e) {
      idle.push(k);
      throw e;
    }
    return new KeyDetector(k, o, channels ?? null);
  }

  private get k(): Kernel {
    if (!this.kernel) throw new Error('KeyDetector already finished');
    return this.kernel;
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

  /** The ranking over the segments complete so far. */
  result(): KeyResult {
    return this.k.result(this.options);
  }

  /** Analyzes the rest, ranks and releases the instance. */
  finish(): KeyResult {
    const k = this.k;
    this.kernel = null;
    try {
      k.end();
      return k.result(this.options);
    } finally {
      idle.push(k);
    }
  }
}
