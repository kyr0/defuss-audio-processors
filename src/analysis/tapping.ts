/** Tap detection: contacts of a finger or a stick on a table in a mono microphone signal, each dated to about 1 ms,
 * after a calibration on room tone and a few example taps; then a pulse, a count-in clock and kick events from the tap
 * times (src/analysis/tap_rhythm.ts). Derived from defuss-drum-machine's tapping code (src/tapping/*.ts and
 * native/tap_fft.c; AGPL-3.0-only there, relicensed by its author to GPL-3.0-or-later for this port,
 * plans/2026-12-04_23-09_tapping.md decision 1), with its API names, types and profile JSON, so a profile the original
 * saved loads here. The signal path runs in Wasm (c/analysis/tap_spectrum.h, tap_detector.h, tap_calibration.h);
 * calibration statistics and the rhythm stay here. A tool, not a processor: it turns audio into events.
 * VERIFIED: tests/analysis/tapping.test.ts compares every tap list and profile with the original's recording. */
import { load as loadWasm } from '../offline.ts';
import { clamp, quantile, rollModel, type RollModel } from './tap_rhythm.ts';

export {
  anchoredClock, estimatePulse, fitCountIn, groupTaps, kickEvents, quantizeKicks, refineCountIn, TapGestureGrouper,
  type Clock, type GridOptions, type Kick, type Pulse, type PulseEstimate, type RollModel,
} from './tap_rhythm.ts';

/** Band edges in Hz of the seven analysis bands; the last one is bounded by the Nyquist frequency. */
export const BAND_EDGES = [28, 65, 115, 200, 450, 1200, 3200, 10000] as const;
const bands = BAND_EDGES.length - 1;

export interface Tap {
  /** The acoustic attack, in samples since the stream start. */
  frame: number;
  /** frame / sampleRate. */
  time: number;
  /** The sample at which the detector decided: its latency is reportedFrame - frame. */
  reportedFrame: number;
  /** MIDI velocity, 1-127. */
  velocity: number;
  snrDb: number;
  /** Best affinity to the learned templates; null for a room-only profile. */
  similarity: number | null;
  /** Power below 200 Hz over power above, above the floor, in dB. */
  lowHighDb: number;
}

export interface RoomProfile {
  version: 1;
  sampleRate: number;
  floorDb: number[];
  spreadDb: number[];
  fastFloor: number;
  roomSeconds: number;
}

export interface TapProfile extends RoomProfile {
  roll?: RollModel;
  templates: number[][];
  distractors?: number[][];
  bandSnrDb: number[];
  similarityFloor: number;
  minSnrDb: number;
  softDb: number;
  firmDb: number;
  acceptedTaps: number;
}

interface Exports {
  memory: WebAssembly.Memory;
  tapping_init(rate: number): number;
  tapping_input(): number;
  tapping_profile(): number;
  tapping_output(): number;
  tapping_block(): number;
  tapping_size(): number;
  tapping_hop(): number;
  tapping_finite(n: number): number;
  tapping_start(): void;
  tapping_detect(n: number): number;
  tapping_features(n: number): number;
  tapping_room(n: number): number;
  tapping_observe(n: number): void;
  tapping_observation(length: number): number;
}

const wasm = new URL('../../wasm/analysis/tapping.wasm', import.meta.url);
const MAX_TEMPLATES = 32;
const PROFILE_DOUBLES = 29 + 2 * MAX_TEMPLATES * bands;
const FEATURES = bands + 6;

/** One Wasm instance: a spectrum at one rate and the detector and calibration passes on it. */
class Kernel {
  readonly size: number;
  readonly hop: number;
  readonly input: Float32Array;
  readonly output: Float64Array;
  private readonly profile: Float64Array;
  private readonly block: number;
  private readonly ex: Exports;

