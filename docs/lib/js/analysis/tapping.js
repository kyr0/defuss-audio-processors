import { l as load$1 } from '../offline-DEPWny7A.js';
import '../engine-CPoA2AI7.js';
import '../spec-Bbndk8nJ.js';

const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
function quantile(values, q) {
  if (!values.length) throw new RangeError("Empty sample");
  const sorted = Float64Array.from(values).sort();
  const k = q * (sorted.length - 1), i = Math.floor(k);
  return sorted[i] + (k - i) * (sorted[Math.min(i + 1, sorted.length - 1)] - sorted[i]);
}
const mod = (n, d) => (n % d + d) % d;
function validateTimes(times) {
  for (let i = 0; i < times.length; i++)
    if (!Number.isFinite(times[i]) || i > 0 && times[i] <= times[i - 1]) throw new RangeError("Tap times must be finite and strictly increasing");
}
const validBpm = (bpm) => Number.isFinite(bpm) && bpm >= 40 && bpm <= 240;
function phaseScore(t, bpm) {
  const p = 60 / bpm, unit = p / 4, width = Math.min(0.028, 0.052 * p);
  let best = { bpm, beatTime: t[0], score: -Infinity, gridSupport: 0, quarterSupport: 0 };
  for (let a = 0; a < Math.min(6, t.length); a++) {
    const anchor = t[Math.round(a * (t.length - 1) / Math.max(1, Math.min(6, t.length) - 1))];
    let shift = 0, weight = 0;
    for (const x of t) {
      const r = x - anchor - Math.round((x - anchor) / unit) * unit;
      if (Math.abs(r) < 1.5 * width) {
        shift += r;
        weight++;
      }
    }
    const phase = anchor + (weight ? shift / weight : 0);
    for (let sub = 0; sub < 4; sub++) {
      const origin = phase - sub * unit;
      let fit = 0, quarter = 0, metrical = 0;
      for (const x of t) {
        const k = Math.round((x - origin) / unit), e = (x - origin - k * unit) / width;
        const f = 1 / (1 + e * e), pos = mod(k, 4);
        fit += f;
        metrical += f * (pos === 0 ? 1 : pos === 2 ? 0.55 : 0.27);
        if (pos === 0) quarter += f;
      }
      const possible = Math.max(1, 1 + (t.at(-1) - t[0]) / p);
      const score = (0.48 * fit + 0.42 * metrical) / t.length + 0.1 * Math.min(1, quarter / possible);
      if (score > best.score)
        best = { bpm, beatTime: origin + Math.round((t[0] - origin) / p) * p, score, gridSupport: fit / t.length, quarterSupport: quarter / t.length };
    }
  }
  return best;
}
function estimatePulse(times) {
  validateTimes(times);
  let t = times.slice(-32);
  if (t.length >= 4) {
    const gaps = t.slice(1).map((v, i) => v - t[i]);
    const pause = Math.max(2.5, 5 * quantile(gaps, 0.5));
    for (let i = gaps.length - 1; i >= 0; i--)
      if (gaps[i] > pause) {
        t = t.slice(i + 1);
        break;
      }
  }
  if (t.length < 4 || t.at(-1) - t[0] < 0.72) return { state: "insufficient", candidates: [], margin: 0 };
  const seeds = /* @__PURE__ */ new Map();
  for (let i = 1; i < t.length; i++)
    for (let j = Math.max(0, i - 6); j < i; j++) {
      const dt = t[i] - t[j];
      for (let units = 1; units <= Math.min(64, Math.floor(dt * 16 + 1e-3)); units++) {
        const bpm = 15 * units / dt;
        if (!validBpm(bpm)) continue;
        const bin = Math.round(bpm);
        const metrical = units % 4 === 0 ? 1 : units % 2 === 0 ? 0.55 : 0.25;
        seeds.set(bin, (seeds.get(bin) ?? 0) + metrical / Math.sqrt(i - j));
      }
    }
  const ranked = [...seeds].sort((a, b) => b[1] - a[1]).slice(0, 32);
  const coarse = ranked.map(([bpm]) => phaseScore(t, bpm)).sort((a, b) => b.score - a.score);
  const peaks = [];
  for (const item of coarse) {
    if (peaks.some((p) => Math.abs(Math.log(p.bpm / item.bpm)) < 0.035)) continue;
    let best = item;
    for (let off = -1; off <= 1.001; off += 0.1) {
      const bpm = item.bpm + off;
      if (validBpm(bpm)) {
        const p = phaseScore(t, bpm);
        if (p.score > best.score) best = p;
      }
    }
    peaks.push(best);
    if (peaks.length === 5) break;
  }
  peaks.sort((a, b) => b.score - a.score);
  const first = peaks[0];
  if (!first) return { state: "insufficient", candidates: [], margin: 0 };
  for (const ratio of [0.5, 2])
    if (validBpm(first.bpm * ratio) && !peaks.some((x) => Math.abs(x.bpm / (first.bpm * ratio) - 1) < 0.035)) peaks.push(phaseScore(t, first.bpm * ratio));
  peaks.sort((a, b) => b.score - a.score);
  const margin = peaks[0].score - (peaks[1]?.score ?? 0);
  return {
    state: t.length >= 6 && peaks[0].gridSupport > 0.8 && peaks[0].quarterSupport > 0.44 && margin > 0.09 ? "pulse" : "ambiguous",
    candidates: peaks,
    margin
  };
}
function anchoredClock(bpm, downbeat, source = "transport") {
  if (!validBpm(bpm) || !Number.isFinite(downbeat)) throw new RangeError("A clock needs 40\u2013240 BPM and a finite downbeat time");
  return { bpm, downbeat, source };
}
function line(x, y, w) {
  let sw = 0, sx = 0, sy = 0;
  for (let i = 0; i < x.length; i++) {
    sw += w[i];
    sx += x[i] * w[i];
    sy += y[i] * w[i];
  }
  const mx = sx / sw, my = sy / sw;
  let xy = 0, xx = 0;
  for (let i = 0; i < x.length; i++) {
    xy += w[i] * (x[i] - mx) * (y[i] - my);
    xx += w[i] * (x[i] - mx) ** 2;
  }
  const slope = xy / xx;
  return { slope, offset: my - slope * mx };
}
function fitCountIn(times) {
  validateTimes(times);
  if (times.length !== 4) return null;
  const { slope, offset } = line([0, 1, 2, 3], [...times], [1, 1, 1, 1]);
  const bpm = 60 / slope, tolerance = Math.min(0.055, 0.105 * slope);
  if (!validBpm(bpm) || times.some((t, i) => Math.abs(t - offset - i * slope) > tolerance || i > 0 && Math.abs(t - times[i - 1] - slope) > tolerance * 1.7))
    return null;
  return { bpm, downbeat: offset + 4 * slope, source: "count-in" };
}
function grid(clock, opts) {
  if (!validBpm(clock.bpm) || !Number.isFinite(clock.downbeat)) throw new RangeError("Invalid confirmed clock");
  const division = opts.division ?? 4, swing = opts.swing ?? 0.5, windowMs = opts.windowMs ?? 38, strength = opts.strength ?? 1;
  if (![1, 2, 3, 4, 6].includes(division) || !(swing >= 0.5 && swing <= 0.75) || swing !== 0.5 && ![2, 4].includes(division) || !(windowMs >= 0 && windowMs <= 100) || !(strength >= 0 && strength <= 1))
    throw new RangeError("Invalid quantization grid");
  const unit = 60 / clock.bpm / division;
  const at = (k) => clock.downbeat + (k + mod(k, 2) * (2 * swing - 1)) * unit;
  const nearest = (t) => {
    const center = Math.round((t - clock.downbeat) / unit);
    let k = center;
    for (const i of [center - 1, center + 1]) if (Math.abs(at(i) - t) < Math.abs(at(k) - t)) k = i;
    return { k: k === 0 ? 0 : k, at: at(k) };
  };
  return { nearest, strength, window: Math.min(windowMs / 1e3, 0.38 * unit * (2 - 2 * swing)) };
}
function refineCountIn(countIn, taps, options = {}) {
  const initial = fitCountIn(countIn);
  if (!initial || taps.length < 4) return initial;
  validateTimes(taps.map((t) => t.time));
  grid(initial, options);
  const division = options.division ?? 4, swing = options.swing ?? 0.5, old = 60 / initial.bpm;
  const times = taps.length <= 64 ? taps.map((t) => t.time) : Array.from({ length: 64 }, (_, i) => taps[Math.round(i * (taps.length - 1) / 63)].time);
  if (times.at(-1) - times[0] < old * 1.5) return initial;
  let best = -Infinity, origin = initial.downbeat, period = old;
  const width = Math.min(0.022, old / division * 0.2), similarity = (e) => 1 / (1 + (e / width) ** 2);
  const offsetUnits = (k) => k + mod(k, 2) * (2 * swing - 1);
  function closest(t, a, p) {
    const u = (t - a) / p * division, k = Math.round(u);
    if (swing === 0.5) return k;
    let best2 = k;
    for (const x2 of [k - 1, k + 1]) if (Math.abs(offsetUnits(x2) - u) < Math.abs(offsetUnits(best2) - u)) best2 = x2;
    return best2;
  }
  for (let delta = -40; delta <= 40; delta++) {
    const p = old * (1 + delta * 1e-3);
    if (!validBpm(60 / p)) continue;
    for (let shift = -48; shift <= 48; shift += 4) {
      const a = initial.downbeat + shift * 1e-3;
      let anchors = 0, fit2 = 0;
      for (let i = 0; i < 4; i++) anchors += similarity(countIn[i] - (a + (i - 4) * p));
      for (const t of times) {
        const k = closest(t, a, p);
        fit2 += similarity(t - (a + p * offsetUnits(k) / division));
      }
      const score = 0.33 * anchors / 4 + 0.67 * fit2 / times.length;
      if (score > best) {
        best = score;
        origin = a;
        period = p;
      }
    }
  }
  const x = [-4, -3, -2, -1], y = [...countIn], w = [2, 2, 2, 2];
  for (const t of times) {
    const beat = offsetUnits(closest(t, origin, period)) / division;
    const e = t - (origin + beat * period);
    if (Math.abs(e) <= Math.min(0.045, 0.36 * period / division)) {
      x.push(beat);
      y.push(t);
      w.push(similarity(e));
    }
  }
  if (x.length < 8 || (x.length - 4) / times.length < 0.55) return initial;
  const fit = line(x, y, w), bpm = 60 / fit.slope;
  if (!validBpm(bpm) || Math.abs(fit.slope / old - 1) > 0.041 || Math.abs(fit.offset - initial.downbeat) > 0.056) return initial;
  return { bpm, downbeat: fit.offset, source: "count-in" };
}
function quantizeKicks(taps, clock, options = {}) {
  validateTimes(taps.map((t) => t.time));
  const g = grid(clock, options);
  const grouped = /* @__PURE__ */ new Map();
  const result = taps.map((tap) => {
    const s = g.nearest(tap.time), delta = tap.time - s.at, snap = Math.abs(delta) <= g.window + 1e-10;
    const k = { tap, time: snap ? tap.time - delta * g.strength : tap.time, step: snap ? s.k : null, residualMs: delta * 1e3, status: snap ? "snapped" : "off-grid" };
    if (snap) {
      const old = grouped.get(s.k);
      if (old) old.push(k);
      else grouped.set(s.k, [k]);
    }
    return k;
  });
  for (const group of grouped.values())
    if (group.length > 1)
      for (const k of group) {
        k.status = "collision";
        k.step = null;
        k.time = k.tap.time;
      }
  return result;
}
function kickEvents(kicks, sampleRate, clipStart) {
  if (!Number.isInteger(sampleRate) || sampleRate <= 0 || !Number.isFinite(clipStart)) throw new RangeError("Invalid output timebase");
  return kicks.filter((k) => k.time >= clipStart - 1e-10).map((k) => ({ frame: Math.max(0, Math.round((k.time - clipStart) * sampleRate)), bytes: Uint8Array.of(153, 36, k.tap.velocity) }));
}
function rollModel(windows) {
  const spans = [], gaps = [];
  for (const hits of windows) {
    if (hits.length < 2 || hits.length > 6) continue;
    const intervals = hits.slice(1).map((t, i) => t.time - hits[i].time), span = hits.at(-1).time - hits[0].time;
    if (span > 0.24 || intervals.some((x) => x > 0.145)) continue;
    spans.push(span);
    gaps.push(...intervals);
  }
  if (spans.length < Math.max(3, Math.ceil(0.65 * windows.length))) return void 0;
  return {
    gapSeconds: clamp(quantile(gaps, 0.95) + 0.025, 0.06, 0.155),
    spanSeconds: clamp(quantile(spans, 0.95) + 0.04, 0.08, 0.25),
    examples: spans.length
  };
}
class TapGestureGrouper {
  constructor(model) {
    this.model = model;
  }
  model;
  first = -Infinity;
  last = -Infinity;
  accept(tap) {
    const t = tap.time;
    if (!Number.isFinite(t) || t <= this.last) throw new RangeError("Tap contacts must be ordered");
    const continuation = this.model && t - this.last <= this.model.gapSeconds && t - this.first <= this.model.spanSeconds;
    this.last = t;
    if (continuation) return false;
    this.first = t;
    return true;
  }
}
function groupTaps(taps, model) {
  const grouper = new TapGestureGrouper(model);
  return taps.filter((t) => grouper.accept(t));
}

