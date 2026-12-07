// SPDX-License-Identifier: GPL-3.0-or-later
/** Chord ranking: up to five chord names for one audio gesture (a strum, an arpeggio, a held chord) from its
 * spectral pitch-class evidence, or for a set of entered notes; plus a 24-label instrument profile with
 * temperature-scaled probabilities (calibrated by the lab only on its Fender split). Ported from the defuss chord-ranking lab (plans/defuss-chord-ranking: chords.py, rank.py,
 * profile.py; MIT, Copyright (c) 2026 defuss chord-ranking contributors) with its names and output fields, so its
 * README examples translate one to one: `rank.py audio x.wav --engine nnls --palette 24` is
 * `rankAudio(recording, { engine: 'nnls', palette: 24 })`. The signal path runs in Wasm (c/analysis/chord_spectral.h,
 * chord_decoder.h); symbolic ranking and the profile's softmax and calibration stay here. A tool, not a processor.
 * VERIFIED: tests/analysis/chords.test.ts compares the evidence, scores and rankings of the lab's example recording
 * with the lab's own output (tests/fixtures/analysis/chords/reference.json), and scripts/chords-eval.mjs the rankings
 * of its four corpora. */
import type { Recording } from '../engine.ts';
import { load as loadWasm } from '../offline.ts';
import { basicPitch, type BasicPitch } from './basic_pitch.ts';

export type { Recording };

/** The analysis rate: every recording is converted to it first (scipy's resample_poly, ported). */
export const SAMPLE_RATE = 22050;
/** Samples per slice, round(0.55 * SAMPLE_RATE). */
export const SLICE = 12128;
/** Pitch-class names, C = 0, as the lab spells them. */
export const NAMES = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'] as const;
/** The 20 qualities with their intervals above the root (chords.py CHORDS); QUALITIES holds their key order. */
export const CHORDS: Readonly<Record<string, readonly number[]>> = {
  maj: [0, 4, 7], min: [0, 3, 7], 5: [0, 7], sus2: [0, 2, 7], sus4: [0, 5, 7], dim: [0, 3, 6], aug: [0, 4, 8],
  7: [0, 4, 7, 10], maj7: [0, 4, 7, 11], min7: [0, 3, 7, 10], hdim7: [0, 3, 6, 10], dim7: [0, 3, 6, 9],
  minmaj7: [0, 3, 7, 11], maj6: [0, 4, 7, 9], min6: [0, 3, 7, 9], add9: [0, 2, 4, 7], madd9: [0, 2, 3, 7],
  9: [0, 2, 4, 7, 10], maj9: [0, 2, 4, 7, 11], min9: [0, 2, 3, 7, 10],
};
/** The quality names in key order: key i is quality floor(i / 12) on root i % 12, so the first 24 keys are the
 * major and minor triads. JavaScript lists CHORDS' integer-like keys ("5", "7", "9") first, so the order is spelled
 * out here. */
export const QUALITIES = ['maj', 'min', '5', 'sus2', 'sus4', 'dim', 'aug', '7', 'maj7', 'min7', 'hdim7', 'dim7', 'minmaj7',
  'maj6', 'min6', 'add9', 'madd9', '9', 'maj9', 'min9'] as const;
const KEYS = 240;
/** The base form of each extended quality (requested 2026-12-07, "simple chords": D:7 and D:7add9 read as D:maj):
 * sevenths, sixths and added or stacked ninths reduce to their triad, the diminished sevenths to dim. The triads,
 * sus chords and the power chord are base forms already. Why a reduction rather than a bonus on triads' scores: a
 * bonus would still name D:9 whenever its score led by more than the bonus, and a size for it has no measure behind it;
 * the reduction names the triad the extensions sit on. VERIFIED: tests/analysis/chords.test.ts (simpleChord, and a
 * D7add9 that ranks D:maj first on every spectral engine). */
const BASE: Readonly<Record<string, string>> = {
  7: 'maj', maj7: 'maj', maj6: 'maj', add9: 'maj', 9: 'maj', maj9: 'maj',
  min7: 'min', minmaj7: 'min', min6: 'min', madd9: 'min', min9: 'min', hdim7: 'dim', dim7: 'dim',
};
/** The key of `key`'s base form: the same root with its quality's base. */
function baseKey(key: number): number {
  const base = BASE[QUALITIES[Math.floor(key / 12)]!];
  return base ? QUALITIES.indexOf(base as (typeof QUALITIES)[number]) * 12 + (key % 12) : key;
}
/** A chord name's base form: "D:7" and "D:9" (7add9) give "D:maj", "B:hdim7" gives "B:dim"; a triad, a sus chord or
 * a power chord is its own. */
export function simpleChord(chord: string): string {
  const [root, quality] = chord.split(':');
  if (!root || !quality || !(QUALITIES as readonly string[]).includes(quality)) throw new RangeError(`Unknown chord ${chord}; expected root:quality, e.g. D:7`);
  return `${root}:${BASE[quality] ?? quality}`;
}