  constructor(module: WebAssembly.Module, readonly rate: number) {
    if (!Number.isInteger(rate) || rate < 16000 || rate > 96000) throw new RangeError('Tap input supports 16000–96000 Hz');
    this.ex = new WebAssembly.Instance(module, {}).exports as unknown as Exports;
    const status = this.ex.tapping_init(rate);
    if (status !== 0) throw new RangeError(`tapping: init failed (${status})`);
    this.size = this.ex.tapping_size();
    this.hop = this.ex.tapping_hop();
    this.block = this.ex.tapping_block();
    // Memory grows only inside tapping_init, so these views stay valid for the instance's life.
    this.input = new Float32Array(this.ex.memory.buffer, this.ex.tapping_input(), this.block);
    this.profile = new Float64Array(this.ex.memory.buffer, this.ex.tapping_profile(), PROFILE_DOUBLES);
    const rows = Math.floor(this.block / Math.round(16000 / 250)) + 1;
    this.output = new Float64Array(this.ex.memory.buffer, this.ex.tapping_output(), rows * (1 + FEATURES));
  }

  /** Starts a stream; detection and observations read `profile` (a room profile is enough for observations). */
  start(profile?: RoomProfile | TapProfile): void {
    const b = this.profile;
    b.fill(0);
    if (profile) {
      b.set(profile.floorDb, 0);
      b.set(profile.spreadDb, 7);
      b[14] = profile.fastFloor;
      if ('templates' in profile) {
        b[15] = 1;
        b.set(profile.bandSnrDb, 16);
        b[23] = profile.similarityFloor;
        b[24] = profile.minSnrDb;
        b[25] = profile.softDb;
        b[26] = profile.firmDb;
        b[27] = profile.templates.length;
        b[28] = profile.distractors?.length ?? 0;
        profile.templates.forEach((t, i) => b.set(t, 29 + i * bands));
        profile.distractors?.forEach((t, i) => b.set(t, 29 + (MAX_TEMPLATES + i) * bands));
      }
    }
    this.ex.tapping_start();
  }

  /** Feeds `pcm` through `run` (an export taking a sample count) in input-buffer blocks, calling `each` with what each
   * call returned. Rejects a block with a non-finite sample before feeding any of it, as the original does. */
  feed(pcm: Float32Array, run: (n: number) => number | void, each?: (count: number) => void): void {
    if (!(pcm instanceof Float32Array)) throw new TypeError('Expected Float32Array microphone PCM');
    const { input, block, ex } = this;
    const finite = (from: number) => {
      const n = Math.min(block, pcm.length - from);
      input.set(pcm.subarray(from, from + n));
      if (ex.tapping_finite(n) !== n) throw new RangeError('Microphone PCM must be finite');
      return n;
    };
    if (pcm.length > block) for (let at = 0; at < pcm.length; at += block) finite(at);
    for (let at = 0; at < pcm.length; ) {
      const n = pcm.length > block ? Math.min(block, pcm.length - at) : finite(at);
      if (pcm.length > block) input.set(pcm.subarray(at, at + n));
      const result = run(n);
      if (each) each(result as number);
      at += n;
    }
  }

  /** Feeds `count` zeros through `run`. */
  zeros(count: number, run: (n: number) => number | void, each?: (count: number) => void): void {
    this.input.fill(0);
    for (let at = 0; at < count; at += this.block) {
      const result = run(Math.min(this.block, count - at));
      if (each) each(result as number);
    }
  }

  detect = (n: number) => this.ex.tapping_detect(n);
  features = (n: number) => this.ex.tapping_features(n);
  room = (n: number) => this.ex.tapping_room(n);
  observe = (n: number) => this.ex.tapping_observe(n);
  observation = (length: number) => this.ex.tapping_observation(length) === 1;
}

/** Compiles (once) and returns the tap detector's Wasm module. */
const load = () => loadWasm({ wasm });

/** One instance per sample rate for the one-shot calls (detectTaps, measureRoom, the calibration passes). Each use
 * runs synchronously from start() to its last read, so calls never interleave on it, and reusing it saves a fresh
 * instance per call, which JavaScriptCore measured at about 0.7 ms (Bun 1.4.3, 2026-12-05). A TapDetector or a
 * TapSpectrum keeps a stream across calls and owns its instance. */
const shared = new Map<number, Kernel>();
async function sharedKernel(rate: number): Promise<Kernel> {
  const module = await load();
  let kernel = shared.get(rate);
  if (!kernel) shared.set(rate, (kernel = new Kernel(module, rate)));
  return kernel;
}

