// SPDX-License-Identifier: GPL-3.0-or-later
/** Sung notes: one singer spells a chord note by note while a chord slot is held, and this tool returns the stable
 * notes (MIDI number, first and last frame time, mean deviation in cents, mean YIN confidence) and the lowest one, for
 * the symbolic chord ranker. The rules (smoothing over a vibrato period, a cents band around one semitone, a minimum
 * duration, merging of repeated notes) are in c/analysis/sung_notes.h, which runs in Wasm on c/analysis/yin.h. A tool,
 * not a processor: it turns audio into notes. `combine` joins the notes of individually recorded parts (overdubs).
 * VERIFIED: tests/analysis/sung_notes.test.ts checks synthetic sung phrases at 22.05, 44.1 and 48 kHz. */
import { load as loadWasm } from '../offline.ts';

export interface SungNote {
  /** MIDI note number (69 = A4 at `tuning`). */
  midi: number;
  /** Time of the note's first and last counted frame (the center of its YIN window), in seconds from the gesture start. */
  start: number;
  end: number;
  /** Mean deviation of the counted frames' pitch from `midi`, in cents. */
  cents: number;
  /** Mean YIN confidence (1 - d') of the counted frames, 0-1. */
  confidence: number;
  /** Counted frames times the hop, in seconds: the voiced evidence, without breaths and glides. */
  voiced: number;
}

export interface SungResult {
  notes: SungNote[];
  /** The lowest note's MIDI number, or null without notes. */
  lowest: number | null;
}

export interface SungParameters {
  /** Lowest and highest fundamental in Hz: fmin 60 ([40, 800]), fmax 1600 ([max(200, 2 fmin), 4000]). */
  fmin: number;
  fmax: number;
  /** YIN's absolute threshold on d': 0.1 (the paper's and yin.ts's), [0.01, 0.5]. */
  threshold: number;
  /** Minimum YIN confidence of a voiced frame: 0.6, [0, 1]. */
  voicing: number;
  /** Minimum RMS of a voiced frame's window in dBFS: -60, [-120, 0]. Ignored by pushPitch. */
  floor: number;
  /** Seconds between frames: 0.01, [0.005, 0.05]; audio rounds it to whole samples. */
  hop: number;
  /** Length of the centered span whose trimmed mean pitch decides a frame's note, in s: 0.17, [0, 0.5]. */
  smoothing: number;
  /** Largest distance of that mean from the note, in cents: 40, [10, 50]. */
  band: number;
  /** Counted frames a note needs, in s: 0.12, [0.02, 2]. */
  minDuration: number;
  /** Frequency of A4 in Hz: 440, [400, 480]. */
  tuning: number;
}

export interface SungOptions extends Partial<SungParameters> {
  /** 16,000-96,000 Hz. */
  sampleRate: number;
}

/** The defaults of c/analysis/sung_notes.h. */
export const SUNG_DEFAULTS: Readonly<SungParameters> = Object.freeze({
  fmin: 60, fmax: 1600, threshold: 0.1, voicing: 0.6, floor: -60, hop: 0.01, smoothing: 0.17, band: 40,
  minDuration: 0.12, tuning: 440,
});
const NAMES = Object.keys(SUNG_DEFAULTS) as (keyof SungParameters)[];
const ROW = 6;

interface Exports {
  memory: WebAssembly.Memory;
  sung_init(rate: number): number;
  sung_input(): number;
  sung_params(): number;
  sung_output(): number;
  sung_block(): number;
  sung_finite(n: number): number;
  sung_start(tracks: number): number;
  sung_push(n: number): number;
  sung_track(n: number): number;
  sung_current(): number;
  sung_finish(): number;
}

const wasm = new URL('../../wasm/analysis/sung_notes.wasm', import.meta.url);
const load = () => loadWasm({ wasm });

