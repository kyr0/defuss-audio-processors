import { l as load$1 } from '../offline-Cso5SrRk.js';
import { basicPitch } from './basic_pitch.js';
import '../engine-DzR_yWgX.js';
import '../spec-Bbndk8nJ.js';

const SAMPLE_RATE = 22050;
const SLICE = 12128;
const NAMES = ["C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B"];
const CHORDS = {
  maj: [0, 4, 7],
  min: [0, 3, 7],
  5: [0, 7],
  sus2: [0, 2, 7],
  sus4: [0, 5, 7],
  dim: [0, 3, 6],
  aug: [0, 4, 8],
  7: [0, 4, 7, 10],
  maj7: [0, 4, 7, 11],
  min7: [0, 3, 7, 10],
  hdim7: [0, 3, 6, 10],
  dim7: [0, 3, 6, 9],
  minmaj7: [0, 3, 7, 11],
  maj6: [0, 4, 7, 9],
  min6: [0, 3, 7, 9],
  add9: [0, 2, 4, 7],
  madd9: [0, 2, 3, 7],
  9: [0, 2, 4, 7, 10],
  maj9: [0, 2, 4, 7, 11],
  min9: [0, 2, 3, 7, 10]
};
const QUALITIES = [
  "maj",
  "min",
  "5",
  "sus2",
  "sus4",
  "dim",
  "aug",
  "7",
  "maj7",
  "min7",
  "hdim7",
  "dim7",
  "minmaj7",
  "maj6",
  "min6",
  "add9",
  "madd9",
  "9",
  "maj9",
  "min9"
];
const KEYS = 240;
const BASE = {
  7: "maj",
  maj7: "maj",
  maj6: "maj",
  add9: "maj",
  9: "maj",
  maj9: "maj",
  min7: "min",
  minmaj7: "min",
  min6: "min",
  madd9: "min",
  min9: "min",
  hdim7: "dim",
  dim7: "dim"
};
function baseKey(key) {
  const base = BASE[QUALITIES[Math.floor(key / 12)]];
  return base ? QUALITIES.indexOf(base) * 12 + key % 12 : key;
}
function simpleChord(chord) {
  const [root, quality] = chord.split(":");
  if (!root || !quality || !QUALITIES.includes(quality)) throw new RangeError(`Unknown chord ${chord}; expected root:quality, e.g. D:7`);
  return `${root}:${BASE[quality] ?? quality}`;
}
function chordName(index) {
  if (!Number.isInteger(index) || index < 0 || index >= KEYS) throw new RangeError(`No chord key ${index}`);
  return `${NAMES[index % 12]}:${QUALITIES[Math.floor(index / 12)]}`;
}
function pitchClass(note) {
  if (typeof note === "number") {
    if (!Number.isInteger(note)) throw new RangeError(`Invalid pitch: ${note}`);
    return (note % 12 + 12) % 12;
  }
  const match = new RegExp("^([A-Ga-g])([b#]*)(?:-?\\p{Nd}+)?$", "u").exec(note);
  if (!match) throw new RangeError(`Invalid pitch: ${note}`);
  const base = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }[match[1].toUpperCase()];
  const accidentals = match[2];
  const sharps = accidentals.split("#").length - 1, flats = accidentals.length - sharps;
  return ((base + sharps - flats) % 12 + 12) % 12;
}
const MASKS = Array.from({ length: KEYS }, (_, i) => {
  const root = i % 12;
  return new Set(CHORDS[QUALITIES[Math.floor(i / 12)]].map((v) => (root + v) % 12));
});
function rankNotes(notes, options = {}) {
  const observed = new Set(notes.map(pitchClass));
  const given = (v) => v === void 0 || v === null || v === "" ? null : pitchClass(v);
  const root = given(options.root), bass = given(options.bass);
  const palette = checkPalette(options.palette ?? 240);
  if (!observed.size) throw new RangeError("Provide at least one note");
  const ranks = [];
  for (let i = 0; i < palette; i++) {
    const mask = MASKS[i];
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
  const cut = ranks[Math.min(4, ranks.length - 1)][1];
  return {
    choices: ranks.slice(0, 5).map(([chord, score]) => ({ chord, score })),
    equally_scored_at_cutoff: ranks.slice(5).filter(([, s]) => s === cut).map(([label]) => label)
  };
}
function checkPalette(palette) {
  if (palette !== 24 && palette !== 240) throw new RangeError("palette must be 24 or 240");
  return palette;
}
const MIN_LEVEL = -50;
const LEVEL_BLOCK = 220;
function loudest(x) {
  let top = 0;
  for (let at = 0; at < x.length; at += LEVEL_BLOCK) {
    let e = 0;
    const end = Math.min(x.length, at + LEVEL_BLOCK);
    for (let i = at; i < end; i++) e += x[i] * x[i];
    top = Math.max(top, e / (end - at));
  }
  return 10 * Math.log10(top);
}
function checkOptions(options) {
  const engine = options.engine ?? "basic-pitch";
  if (!(engine in SLOT) && engine !== "basic-pitch") throw new RangeError(`Unknown engine ${String(engine)}; use basic-pitch, fusion, nnls or chroma`);
  const minLevel = options.minLevel ?? MIN_LEVEL;
  if (Number.isNaN(minLevel)) throw new RangeError("minLevel must be a number of dBFS or -Infinity");
  return { engine, palette: checkPalette(options.palette ?? 240), first: Boolean(options.first), minLevel, simple: Boolean(options.simple) };
}
function checkRate(rate) {
  if (!Number.isInteger(rate) || rate < 8e3 || rate > 192e3) throw new RangeError("Sample rate must be an integer from 8000 to 192000 Hz");
}
function mono(recording) {
  const { channels } = recording;
  if (!Array.isArray(channels) || !channels.length || !channels.every((c) => c instanceof Float32Array && c.length === channels[0].length))
    throw new TypeError("Expected one or more Float32Array channels of equal length");
  checkRate(recording.sampleRate);
  if (channels.length === 1) return channels[0];
  const out = new Float32Array(channels[0].length);
  for (let i = 0; i < out.length; i++) {
    let sum = 0;
    for (const c of channels) sum = Math.fround(sum + c[i]);
    out[i] = sum / channels.length;
  }
  return out;
}
const wasm = new URL("../../wasm/analysis/chords.wasm", import.meta.url);
const SLOT = { chroma: 0, nnls: 1, fusion: 2 };
const FOLDED = 3, NOTES = 88;
const SINGLE = 0, FIRST = 1, POOLED = 2;
class Kernel {
  rate = 0;
  ex;
  buffer = null;
  f32 = new Float32Array(0);
  f64 = new Float64Array(0);
  u32 = new Uint32Array(0);
  constructor(module) {
    this.ex = new WebAssembly.Instance(module, {}).exports;
    const status = this.ex.chords_init();
    if (status !== 0) throw new Error(`chords: init failed (${status})`);
    this.setRate(SAMPLE_RATE);
  }
  views() {
    if (this.ex.memory.buffer === this.buffer) return;
    this.buffer = this.ex.memory.buffer;
    this.f32 = new Float32Array(this.buffer);
    this.f64 = new Float64Array(this.buffer);
    this.u32 = new Uint32Array(this.buffer);
  }
  setRate(rate) {
    if (rate === this.rate) return;
    checkRate(rate);
    this.rate = 0;
    const status = this.ex.chords_rate(rate);
    if (status !== 0) throw new Error(`chords: no conversion from ${rate} Hz (${status})`);
    this.rate = rate;
  }
  begin() {
    this.ex.chords_begin();
  }
  /** Feeds input-rate PCM through the resampler into the store. Rejects PCM with a non-finite sample before feeding
   * any of it: a single block is checked by chords_push itself, a longer one block by block first. */
  feed(pcm) {
    if (!(pcm instanceof Float32Array)) throw new TypeError("Expected Float32Array PCM");
    const block = this.ex.chords_block(), at = this.ex.chords_input() >> 2;
    const copy = (i) => {
      const n = Math.min(block, pcm.length - i);
      this.views();
      this.f32.set(pcm.subarray(i, i + n), at);
      return n;
    };
    if (pcm.length > block)
      for (let i = 0; i < pcm.length; i += block) {
        const n = copy(i);
        if (this.ex.chords_finite(n) !== n) throw new RangeError("PCM must be finite");
      }
    for (let i = 0; i < pcm.length; i += block) {
      const status = this.ex.chords_push(copy(i));
      if (status === -2) throw new RangeError("PCM must be finite");
      if (status !== 0) throw new Error("chords: out of memory");
    }
  }
  /** Ends the stream; returns the store's length at 22,050 Hz. */
  end() {
    const n = this.ex.chords_end();
    if (n < 0) throw new Error("chords: out of memory");
    return n;
  }
  /** Converts one recording's PCM into the store; returns its length. */
  convert(pcm, rate) {
    this.setRate(rate);
    this.begin();
    this.feed(pcm);
    return this.end();
  }
  /** Writes a signal at 22,050 Hz into the store. */
  write(signal) {
    if (!(signal instanceof Float32Array)) throw new TypeError("Expected a Float32Array at 22050 Hz");
    this.setRate(SAMPLE_RATE);
    const ptr = this.ex.chords_reserve(signal.length);
    if (!ptr && signal.length) throw new Error("chords: out of memory");
    this.views();
    this.f32.set(signal, ptr >> 2);
    if (this.ex.chords_store_finite() !== signal.length) {
      this.ex.chords_reserve(0);
      throw new RangeError("PCM must be finite");
    }
    return signal.length;
  }
  stored() {
    this.views();
    const at = this.ex.chords_store() >> 2;
    return this.f32.slice(at, at + this.ex.chords_length());
  }
  silent(n) {
    return this.ex.chords_silent(0, n) === 1;
  }
  bounds(offset, n) {
    this.ex.chords_bounds(offset, n);
    this.views();
    const info = this.ex.chords_info() >> 3;
    return [this.f64[info], this.f64[info + 1]];
  }
  slices(offset, n, mode) {
    if (this.ex.chords_slices(offset, n, mode) !== 0) throw new RangeError("Empty gesture");
    this.views();
    const info = this.ex.chords_info() >> 3, f = this.f64;
    return Array.from({ length: f[info + 2] }, (_, i) => ({
      start: f[info + 4 + i],
      length: f[info + 3],
      rms: f[info + 9 + i],
      weight: f[info + 14 + i]
    }));
  }
  analyze(offset, n, mode) {
    if (this.ex.chords_analyze(offset, n, mode) !== 0) throw new RangeError("Empty gesture");
    return { chroma: this.evidence(SLOT.chroma), nnls: this.evidence(SLOT.nnls), fusion: this.evidence(SLOT.fusion) };
  }
  evidence(slot) {
    this.views();
    const at = (this.ex.chords_evidence() >> 3) + 24 * slot;
    return { chroma: Array.from(this.f64.subarray(at, at + 12)), bass: Array.from(this.f64.subarray(at + 12, at + 24)) };
  }
  setEvidence(slot, ev) {
    if (!ev || ev.chroma?.length !== 12 || ev.bass?.length !== 12) throw new TypeError("Evidence needs 12 chroma and 12 bass values");
    this.views();
    const at = (this.ex.chords_evidence() >> 3) + 24 * slot;
    this.f64.set(ev.chroma, at);
    this.f64.set(ev.bass, at + 12);
  }
  fold(slices) {
    if (!Array.isArray(slices) || slices.length < 1 || slices.length > 5) throw new RangeError("Supply 1-5 slices");
    this.views();
    const act = this.ex.chords_activations() >> 3, rms = this.ex.chords_activation_rms() >> 3;
    slices.forEach((s, i) => {
      if (!s || s.activation?.length !== NOTES || !Number.isFinite(s.rms) || s.rms < 0)
        throw new RangeError("Each slice needs 88 note activations (MIDI 21-108) and its RMS");
      for (let n = 0; n < NOTES; n++) {
        const a = Number(s.activation[n]);
        if (!Number.isFinite(a)) throw new RangeError("Note activations must be finite");
        this.f64[act + i * NOTES + n] = a;
      }
      this.f64[rms + i] = s.rms;
    });
    if (this.ex.chords_fold(slices.length) !== 0) throw new RangeError("Supply 1-5 slices");
  }
  /** Scores of all 240 keys and the order of the first `palette`; `any` is false when the chroma is all zero. */
  decode(slot, palette) {
    const any = this.ex.chords_decode(slot, palette);
    if (any < 0) throw new RangeError("palette must be 24 or 240");
    this.views();
    const s = this.ex.chords_scores() >> 3, o = this.ex.chords_order() >> 2;
    return { any: any === 1, scores: this.f64.slice(s, s + KEYS), order: this.u32.slice(o, o + palette) };
  }
  lipschitz() {
    return this.ex.chords_lipschitz();
  }
  mask(key) {
    return this.ex.chords_mask(key);
  }
  taps() {
    return this.ex.chords_taps();
  }
}
const load = () => load$1({ wasm });
const idle = [];
async function acquire() {
  const module = await load();
  return idle.pop() ?? new Kernel(module);
}
async function using(run) {
  const k = await acquire();
  try {
    return run(k);
  } finally {
    idle.push(k);
  }
}
function ranking(k, slot, palette, simple = false) {
  const { any, scores: scores2, order: order2 } = k.decode(slot, palette);
  if (!any) return { status: "no_pitch_evidence", choices: [] };
  const { bass } = k.evidence(slot);
  const choices = [], seen = /* @__PURE__ */ new Set();
  for (const i of order2) {
    const key = simple ? baseKey(i) : i;
    if (seen.has(key)) continue;
    seen.add(key);
    choices.push({ chord: chordName(key), score: scores2[i] });
    if (choices.length === 5) break;
  }
  return { palette, bass_hint: NAMES[argmax(bass)], choices };
}
const neural = (engine) => engine === "basic-pitch" ? basicPitch.shared() : null;
function rankStored(k, n, options, bp) {
  if (k.silent(n)) return { status: "silence", choices: [] };
  if (options.minLevel > -Infinity && loudest(k.stored().subarray(0, n)) < options.minLevel) return { status: "silence", choices: [] };
  const [start, stop] = k.bounds(0, n);
  if (options.engine === "basic-pitch") {
    if (!bp) throw new Error("Basic Pitch is not loaded");
    const slices = k.slices(start, stop - start, options.first ? FIRST : POOLED), store = k.stored();
    k.fold(slices.map((s) => ({ activation: bp.sliceActivation(store.subarray(start + s.start, start + s.start + s.length)), rms: s.rms })));
    return ranking(k, FOLDED, options.palette, options.simple);
  }
  k.analyze(start, stop - start, options.first ? FIRST : POOLED);
  return ranking(k, SLOT[options.engine], options.palette, options.simple);
}
const argmax = (v) => v.reduce((best, x, i) => x > v[best] ? i : best, 0);
async function rankAudio(recording, options = {}) {
  const opts = checkOptions(options), pcm = mono(recording), bp = await neural(opts.engine);
  return using((k) => rankStored(k, k.convert(pcm, recording.sampleRate), opts, bp));
}
class ChordGesture {
  kernel;
  options;
  channels;
  model;
  constructor(kernel, options, channels, model) {
    this.kernel = kernel;
    this.options = options;
    this.channels = channels;
    this.model = model;
  }
  /** `sampleRate`: integer Hz, 8,000-192,000. `channels`: when given, push() takes that many channels per block and
   * averages them like rankAudio; otherwise mono blocks. */
  static async open(options) {
    const opts = checkOptions(options);
    checkRate(options.sampleRate);
    const channels = options.channels ?? null;
    if (channels !== null && (!Number.isInteger(channels) || channels < 1)) throw new RangeError("channels must be a positive integer");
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
  push(block) {
    const k = this.kernel;
    if (!k) throw new Error("ChordGesture already finished");
    if (block instanceof Float32Array) {
      if (this.channels !== null && this.channels !== 1) throw new TypeError(`Expected ${this.channels} channels`);
      k.feed(block);
    } else {
      if (this.channels !== null && block.length !== this.channels) throw new TypeError(`Expected ${this.channels} channels`);
      k.feed(mono({ sampleRate: k.rate, channels: block }));
    }
  }
  /** Ranks the gesture pushed so far and releases the instance; the gesture cannot be used afterwards. */
  finish() {
    const k = this.kernel;
    if (!k) throw new Error("ChordGesture already finished");
    this.kernel = null;
    try {
      return rankStored(k, k.end(), this.options, this.model);
    } finally {
      idle.push(k);
    }
  }
}
async function toAnalysisRate(recording) {
  const pcm = mono(recording);
  return using((k) => {
    k.convert(pcm, recording.sampleRate);
    return k.stored();
  });
}
async function clipBounds(signal) {
  return using((k) => k.bounds(0, k.write(signal)));
}
async function spectral(signal) {
  return using((k) => k.analyze(0, k.write(signal), SINGLE));
}
async function analyze(signal, options = {}) {
  return using((k) => k.analyze(0, k.write(signal), options.pooled === false ? FIRST : POOLED));
}
async function gestureSlices(signal, options = {}) {
  return using((k) => k.slices(0, k.write(signal), options.pooled === false ? FIRST : POOLED));
}
async function scores(evidence) {
  return using((k) => {
    k.setEvidence(FOLDED, evidence);
    return k.decode(FOLDED, 240).scores;
  });
}
async function order(evidence, palette = 240) {
  const p = checkPalette(palette);
  return using((k) => {
    k.setEvidence(FOLDED, evidence);
    return Array.from(k.decode(FOLDED, p).order);
  });
}
async function rankActivations(slices, options = {}) {
  const palette = checkPalette(options.palette ?? 240);
  return using((k) => {
    k.fold(slices);
    return ranking(k, FOLDED, palette);
  });
}
async function foldActivations(slices) {
  return using((k) => {
    k.fold(slices);
    return k.evidence(FOLDED);
  });
}
function pairwise(x, from = 0, n = x.length) {
  if (n < 8) {
    let r = 0;
    for (let i = 0; i < n; i++) r += x[from + i];
    return r;
  }
  if (n <= 128) {
    const r = x.slice(from, from + 8);
    let i = 8;
    for (; i < n - n % 8; i += 8) for (let j = 0; j < 8; j++) r[j] += x[from + i + j];
    let res = r[0] + r[1] + (r[2] + r[3]) + (r[4] + r[5] + (r[6] + r[7]));
    for (; i < n; i++) res += x[from + i];
    return res;
  }
  let half = Math.floor(n / 2);
  half -= half % 8;
  return pairwise(x, from, half) + pairwise(x, from + half, n - half);
}
function unit(v) {
  const norm = Math.max(Math.sqrt(v.reduce((s, x) => s + x * x, 0)), 1e-12);
  return v.map((x) => x / norm);
}
function features(k, n) {
  const [start, stop] = k.bounds(0, n);
  const ev = k.analyze(start, Math.min(stop, start + SLICE) - start, SINGLE);
  k.setEvidence(FOLDED, ev.fusion);
  const s = k.decode(FOLDED, 24).scores;
  return { vector: unit([...ev.nnls.chroma, ...ev.chroma.chroma, ...ev.nnls.bass.map((x) => 0.5 * x)]), scores: Array.from(s.subarray(0, 24)) };
}
function logits(templates, f) {
  return templates.map((label, i) => {
    let best = -Infinity;
    for (const t of label) best = Math.max(best, t.reduce((s, x, j) => s + x * f.vector[j], 0));
    return 0.5 * (best + f.scores[i]);
  });
}
function softmax(z) {
  const top = Math.max(...z), e = z.map((x) => Math.exp(x - top)), sum = pairwise(e);
  return e.map((x) => x / sum);
}
function logsumexp(a) {
  const top = Math.max(...a);
  let ties = 0;
  const e = a.map((x) => x === top ? (ties++, 0) : Math.exp(x - top));
  let s = pairwise(e);
  if (s !== 0) s /= ties;
  return Math.log1p(s) + Math.log(ties) + top;
}
function parseLabel(label) {
  const [root, quality, extra] = String(label).split(":");
  if (extra !== void 0 || quality !== "maj" && quality !== "min" || !root) throw new RangeError(`Profile labels are major or minor triads such as "C:maj": ${label}`);
  return (quality === "min" ? 12 : 0) + pitchClass(root);
}
function fitTemperature(rows, labels) {
  if (!rows.length || rows.length !== labels.length) throw new RangeError("Supply one label per row of logits");
  const nll = (logT) => {
    const t = Math.exp(logT);
    const losses = rows.map((row, i) => {
      const scaled = row.map((x) => x / t);
      return logsumexp(scaled) - scaled[labels[i]];
    });
    return pairwise(losses) / losses.length;
  };
  return Math.exp(boundedMinimum(nll, -7, 0));
}
function boundedMinimum(func, x1, x2) {
  const xatol = 1e-5, maxfun = 500;
  const sqrtEps = Math.sqrt(22e-17), golden = 0.5 * (3 - Math.sqrt(5));
  const sign = (v) => v > 0 ? 1 : v < 0 ? -1 : 0;
  let a = x1, b = x2;
  let fulc = a + golden * (b - a);
  let nfc = fulc, xf = fulc;
  let rat = 0, e = 0;
  let x = xf;
  let fx = func(x);
  let num = 1;
  let ffulc = fx, fnfc = fx;
  let xm = 0.5 * (a + b);
  let tol1 = sqrtEps * Math.abs(xf) + xatol / 3;
  let tol2 = 2 * tol1;
  while (Math.abs(xf - xm) > tol2 - 0.5 * (b - a)) {
    let isGolden = 1;
    if (Math.abs(e) > tol1) {
      isGolden = 0;
      let r = (xf - nfc) * (fx - ffulc);
      let q = (xf - fulc) * (fx - fnfc);
      let p = (xf - fulc) * q - (xf - nfc) * r;
      q = 2 * (q - r);
      if (q > 0) p = -p;
      q = Math.abs(q);
      r = e;
      e = rat;
      if (Math.abs(p) < Math.abs(0.5 * q * r) && p > q * (a - xf) && p < q * (b - xf)) {
        rat = (p + 0) / q;
        x = xf + rat;
        if (x - a < tol2 || b - x < tol2) {
          const si2 = sign(xm - xf) + (xm - xf === 0 ? 1 : 0);
          rat = tol1 * si2;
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
    tol1 = sqrtEps * Math.abs(xf) + xatol / 3;
    tol2 = 2 * tol1;
    if (num >= maxfun) break;
  }
  return xf;
}
async function learnProfile(takes) {
  if (!takes || !Array.isArray(takes.templates) || !Array.isArray(takes.validation) || !takes.validation.length)
    throw new RangeError("Supply template takes for all 24 labels and at least one validation take");
  const templateLabels = takes.templates.map((t) => parseLabel(t.label)), validLabels = takes.validation.map((t) => parseLabel(t.label));
  const templates = Array.from({ length: 24 }, () => []);
  return using((k) => {
    const of = (r) => features(k, k.convert(mono(r), r.sampleRate));
    takes.templates.forEach((t, i) => templates[templateLabels[i]].push(of(t.recording).vector));
    const missing = templates.findIndex((t) => !t.length);
    if (missing >= 0) throw new RangeError(`No template take for ${chordName(missing)}`);
    const rows = takes.validation.map((t) => logits(templates, of(t.recording)));
    return { templates, temperature: fitTemperature(rows, validLabels) };
  });
}
function checkProfile(profile) {
  const vector = (v) => Array.isArray(v) && v.length === 36 && v.every(Number.isFinite);
  if (!profile || !Array.isArray(profile.templates) || profile.templates.length !== 24 || !profile.templates.every((t) => Array.isArray(t) && t.length > 0 && t.every(vector)) || !(profile.temperature > 0) || !Number.isFinite(profile.temperature))
    throw new RangeError("Invalid chord profile");
}
async function profileProbabilities(profile, recording) {
  checkProfile(profile);
  const pcm = mono(recording);
  return using((k) => softmax(logits(profile.templates, features(k, k.convert(pcm, recording.sampleRate))).map((x) => x / profile.temperature)));
}
async function rankWithProfile(profile, recording) {
  checkProfile(profile);
  const pcm = mono(recording);
  return using((k) => {
    const n = k.convert(pcm, recording.sampleRate);
    if (k.silent(n)) return { status: "silence", choices: [] };
    const p = softmax(logits(profile.templates, features(k, n)).map((x) => x / profile.temperature));
    const top = p.map((_, i) => i).sort((a, b) => p[b] - p[a] || a - b).slice(0, 5);
    return {
      palette: 24,
      assumption: `One of the 24 major/minor labels on the profiled ${profile.instrument ?? "instrument"}`,
      choices: top.map((i) => ({ chord: chordName(i), conditional_probability: p[i] })),
      remaining_probability: 1 - pairwise(top.map((i) => p[i]))
    };
  });
}
const internals = {
  load,
  lipschitz: () => using((k) => k.lipschitz()),
  masks: () => using((k) => Array.from({ length: KEYS }, (_, i) => k.mask(i))),
  taps: (rate) => using((k) => {
    k.setRate(rate);
    return k.taps();
  })
};
const chords = { wasm, load };

export { CHORDS, ChordGesture, NAMES, QUALITIES, SAMPLE_RATE, SLICE, analyze, chordName, chords, clipBounds, fitTemperature, foldActivations, gestureSlices, internals, learnProfile, order, pitchClass, profileProbabilities, rankActivations, rankAudio, rankNotes, rankWithProfile, scores, simpleChord, spectral, toAnalysisRate };