export function checkProfile(p: RoomProfile | TapProfile): void {
  const vector = (a: unknown, min: number, max: number): a is number[] =>
    Array.isArray(a) && a.length === bands && a.every((x) => Number.isFinite(x) && x >= min && x <= max);
  const unit = (a: unknown) => vector(a, 0, 1.00001) && Math.abs(a.reduce((s, x) => s + x * x, 0) - 1) < 0.01;
  if (!p || p.version !== 1 || !Number.isInteger(p.sampleRate) || p.sampleRate < 16000 || p.sampleRate > 96000 ||
    !vector(p.floorDb, -140, 12) || !vector(p.spreadDb, 0.5, 30) || !Number.isFinite(p.fastFloor) || p.fastFloor < 0 ||
    p.fastFloor > 2 || !Number.isFinite(p.roomSeconds) || !(p.roomSeconds >= 1))
    throw new RangeError('Invalid room calibration');
  if ('roll' in p && p.roll !== undefined && (!p.roll || !(p.roll.gapSeconds >= 0.055 && p.roll.gapSeconds <= 0.155) ||
    !(p.roll.spanSeconds >= 0.08 && p.roll.spanSeconds <= 0.25) || !Number.isInteger(p.roll.examples) || p.roll.examples < 3))
    throw new RangeError('Invalid tap gesture calibration');
  if ('distractors' in p && p.distractors !== undefined &&
    (!Array.isArray(p.distractors) || p.distractors.length > 32 || !p.distractors.every(unit)))
    throw new RangeError('Invalid distractor templates');
  if ('templates' in p && (!Array.isArray(p.templates) || p.templates.length < 3 || p.templates.length > 32 ||
    !p.templates.every(unit) || !vector(p.bandSnrDb, 0, 170) || !(p.similarityFloor >= 0 && p.similarityFloor <= 1) ||
    !(p.minSnrDb >= 0 && p.minSnrDb <= 80) || !Number.isFinite(p.softDb) || !Number.isFinite(p.firmDb) || p.firmDb <= p.softDb))
    throw new RangeError('Invalid tap calibration');
}

/** Room statistics from at least one second of room tone at `rate` (16-96 kHz): per band the median level and the
 * spread from the 90th percentile, and the 80th percentile of the 1 ms energies. Rejects silence and clipping. */
export async function measureRoom(pcm: Float32Array, rate: number): Promise<RoomProfile> {
  if (pcm.length < rate * 1.0) throw new RangeError('Record at least one second of room tone');
  const kernel = await sharedKernel(rate);
  const levels: number[][] = Array.from({ length: bands }, () => []), fast: number[] = [];
  let clipped = 0;
  kernel.start();
  kernel.feed(pcm, kernel.room, (rows) => {
    const o = kernel.output;
    for (let r = 0; r < rows; r++) {
      const row = 12 * r;
      for (let b = 0; b < bands; b++) levels[b]!.push(o[row + b]!);
      fast.push(o[row + 7]!, o[row + 8]!, o[row + 9]!, o[row + 10]!);
      clipped += o[row + 11]!;
    }
  });
  const fastFloor = quantile(fast, 0.8);
  if (!Number.isFinite(fastFloor) || fastFloor < 1e-13) throw new Error('Room recording is silent or muted');
  if (clipped > 0.001 * pcm.length) throw new Error('Room recording clipped. Reduce input gain.');
  const floorDb = levels.map((x) => quantile(x, 0.5));
  const spreadDb = levels.map((x, b) => clamp((quantile(x, 0.9) - floorDb[b]!) / 1.282, 1.25, 18));
  return { version: 1, sampleRate: rate, floorDb, spreadDb, fastFloor, roomSeconds: pcm.length / rate };
}

const affinity = (a: readonly number[], b: readonly number[]) => a.reduce((s, x, i) => s + x * b[i]!, 0);

interface Observation {
  shape: number[];
  snr: number[];
  level: number;
}