/** One Wasm instance: an accumulator at one sample rate. */
class Kernel {
  readonly rate: number;
  readonly block: number;
  readonly input: Float32Array;
  readonly params: Float64Array;
  readonly output: Float64Array;
  readonly ex: Exports;

  constructor(module: WebAssembly.Module, rate: number) {
    if (!Number.isInteger(rate) || rate < 16000 || rate > 96000) throw new RangeError('Sung notes support 16000–96000 Hz');
    this.rate = rate;
    this.ex = new WebAssembly.Instance(module, {}).exports as unknown as Exports;
    const status = this.ex.sung_init(rate);
    if (status !== 0) throw new RangeError(`sung_notes: init failed (${status})`);
    this.block = this.ex.sung_block();
    // Memory grows only inside sung_init, so these views stay valid for the instance's life.
    this.input = new Float32Array(this.ex.memory.buffer, this.ex.sung_input(), this.block);
    this.params = new Float64Array(this.ex.memory.buffer, this.ex.sung_params(), 16);
    this.output = new Float64Array(this.ex.memory.buffer, this.ex.sung_output(), (this.block / 2 + 52) * ROW);
  }

  /** Starts a gesture with `options` over the defaults; returns the clamped parameters. */
  start(options: Partial<SungParameters>, tracks: boolean): SungParameters {
    NAMES.forEach((name, i) => (this.params[i] = Number(options[name] ?? SUNG_DEFAULTS[name])));
    const status = this.ex.sung_start(tracks ? 1 : 0);
    if (status !== 0) throw new Error(`sung_notes: start failed (${status})`);
    return Object.fromEntries(NAMES.map((name, i) => [name, this.params[i]!])) as unknown as SungParameters;
  }

  /** Appends `count` output rows to `notes`. */
  rows(count: number, notes: SungNote[]): void {
    const o = this.output;
    for (let r = 0; r < count; r++) {
      const b = r * ROW;
      notes.push({ midi: o[b]!, start: o[b + 1]!, end: o[b + 2]!, cents: o[b + 3]!, confidence: o[b + 4]!, voiced: o[b + 5]! });
    }
  }

  /** Feeds audio in input-buffer blocks; refuses PCM with a non-finite sample before feeding any of it (a call longer
   * than the buffer is checked block by block first). */
  push(pcm: Float32Array, notes: SungNote[]): void {
    if (!(pcm instanceof Float32Array)) throw new TypeError('Expected Float32Array mono PCM');
    const { input, block, ex } = this;
    const load = (at: number) => {
      const n = Math.min(block, pcm.length - at);
      input.set(pcm.subarray(at, at + n));
      if (ex.sung_finite(n) !== n) throw new RangeError('PCM must be finite');
      return n;
    };
    if (pcm.length > block) {
      for (let at = 0; at < pcm.length; at += block) load(at);
      for (let at = 0; at < pcm.length; at += block) {
        input.set(pcm.subarray(at, at + block));
        this.rows(ex.sung_push(Math.min(block, pcm.length - at)), notes);
      }
    } else this.rows(ex.sung_push(load(0)), notes);
  }

  /** Feeds pitch frames (Hz, confidence) in blocks of half the input buffer. */
  track(frequency: ArrayLike<number>, confidence: ArrayLike<number>, notes: SungNote[]): void {
    if (frequency.length !== confidence.length) throw new RangeError('frequency and confidence need the same length');
    const { input, block, ex } = this;
    for (let at = 0; at < frequency.length; at += block / 2) {
      const n = Math.min(block / 2, frequency.length - at);
      for (let i = 0; i < n; i++) {
        input[2 * i] = frequency[at + i]!;
        input[2 * i + 1] = confidence[at + i]!;
      }
      this.rows(ex.sung_track(n), notes);
    }
  }
}

const result = (notes: SungNote[]): SungResult => ({
  notes, lowest: notes.length ? Math.min(...notes.map((n) => n.midi)) : null,
});

/** A gesture accumulator that owns its Wasm instance: push audio (or pitch frames) while the chord slot is held,
 * read current() for display, and finish() at release, which also readies it for the next gesture. */