/** The spectral front ends of this module. */
export type SpectralEngine = 'fusion' | 'nnls' | 'chroma';
/** Every front end rankAudio takes: the spectral ones and Spotify's Basic Pitch note activations (analysis/basic_pitch). */
export type Engine = SpectralEngine | 'basic-pitch';
export type Palette = 24 | 240;
/** Normalized pitch-class evidence: chroma and a register-weighted bass vector, 12 bins each from C. */
export interface Evidence {
  chroma: number[];
  bass: number[];
}
export type Evidences = Record<SpectralEngine, Evidence>;
export interface RankOptions {
  /** Front end: Spotify's Basic Pitch note activations (the default, as in the lab: the best ranks it measured; its
   * Wasm module loads on first use), or the spectral ones: peak chroma, NNLS note templates or their equal blend. */
  engine?: Engine;
  /** 24 major and minor triads or all 240 names (default). */
  palette?: Palette;
  /** Use only the gesture's first 550 ms instead of five slices across it. */
  first?: boolean;
  /** dBFS: a gesture whose loudest 10 ms (RMS of the mono signal at the analysis rate) stays below it ranks as
   * "silence" (default -50). Basic Pitch and the spectral front ends normalize what they get, so without it a
   * microphone's noise floor was ranked as chords (reported 2026-12-07); -Infinity keeps only rank.py's test for
   * digital silence. */
  minLevel?: number;
  /** Rank base forms only (default false, as rank.py): each chord reads as its triad (simpleChord), and a base form
   * takes the place and score of the best chord that reduces to it, so the five choices are five distinct base
   * forms. A D major played with a seventh and a ninth ranks D:maj, not D:9. */
  simple?: boolean;
}
export interface ChordChoice {
  /** Root and quality, e.g. "C:maj", "Db:min7". */
  chord: string;
  /** Relative template similarity, not a probability. */
  score: number;
}
export type AudioRanking =
  | { status: 'silence' | 'no_pitch_evidence'; choices: [] }
  | { palette: Palette; bass_hint: string; choices: ChordChoice[] };
/** One analysed slice of a gesture: where it starts in the gesture, its length, its RMS (float32) and its weight in
 * the pooled evidence. */
export interface Slice {
  start: number;
  length: number;
  rms: number;
  weight: number;
}

/** The name of key `index` (0-239), e.g. "C:maj". */
export function chordName(index: number): string {
  if (!Number.isInteger(index) || index < 0 || index >= KEYS) throw new RangeError(`No chord key ${index}`);
  return `${NAMES[index % 12]}:${QUALITIES[Math.floor(index / 12)]}`;
}

/** The pitch class (0-11) of a note name such as "C#3", "Db", "B#" or "e-1" (chords.py pitch_class), or of a MIDI
 * note number such as the `midi` of a sung note (analysis/sung_notes). */