async function observe(room: RoomProfile, examples: readonly Float32Array[]): Promise<{ kernel: Kernel; observations: Observation[] }> {
  checkProfile(room);
  if (examples.length < 3 || examples.length > 32) throw new RangeError('Supply 3–32 individually labelled tap windows');
  const kernel = await sharedKernel(room.sampleRate), observations: Observation[] = [];
  for (const clip of examples) {
    if (clip.length < 0.08 * room.sampleRate) continue;
    kernel.start(room);
    kernel.feed(clip, kernel.observe);
    if (!kernel.observation(clip.length)) continue;
    const o = kernel.output;
    observations.push({ shape: Array.from(o.subarray(0, 7)), snr: Array.from(o.subarray(7, 14)), level: o[14]! });
  }
  return { kernel, observations };
}

/** Learns unwanted sounds (keystrokes, mouse clicks) from 3-32 windows of one each, when they separate from the taps
 * on held-out calibration examples; otherwise rejects with "overlap" and the tap profile stays as it is. */
export async function learnDistractors(profile: TapProfile, examples: readonly Float32Array[]): Promise<TapProfile> {
  if (!profile?.templates) throw new Error('Learn your taps before teaching distractors');
  const { observations } = await observe(profile, examples);
  if (observations.length < 3) throw new Error('Record at least three clear examples of the unwanted sound.');
  const negatives = observations.map((x) => x.shape);
  const separation = (own: number[][], other: number[][]) =>
    own.map((x, i) => Math.max(...own.map((y, j) => (j === i ? 0 : affinity(x, y)))) - Math.max(...other.map((y) => affinity(x, y))));
  // Estimate class overlap from labelled calibration windows before enabling a veto.
  if (quantile(separation(profile.templates, negatives), 0.1) < 0.02 || quantile(separation(negatives, profile.templates), 0.25) < 0.012)
    throw new Error('Unwanted sounds overlap the taps on this setup. The current tap profile is still active.');
  return { ...profile, distractors: negatives };
}

async function learnTapSpectrum(room: RoomProfile, examples: readonly Float32Array[]): Promise<{ kernel: Kernel; profile: TapProfile }> {
  const { kernel, observations } = await observe(room, examples);
  if (observations.length < 3) throw new Error('Fewer than three clear unclipped taps. Retake closer to the microphone or adjust gain.');
  const coherent = observations.filter((x, i) => observations.some((y, j) => j !== i && affinity(x.shape, y.shape) > 0.78));
  if (coherent.length < 3 || coherent.length < Math.ceil(0.6 * examples.length))
    throw new Error('Taps were inconsistent or too quiet. Use the same surface and mic position.');
  const templates = coherent.map((x) => x.shape);
  const neighbor = templates.map((x, i) => Math.max(...templates.map((y, j) => (j === i ? 0 : affinity(x, y)))));
  const levels = coherent.map((x) => x.level), softDb = quantile(levels, 0.1);
  const profile: TapProfile = {
    ...room,
    roll: undefined,
    distractors: undefined,
    templates,
    bandSnrDb: room.floorDb.map((_, b) => quantile(coherent.map((x) => x.snr[b]!), 0.5)),
    similarityFloor: clamp(quantile(neighbor, 0.1) - 0.055, 0.79, 0.955),
    minSnrDb: clamp(quantile(coherent.map((x) => Math.max(...x.snr)), 0.1) - 15, 7, 32),
    softDb,
    firmDb: Math.max(softDb + 8, quantile(levels, 0.9)),
    acceptedTaps: coherent.length,
  };
  return { kernel, profile };
}

/** Learns the user's taps from 3-32 windows of one gesture each (one tap, or one multi-finger roll) against a room
 * profile: templates of their spectra, band reliabilities, a similarity floor, a minimum SNR and the soft and firm
 * levels; plus a roll model when most windows hold a short cluster of contacts. */
export async function learnTaps(room: RoomProfile, examples: readonly Float32Array[]): Promise<TapProfile> {
  const { kernel, profile } = await learnTapSpectrum(room, examples);
  checkProfile(profile);
  const roll = rollModel(examples.map((window) => detectWith(kernel, window, profile)));
  if (roll) profile.roll = roll;
  return profile;
}