export class SungNotes {
  readonly sampleRate: number;
  /** The clamped parameters in effect. */
  readonly parameters: Readonly<SungParameters>;
  /** YIN window in samples: the power of two at or above 40 ms and two periods of fmin. */
  readonly window: number;
  private readonly kernel: Kernel;
  private readonly options: Partial<SungParameters>;
  private readonly emitted: SungNote[] = [];
  private mode: 'audio' | 'pitch' | null = null;

  private constructor(kernel: Kernel, options: Partial<SungParameters>) {
    this.kernel = kernel;
    this.sampleRate = kernel.rate;
    this.options = options;
    this.parameters = Object.freeze(kernel.start(options, false));
    this.window = kernel.params[10]!;
  }

  static async open({ sampleRate, ...options }: SungOptions): Promise<SungNotes> {
    return new SungNotes(new Kernel(await load(), sampleRate), options);
  }

  private begin(mode: 'audio' | 'pitch'): void {
    if (this.mode === mode) return;
    if (this.mode) throw new Error('A gesture takes either audio or pitch frames; finish() it first');
    this.kernel.start(this.options, mode === 'pitch');
    this.mode = mode;
  }

  /** Feeds the next block of mono PCM at sampleRate. Any split of a recording into blocks gives the same notes. */
  push(block: Float32Array): void {
    this.begin('audio');
    this.kernel.push(block, this.emitted);
  }

  /** Feeds frames of another pitch tracker instead of audio: one frame per `hop` seconds from time 0, frequency in Hz
   * (0 or NaN when unvoiced) and its confidence in [0, 1]; `floor` does not apply. */
  pushPitch(frequency: ArrayLike<number>, confidence: ArrayLike<number>): void {
    this.begin('pitch');
    this.kernel.track(frequency, confidence, this.emitted);
  }

  /** The notes so far, for live display: the frames of the last half smoothing span are not judged yet. */
  current(): SungResult {
    const notes = [...this.emitted];
    if (this.mode) this.kernel.rows(this.kernel.ex.sung_current(), notes);
    return result(notes);
  }

  /** Ends the gesture and returns its notes; the next push starts a new gesture. */
  finish(): SungResult {
    const notes = this.emitted.splice(0);
    if (this.mode) this.kernel.rows(this.kernel.ex.sung_finish(), notes);
    this.mode = null;
    return result(notes);
  }
}

/** One instance per sample rate for sungNotes(): each call runs synchronously from start to finish on it. */
const shared = new Map<number, Kernel>();

/** The notes of one recorded gesture (mono PCM at options.sampleRate). */
export async function sungNotes(recording: Float32Array, { sampleRate, ...options }: SungOptions): Promise<SungResult> {
  const module = await load();
  let kernel = shared.get(sampleRate);
  if (!kernel) shared.set(sampleRate, (kernel = new Kernel(module, sampleRate)));
  const notes: SungNote[] = [];
  kernel.start(options, false);
  kernel.push(recording, notes);
  kernel.rows(kernel.ex.sung_finish(), notes);
  return result(notes);
}

export interface PartNote extends SungNote {
  /** Index of the part in the list given to combine(). */
  part: number;
}

export interface CombinedResult {
  notes: PartNote[];
  lowest: number | null;
}

/** Joins the results of individually recorded parts (overdubs): every note with its part index, ordered by start, then
 * pitch, then part; lowest is the lowest note across the parts. Times stay relative to each part's own recording. */
export function combine(parts: readonly SungResult[]): CombinedResult {
  const notes = parts.flatMap((r, part) => r.notes.map((n) => ({ ...n, part })));
  notes.sort((a, b) => a.start - b.start || a.midi - b.midi || a.part - b.part);
  const lows = parts.map((r) => r.lowest).filter((x): x is number => x !== null);
  return { notes, lowest: lows.length ? Math.min(...lows) : null };
}
