export { E as Engine, M as MOD_STEP, f as fromTurn, m as modulated, t as toTurn } from './engine-DzR_yWgX.js';
export { d as defineProcessor, g as graphInput, a as graphOutput, i as install } from './processor-YJFbiifq.js';
export { a as createEngine, l as load, r as render } from './offline-D-rvm5NB.js';
export { C as Control, R as RECORD, d as RingBuffer, e as RingReader, a as audioRings, c as controlRing } from './rings-DeOlI-Em.js';
export { R as RESET, p as paramId, r as ramp } from './spec-Bbndk8nJ.js';
export { P as PcmStore, e as encodeWav } from './wav-cB054Dhx.js';
export { M as MidiStore } from './midi-DGqWhhPE.js';
export { P as PPQ, T as TICKS_PER_SECOND, r as readSmf, w as writeSmf } from './smf-VyLQKsY_.js';
export { T as Transport, n as nextPass, p as passFrom, a as positionIn, s as span, b as startAt } from './transport-5-UTybTM.js';
export { B as BEND_RANGE, M as MidiVoice, V as VOICES, v as voiceFrame } from './voice-BN2GhCh6.js';
export { A as ALGORITHMS, K as KEYS, M as MidiTransformer, S as SCALES, T as TUNING, q as quantize } from './transform-DBLdYLBj.js';
import './protocol-96zQJdNa.js';

