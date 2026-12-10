import { l as load$1 } from '../offline-D-rvm5NB.js';
import '../engine-DzR_yWgX.js';
import '../spec-Bbndk8nJ.js';

const wasm = new URL("../../wasm/analysis/tempo_detect.wasm", import.meta.url);
const DEFAULTS = { min: 60, max: 200, prior: 128 };
function checkOptions(options) {
  const o = { min: options.min ?? DEFAULTS.min, max: options.max ?? DEFAULTS.max, prior: options.prior ?? DEFAULTS.prior };
  for (const [name, v] of Object.entries(o))
    if (typeof v !== "number" || !Number.isFinite(v) || v < 30 || v > 300) throw new RangeError(`${name} must be a number from 30 to 300 BPM`);
  if (o.min >= o.max) throw new RangeError("min must be below max");
  return o;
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
class Kernel {
  constructor(module, rate) {
    this.rate = rate;
    this.ex = new WebAssembly.Instance(module, {}).exports;
    const status = this.ex.tempo_init(rate);
    if (status !== 0) throw new Error(`tempo_detect: init failed (${status})`);
    this.fps = this.ex.tempo_fps();
    this.block = this.ex.tempo_block();
  }
  rate;
  fps;
  ex;
  block;
  begin() {
    this.ex.tempo_begin();
  }
  /** Feeds PCM block by block. Rejects PCM with a non-finite sample before feeding any of it. */
  feed(pcm) {
    const { ex, block } = this, at = ex.tempo_input() >> 2;
    const copy = (i) => {
      const n = Math.min(block, pcm.length - i);
      new Float32Array(ex.memory.buffer).set(pcm.subarray(i, i + n), at);
      return n;
    };
    if (pcm.length > block)
      for (let i = 0; i < pcm.length; i += block) {
        const n = copy(i);
        if (ex.tempo_finite(n) !== n) throw new RangeError("PCM must be finite");
      }
    for (let i = 0; i < pcm.length; i += block) {
      const status = ex.tempo_push(copy(i));
      if (status === -2) throw new RangeError("PCM must be finite");
      if (status !== 0) throw new Error("tempo_detect: out of memory");
    }
  }
  end() {
    if (this.ex.tempo_end() < 0) throw new Error("tempo_detect: out of memory");
  }
  /** Onset strengths (even entries) and kick strengths (odd entries), two per frame, of the last `last` frames. */
  envelope(last = Infinity) {
    const at = this.ex.tempo_store() >> 2, n = this.ex.tempo_length(), from = n - Math.min(n, Math.max(0, last));
    return new Float32Array(this.ex.memory.buffer).slice(at + 2 * from, at + 2 * n);
  }
  estimate(o) {
    const count = this.ex.tempo_estimate(o.min, o.max, o.prior);
    if (count < 0) throw new Error("tempo_detect: out of memory");
    if (!count) return { bpm: 0, confidence: 0, beatOffset: 0, candidates: [] };
    const r = new Float64Array(this.ex.memory.buffer, this.ex.tempo_result(), 5 + 2 * count);
    const best = r[6] > 0 ? r[6] : 1;
    return {
      bpm: r[0],
      confidence: r[1],
      beatOffset: r[2],
      candidates: Array.from({ length: count }, (_, i) => ({ bpm: r[5 + 2 * i], score: r[6 + 2 * i] / best }))
    };
  }
}
const load = () => load$1({ wasm });
const idle = /* @__PURE__ */ new Map();
async function acquire(rate) {
  checkRate(rate);
  const module = await load();
  return idle.get(rate)?.pop() ?? new Kernel(module, rate);
}
function release(k) {
  const list = idle.get(k.rate) ?? [];
  list.push(k);
  idle.set(k.rate, list);
}
async function detectTempo(recording, options = {}) {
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
class TempoDetector {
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
    k.begin();
    return new TempoDetector(k, o, channels ?? null);
  }
  get k() {
    if (!this.kernel) throw new Error("TempoDetector already finished");
    return this.kernel;
  }
  /** Onset envelope frames per second: sampleRate / round(sampleRate / 100). */
  get fps() {
    return this.k.fps;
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
  /** The envelopes so far, one value per frame each; frame t belongs to time t / fps. `onset`: the logarithmic
   * spectral flux the tempo comes from; `kick`: the spectral flux below 150 Hz that places the beat. `last` keeps the
   * newest frames only: a screen of the last seconds then copies those, not the whole session. */
  envelope(last) {
    const both = this.k.envelope(last), n = both.length / 2;
    return { onset: Float32Array.from({ length: n }, (_, t) => both[2 * t]), kick: Float32Array.from({ length: n }, (_, t) => both[2 * t + 1]) };
  }
  /** The estimate over the envelope so far. */
  result() {
    return this.k.estimate(this.options);
  }
  /** Adds the frames centered on the last samples, estimates and releases the instance. */
  finish() {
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

export { TempoDetector, detectTempo };
