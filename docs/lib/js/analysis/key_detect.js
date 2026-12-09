import { l as load$1 } from '../offline-DEPWny7A.js';
import '../engine-CPoA2AI7.js';
import '../spec-Bbndk8nJ.js';

const MAJOR_NAMES = ["C", "Db", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"];
const MINOR_NAMES = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "G#", "A", "Bb", "B"];
const PROFILES = { edma: 0, bgate: 1, krumhansl: 2, temperley: 3 };
const ENGINES = { peak: 0, nnls: 1, fusion: 2 };
function keyName(tonic, mode) {
  checkKey(tonic, mode);
  return `${(mode === "major" ? MAJOR_NAMES : MINOR_NAMES)[tonic]} ${mode}`;
}
function camelot(tonic, mode) {
  checkKey(tonic, mode);
  const major = mode === "major" ? tonic : (tonic + 3) % 12;
  return `${(7 * major + 7) % 12 + 1}${mode === "major" ? "B" : "A"}`;
}
function checkKey(tonic, mode) {
  if (!Number.isInteger(tonic) || tonic < 0 || tonic > 11) throw new RangeError("tonic must be a pitch class 0-11");
  if (mode !== "major" && mode !== "minor") throw new RangeError("mode must be 'major' or 'minor'");
}
function checkOptions(options) {
  const profile = options.profile ?? "edma", engine = options.chroma ?? "fusion";
  if (!(profile in PROFILES)) throw new RangeError(`Unknown profile ${String(profile)}; use edma, bgate, krumhansl or temperley`);
  if (!(engine in ENGINES)) throw new RangeError(`Unknown chroma ${String(engine)}; use nnls, peak or fusion`);
  return { profile: PROFILES[profile], engine: ENGINES[engine] };
}
function checkRate(rate) {
  if (!Number.isInteger(rate) || rate < 8e3 || rate > 192e3) throw new RangeError("Sample rate must be an integer from 8000 to 192000 Hz");
}
function mono(channels) {
  if (!Array.isArray(channels) || !channels.length || !channels.every((c) => c instanceof Float32Array && c.length === channels[0].length))
    throw new TypeError("Expected one or more Float32Array channels of equal length");
  if (channels.length === 1) return channels[0];
  const out = new Float32Array(channels[0].length);
  for (let i = 0; i < out.length; i++) {
    let sum = 0;
    for (const c of channels) sum = Math.fround(sum + c[i]);
    out[i] = sum / channels.length;
  }
  return out;
}
const wasm = new URL("../../wasm/analysis/key_detect.wasm", import.meta.url);
class Kernel {
  rate = 0;
  ex;
  constructor(module) {
    this.ex = new WebAssembly.Instance(module, {}).exports;
    const status = this.ex.key_init();
    if (status !== 0) throw new Error(`key_detect: init failed (${status})`);
  }
  /** Starts a stream at `rate`. */
  begin(rate) {
    if (rate !== this.rate) {
      this.rate = 0;
      const status = this.ex.key_rate(rate);
      if (status !== 0) throw new Error(`key_detect: no conversion from ${rate} Hz (${status})`);
      this.rate = rate;
    }
    this.ex.key_begin();
  }
  /** Feeds PCM block by block. Rejects PCM with a non-finite sample before feeding any of it. */
  feed(pcm) {
    const { ex } = this, block = ex.key_block(), input = new Float32Array(ex.memory.buffer, ex.key_input(), block);
    if (pcm.length > block)
      for (let i = 0; i < pcm.length; i += block) {
        const n = Math.min(block, pcm.length - i);
        input.set(pcm.subarray(i, i + n));
        if (ex.key_finite(n) !== n) throw new RangeError("PCM must be finite");
      }
    for (let i = 0; i < pcm.length; i += block) {
      const n = Math.min(block, pcm.length - i);
      input.set(pcm.subarray(i, i + n));
      if (ex.key_push(n) !== 0) throw new RangeError("PCM must be finite");
    }
  }
  end() {
    if (this.ex.key_end() !== 0) throw new Error("key_detect: the resampler's finishing outputs exceed the pending buffer");
  }
  /** The ranking over the segments analyzed so far. */
  result(options) {
    const { ex } = this;
    ex.key_read();
    const buf = new Float64Array(ex.memory.buffer, ex.key_chroma(), 38);
    const chroma = Array.from(buf.subarray(12 * options.engine, 12 * options.engine + 12));
    buf.set(chroma, 0);
    const any = ex.key_rank(options.profile) === 1;
    const top = Math.max(...chroma);
    const scaled = chroma.map((v) => top > 0 ? v / top : 0);
    if (!any) return { keys: [], chroma: scaled };
    const scores = new Float64Array(ex.memory.buffer, ex.key_scores(), 24);
    const keys = Array.from({ length: 24 }, (_, i) => {
      const tonic = i % 12, mode = i < 12 ? "major" : "minor";
      return { key: keyName(tonic, mode), tonic, mode, camelot: camelot(tonic, mode), score: scores[i] };
    });
    keys.sort((a, b) => b.score - a.score);
    return { keys, chroma: scaled };
  }
  profile(profile, mode) {
    return Array.from({ length: 12 }, (_, d) => this.ex.key_profile(profile, mode, d));
  }
}
const load = () => load$1({ wasm });
const idle = [];
async function acquire(rate) {
  checkRate(rate);
  const module = await load();
  return idle.pop() ?? new Kernel(module);
}
async function keyProfile(profile, mode) {
  const o = checkOptions({ profile });
  checkKey(0, mode);
  const k = await acquire(8e3);
  try {
    return k.profile(o.profile, mode === "major" ? 0 : 1);
  } finally {
    idle.push(k);
  }
}
async function detectKey(recording, options = {}) {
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
class KeyDetector {
  constructor(kernel, options, channels) {
    this.options = options;
    this.channels = channels;
    this.kernel = kernel;
  }
  options;
  channels;
  kernel;
  /** `sampleRate`: integer Hz, 8,000-192,000. `channels`: when given, push() takes that many channels per block and
   * averages them; otherwise mono blocks. */
  static async open(options) {
    const { sampleRate, channels, ...rest } = options;
    const o = checkOptions(rest);
    if (channels !== void 0 && (!Number.isInteger(channels) || channels < 1)) throw new RangeError("channels must be a positive integer");
    const k = await acquire(sampleRate);
    try {
      k.begin(sampleRate);
    } catch (e) {
      idle.push(k);
      throw e;
    }
    return new KeyDetector(k, o, channels ?? null);
  }
  get k() {
    if (!this.kernel) throw new Error("KeyDetector already finished");
    return this.kernel;
  }
  /** Appends a block: a Float32Array for a mono stream, or one Float32Array per channel. */
  push(block) {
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
  result() {
    return this.k.result(this.options);
  }
  /** Analyzes the rest, ranks and releases the instance. */
  finish() {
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

export { KeyDetector, camelot, detectKey, keyName, keyProfile };