export function pitchClass(note: string | number): number {
  if (typeof note === 'number') {
    if (!Number.isInteger(note)) throw new RangeError(`Invalid pitch: ${note}`);
    return ((note % 12) + 12) % 12;
  }
  const match = /^([A-Ga-g])([b#]*)(?:-?\p{Nd}+)?$/u.exec(note);
  if (!match) throw new RangeError(`Invalid pitch: ${note}`);
  const base = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }[match[1]!.toUpperCase() as 'C']!;
  const accidentals = match[2]!;
  const sharps = accidentals.split('#').length - 1, flats = accidentals.length - sharps;
  return (((base + sharps - flats) % 12) + 12) % 12;
}

const MASKS = Array.from({ length: KEYS }, (_, i) => {
  const root = i % 12;
  return new Set(CHORDS[QUALITIES[Math.floor(i / 12)]!]!.map((v) => (root + v) % 12));
});

export interface NotesOptions {
  /** The sounding bass, a name or a MIDI number: chords without it lose 0.25, and names with another root get "/bass". */
  bass?: string | number | null;
  /** Only chords on this root, a name or a MIDI number. */
  root?: string | number | null;
  /** Unplayed chord tones count against a chord, 0.5 each. */
  complete?: boolean;
  palette?: Palette;
}
export interface NotesRanking {
  choices: { chord: string; score: number }[];
  /** Names beyond the first five with the fifth's score: ties the cutoff hides. */
  equally_scored_at_cutoff: string[];
}

/** Ranks chord names for explicit notes (entered, sung or MIDI): every observed pitch class outside a chord costs 1
 * (chords.py rank_notes and rank.py's symbolic output). Exact ties keep key order and stay inspectable. */
export function rankNotes(notes: readonly (string | number)[], options: NotesOptions = {}): NotesRanking {
  const observed = new Set(notes.map(pitchClass));
  const given = (v: string | number | null | undefined) => (v === undefined || v === null || v === '' ? null : pitchClass(v));
  const root = given(options.root), bass = given(options.bass);
  const palette = checkPalette(options.palette ?? 240);
  if (!observed.size) throw new RangeError('Provide at least one note');
  const ranks: [string, number][] = [];
  for (let i = 0; i < palette; i++) {
    const mask = MASKS[i]!;
    if (root !== null && i % 12 !== root) continue;
    let value = 0;
    for (const p of observed) if (!mask.has(p)) value -= 1;
    if (options.complete) {
      let missing = 0;
      for (const p of mask) if (!observed.has(p)) missing++;
      value -= 0.5 * missing;
    }
    if (bass !== null && !mask.has(bass)) value -= 0.25;
    let label = chordName(i);
    if (bass !== null && i % 12 !== bass) label += `/${NAMES[bass]}`;
    ranks.push([label, value]);
  }
  ranks.sort((a, b) => b[1] - a[1]);
  const cut = ranks[Math.min(4, ranks.length - 1)]![1];
  return {
    choices: ranks.slice(0, 5).map(([chord, score]) => ({ chord, score })),
    equally_scored_at_cutoff: ranks.slice(5).filter(([, s]) => s === cut).map(([label]) => label),
  };
}

function checkPalette(palette: unknown): Palette {
  if (palette !== 24 && palette !== 240) throw new RangeError('palette must be 24 or 240');
  return palette;
}

/** The default minLevel, dBFS. VERIFIED (2026-12-07, tests/analysis/chords.test.ts): a C major triad ranks at
 * -40 dBFS and is silence at -60. */
const MIN_LEVEL = -50;
/** 10 ms at the analysis rate, 22,050 Hz. */
const LEVEL_BLOCK = 220;

/** The loudest 10 ms block's RMS of `x` in dBFS (-Infinity for silence). */
function loudest(x: Float32Array): number {
  let top = 0;
  for (let at = 0; at < x.length; at += LEVEL_BLOCK) {
    let e = 0;
    const end = Math.min(x.length, at + LEVEL_BLOCK);
    for (let i = at; i < end; i++) e += x[i]! * x[i]!;
    top = Math.max(top, e / (end - at));
  }
  return 10 * Math.log10(top);
}

function checkOptions(options: RankOptions): Required<RankOptions> {
  const engine = options.engine ?? 'basic-pitch';
  if (!(engine in SLOT) && engine !== 'basic-pitch') throw new RangeError(`Unknown engine ${String(engine)}; use basic-pitch, fusion, nnls or chroma`);
  const minLevel = options.minLevel ?? MIN_LEVEL;
  if (Number.isNaN(minLevel)) throw new RangeError('minLevel must be a number of dBFS or -Infinity');
  return { engine, palette: checkPalette(options.palette ?? 240), first: Boolean(options.first), minLevel, simple: Boolean(options.simple) };
}

function checkRate(rate: number): void {
  if (!Number.isInteger(rate) || rate < 8000 || rate > 192000) throw new RangeError('Sample rate must be an integer from 8000 to 192000 Hz');
}

/** The mono signal of a recording: one channel as is, several averaged in float32 as numpy's mean(axis=1). */
function mono(recording: Recording): Float32Array {
  const { channels } = recording;
  if (!Array.isArray(channels) || !channels.length || !channels.every((c) => c instanceof Float32Array && c.length === channels[0]!.length))
    throw new TypeError('Expected one or more Float32Array channels of equal length');
  checkRate(recording.sampleRate);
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
  chords_init(): number;
  chords_rate(rate: number): number;
  chords_input(): number;
  chords_block(): number;
  chords_store(): number;
  chords_length(): number;
  chords_evidence(): number;
  chords_info(): number;
  chords_scores(): number;
  chords_order(): number;
  chords_activations(): number;
  chords_activation_rms(): number;
  chords_lipschitz(): number;
  chords_mask(key: number): number;
  chords_taps(): number;
  chords_finite(n: number): number;
  chords_store_finite(): number;
  chords_begin(): void;
  chords_push(n: number): number;
  chords_end(): number;
  chords_reserve(n: number): number;
  chords_silent(offset: number, n: number): number;
  chords_bounds(offset: number, n: number): number;
  chords_slices(offset: number, n: number, mode: number): number;
  chords_analyze(offset: number, n: number, mode: number): number;
  chords_fold(count: number): number;
  chords_decode(slot: number, palette: number): number;
}

const wasm = new URL('../../wasm/analysis/chords.wasm', import.meta.url);
const SLOT: Record<SpectralEngine, number> = { chroma: 0, nnls: 1, fusion: 2 };
const FOLDED = 3, NOTES = 88;
const SINGLE = 0, FIRST = 1, POOLED = 2;

/** One Wasm instance: the basis, a resampler for one input rate and the gesture store. Memory grows only for the
 * store (chords_push, chords_end, chords_reserve); every read renews the views when it has. */
class Kernel {
  rate = 0;
  private readonly ex: Exports;
  private buffer: ArrayBuffer | null = null;
  private f32 = new Float32Array(0);
  private f64 = new Float64Array(0);
  private u32 = new Uint32Array(0);

  constructor(module: WebAssembly.Module) {
    this.ex = new WebAssembly.Instance(module, {}).exports as unknown as Exports;
    const status = this.ex.chords_init();
    if (status !== 0) throw new Error(`chords: init failed (${status})`);
    this.setRate(SAMPLE_RATE);
  }

  private views(): void {
    if (this.ex.memory.buffer === this.buffer) return;
    this.buffer = this.ex.memory.buffer;
    this.f32 = new Float32Array(this.buffer);
    this.f64 = new Float64Array(this.buffer);
    this.u32 = new Uint32Array(this.buffer);
  }

  setRate(rate: number): void {
    if (rate === this.rate) return;
    checkRate(rate);
    this.rate = 0;
    const status = this.ex.chords_rate(rate);
    if (status !== 0) throw new Error(`chords: no conversion from ${rate} Hz (${status})`);
    this.rate = rate;
  }

  begin(): void {
    this.ex.chords_begin();
  }

  /** Feeds input-rate PCM through the resampler into the store. Rejects PCM with a non-finite sample before feeding
   * any of it: a single block is checked by chords_push itself, a longer one block by block first. */
  feed(pcm: Float32Array): void {
    if (!(pcm instanceof Float32Array)) throw new TypeError('Expected Float32Array PCM');
    const block = this.ex.chords_block(), at = this.ex.chords_input() >> 2;
    const copy = (i: number) => {
      const n = Math.min(block, pcm.length - i);
      this.views();
      this.f32.set(pcm.subarray(i, i + n), at);
      return n;
    };
    if (pcm.length > block)
      for (let i = 0; i < pcm.length; i += block) {
        const n = copy(i);
        if (this.ex.chords_finite(n) !== n) throw new RangeError('PCM must be finite');
      }
    for (let i = 0; i < pcm.length; i += block) {
      const status = this.ex.chords_push(copy(i));
      if (status === -2) throw new RangeError('PCM must be finite');
      if (status !== 0) throw new Error('chords: out of memory');
    }
  }

  /** Ends the stream; returns the store's length at 22,050 Hz. */
  end(): number {
    const n = this.ex.chords_end();
    if (n < 0) throw new Error('chords: out of memory');
    return n;
  }

  /** Converts one recording's PCM into the store; returns its length. */
  convert(pcm: Float32Array, rate: number): number {
    this.setRate(rate);
    this.begin();
    this.feed(pcm);
    return this.end();
  }

  /** Writes a signal at 22,050 Hz into the store. */
  write(signal: Float32Array): number {
    if (!(signal instanceof Float32Array)) throw new TypeError('Expected a Float32Array at 22050 Hz');
    this.setRate(SAMPLE_RATE);
    const ptr = this.ex.chords_reserve(signal.length);
    if (!ptr && signal.length) throw new Error('chords: out of memory');
    this.views();
    this.f32.set(signal, ptr >> 2);
    if (this.ex.chords_store_finite() !== signal.length) {
      this.ex.chords_reserve(0);
      throw new RangeError('PCM must be finite');
    }
    return signal.length;
  }

  stored(): Float32Array {
    this.views();
    const at = this.ex.chords_store() >> 2;
    return this.f32.slice(at, at + this.ex.chords_length());
  }

  silent(n: number): boolean {
    return this.ex.chords_silent(0, n) === 1;
  }

  bounds(offset: number, n: number): [number, number] {
    this.ex.chords_bounds(offset, n);
    this.views();
    const info = this.ex.chords_info() >> 3;
    return [this.f64[info]!, this.f64[info + 1]!];
  }

  slices(offset: number, n: number, mode: number): Slice[] {
    if (this.ex.chords_slices(offset, n, mode) !== 0) throw new RangeError('Empty gesture');
    this.views();
    const info = this.ex.chords_info() >> 3, f = this.f64;
    return Array.from({ length: f[info + 2]! }, (_, i) => ({
      start: f[info + 4 + i]!, length: f[info + 3]!, rms: f[info + 9 + i]!, weight: f[info + 14 + i]!,
    }));
  }

  analyze(offset: number, n: number, mode: number): Evidences {
    if (this.ex.chords_analyze(offset, n, mode) !== 0) throw new RangeError('Empty gesture');
    return { chroma: this.evidence(SLOT.chroma), nnls: this.evidence(SLOT.nnls), fusion: this.evidence(SLOT.fusion) };
  }

  evidence(slot: number): Evidence {
    this.views();
    const at = (this.ex.chords_evidence() >> 3) + 24 * slot;
    return { chroma: Array.from(this.f64.subarray(at, at + 12)), bass: Array.from(this.f64.subarray(at + 12, at + 24)) };
  }

  setEvidence(slot: number, ev: Evidence): void {
    if (!ev || ev.chroma?.length !== 12 || ev.bass?.length !== 12) throw new TypeError('Evidence needs 12 chroma and 12 bass values');
    this.views();
    const at = (this.ex.chords_evidence() >> 3) + 24 * slot;
    this.f64.set(ev.chroma, at);
    this.f64.set(ev.bass, at + 12);
  }

  fold(slices: readonly { activation: ArrayLike<number>; rms: number }[]): void {
    if (!Array.isArray(slices) || slices.length < 1 || slices.length > 5) throw new RangeError('Supply 1-5 slices');
    this.views();
    const act = this.ex.chords_activations() >> 3, rms = this.ex.chords_activation_rms() >> 3;
    slices.forEach((s, i) => {
      if (!s || s.activation?.length !== NOTES || !Number.isFinite(s.rms) || s.rms < 0)
        throw new RangeError('Each slice needs 88 note activations (MIDI 21-108) and its RMS');
      for (let n = 0; n < NOTES; n++) {
        const a = Number(s.activation[n]);
        if (!Number.isFinite(a)) throw new RangeError('Note activations must be finite');
        this.f64[act + i * NOTES + n] = a;
      }
      this.f64[rms + i] = s.rms;
    });
    if (this.ex.chords_fold(slices.length) !== 0) throw new RangeError('Supply 1-5 slices');
  }

  /** Scores of all 240 keys and the order of the first `palette`; `any` is false when the chroma is all zero. */
  decode(slot: number, palette: Palette): { any: boolean; scores: Float64Array; order: Uint32Array } {
    const any = this.ex.chords_decode(slot, palette);
    if (any < 0) throw new RangeError('palette must be 24 or 240');
    this.views();
    const s = this.ex.chords_scores() >> 3, o = this.ex.chords_order() >> 2;
    return { any: any === 1, scores: this.f64.slice(s, s + KEYS), order: this.u32.slice(o, o + palette) };
  }

  lipschitz(): number {
    return this.ex.chords_lipschitz();
  }

  mask(key: number): number {
    return this.ex.chords_mask(key);
  }

  taps(): number {
    return this.ex.chords_taps();
  }
}

/** Compiles (once) and returns the chord module's Wasm. */
const load = () => loadWasm({ wasm });

/** Idle instances. Every call takes one and returns it when done; the one-shot calls run synchronously in between,
 * so they share one instance, and an open ChordGesture holds its own until finish(). Building an instance's basis
 * (54 atoms of 1,985 bins, their Gram matrix and its largest eigenvalue) is what reuse saves. */
const idle: Kernel[] = [];
async function acquire(): Promise<Kernel> {
  const module = await load();
  return idle.pop() ?? new Kernel(module);
}
async function using<T>(run: (k: Kernel) => T): Promise<T> {
  const k = await acquire();
  try {
    return run(k);
  } finally {
    idle.push(k);
  }
}

function ranking(k: Kernel, slot: number, palette: Palette, simple = false): AudioRanking {
  const { any, scores, order } = k.decode(slot, palette);
  if (!any) return { status: 'no_pitch_evidence', choices: [] };
  const { bass } = k.evidence(slot);
  // the first five distinct keys of the order, each read as its base form when simple
  const choices: ChordChoice[] = [], seen = new Set<number>();
  for (const i of order) {
    const key = simple ? baseKey(i) : i;
    if (seen.has(key)) continue;
    seen.add(key);
    choices.push({ chord: chordName(key), score: scores[i]! });
    if (choices.length === 5) break;
  }
  return { palette, bass_hint: NAMES[argmax(bass)]!, choices };
}

/** The Basic Pitch instance of the engine "basic-pitch": analysis/basic_pitch's shared one, created on first use (a
 * failed load is retried on the next call). Every ranking runs synchronously on it, so calls never interleave. */
const neural = (engine: Engine) => (engine === 'basic-pitch' ? basicPitch.shared() : null);

/** rank.py audio for the store's n samples. Basic Pitch (chords.py neural) reads each slice's samples from the store
 * and returns its floored, frame-averaged note activations, which the module folds and pools like rankActivations. */
function rankStored(k: Kernel, n: number, options: Required<RankOptions>, bp: BasicPitch | null): AudioRanking {
  if (k.silent(n)) return { status: 'silence', choices: [] };
  if (options.minLevel > -Infinity && loudest(k.stored().subarray(0, n)) < options.minLevel) return { status: 'silence', choices: [] };
  const [start, stop] = k.bounds(0, n);
  if (options.engine === 'basic-pitch') {
    if (!bp) throw new Error('Basic Pitch is not loaded');
    const slices = k.slices(start, stop - start, options.first ? FIRST : POOLED), store = k.stored();
    k.fold(slices.map((s) => ({ activation: bp.sliceActivation(store.subarray(start + s.start, start + s.start + s.length)), rms: s.rms })));
    return ranking(k, FOLDED, options.palette, options.simple);
  }
  k.analyze(start, stop - start, options.first ? FIRST : POOLED);
  return ranking(k, SLOT[options.engine], options.palette, options.simple);
}

const argmax = (v: readonly number[]) => v.reduce((best, x, i) => (x > v[best]! ? i : best), 0);

/** Ranks up to five chord names for one gesture (rank.py audio): converts to 22,050 Hz, trims room tone at either end
 * (10 ms RMS blocks), pools five slices across the gesture (or the first 550 ms) and decodes. "silence" when the
 * recording is empty or peaks below 1e-7, "no_pitch_evidence" when the front end finds no pitch. */
export async function rankAudio(recording: Recording, options: RankOptions = {}): Promise<AudioRanking> {
  const opts = checkOptions(options), pcm = mono(recording), bp = await neural(opts.engine);
  return using((k) => rankStored(k, k.convert(pcm, recording.sampleRate), opts, bp));
}

/** A gesture captured while a chord slot is held: push blocks as they arrive (converted to 22,050 Hz on the way),
 * rank at finish. Any split of the audio into blocks ranks as rankAudio does on their concatenation. The gesture holds
 * its own Wasm instance until finish(). */
export class ChordGesture {
  private kernel: Kernel | null;
  private readonly options: Required<RankOptions>;
  private readonly channels: number | null;
  private readonly model: BasicPitch | null;

  private constructor(kernel: Kernel, options: Required<RankOptions>, channels: number | null, model: BasicPitch | null) {
    this.kernel = kernel;
    this.options = options;
    this.channels = channels;
    this.model = model;
  }

  /** `sampleRate`: integer Hz, 8,000-192,000. `channels`: when given, push() takes that many channels per block and
   * averages them like rankAudio; otherwise mono blocks. */
  static async open(options: RankOptions & { sampleRate: number; channels?: number }): Promise<ChordGesture> {
    const opts = checkOptions(options);
    checkRate(options.sampleRate);
    const channels = options.channels ?? null;
    if (channels !== null && (!Number.isInteger(channels) || channels < 1)) throw new RangeError('channels must be a positive integer');
    const bp = await neural(opts.engine), k = await acquire();
    try {
      k.setRate(options.sampleRate);
      k.begin();
    } catch (e) {
      idle.push(k);
      throw e;
    }
    return new ChordGesture(k, opts, channels, bp);
  }

  /** Appends a block: a Float32Array for a mono gesture, or one Float32Array per channel. */
  push(block: Float32Array | readonly Float32Array[]): void {
    const k = this.kernel;
    if (!k) throw new Error('ChordGesture already finished');
    if (block instanceof Float32Array) {
      if (this.channels !== null && this.channels !== 1) throw new TypeError(`Expected ${this.channels} channels`);
      k.feed(block);
    } else {
      if (this.channels !== null && block.length !== this.channels) throw new TypeError(`Expected ${this.channels} channels`);
      k.feed(mono({ sampleRate: k.rate, channels: block }));
    }
  }

  /** Ranks the gesture pushed so far and releases the instance; the gesture cannot be used afterwards. */
  finish(): AudioRanking {
    const k = this.kernel;
    if (!k) throw new Error('ChordGesture already finished');
    this.kernel = null;
    try {
      return rankStored(k, k.end(), this.options, this.model);
    } finally {
      idle.push(k);
    }
  }
}

/** The recording at 22,050 Hz, mono, as the lab converts it (chords.py decode_wave's resample_poly). */
export async function toAnalysisRate(recording: Recording): Promise<Float32Array> {
  const pcm = mono(recording);
  return using((k) => {
    k.convert(pcm, recording.sampleRate);
    return k.stored();
  });
}

/** chords.py clip_bounds: [start, stop) of the gesture in a signal at 22,050 Hz, from 10 ms RMS blocks above
 * max(0.00015, 0.09 x the loudest block); the whole signal when it has no full block or no such block. */
export async function clipBounds(signal: Float32Array): Promise<[number, number]> {
  return using((k) => k.bounds(0, k.write(signal)));
}

/** chords.py spectral: the three evidences of one slice at 22,050 Hz, whatever its length. */
export async function spectral(signal: Float32Array): Promise<Evidences> {
  return using((k) => k.analyze(0, k.write(signal), SINGLE));
}

/** chords.py analyze: the evidences of a gesture at 22,050 Hz (not empty), pooled over up to five slices weighted by
 * the square root of their relative RMS, or of its first slice. */
export async function analyze(signal: Float32Array, options: { pooled?: boolean } = {}): Promise<Evidences> {
  return using((k) => k.analyze(0, k.write(signal), options.pooled === false ? FIRST : POOLED));
}

/** The slices analyze() takes from a gesture at 22,050 Hz (not empty): for front ends that run outside this module,
 * such as Basic Pitch, whose note activations rankActivations() pools. */
export async function gestureSlices(signal: Float32Array, options: { pooled?: boolean } = {}): Promise<Slice[]> {
  return using((k) => k.slices(0, k.write(signal), options.pooled === false ? FIRST : POOLED));
}

/** chords.py scores: the 240 keys' scores for an evidence. */
export async function scores(evidence: Evidence): Promise<Float64Array> {
  return using((k) => {
    k.setEvidence(FOLDED, evidence);
    return k.decode(FOLDED, 240).scores;
  });
}

/** chords.py order: the first `palette` keys by descending score, ties in key order. */
export async function order(evidence: Evidence, palette: Palette = 240): Promise<number[]> {
  const p = checkPalette(palette);
  return using((k) => {
    k.setEvidence(FOLDED, evidence);
    return Array.from(k.decode(FOLDED, p).order);
  });
}

/** The Basic Pitch hook: ranks a gesture from per-slice note activations, 88 values for MIDI 21-108 each (floored at
 * 0.1 and averaged over the slice's frames, as chords.py neural does), with each slice's RMS from gestureSlices().
 * Folds them to pitch classes, pools the slices with sqrt-RMS weights and decodes: rankAudio's output for the engine
 * "basic-pitch". */
export async function rankActivations(slices: readonly { activation: ArrayLike<number>; rms: number }[],
  options: { palette?: Palette } = {}): Promise<AudioRanking> {
  const palette = checkPalette(options.palette ?? 240);
  return using((k) => {
    k.fold(slices);
    return ranking(k, FOLDED, palette);
  });
}

/** The evidence rankActivations() decodes, for inspection. */
export async function foldActivations(slices: readonly { activation: ArrayLike<number>; rms: number }[]): Promise<Evidence> {
  return using((k) => {
    k.fold(slices);
    return k.evidence(FOLDED);
  });
}

// ---- The 24-label instrument profile (profile.py) ----

/** A fitted instrument profile: per major/minor label (key order, C:maj first) its template vectors (36 values:
 * NNLS chroma, peak chroma, half the NNLS bass, normalized), and the softmax temperature. JSON-serializable. */
export interface ChordProfile {
  templates: number[][][];
  temperature: number;
  /** What the profile was learned on, for the ranking's `assumption` text; "instrument" when absent. */
  instrument?: string;
}
export interface LabelledTake {
  /** A major or minor triad: "C:maj", "C#:min", "Db:min". */
  label: string;
  recording: Recording;
}
export interface ProfileRanking {
  palette: 24;
  assumption: string;
  choices: { chord: string; conditional_probability: number }[];
  remaining_probability: number;
}

/** numpy's pairwise sum (np.sum of a float64 array). */
function pairwise(x: readonly number[], from = 0, n = x.length): number {
  if (n < 8) {
    let r = 0;
    for (let i = 0; i < n; i++) r += x[from + i]!;
    return r;
  }
  if (n <= 128) {
    const r = x.slice(from, from + 8);
    let i = 8;
    for (; i < n - (n % 8); i += 8) for (let j = 0; j < 8; j++) r[j]! += x[from + i + j]!;
    let res = ((r[0]! + r[1]!) + (r[2]! + r[3]!)) + ((r[4]! + r[5]!) + (r[6]! + r[7]!));
    for (; i < n; i++) res += x[from + i]!;
    return res;
  }
  let half = Math.floor(n / 2);
  half -= half % 8;
  return pairwise(x, from, half) + pairwise(x, from + half, n - half);
}

function unit(v: number[]): number[] {
  const norm = Math.max(Math.sqrt(v.reduce((s, x) => s + x * x, 0)), 1e-12);
  return v.map((x) => x / norm);
}

/** profile.py features of the store's n samples: the 36-value vector and the 24 fusion scores of the gesture's first
 * slice. */
function features(k: Kernel, n: number): { vector: number[]; scores: number[] } {
  const [start, stop] = k.bounds(0, n);
  const ev = k.analyze(start, Math.min(stop, start + SLICE) - start, SINGLE);
  k.setEvidence(FOLDED, ev.fusion);
  const s = k.decode(FOLDED, 24).scores;
  return { vector: unit([...ev.nnls.chroma, ...ev.chroma.chroma, ...ev.nnls.bass.map((x) => 0.5 * x)]), scores: Array.from(s.subarray(0, 24)) };
}

/** profile.py logits: half the sum of each label's best template match and its fusion score. */
function logits(templates: readonly (readonly (readonly number[])[])[], f: { vector: number[]; scores: number[] }): number[] {
  return templates.map((label, i) => {
    let best = -Infinity;
    for (const t of label) best = Math.max(best, t.reduce((s, x, j) => s + x * f.vector[j]!, 0));
    return 0.5 * (best + f.scores[i]!);
  });
}

/** scipy's softmax. */
function softmax(z: readonly number[]): number[] {
  const top = Math.max(...z), e = z.map((x) => Math.exp(x - top)), sum = pairwise(e);
  return e.map((x) => x / sum);
}

/** scipy 1.17's logsumexp of one row: the maxima are summed apart for precision. */
function logsumexp(a: readonly number[]): number {
  const top = Math.max(...a);
  let ties = 0;
  const e = a.map((x) => (x === top ? (ties++, 0) : Math.exp(x - top)));
  let s = pairwise(e);
  if (s !== 0) s /= ties;
  return Math.log1p(s) + Math.log(ties) + top;
}

function parseLabel(label: string): number {
  const [root, quality, extra] = String(label).split(':');
  if (extra !== undefined || (quality !== 'maj' && quality !== 'min') || !root) throw new RangeError(`Profile labels are major or minor triads such as "C:maj": ${label}`);
  return (quality === 'min' ? 12 : 0) + pitchClass(root);
}

/** The temperature minimizing the mean negative log-likelihood of `labels` (0-23) under softmax(logits / T), over
 * log T in [-7, 0] by scipy's minimize_scalar(method="bounded"), ported (Brent's method, xatol 1e-5, 500
 * evaluations at most). */
export function fitTemperature(rows: readonly (readonly number[])[], labels: readonly number[]): number {
  if (!rows.length || rows.length !== labels.length) throw new RangeError('Supply one label per row of logits');
  const nll = (logT: number) => {
    const t = Math.exp(logT);
    const losses = rows.map((row, i) => {
      const scaled = row.map((x) => x / t);
      return logsumexp(scaled) - scaled[labels[i]!]!;
    });
    return pairwise(losses) / losses.length;
  };
  return Math.exp(boundedMinimum(nll, -7, 0));
}

/** scipy.optimize._optimize._minimize_scalar_bounded with xatol 1e-5 and maxiter 500: the x of the minimum. */
function boundedMinimum(func: (x: number) => number, x1: number, x2: number): number {
  const xatol = 1e-5, maxfun = 500;
  const sqrtEps = Math.sqrt(2.2e-16), golden = 0.5 * (3.0 - Math.sqrt(5.0));
  const sign = (v: number) => (v > 0 ? 1 : v < 0 ? -1 : 0);
  let a = x1, b = x2;
  let fulc = a + golden * (b - a);
  let nfc = fulc, xf = fulc;
  let rat = 0, e = 0;
  let x = xf;
  let fx = func(x);
  let num = 1;
  let ffulc = fx, fnfc = fx;
  let xm = 0.5 * (a + b);
  let tol1 = sqrtEps * Math.abs(xf) + xatol / 3.0;
  let tol2 = 2.0 * tol1;
  while (Math.abs(xf - xm) > tol2 - 0.5 * (b - a)) {
    let isGolden = 1;
    if (Math.abs(e) > tol1) {
      isGolden = 0;
      let r = (xf - nfc) * (fx - ffulc);
      let q = (xf - fulc) * (fx - fnfc);
      let p = (xf - fulc) * q - (xf - nfc) * r;
      q = 2.0 * (q - r);
      if (q > 0.0) p = -p;
      q = Math.abs(q);
      r = e;
      e = rat;
      if (Math.abs(p) < Math.abs(0.5 * q * r) && p > q * (a - xf) && p < q * (b - xf)) {
        rat = (p + 0.0) / q;
        x = xf + rat;
        if (x - a < tol2 || b - x < tol2) {
          const si = sign(xm - xf) + (xm - xf === 0 ? 1 : 0);
          rat = tol1 * si;
        }
      } else isGolden = 1;
    }
    if (isGolden) {
      e = xf >= xm ? a - xf : b - xf;
      rat = golden * e;
    }
    const si = sign(rat) + (rat === 0 ? 1 : 0);
    x = xf + si * Math.max(Math.abs(rat), tol1);
    const fu = func(x);
    num += 1;
    if (fu <= fx) {
      if (x >= xf) a = xf;
      else b = xf;
      [fulc, ffulc] = [nfc, fnfc];
      [nfc, fnfc] = [xf, fx];
      [xf, fx] = [x, fu];
    } else {
      if (x < xf) a = x;
      else b = x;
      if (fu <= fnfc || nfc === xf) {
        [fulc, ffulc] = [nfc, fnfc];
        [nfc, fnfc] = [x, fu];
      } else if (fu <= ffulc || fulc === xf || fulc === nfc) {
        [fulc, ffulc] = [x, fu];
      }
    }
    xm = 0.5 * (a + b);
    tol1 = sqrtEps * Math.abs(xf) + xatol / 3.0;
    tol2 = 2.0 * tol1;
    if (num >= maxfun) break;
  }
  return xf;
}

/** Fits a 24-label profile for one instrument and microphone (profile.py fit): each template take adds its feature
 * vector to its label's templates (every label needs at least one), and the validation takes, other recordings of
 * the same setup, calibrate the softmax temperature. */
export async function learnProfile(takes: { templates: readonly LabelledTake[]; validation: readonly LabelledTake[] }): Promise<ChordProfile> {
  if (!takes || !Array.isArray(takes.templates) || !Array.isArray(takes.validation) || !takes.validation.length)
    throw new RangeError('Supply template takes for all 24 labels and at least one validation take');
  const templateLabels = takes.templates.map((t) => parseLabel(t.label)), validLabels = takes.validation.map((t) => parseLabel(t.label));
  const templates: number[][][] = Array.from({ length: 24 }, () => []);
  return using((k) => {
    const of = (r: Recording) => features(k, k.convert(mono(r), r.sampleRate));
    takes.templates.forEach((t, i) => templates[templateLabels[i]!]!.push(of(t.recording).vector));
    const missing = templates.findIndex((t) => !t.length);
    if (missing >= 0) throw new RangeError(`No template take for ${chordName(missing)}`);
    const rows = takes.validation.map((t) => logits(templates, of(t.recording)));
    return { templates, temperature: fitTemperature(rows, validLabels) };
  });
}

function checkProfile(profile: ChordProfile): void {
  const vector = (v: unknown) => Array.isArray(v) && v.length === 36 && v.every(Number.isFinite);
  if (!profile || !Array.isArray(profile.templates) || profile.templates.length !== 24 ||
    !profile.templates.every((t) => Array.isArray(t) && t.length > 0 && t.every(vector)) ||
    !(profile.temperature > 0) || !Number.isFinite(profile.temperature))
    throw new RangeError('Invalid chord profile');
}

/** The 24 labels' probabilities under a profile, conditional on the gesture being one of them (key order). */
export async function profileProbabilities(profile: ChordProfile, recording: Recording): Promise<number[]> {
  checkProfile(profile);
  const pcm = mono(recording);
  return using((k) => softmax(logits(profile.templates, features(k, k.convert(pcm, recording.sampleRate))).map((x) => x / profile.temperature)));
}

/** rank.py audio --engine profile: the five most probable major/minor labels under the profile, with their
 * probabilities conditional on the 24 labels and the probability left to the other 19. */
export async function rankWithProfile(profile: ChordProfile, recording: Recording): Promise<ProfileRanking | { status: 'silence'; choices: [] }> {
  checkProfile(profile);
  const pcm = mono(recording);
  return using((k) => {
    const n = k.convert(pcm, recording.sampleRate);
    if (k.silent(n)) return { status: 'silence', choices: [] };
    const p = softmax(logits(profile.templates, features(k, n)).map((x) => x / profile.temperature));
    const top = p.map((_, i) => i).sort((a, b) => p[b]! - p[a]! || a - b).slice(0, 5);
    return {
      palette: 24,
      assumption: `One of the 24 major/minor labels on the profiled ${profile.instrument ?? 'instrument'}`,
      choices: top.map((i) => ({ chord: chordName(i), conditional_probability: p[i]! })),
      remaining_probability: 1 - pairwise(top.map((i) => p[i]!)),
    };
  });
}

/** Internals for the tests: the instance's Lipschitz constant, chord masks and resampler length. */
export const internals = {
  load,
  lipschitz: () => using((k) => k.lipschitz()),
  masks: () => using((k) => Array.from({ length: KEYS }, (_, i) => k.mask(i))),
  taps: (rate: number) => using((k) => {
    k.setRate(rate);
    return k.taps();
  }),
};

export const chords = { wasm, load };