const BAND_EDGES = [28, 65, 115, 200, 450, 1200, 3200, 1e4];
const bands = BAND_EDGES.length - 1;
const wasm = new URL("../../wasm/analysis/tapping.wasm", import.meta.url);
const MAX_TEMPLATES = 32;
const PROFILE_DOUBLES = 29 + 2 * MAX_TEMPLATES * bands;
const FEATURES = bands + 6;
class Kernel {
  constructor(module, rate) {
    this.rate = rate;
    if (!Number.isInteger(rate) || rate < 16e3 || rate > 96e3) throw new RangeError("Tap input supports 16000\u201396000 Hz");
    this.ex = new WebAssembly.Instance(module, {}).exports;
    const status = this.ex.tapping_init(rate);
    if (status !== 0) throw new RangeError(`tapping: init failed (${status})`);
    this.size = this.ex.tapping_size();
    this.hop = this.ex.tapping_hop();
    this.block = this.ex.tapping_block();
    this.input = new Float32Array(this.ex.memory.buffer, this.ex.tapping_input(), this.block);
    this.profile = new Float64Array(this.ex.memory.buffer, this.ex.tapping_profile(), PROFILE_DOUBLES);
    const rows = Math.floor(this.block / Math.round(16e3 / 250)) + 1;
    this.output = new Float64Array(this.ex.memory.buffer, this.ex.tapping_output(), rows * (1 + FEATURES));
  }
  rate;
  size;
  hop;
  input;
  output;
  profile;
  block;
  ex;
  /** Starts a stream; detection and observations read `profile` (a room profile is enough for observations). */
  start(profile) {
    const b = this.profile;
    b.fill(0);
    if (profile) {
      b.set(profile.floorDb, 0);
      b.set(profile.spreadDb, 7);
      b[14] = profile.fastFloor;
      if ("templates" in profile) {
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
  feed(pcm, run, each) {
    if (!(pcm instanceof Float32Array)) throw new TypeError("Expected Float32Array microphone PCM");
    const { input, block, ex } = this;
    const finite = (from) => {
      const n = Math.min(block, pcm.length - from);
      input.set(pcm.subarray(from, from + n));
      if (ex.tapping_finite(n) !== n) throw new RangeError("Microphone PCM must be finite");
      return n;
    };
    if (pcm.length > block) for (let at = 0; at < pcm.length; at += block) finite(at);
    for (let at = 0; at < pcm.length; ) {
      const n = pcm.length > block ? Math.min(block, pcm.length - at) : finite(at);
      if (pcm.length > block) input.set(pcm.subarray(at, at + n));
      const result = run(n);
      if (each) each(result);
      at += n;
    }
  }
  /** Feeds `count` zeros through `run`. */
  zeros(count, run, each) {
    this.input.fill(0);
    for (let at = 0; at < count; at += this.block) {
      const result = run(Math.min(this.block, count - at));
      if (each) each(result);
    }
  }
  detect = (n) => this.ex.tapping_detect(n);
  features = (n) => this.ex.tapping_features(n);
  room = (n) => this.ex.tapping_room(n);
  observe = (n) => this.ex.tapping_observe(n);
  observation = (length) => this.ex.tapping_observation(length) === 1;
}
const load = () => load$1({ wasm });
const shared = /* @__PURE__ */ new Map();
async function sharedKernel(rate) {
  const module = await load();
  let kernel = shared.get(rate);
  if (!kernel) shared.set(rate, kernel = new Kernel(module, rate));
  return kernel;
}
function checkProfile(p) {
  const vector = (a, min, max) => Array.isArray(a) && a.length === bands && a.every((x) => Number.isFinite(x) && x >= min && x <= max);
  const unit = (a) => vector(a, 0, 1.00001) && Math.abs(a.reduce((s, x) => s + x * x, 0) - 1) < 0.01;
  if (!p || p.version !== 1 || !Number.isInteger(p.sampleRate) || p.sampleRate < 16e3 || p.sampleRate > 96e3 || !vector(p.floorDb, -140, 12) || !vector(p.spreadDb, 0.5, 30) || !Number.isFinite(p.fastFloor) || p.fastFloor < 0 || p.fastFloor > 2 || !Number.isFinite(p.roomSeconds) || !(p.roomSeconds >= 1))
    throw new RangeError("Invalid room calibration");
  if ("roll" in p && p.roll !== void 0 && (!p.roll || !(p.roll.gapSeconds >= 0.055 && p.roll.gapSeconds <= 0.155) || !(p.roll.spanSeconds >= 0.08 && p.roll.spanSeconds <= 0.25) || !Number.isInteger(p.roll.examples) || p.roll.examples < 3))
    throw new RangeError("Invalid tap gesture calibration");
  if ("distractors" in p && p.distractors !== void 0 && (!Array.isArray(p.distractors) || p.distractors.length > 32 || !p.distractors.every(unit)))
    throw new RangeError("Invalid distractor templates");
  if ("templates" in p && (!Array.isArray(p.templates) || p.templates.length < 3 || p.templates.length > 32 || !p.templates.every(unit) || !vector(p.bandSnrDb, 0, 170) || !(p.similarityFloor >= 0 && p.similarityFloor <= 1) || !(p.minSnrDb >= 0 && p.minSnrDb <= 80) || !Number.isFinite(p.softDb) || !Number.isFinite(p.firmDb) || p.firmDb <= p.softDb))
    throw new RangeError("Invalid tap calibration");
}
async function measureRoom(pcm, rate) {
  if (pcm.length < rate * 1) throw new RangeError("Record at least one second of room tone");
  const kernel = await sharedKernel(rate);
  const levels = Array.from({ length: bands }, () => []), fast = [];
  let clipped = 0;
  kernel.start();
  kernel.feed(pcm, kernel.room, (rows) => {
    const o = kernel.output;
    for (let r = 0; r < rows; r++) {
      const row = 12 * r;
      for (let b = 0; b < bands; b++) levels[b].push(o[row + b]);
      fast.push(o[row + 7], o[row + 8], o[row + 9], o[row + 10]);
      clipped += o[row + 11];
    }
  });
  const fastFloor = quantile(fast, 0.8);
  if (!Number.isFinite(fastFloor) || fastFloor < 1e-13) throw new Error("Room recording is silent or muted");
  if (clipped > 1e-3 * pcm.length) throw new Error("Room recording clipped. Reduce input gain.");
  const floorDb = levels.map((x) => quantile(x, 0.5));
  const spreadDb = levels.map((x, b) => clamp((quantile(x, 0.9) - floorDb[b]) / 1.282, 1.25, 18));
  return { version: 1, sampleRate: rate, floorDb, spreadDb, fastFloor, roomSeconds: pcm.length / rate };
}
const affinity = (a, b) => a.reduce((s, x, i) => s + x * b[i], 0);
async function observe(room, examples) {
  checkProfile(room);
  if (examples.length < 3 || examples.length > 32) throw new RangeError("Supply 3\u201332 individually labelled tap windows");
  const kernel = await sharedKernel(room.sampleRate), observations = [];
  for (const clip of examples) {
    if (clip.length < 0.08 * room.sampleRate) continue;
    kernel.start(room);
    kernel.feed(clip, kernel.observe);
    if (!kernel.observation(clip.length)) continue;
    const o = kernel.output;
    observations.push({ shape: Array.from(o.subarray(0, 7)), snr: Array.from(o.subarray(7, 14)), level: o[14] });
  }
  return { kernel, observations };
}
async function learnDistractors(profile, examples) {
  if (!profile?.templates) throw new Error("Learn your taps before teaching distractors");
  const { observations } = await observe(profile, examples);
  if (observations.length < 3) throw new Error("Record at least three clear examples of the unwanted sound.");
  const negatives = observations.map((x) => x.shape);
  const separation = (own, other) => own.map((x, i) => Math.max(...own.map((y, j) => j === i ? 0 : affinity(x, y))) - Math.max(...other.map((y) => affinity(x, y))));
  if (quantile(separation(profile.templates, negatives), 0.1) < 0.02 || quantile(separation(negatives, profile.templates), 0.25) < 0.012)
    throw new Error("Unwanted sounds overlap the taps on this setup. The current tap profile is still active.");
  return { ...profile, distractors: negatives };
}
async function learnTapSpectrum(room, examples) {
  const { kernel, observations } = await observe(room, examples);
  if (observations.length < 3) throw new Error("Fewer than three clear unclipped taps. Retake closer to the microphone or adjust gain.");
  const coherent = observations.filter((x, i) => observations.some((y, j) => j !== i && affinity(x.shape, y.shape) > 0.78));
  if (coherent.length < 3 || coherent.length < Math.ceil(0.6 * examples.length))
    throw new Error("Taps were inconsistent or too quiet. Use the same surface and mic position.");
  const templates = coherent.map((x) => x.shape);
  const neighbor = templates.map((x, i) => Math.max(...templates.map((y, j) => j === i ? 0 : affinity(x, y))));
  const levels = coherent.map((x) => x.level), softDb = quantile(levels, 0.1);
  const profile = {
    ...room,
    roll: void 0,
    distractors: void 0,
    templates,
    bandSnrDb: room.floorDb.map((_, b) => quantile(coherent.map((x) => x.snr[b]), 0.5)),
    similarityFloor: clamp(quantile(neighbor, 0.1) - 0.055, 0.79, 0.955),
    minSnrDb: clamp(quantile(coherent.map((x) => Math.max(...x.snr)), 0.1) - 15, 7, 32),
    softDb,
    firmDb: Math.max(softDb + 8, quantile(levels, 0.9)),
    acceptedTaps: coherent.length
  };
  return { kernel, profile };
}
async function learnTaps(room, examples) {
  const { kernel, profile } = await learnTapSpectrum(room, examples);
  checkProfile(profile);
  const roll = rollModel(examples.map((window) => detectWith(kernel, window, profile)));
  if (roll) profile.roll = roll;
  return profile;
}
function tapsFrom(kernel, count, trained, out) {
  const o = kernel.output;
  for (let i = 0; i < count; i++) {
    const frame = o[6 * i];
    out.push({
      frame,
      time: frame / kernel.rate,
      reportedFrame: o[6 * i + 1],
      velocity: o[6 * i + 2],
      snrDb: o[6 * i + 3],
      similarity: trained ? o[6 * i + 4] : null,
      lowHighDb: o[6 * i + 5]
    });
  }
}
function detectWith(kernel, pcm, profile) {
  const out = [], trained = "templates" in profile;
  kernel.start(profile);
  kernel.feed(pcm, kernel.detect, (count) => tapsFrom(kernel, count, trained, out));
  kernel.zeros(kernel.size * 2, kernel.detect, (count) => tapsFrom(kernel, count, trained, out));
  return out.filter((x) => x.frame < pcm.length);
}
class TapDetector {
  constructor(kernel, profile) {
    this.kernel = kernel;
    this.trained = "templates" in profile;
    kernel.start(profile);
  }
  kernel;
  received = 0;
  finished = false;
  trained;
  /** A detector for `profile`; the profile is copied into the detector, so later changes to the object do not reach it. */
  static async open(profile) {
    checkProfile(profile);
    return new TapDetector(new Kernel(await load(), profile.sampleRate), profile);
  }
  get sampleRate() {
    return this.kernel.rate;
  }
  /** Samples pushed so far. */
  get frame() {
    return this.received;
  }
  push(pcm) {
    if (this.finished) throw new Error("Tap detector was finished");
    const events = [];
    this.kernel.feed(pcm, this.kernel.detect, (count) => tapsFrom(this.kernel, count, this.trained, events));
    this.received += pcm.length;
    return events;
  }
  /** Flushes the stream with two windows of silence; returns the taps found before the end of the pushed samples. */
  finish() {
    if (this.finished) return [];
    this.finished = true;
    const out = [];
    this.kernel.zeros(this.kernel.size * 2, this.kernel.detect, (count) => tapsFrom(this.kernel, count, this.trained, out));
    return out.filter((x) => x.frame < this.received);
  }
}
async function detectTaps(pcm, profile) {
  checkProfile(profile);
  return detectWith(await sharedKernel(profile.sampleRate), pcm, profile);
}
class TapSpectrum {
  constructor(kernel) {
    this.kernel = kernel;
    kernel.start();
  }
  kernel;
  /** Samples consumed through the last complete hop. */
  frame = 0;
  features = new Float32Array(FEATURES);
  static async open(rate) {
    return new TapSpectrum(new Kernel(await load(), rate));
  }
  get rate() {
    return this.kernel.rate;
  }
  /** The analysis window: 2^round(log2(0.042667 rate)) samples. */
  get size() {
    return this.kernel.size;
  }
  get hop() {
    return this.kernel.hop;
  }
  push(pcm, each) {
    const { kernel, features } = this;
    kernel.feed(pcm, kernel.features, (rows) => {
      for (let r = 0; r < rows; r++) {
        const row = kernel.output.subarray(r * (1 + FEATURES), (r + 1) * (1 + FEATURES));
        features.set(row.subarray(1));
        this.frame = row[0];
        each(this.frame, features);
      }
    });
  }
}
const tapping = {
  wasm,
  /** Compiles (once) and returns the tap detector's Wasm module. */
  load
};

export { BAND_EDGES, TapDetector, TapGestureGrouper, TapSpectrum, anchoredClock, checkProfile, detectTaps, estimatePulse, fitCountIn, groupTaps, kickEvents, learnDistractors, learnTaps, measureRoom, quantizeKicks, refineCountIn, tapping };