function tapsFrom(kernel: Kernel, count: number, trained: boolean, out: Tap[]): void {
  const o = kernel.output;
  for (let i = 0; i < count; i++) {
    const frame = o[6 * i]!;
    out.push({
      frame, time: frame / kernel.rate, reportedFrame: o[6 * i + 1]!, velocity: o[6 * i + 2]!, snrDb: o[6 * i + 3]!,
      similarity: trained ? o[6 * i + 4]! : null, lowHighDb: o[6 * i + 5]!,
    });
  }
}

/** All taps in `pcm` on a kernel of the profile's rate: a fresh stream, flushed at the end. */
function detectWith(kernel: Kernel, pcm: Float32Array, profile: RoomProfile | TapProfile): Tap[] {
  const out: Tap[] = [], trained = 'templates' in profile;
  kernel.start(profile);
  kernel.feed(pcm, kernel.detect, (count) => tapsFrom(kernel, count, trained, out));
  kernel.zeros(kernel.size * 2, kernel.detect, (count) => tapsFrom(kernel, count, trained, out));
  return out.filter((x) => x.frame < pcm.length);
}

/** A streaming detector: push() takes contiguous blocks of any size and returns the taps they complete; finish()
 * flushes the last attack. Taps are reported once the half window plus 8 ms after their candidate has arrived. */
export class TapDetector {
  private received = 0;
  private finished = false;
  private readonly trained: boolean;

  private constructor(private readonly kernel: Kernel, profile: RoomProfile | TapProfile) {
    this.trained = 'templates' in profile;
    kernel.start(profile);
  }

  /** A detector for `profile`; the profile is copied into the detector, so later changes to the object do not reach it. */
  static async open(profile: RoomProfile | TapProfile): Promise<TapDetector> {
    checkProfile(profile);
    return new TapDetector(new Kernel(await load(), profile.sampleRate), profile);
  }

  get sampleRate(): number {
    return this.kernel.rate;
  }

  /** Samples pushed so far. */
  get frame(): number {
    return this.received;
  }

  push(pcm: Float32Array): Tap[] {
    if (this.finished) throw new Error('Tap detector was finished');
    const events: Tap[] = [];
    this.kernel.feed(pcm, this.kernel.detect, (count) => tapsFrom(this.kernel, count, this.trained, events));
    this.received += pcm.length;
    return events;
  }

  /** Flushes the stream with two windows of silence; returns the taps found before the end of the pushed samples. */
  finish(): Tap[] {
    if (this.finished) return [];
    this.finished = true;
    const out: Tap[] = [];
    this.kernel.zeros(this.kernel.size * 2, this.kernel.detect, (count) => tapsFrom(this.kernel, count, this.trained, out));
    return out.filter((x) => x.frame < this.received);
  }
}

/** All taps in a recording. */
export async function detectTaps(pcm: Float32Array, profile: RoomProfile | TapProfile): Promise<Tap[]> {
  checkProfile(profile);
  return detectWith(await sharedKernel(profile.sampleRate), pcm, profile);
}

/** The detector's features per hop of round(rate / 250) samples: seven band powers (mean square, full scale 1),
 * four quarter-hop mean squares, the clip count and the peak, for analysis and plots. The callback's array is valid
 * until the next hop. */
export class TapSpectrum {
  /** Samples consumed through the last complete hop. */
  frame = 0;
  private readonly features = new Float32Array(FEATURES);

  private constructor(private readonly kernel: Kernel) {
    kernel.start();
  }

  static async open(rate: number): Promise<TapSpectrum> {
    return new TapSpectrum(new Kernel(await load(), rate));
  }

  get rate(): number {
    return this.kernel.rate;
  }

  /** The analysis window: 2^round(log2(0.042667 rate)) samples. */
  get size(): number {
    return this.kernel.size;
  }

  get hop(): number {
    return this.kernel.hop;
  }

  push(pcm: Float32Array, each: (end: number, features: Float32Array) => void): void {
    const { kernel, features } = this;
    kernel.feed(pcm, kernel.features, (rows) => {
      for (let r = 0; r < rows; r++) {
        const row = kernel.output.subarray(r * (1 + FEATURES), (r + 1) * (1 + FEATURES));
        features.set(row.subarray(1));
        this.frame = row[0]!;
        each(this.frame, features);
      }
    });
  }
}

export const tapping = {
  wasm,
  /** Compiles (once) and returns the tap detector's Wasm module. */
  load,
};
