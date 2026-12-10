import { l as load$1 } from '../offline-Cso5SrRk.js';
import '../engine-DzR_yWgX.js';
import '../spec-Bbndk8nJ.js';

const SUNG_DEFAULTS = Object.freeze({
  fmin: 60,
  fmax: 1600,
  threshold: 0.1,
  voicing: 0.6,
  floor: -60,
  hop: 0.01,
  smoothing: 0.17,
  band: 40,
  minDuration: 0.12,
  tuning: 440
});
const NAMES = Object.keys(SUNG_DEFAULTS);
const ROW = 6;
const wasm = new URL("../../wasm/analysis/sung_notes.wasm", import.meta.url);
const load = () => load$1({ wasm });
class Kernel {
  rate;
  block;
  input;
  params;
  output;
  ex;
  constructor(module, rate) {
    if (!Number.isInteger(rate) || rate < 16e3 || rate > 96e3) throw new RangeError("Sung notes support 16000\u201396000 Hz");
    this.rate = rate;
    this.ex = new WebAssembly.Instance(module, {}).exports;
    const status = this.ex.sung_init(rate);
    if (status !== 0) throw new RangeError(`sung_notes: init failed (${status})`);
    this.block = this.ex.sung_block();
    this.input = new Float32Array(this.ex.memory.buffer, this.ex.sung_input(), this.block);
    this.params = new Float64Array(this.ex.memory.buffer, this.ex.sung_params(), 16);
    this.output = new Float64Array(this.ex.memory.buffer, this.ex.sung_output(), (this.block / 2 + 52) * ROW);
  }
  /** Starts a gesture with `options` over the defaults; returns the clamped parameters. */
  start(options, tracks) {
    NAMES.forEach((name, i) => this.params[i] = Number(options[name] ?? SUNG_DEFAULTS[name]));
    const status = this.ex.sung_start(tracks ? 1 : 0);
    if (status !== 0) throw new Error(`sung_notes: start failed (${status})`);
    return Object.fromEntries(NAMES.map((name, i) => [name, this.params[i]]));
  }
  /** Appends `count` output rows to `notes`. */
  rows(count, notes) {
    const o = this.output;
    for (let r = 0; r < count; r++) {
      const b = r * ROW;
      notes.push({ midi: o[b], start: o[b + 1], end: o[b + 2], cents: o[b + 3], confidence: o[b + 4], voiced: o[b + 5] });
    }
  }
  /** Feeds audio in input-buffer blocks; refuses PCM with a non-finite sample before feeding any of it (a call longer
   * than the buffer is checked block by block first). */
  push(pcm, notes) {
    if (!(pcm instanceof Float32Array)) throw new TypeError("Expected Float32Array mono PCM");
    const { input, block, ex } = this;
    const load2 = (at) => {
      const n = Math.min(block, pcm.length - at);
      input.set(pcm.subarray(at, at + n));
      if (ex.sung_finite(n) !== n) throw new RangeError("PCM must be finite");
      return n;
    };
    if (pcm.length > block) {
      for (let at = 0; at < pcm.length; at += block) load2(at);
      for (let at = 0; at < pcm.length; at += block) {
        input.set(pcm.subarray(at, at + block));
        this.rows(ex.sung_push(Math.min(block, pcm.length - at)), notes);
      }
    } else this.rows(ex.sung_push(load2(0)), notes);
  }
  /** Feeds pitch frames (Hz, confidence) in blocks of half the input buffer. */
  track(frequency, confidence, notes) {
    if (frequency.length !== confidence.length) throw new RangeError("frequency and confidence need the same length");
    const { input, block, ex } = this;
    for (let at = 0; at < frequency.length; at += block / 2) {
      const n = Math.min(block / 2, frequency.length - at);
      for (let i = 0; i < n; i++) {
        input[2 * i] = frequency[at + i];
        input[2 * i + 1] = confidence[at + i];
      }
      this.rows(ex.sung_track(n), notes);
    }
  }
}
const result = (notes) => ({
  notes,
  lowest: notes.length ? Math.min(...notes.map((n) => n.midi)) : null
});
class SungNotes {
  sampleRate;
  /** The clamped parameters in effect. */
  parameters;
  /** YIN window in samples: the power of two at or above 40 ms and two periods of fmin. */
  window;
  kernel;
  options;
  emitted = [];
  mode = null;
  constructor(kernel, options) {
    this.kernel = kernel;
    this.sampleRate = kernel.rate;
    this.options = options;
    this.parameters = Object.freeze(kernel.start(options, false));
    this.window = kernel.params[10];
  }
  static async open({ sampleRate, ...options }) {
    return new SungNotes(new Kernel(await load(), sampleRate), options);
  }
  begin(mode) {
    if (this.mode === mode) return;
    if (this.mode) throw new Error("A gesture takes either audio or pitch frames; finish() it first");
    this.kernel.start(this.options, mode === "pitch");
    this.mode = mode;
  }
  /** Feeds the next block of mono PCM at sampleRate. Any split of a recording into blocks gives the same notes. */
  push(block) {
    this.begin("audio");
    this.kernel.push(block, this.emitted);
  }
  /** Feeds frames of another pitch tracker instead of audio: one frame per `hop` seconds from time 0, frequency in Hz
   * (0 or NaN when unvoiced) and its confidence in [0, 1]; `floor` does not apply. */
  pushPitch(frequency, confidence) {
    this.begin("pitch");
    this.kernel.track(frequency, confidence, this.emitted);
  }
  /** The notes so far, for live display: the frames of the last half smoothing span are not judged yet. */
  current() {
    const notes = [...this.emitted];
    if (this.mode) this.kernel.rows(this.kernel.ex.sung_current(), notes);
    return result(notes);
  }
  /** Ends the gesture and returns its notes; the next push starts a new gesture. */
  finish() {
    const notes = this.emitted.splice(0);
    if (this.mode) this.kernel.rows(this.kernel.ex.sung_finish(), notes);
    this.mode = null;
    return result(notes);
  }
}
const shared = /* @__PURE__ */ new Map();
async function sungNotes(recording, { sampleRate, ...options }) {
  const module = await load();
  let kernel = shared.get(sampleRate);
  if (!kernel) shared.set(sampleRate, kernel = new Kernel(module, sampleRate));
  const notes = [];
  kernel.start(options, false);
  kernel.push(recording, notes);
  kernel.rows(kernel.ex.sung_finish(), notes);
  return result(notes);
}
function combine(parts) {
  const notes = parts.flatMap((r, part) => r.notes.map((n) => ({ ...n, part })));
  notes.sort((a, b) => a.start - b.start || a.midi - b.midi || a.part - b.part);
  const lows = parts.map((r) => r.lowest).filter((x) => x !== null);
  return { notes, lowest: lows.length ? Math.min(...lows) : null };
}

export { SUNG_DEFAULTS, SungNotes, combine, sungNotes };