const segmentSeconds = (bpm, slope, db) => 120 * db / (bpm + Math.sqrt(bpm * bpm + 120 * slope * db));
class TempoMap {
  beats;
  bpms;
  slopes;
  /** Seconds from beat 0 to each segment's start. */
  starts;
  constructor(segments) {
    if (!segments.length || segments[0].beat !== 0) throw new RangeError("tempo map: the first segment starts at beat 0");
    this.beats = segments.map((s) => s.beat);
    this.bpms = segments.map((s) => s.bpm);
    this.slopes = segments.map((s) => s.slope ?? 0);
    this.starts = [0];
    segments.forEach((s, i) => {
      const slope = this.slopes[i], next = segments[i + 1];
      if (!(Number.isFinite(s.beat) && Number.isFinite(s.bpm) && s.bpm > 0 && Number.isFinite(slope)))
        throw new RangeError(`tempo map: segment ${i} needs a finite beat, a positive bpm and a finite slope`);
      if (!next) {
        if (slope < 0) throw new RangeError("tempo map: the last segment cannot slow down for ever");
        return;
      }
      const db = next.beat - s.beat;
      if (!(db > 0)) throw new RangeError(`tempo map: segment ${i + 1} must start after segment ${i}`);
      if (!(s.bpm * s.bpm + 120 * slope * db > 0)) throw new RangeError(`tempo map: segment ${i} stops before beat ${next.beat}`);
      this.starts.push(this.starts[i] + segmentSeconds(s.bpm, slope, db));
    });
  }
  /** Index of the segment holding `x` in `points` (beats or seconds), the last one at or before it. */
  segment(points, x) {
    if (!(x >= 0)) throw new RangeError(`tempo map: ${x} is before the project's start`);
    let lo = 0, hi = points.length - 1;
    while (lo < hi) {
      const mid = lo + hi + 1 >> 1;
      if (points[mid] <= x) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }
  /** Seconds from beat 0 to `beat`. */
  secondsAt(beat) {
    const i = this.segment(this.beats, beat);
    return this.starts[i] + segmentSeconds(this.bpms[i], this.slopes[i], beat - this.beats[i]);
  }
  /** The beat reached `seconds` after beat 0. */
  beatAt(seconds) {
    const i = this.segment(this.starts, seconds), t = seconds - this.starts[i];
    return this.beats[i] + (this.bpms[i] * t + 0.5 * this.slopes[i] * t * t) / 60;
  }
  /** The tempo at `beat`, in BPM. */
  bpmAt(beat) {
    const i = this.segment(this.beats, beat);
    return this.bpms[i] + this.slopes[i] * segmentSeconds(this.bpms[i], this.slopes[i], beat - this.beats[i]);
  }
}
class MeterMap {
  changes;
  /** The beat each change's first bar starts on. */
  beats = [0];
  constructor(changes = [{ bar: 0, numerator: 4, denominator: 4 }]) {
    if (!changes.length || changes[0].bar !== 0) throw new RangeError("meter map: the first change is at bar 0");
    this.changes = changes;
    changes.forEach((c, i) => {
      if (!(Number.isInteger(c.bar) && Number.isInteger(c.numerator) && c.numerator > 0 && [1, 2, 4, 8, 16, 32].includes(c.denominator)))
        throw new RangeError(`meter map: change ${i} needs a whole bar, a positive numerator and a denominator 1 to 32, a power of two`);
      const next = changes[i + 1];
      if (next && !(next.bar > c.bar)) throw new RangeError(`meter map: change ${i + 1} must come after change ${i}`);
      if (next) this.beats.push(this.beats[i] + (next.bar - c.bar) * this.length(i));
    });
  }
  /** Quarter notes in a bar of change `i`: 3.5 for 7/8. */
  length(i) {
    const c = this.changes[i];
    return c.numerator * 4 / c.denominator;
  }
  /** The beat bar `bar` starts on. */
  beatOfBar(bar) {
    let i = this.changes.length - 1;
    while (this.changes[i].bar > bar) i--;
    return this.beats[i] + (bar - this.changes[i].bar) * this.length(i);
  }
  /** The bar holding `beat`, the beat's offset in it (quarter notes) and the bar's length. */
  barAt(beat) {
    let i = this.beats.length - 1;
    while (i > 0 && this.beats[i] > beat) i--;
    const length = this.length(i), k = Math.floor((beat - this.beats[i]) / length);
    return { bar: this.changes[i].bar + k, beat: beat - this.beats[i] - k * length, length };
  }
}
class MusicalClock {
  constructor(sampleRate, tempo, meter = new MeterMap()) {
    this.sampleRate = sampleRate;
    this.meter = meter;
    if (!(sampleRate > 0)) throw new RangeError(`clock: sample rate ${sampleRate} must be positive`);
    this.tempo = tempo;
  }
  sampleRate;
  meter;
  /** The next stream frame `advance` covers. */
  position = 0;
  tempo;
  loop = null;
  playing = false;
  epoch = 0;
  anchor = 0;
  seconds = 0;
  /** The beat at the anchor: a loop wraps only an epoch that reaches its end from inside. */
  anchorBeat = 0;
  /** The beat while stopped. */
  held = 0;
  /** The grid's lower bound for the next span: the previous span's upper bound, or the epoch's first beat. */
  carry = 0;
  queue = [];
  /** Queues a command, after any queued for the same frame. Rejects a seek before beat 0 or a loop without length. */
  schedule(command) {
    if (!Number.isFinite(command.frame)) throw new RangeError(`clock: frame ${command.frame} is not finite`);
    if (command.kind === "seek" && !(command.beat >= 0)) throw new RangeError(`clock: cannot seek to beat ${command.beat}`);
    if (command.kind === "loop" && command.loop && !(command.loop.start >= 0 && command.loop.end > command.loop.start))
      throw new RangeError("clock: a loop needs 0 <= start < end");
    let i = this.queue.length;
    while (i > 0 && this.queue[i - 1].frame > command.frame) i--;
    this.queue.splice(i, 0, command);
  }
  /** The beat at stream frame `frame` of `span`. */
  beatAt(span, frame) {
    return span.playing ? span.tempo.beatAt(span.seconds + (frame - span.anchor) / this.sampleRate) : span.from;
  }
  /** The frames where multiples of `division` beats (shifted by `offset`) start inside `span`. */
  grid(span, division, offset = 0) {
    if (!(division > 0)) throw new RangeError(`clock: grid division ${division} must be positive`);
    const points = [];
    if (!span.playing) return points;
    const last = span.frame + span.frames - 1;
    for (let k = Math.ceil((span.from - offset) / division); ; k++) {
      const beat = offset + k * division;
      if (beat >= span.to) break;
      if (beat < span.from) continue;
      const frame = span.anchor + Math.round((span.tempo.secondsAt(beat) - span.seconds) * this.sampleRate);
      points.push({ frame: Math.min(last, Math.max(span.frame, frame)), beat, epoch: span.epoch });
    }
    return points;
  }
  /** The spans covering the next `frames` stream frames, applying queued commands and loop wraps on their frames. */
  advance(frames) {
    const spans = [];
    const end = this.position + frames;
    let wrapsHere = 0;
    while (this.position < end) {
      while (this.queue.length && this.queue[0].frame <= this.position) this.apply(this.queue.shift());
      const wrap = this.wrapFrame();
      if (wrap !== null && wrap <= this.position) {
        if (++wrapsHere > 1) throw new RangeError("clock: the loop is shorter than a frame");
        this.wrap();
        continue;
      }
      wrapsHere = 0;
      const stop = Math.min(end, this.queue[0]?.frame ?? Infinity, wrap ?? Infinity);
      spans.push(this.span(stop));
      this.position = stop;
    }
    return spans;
  }
  beatNow() {
    return this.playing ? this.tempo.beatAt(this.seconds + (this.position - this.anchor) / this.sampleRate) : this.held;
  }
  /** Starts an epoch at the current frame on `beat`. */
  restart(beat) {
    this.anchor = this.position;
    this.seconds = this.tempo.secondsAt(beat);
    this.anchorBeat = beat;
    this.carry = beat;
    this.epoch++;
  }
  apply(c) {
    switch (c.kind) {
      case "play":
        if (this.playing) return;
        this.playing = true;
        this.restart(this.held);
        return;
      case "stop":
        if (!this.playing) return;
        this.held = this.beatNow();
        this.playing = false;
        return;
      case "seek":
        if (this.playing) this.restart(c.beat);
        else this.held = c.beat;
        return;
      case "loop":
        this.loop = c.loop;
        return;
      case "tempo": {
        const beat = this.beatNow();
        this.tempo = c.tempo;
        this.anchor = this.position;
        this.seconds = c.tempo.secondsAt(beat);
        this.anchorBeat = beat;
        return;
      }
    }
  }
  /** The stream frame on which the playing clock reaches the loop's end, or null without a wrap ahead. */
  wrapFrame() {
    const loop = this.loop;
    if (!this.playing || !loop || !(this.anchorBeat < loop.end)) return null;
    return this.anchor + Math.round((this.tempo.secondsAt(loop.end) - this.seconds) * this.sampleRate);
  }
  wrap() {
    this.restart(this.loop.start);
  }
  span(stop) {
    const frames = stop - this.position;
    if (!this.playing) {
      const beat = this.held;
      return { frame: this.position, frames, sampleRate: this.sampleRate, playing: false, epoch: this.epoch, tempo: this.tempo, anchor: this.position, seconds: 0, from: beat, to: beat };
    }
    let to = this.tempo.beatAt(this.seconds + (stop - 0.5 - this.anchor) / this.sampleRate);
    if (this.loop && this.anchorBeat < this.loop.end) to = Math.min(to, this.loop.end);
    const span = {
      frame: this.position,
      frames,
      sampleRate: this.sampleRate,
      playing: true,
      epoch: this.epoch,
      tempo: this.tempo,
      anchor: this.anchor,
      seconds: this.seconds,
      from: this.carry,
      to
    };
    this.carry = to;
    return span;
  }
}

const SEGMENTS = ["hold", "line", "power", "cubic"];
const finite = (x) => typeof x === "number" && Number.isFinite(x);
const phase01 = (x) => finite(x) && x >= 0 && x < 1;
const endX = (points, i) => i + 1 < points.length ? points[i + 1].x : points[0].x + 1;
const endPoint = (points, i) => points[(i + 1) % points.length];
function controls(points, i) {
  const a = points[i], b = endPoint(points, i), x0 = a.x, x3 = endX(points, i), third = (x3 - x0) / 3;
  const out = a.out ?? { x: third, y: 0 }, into = b.in ?? { x: -third, y: 0 };
  return [x0, a.y, x0 + out.x, a.y + out.y, x3 + into.x, b.y + into.y, x3, b.y];
}
function checkCurve(input) {
  const c = input;
  if (c.format !== "defuss-curve" || c.version !== 1) throw new RangeError("curve: not a defuss-curve of version 1");
  if (c.domain !== "unipolar" && c.domain !== "bipolar") throw new RangeError(`curve: domain ${String(c.domain)}`);
  const low = c.domain === "bipolar" ? -1 : 0;
  if (!Array.isArray(c.points) || c.points.length < 1 || c.points.length > 256) throw new RangeError("curve: 1 to 256 points");
  const ids = /* @__PURE__ */ new Set();
  const points = c.points.map((p, i) => {
    if (typeof p.id !== "string" || !p.id || ids.has(p.id)) throw new RangeError(`curve: point ${i} needs an id of its own`);
    ids.add(p.id);
    if (!(finite(p.x) && p.x >= 0 && p.x <= 1)) throw new RangeError(`curve: point ${p.id}: x ${p.x} outside [0, 1]`);
    if (!(finite(p.y) && p.y >= low && p.y <= 1)) throw new RangeError(`curve: point ${p.id}: y ${p.y} outside [${low}, 1]`);
    if (!SEGMENTS.includes(p.segment)) throw new RangeError(`curve: point ${p.id}: segment ${String(p.segment)}`);
    if (p.power !== void 0 && !(finite(p.power) && Math.abs(p.power) <= 20)) throw new RangeError(`curve: point ${p.id}: power outside [-20, 20]`);
    if (p.smooth !== void 0 && typeof p.smooth !== "boolean") throw new RangeError(`curve: point ${p.id}: smooth is a boolean`);
    for (const h of [p.out, p.in]) if (h !== void 0 && !(finite(h.x) && finite(h.y))) throw new RangeError(`curve: point ${p.id}: a handle needs finite x and y`);
    const q = { id: p.id, x: p.x, y: p.y, segment: p.segment };
    if (p.power !== void 0) q.power = p.power;
    if (p.smooth !== void 0) q.smooth = p.smooth;
    if (p.out) q.out = { x: p.out.x, y: p.out.y };
    if (p.in) q.in = { x: p.in.x, y: p.in.y };
    return q;
  });
  points.forEach((p, i) => {
    const next = points[i + 1];
    if (next && next.x < p.x) throw new RangeError(`curve: point ${next.id} lies left of ${p.id}`);
    if (next && points[i + 2] && points[i + 2].x === p.x) throw new RangeError(`curve: three points on x ${p.x}`);
    if (p.segment === "cubic" && endX(points, i) > p.x) {
      const [x0, , x1, , x2, , x3] = controls(points, i);
      if (!(x0 <= x1 && x1 <= x2 && x2 <= x3)) throw new RangeError(`curve: point ${p.id}: handles must keep x in order (x0 <= cx1 <= cx2 <= x1)`);
    }
  });
  const rate = c.rate;
  if (!rate || !((finite(rate.beats) && rate.beats > 0) !== (finite(rate.hz) && rate.hz > 0)))
    throw new RangeError("curve: rate is { beats } or { hz }, positive");
  const curve = { format: "defuss-curve", version: 1, domain: c.domain, points, rate: rate.beats !== void 0 ? { beats: rate.beats } : { hz: rate.hz } };
  for (const key of ["phase", "stereoPhase"]) {
    if (c[key] === void 0) continue;
    if (!phase01(c[key])) throw new RangeError(`curve: ${key} outside [0, 1)`);
    curve[key] = c[key];
  }
  for (const key of ["sustain", "release"]) {
    if (c[key] === void 0) continue;
    if (!(finite(c[key]) && c[key] >= 0 && c[key] <= 1)) throw new RangeError(`curve: ${key} outside [0, 1]`);
    curve[key] = c[key];
  }
  if (c.loop) {
    if (!(finite(c.loop.start) && finite(c.loop.end) && c.loop.start >= 0 && c.loop.start < c.loop.end && c.loop.end <= 1))
      throw new RangeError("curve: loop needs 0 <= start < end <= 1");
    curve.loop = { start: c.loop.start, end: c.loop.end };
  }
  return curve;
}
function segmentValue(points, i, t) {
  const a = points[i], b = endPoint(points, i);
  switch (a.segment) {
    case "hold":
      return a.y;
    case "line":
      return a.y + (b.y - a.y) * t;
    case "power": {
      const u = a.smooth ? (1 - Math.cos(Math.PI * t)) / 2 : t, p = a.power ?? 0;
      return a.y + (b.y - a.y) * (Math.abs(p) < 0.01 ? u : Math.expm1(p * u) / Math.expm1(p));
    }
    case "cubic": {
      const [x0, y0, x1, y1, x2, y2, x3, y3] = controls(points, i);
      const bez = (u2, p0, p1, p2, p3) => {
        const v = 1 - u2;
        return v * v * v * p0 + 3 * v * v * u2 * p1 + 3 * v * u2 * u2 * p2 + u2 * u2 * u2 * p3;
      };
      const x = x0 + t * (x3 - x0);
      let u = t;
      for (let k = 0; k < 8; k++) {
        const v = 1 - u, f = bez(u, x0, x1, x2, x3) - x;
        if (Math.abs(f) < 1e-14) return bez(u, y0, y1, y2, y3);
        const d = 3 * v * v * (x1 - x0) + 6 * v * u * (x2 - x1) + 3 * u * u * (x3 - x2);
        if (!(d > 1e-12)) break;
        u = Math.min(1, Math.max(0, u - f / d));
      }
      let lo = 0, hi = 1;
      for (let k = 0; k < 64; k++) {
        u = (lo + hi) / 2;
        if (bez(u, x0, x1, x2, x3) < x) lo = u;
        else hi = u;
      }
      return bez((lo + hi) / 2, y0, y1, y2, y3);
    }
  }
}
function evaluateCurve(curve, phase) {
  const { points } = curve;
  let p = phase - Math.floor(phase);
  let i = points.length - 1;
  while (i >= 0 && points[i].x > p) i--;
  if (i < 0) {
    i = points.length - 1;
    p += 1;
  }
  const x0 = points[i].x, x1 = endX(points, i);
  return segmentValue(points, i, x1 > x0 ? (p - x0) / (x1 - x0) : 0);
}
function bakeCurve(input, maxError = 1e-3, budget = 1 << 16) {
  const curve = checkCurve(input), { points } = curve, n = points.length;
  const pieces = [];
  for (let i = 0; i < n; i++) {
    const x0 = points[i].x, x1 = endX(points, i);
    if (!(x1 > x0)) continue;
    if (x1 <= 1) pieces.push({ start: x0, length: x1 - x0, segment: i, t0: 0, t1: 1 });
    else {
      const split = (1 - x0) / (x1 - x0);
      if (x0 < 1) pieces.push({ start: x0, length: 1 - x0, segment: i, t0: 0, t1: split });
      if (x1 - 1 > 0) pieces.push({ start: 0, length: x1 - 1, segment: i, t0: split, t1: 1 });
    }
  }
  pieces.sort((a, b) => a.start - b.start);
  const tables = [];
  let used = 0;
  for (const piece of pieces) {
    const at = (t) => segmentValue(points, piece.segment, piece.t0 + (piece.t1 - piece.t0) * t);
    for (let size = 1; ; size *= 2) {
      if (used + size + 1 > budget) throw new RangeError(`curve: ${maxError} needs more than ${budget} table values`);
      const values = Float32Array.from({ length: size + 1 }, (_, k) => at(k / size));
      let worst = 0;
      for (let k = 0; k < size && worst <= maxError; k++)
        for (let s = 1; s < 8; s++) {
          const v = values[k] + (values[k + 1] - values[k]) * (s / 8);
          worst = Math.max(worst, Math.abs(v - at((k + s / 8) / size)));
        }
      for (let k = 0; k <= size && worst <= maxError; k++) worst = Math.max(worst, Math.abs(values[k] - at(k / size)));
      if (worst <= maxError) {
        tables.push(values);
        used += size + 1;
        break;
      }
    }
  }
  const offsets = new Uint32Array(pieces.length + 1);
  tables.forEach((t, k) => offsets[k + 1] = offsets[k] + t.length);
  const table = new Float32Array(used);
  tables.forEach((t, k) => table.set(t, offsets[k]));
  return {
    curve,
    offsets,
    table,
    starts: Float64Array.from(pieces, (p) => p.start),
    lengths: Float64Array.from(pieces, (p) => p.length)
  };
}
function lookupCurve(baked, phase) {
  const p = phase - Math.floor(phase), { starts } = baked;
  let lo = 0, hi = starts.length - 1;
  while (lo < hi) {
    const mid = lo + hi + 1 >> 1;
    if (starts[mid] <= p) lo = mid;
    else hi = mid - 1;
  }
  const first = baked.offsets[lo], size = baked.offsets[lo + 1] - first - 1;
  const local = Math.min(size, Math.max(0, (p - starts[lo]) / baked.lengths[lo] * size));
  const k = Math.min(size - 1, Math.floor(local)), table = baked.table;
  if (size === 0) return table[first];
  return table[first + k] + (table[first + k + 1] - table[first + k]) * (local - k);
}
function curveSignal(baked, spans, out, offset, right = false) {
  const { rate } = baked.curve, shift = (baked.curve.phase ?? 0) + (right ? baked.curve.stereoPhase ?? 0 : 0);
  for (const s of spans) {
    for (let f = s.frame; f < s.frame + s.frames; f++) {
      const seconds = s.playing ? s.seconds + (f - s.anchor) / s.sampleRate : s.tempo.secondsAt(s.from);
      const cycles = "beats" in rate ? (s.playing ? s.tempo.beatAt(seconds) : s.from) / rate.beats : seconds * rate.hz;
      out[f - offset] = lookupCurve(baked, cycles + shift);
    }
  }
}

export { MeterMap, MusicalClock, TempoMap, bakeCurve, checkCurve, curveSignal, evaluateCurve, lookupCurve };
