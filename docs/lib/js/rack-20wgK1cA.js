import { E as Engine, M as MOD_STEP, m as modulated, c as capacitySeconds, l as load, s as sampleCapacity } from './offline-aYTj2ogD.js';
import { R as RESET, p as paramId } from './spec-Bbndk8nJ.js';
import { B as BEND_RANGE } from './voice-BN2GhCh6.js';

const SEGMENTS = ["hold", "line", "power", "cubic"];
const finite$1 = (x) => typeof x === "number" && Number.isFinite(x);
const phase01 = (x) => finite$1(x) && x >= 0 && x < 1;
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
    if (!(finite$1(p.x) && p.x >= 0 && p.x <= 1)) throw new RangeError(`curve: point ${p.id}: x ${p.x} outside [0, 1]`);
    if (!(finite$1(p.y) && p.y >= low && p.y <= 1)) throw new RangeError(`curve: point ${p.id}: y ${p.y} outside [${low}, 1]`);
    if (!SEGMENTS.includes(p.segment)) throw new RangeError(`curve: point ${p.id}: segment ${String(p.segment)}`);
    if (p.power !== void 0 && !(finite$1(p.power) && Math.abs(p.power) <= 20)) throw new RangeError(`curve: point ${p.id}: power outside [-20, 20]`);
    if (p.smooth !== void 0 && typeof p.smooth !== "boolean") throw new RangeError(`curve: point ${p.id}: smooth is a boolean`);
    for (const h of [p.out, p.in]) if (h !== void 0 && !(finite$1(h.x) && finite$1(h.y))) throw new RangeError(`curve: point ${p.id}: a handle needs finite x and y`);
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
  if (!rate || !((finite$1(rate.beats) && rate.beats > 0) !== (finite$1(rate.hz) && rate.hz > 0)))
    throw new RangeError("curve: rate is { beats } or { hz }, positive");
  const curve = { format: "defuss-curve", version: 1, domain: c.domain, points, rate: rate.beats !== void 0 ? { beats: rate.beats } : { hz: rate.hz } };
  for (const key of ["phase", "stereoPhase"]) {
    if (c[key] === void 0) continue;
    if (!phase01(c[key])) throw new RangeError(`curve: ${key} outside [0, 1)`);
    curve[key] = c[key];
  }
  for (const key of ["sustain", "release"]) {
    if (c[key] === void 0) continue;
    if (!(finite$1(c[key]) && c[key] >= 0 && c[key] <= 1)) throw new RangeError(`curve: ${key} outside [0, 1]`);
    curve[key] = c[key];
  }
  if (c.loop) {
    if (!(finite$1(c.loop.start) && finite$1(c.loop.end) && c.loop.start >= 0 && c.loop.start < c.loop.end && c.loop.end <= 1))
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

const MIDI_CONTROL_OUTPUTS = ["gate", "note", "velocity", "cc"];
class MidiControl {
  /** gate, note, velocity, cc: the current values. */
  values = new Float32Array(4);
  stack = [];
  bend = new Float64Array(16);
  filter;
  constructor(filter = {}) {
    const range = (r, lo, what) => {
      const [a, b] = r ?? [lo, 127];
      if (!(Number.isInteger(a) && Number.isInteger(b) && lo <= a && a <= b && b <= 127)) throw new RangeError(`MIDI filter: ${what} must be whole numbers, ${lo} <= low <= high <= 127`);
      return [a, b];
    };
    if (filter.channel !== void 0 && !(Number.isInteger(filter.channel) && filter.channel >= 0 && filter.channel <= 15)) throw new RangeError("MIDI filter: channel must be 0 to 15");
    if (filter.cc !== void 0 && !(Number.isInteger(filter.cc) && filter.cc >= 0 && filter.cc <= 119)) throw new RangeError("MIDI filter: cc must be 0 to 119");
    this.filter = { ...filter, notes: range(filter.notes, 0, "notes"), velocities: range(filter.velocities, 1, "velocities") };
  }
  /** Applies one message; true when a value changed. Messages the filter drops, and malformed ones, change nothing. */
  message(data) {
    const status = data[0] ?? 0, type = status & 240, channel = status & 15, f = this.filter;
    if (status < 128 || status >= 240 || data.length < 2 || f.channel !== void 0 && channel !== f.channel) return false;
    const before = Array.from(this.values);
    const a = data[1] & 127, b = (data[2] ?? 0) & 127;
    if (type === 144 && b > 0) {
      if (a < f.notes[0] || a > f.notes[1] || b < f.velocities[0] || b > f.velocities[1]) return false;
      const k = this.stack.findIndex((h) => h.channel === channel && h.note === a);
      const held = k >= 0 ? this.stack.splice(k, 1)[0] : { channel, note: a, velocity: b, count: 0 };
      held.count++;
      held.velocity = b;
      this.stack.push(held);
    } else if (type === 128 || type === 144) {
      const k = this.stack.findIndex((h) => h.channel === channel && h.note === a);
      if (k < 0 || --this.stack[k].count > 0) return false;
      this.stack.splice(k, 1);
    } else if (type === 176 && (a === 120 || a === 123)) this.stack.length = 0;
    else if (type === 176 && a === f.cc) this.values[3] = b / 127;
    else if (type === 224 && data.length >= 3) this.bend[channel] = ((b << 7 | a) - 8192) / 8192 * BEND_RANGE;
    else return false;
    this.update();
    return this.values.some((v, i) => v !== before[i]);
  }
  /** Ends every note (a source disconnected, a stuck note); the controller and the bends stay. */
  release() {
    this.stack.length = 0;
    this.update();
  }
  update() {
    const top = this.stack.at(-1);
    this.values[0] = top ? 1 : 0;
    if (top) {
      this.values[1] = (top.note + this.bend[top.channel]) / 127;
      this.values[2] = top.velocity / 127;
    }
  }
}

const finite = (x) => typeof x === "number" && Number.isFinite(x);
function checkSteps(input) {
  const p = input;
  if (p.format !== "defuss-steps" || p.version !== 1) throw new RangeError("steps: not defuss-steps of version 1");
  if (!Array.isArray(p.steps) || p.steps.length < 1 || p.steps.length > 64) throw new RangeError("steps: 1 to 64 steps");
  if (!(finite(p.division) && p.division > 0 && p.division <= 16)) throw new RangeError("steps: division in (0, 16] beats");
  const range = (name, x, lo, hi) => {
    if (x !== void 0 && !(finite(x) && x >= lo && x <= hi)) throw new RangeError(`steps: ${name} outside [${lo}, ${hi}]`);
  };
  range("swing", p.swing, 0, 0.75);
  range("length", p.length, 0.05, 1);
  if (p.seed !== void 0 && !Number.isInteger(p.seed)) throw new RangeError("steps: seed is a whole number");
  if (p.stream !== void 0 && !Number.isInteger(p.stream)) throw new RangeError("steps: stream is a whole number");
  if (p.mode !== void 0 && p.mode !== "repeat" && p.mode !== "evolve") throw new RangeError("steps: mode is repeat or evolve");
  const steps = p.steps.map((s, i) => {
    range(`step ${i + 1} level`, s.level, 0, 1);
    if (!finite(s.level)) throw new RangeError(`steps: step ${i + 1} needs a level`);
    range(`step ${i + 1} probability`, s.probability, 0, 1);
    if (s.ratchet !== void 0 && !(Number.isInteger(s.ratchet) && s.ratchet >= 1 && s.ratchet <= 8)) throw new RangeError(`steps: step ${i + 1} ratchet is 1 to 8`);
    range(`step ${i + 1} slew`, s.slew, 0, 1);
    if (s.tie !== void 0 && typeof s.tie !== "boolean") throw new RangeError(`steps: step ${i + 1} tie is a boolean`);
    const q = { level: s.level };
    if (s.probability !== void 0) q.probability = s.probability;
    if (s.ratchet !== void 0) q.ratchet = s.ratchet;
    if (s.tie !== void 0) q.tie = s.tie;
    if (s.slew !== void 0) q.slew = s.slew;
    return q;
  });
  const out = { format: "defuss-steps", version: 1, steps, division: p.division };
  if (p.swing !== void 0) out.swing = p.swing;
  if (p.length !== void 0) out.length = p.length;
  if (p.seed !== void 0) out.seed = p.seed;
  if (p.stream !== void 0) out.stream = p.stream;
  if (p.mode !== void 0) out.mode = p.mode;
  return out;
}
function draw(seed, stream, pass, step, ratchet) {
  let h = 2654435769 ^ seed;
  for (const v of [stream, pass, step, ratchet]) {
    h = Math.imul(h ^ (v | 0), 2246822507);
    h ^= h >>> 13;
    h = Math.imul(h, 3266489909);
    h ^= h >>> 16;
  }
  return (h >>> 0) / 2 ** 32;
}
function stepLevel(p, g) {
  const swing = p.swing ?? 0, length = p.length ?? 0.5, n = p.steps.length;
  let k = Math.floor(g);
  const start = (j2) => j2 + (j2 % 2 !== 0 ? swing : 0);
  if (start(k) > g) k--;
  const u = start(k), d = start(k + 1) - u, step = p.steps[(k % n + n) % n];
  if (step.level === 0) return 0;
  if (step.tie) return step.level;
  const r = step.ratchet ?? 1, local = (g - u) / d * r, j = Math.min(r - 1, Math.floor(local)), within = local - j;
  if (within >= length) return 0;
  const probability = step.probability ?? 1;
  if (probability < 1) {
    const pass = p.mode === "evolve" ? Math.floor(k / n) : 0;
    if (draw(p.seed ?? 0, p.stream ?? 0, pass, (k % n + n) % n, j) >= probability) return 0;
  }
  const slew = step.slew ?? 0;
  return slew > 0 && within < slew * length ? step.level * (within / (slew * length)) : step.level;
}
function stepSignal(p, spans, out, offset) {
  for (const s of spans) {
    for (let f = s.frame; f < s.frame + s.frames; f++) {
      const beat = s.playing ? s.tempo.beatAt(s.seconds + (f - s.anchor) / s.sampleRate) : s.from;
      out[f - offset] = stepLevel(p, beat / p.division);
    }
  }
}

const RACK_INPUT = "input", RACK_OUTPUT = "output";
const GAIN_RANGE = { min: -4, max: 4, scale: { kind: "linear" } };
const GAIN_GLIDE = 5e-3;
const BYPASS_FADE = 5e-3;
const fail = (why) => {
  throw new RangeError(`rack: ${why}`);
};
const meterChannels = (node) => node.kind === "output" ? 2 : node.outs;
const telemetryOf = (node) => node.processor?.telemetry ?? [];
async function compileRack(doc, options) {
  const { sampleRate } = options, block = options.maxBlockFrames ?? 256, compensate = options.compensate ?? true;
  if (!(sampleRate > 0)) fail(`sample rate ${sampleRate}`);
  if (!(Number.isInteger(block) && block >= 1 && block <= 8192)) fail(`maxBlockFrames ${block} outside 1 to 8192`);
  const drafts = /* @__PURE__ */ new Map();
  const add = (d) => {
    if (drafts.has(d.id)) fail(`two nodes are called ${d.id}`);
    drafts.set(d.id, d);
  };
  add({ id: RACK_INPUT, kind: "input", outs: 2, ins: 0, latency: 0, arrival: 0, source: null });
  add({ id: RACK_OUTPUT, kind: "output", outs: 0, ins: 2, latency: 0, arrival: 0, source: null });
  for (const node of doc.nodes) {
    if (typeof node.id !== "string" || !node.id) fail("a node needs an id");
    if (node.kind === "processor") {
      const spec = options.processors[node.processor]?.spec ?? fail(`node ${node.id}: unknown processor ${node.processor}`);
      if (node.preset !== void 0) fail(`node ${node.id}: preset ${node.preset} is not resolved (rackOf resolves a rack file's presets)`);
      const ins = spec.inputs ?? 2;
      if (![0, 1, 2, 4].includes(ins)) fail(`node ${node.id}: ${spec.name} takes ${ins} input channels; a rack joins 0, 1, 2 or 4`);
      for (const [name, value] of Object.entries(node.params ?? {})) paramId(spec, name, value);
      for (const [name, s] of Object.entries(node.sync ?? {})) {
        paramId(spec, name, 0);
        if (!(Number.isFinite(s.beats) && s.beats > 0) || !(s.unit === void 0 || s.unit === "s" || s.unit === "Hz")) fail(`node ${node.id}: sync of ${name} needs beats above 0 and unit s or Hz`);
        if (node.params?.[name] !== void 0) fail(`node ${node.id}: ${name} is both set and synced to the tempo`);
      }
      const capacity = capacitySeconds(spec, node.capacity);
      const latency = spec.latency?.(sampleRate, node.params ?? {}, capacity) ?? 0;
      add({ id: node.id, kind: "processor", outs: spec.outputs ?? 2, ins, latency, arrival: 0, spec, source: node });
    } else if (node.kind === "gain") {
      if (!(node.gain === void 0 || Number.isFinite(node.gain) && Math.abs(node.gain) <= 4)) fail(`node ${node.id}: gain outside [-4, 4]`);
      if (!(node.glide === void 0 || Number.isFinite(node.glide) && node.glide >= 0 && node.glide <= 1)) fail(`node ${node.id}: glide outside 0 to 1 s`);
      add({ id: node.id, kind: "gain", outs: 2, ins: 2, latency: 0, arrival: 0, gain: node.gain ?? 1, glide: Math.round((node.glide ?? GAIN_GLIDE) * sampleRate), source: node });
    } else if (node.kind === "curve") {
      const sync = node.sync ?? "project";
      if (sync !== "project" && sync !== "free" && sync !== "oneshot") fail(`node ${node.id}: sync is project, free or oneshot`);
      add({ id: node.id, kind: "curve", outs: 2, ins: 0, latency: 0, arrival: 0, curve: bakeCurve(node.curve, 1e-5), sync, source: node });
    } else if (node.kind === "steps") add({ id: node.id, kind: "steps", outs: 1, ins: 0, latency: 0, arrival: 0, pattern: checkSteps(node.pattern), source: node });
    else if (node.kind === "midi") {
      new MidiControl(node.filter);
      add({ id: node.id, kind: "midi", outs: 4, ins: 0, latency: 0, arrival: 0, filter: { ...node.filter }, source: node });
    } else fail(`node ${node.id}: unknown kind`);
  }
  const after = new Map([...drafts.values()].map((d) => [d, /* @__PURE__ */ new Set()]));
  const ends = (from, to, what) => {
    const a = drafts.get(from) ?? fail(`${what}: no node ${from}`), b = drafts.get(to) ?? fail(`${what}: no node ${to}`);
    if (a.kind === "output" || b.kind === "input") fail(`${what} runs backwards`);
    after.get(a).add(b);
    return [a, b];
  };
  const audio = doc.audio.map((c, k) => {
    const [a, b] = ends(c.from, c.to, `audio cable ${k} (${c.from} to ${c.to})`);
    if (a.kind === "curve" || a.kind === "steps" || a.kind === "midi") fail(`audio cable ${k}: ${a.id} gives a control signal`);
    const port = c.port ?? "in";
    if (b.ins === 0) fail(`audio cable ${k}: ${b.id} takes no audio`);
    if (port === "key" && b.ins !== 4) fail(`audio cable ${k}: ${b.id} has no key input`);
    return { a, b, key: port === "key" };
  });
  const mods = (doc.mod ?? []).map((c, k) => {
    const [a, b] = ends(c.from, c.to, `modulation cable ${k} (${c.from} to ${c.to}.${c.param})`);
    if (!(Number.isFinite(c.amount) && Math.abs(c.amount) <= 1)) fail(`modulation cable ${k}: amount outside [-1, 1]`);
    const channel = c.channel ?? 0;
    if (!(Number.isInteger(channel) && channel >= 0 && channel < a.outs)) fail(`modulation cable ${k}: ${a.id} has no channel ${channel}`);
    let param = 0, range;
    if (b.kind === "gain") {
      if (c.param !== "gain") fail(`modulation cable ${k}: a gain node's parameter is gain`);
      range = c.range ?? GAIN_RANGE;
    } else if (b.spec) {
      param = paramId(b.spec, c.param, 0);
      const p = b.spec.params[param];
      range = c.range ?? { min: p.min, max: p.max, scale: { kind: "linear" } };
    } else return fail(`modulation cable ${k}: ${b.id} has no parameters`);
    return { a, b, channel, param, range, amount: c.amount };
  });
  const degree = new Map([...drafts.values()].map((d) => [d, 0]));
  for (const targets of after.values()) for (const t of targets) degree.set(t, degree.get(t) + 1);
  const order = [], ready = [...drafts.values()].filter((d) => degree.get(d) === 0);
  while (ready.length) {
    const d = ready.shift();
    order.push(d);
    for (const t of after.get(d)) if (degree.set(t, degree.get(t) - 1).get(t) === 0) ready.push(t);
  }
  if (order.length !== drafts.size) {
    const all = [...drafts.values()], stuck = all.filter((d) => !order.includes(d));
    const path = [];
    let at = stuck[0];
    while (!path.includes(at)) {
      path.push(at);
      const here = at;
      at = stuck.find((s) => after.get(s).has(here));
    }
    const loop = path.slice(path.indexOf(at)).reverse(), first = loop.reduce((k, d, i) => all.indexOf(d) < all.indexOf(loop[k]) ? i : k, 0);
    const cycle = [...loop.slice(first), ...loop.slice(0, first), loop[first]].map((d) => d.id);
    fail(`a cycle without delay: ${cycle.join(" to ")}`);
  }
  for (const d of order) {
    let arrival = 0;
    for (const c of [...audio, ...mods]) if (c.b === d) arrival = Math.max(arrival, c.a.arrival + c.a.latency);
    d.arrival = compensate ? arrival : 0;
  }
  const index = new Map(order.map((d, i) => [d, i]));
  const delay = (a, b) => compensate ? b.arrival - (a.arrival + a.latency) : 0;
  const nodes = [];
  for (const d of order) {
    const { spec, source, ...node } = d;
    if (spec && source?.kind === "processor") {
      const sample = source.sample === void 0 ? void 0 : options.assets?.[source.sample] ?? fail(`node ${source.id}: no asset ${source.sample}`);
      const module = await load(spec), channels = spec.inputs === 0 ? spec.outputs : spec.inputs ?? 2;
      const capacity = capacitySeconds(spec, source.capacity ?? (sample ? sampleCapacity(sample.channels[0]?.length ?? 0, sampleRate) : void 0));
      if (sample) {
        try {
          new Engine(module, sampleRate, channels, capacity).loadSample(sample);
        } catch (e) {
          fail(`node ${source.id}: sample ${source.sample}: ${e.message}`);
        }
      }
      node.processor = {
        module,
        channels,
        sample,
        capacity,
        params: Object.entries(source.params ?? {}).map(([name, value]) => [paramId(spec, name, value), value]),
        names: spec.params.map((p) => p.name),
        defaults: spec.params.map((p) => p.default),
        bypass: !!source.bypass,
        sync: Object.entries(source.sync ?? {}).map(([name, s]) => [paramId(spec, name, 0), s.beats, s.unit === "Hz"]),
        telemetry: (spec.telemetry ?? []).map((t) => ({ ...t }))
      };
    }
    nodes.push(node);
  }
  return {
    sampleRate,
    maxBlockFrames: block,
    outputLatencyFrames: compensate ? drafts.get(RACK_OUTPUT).arrival : 0,
    tempo: [...doc.tempo ?? [{ beat: 0, bpm: 120 }]],
    nodes,
    audio: audio.map(({ a, b, key }) => {
      const stereo = a.outs >= 2, mono = b.ins === 1;
      const channels = mono ? stereo ? [0, 1] : [0] : stereo ? [0, 1] : [0, 0];
      const into = mono ? channels.map(() => 0) : key ? [2, 3] : [0, 1];
      return { from: index.get(a), to: index.get(b), delay: delay(a, b), channels, into, gain: mono && stereo ? 0.5 : 1 };
    }),
    mod: mods.map((c) => ({ from: index.get(c.a), to: index.get(c.b), delay: delay(c.a, c.b), channels: [c.channel], into: [0], gain: c.amount, param: c.param, range: c.range }))
  };
}
class Delay {
  constructor(channels, delay, block) {
    this.delay = delay;
    let size = 1;
    while (size < delay + block) size *= 2;
    this.lines = Array.from({ length: channels }, () => new Float32Array(size));
    this.mask = size - 1;
  }
  delay;
  lines;
  mask;
  at = 0;
  /** Writes `frames` of `source`'s `channels`, then adds (times `gain`) the delayed frames into `into`'s `to`. */
  pass(source, into, channels, to, frames, gain) {
    const { mask, at, delay } = this;
    for (let k = 0; k < channels.length; k++) {
      const line = this.lines[k], src = source[channels[k]], dst = into[to[k]];
      for (let i = 0; i < frames; i++) line[at + i & mask] = src[i];
      for (let i = 0; i < frames; i++) dst[i] += gain * line[at + i - delay & mask];
    }
  }
  advance(frames) {
    this.at = this.at + frames & this.mask;
  }
}
let rackInternals;
class PreparedRack {
  /** Frames from the rack's input (and its program clock) to its output. */
  outputLatencyFrames;
  maxBlockFrames;
  sampleRate;
  clock;
  position = 0;
  running;
  byId;
  staging;
  dry;
  /** Processor nodes whose engine `build` has yet to instantiate. */
  unbuilt;
  /** A rack without engines (build adds them), on its own clock or on `clock`, shared with the rack it replaces. */
  constructor(plan, clock) {
    const block = plan.maxBlockFrames;
    this.sampleRate = plan.sampleRate;
    this.maxBlockFrames = block;
    this.outputLatencyFrames = plan.outputLatencyFrames;
    this.clock = clock ?? new MusicalClock(plan.sampleRate, new TempoMap(plan.tempo));
    this.staging = Array.from({ length: 4 }, () => new Float32Array(block));
    this.dry = [new Float32Array(block), new Float32Array(block)];
    this.running = plan.nodes.map((node) => ({
      node,
      out: Array.from({ length: node.outs }, () => new Float32Array(block)),
      audio: [],
      mods: /* @__PURE__ */ new Map(),
      base: node.gain ?? 1,
      queue: [],
      from: node.gain ?? 1,
      target: node.gain ?? 1,
      done: 0,
      synced: new Float64Array(node.processor?.sync.length ?? 0).fill(NaN),
      ...node.kind === "midi" ? { midi: new MidiControl(node.filter) } : {},
      messages: [],
      peaks: new Float32Array(node.kind === "output" ? 2 : node.outs),
      phase: 0,
      fired: false,
      triggers: [],
      ...node.curve ? { baked: node.curve } : {},
      swaps: [],
      fadeFrom: null,
      fadeLeft: 0,
      fadeTotal: 0
    }));
    this.byId = new Map(this.running.map((r) => [r.node.id, r]));
    for (const cable of plan.audio) this.running[cable.to].audio.push({ cable, delay: new Delay(cable.channels.length, cable.delay, block) });
    for (const cable of plan.mod) {
      const target = this.running[cable.to], entry = target.mods.get(cable.param) ?? { cables: [], range: cable.range, sum: new Float32Array(block), tail: 0 };
      if (JSON.stringify(entry.range) !== JSON.stringify(cable.range)) fail(`node ${target.node.id}: modulation cables on one parameter need one range`);
      entry.cables.push({ cable, delay: new Delay(1, cable.delay, block) });
      target.mods.set(cable.param, entry);
    }
    this.unbuilt = this.running.filter((r) => r.node.processor);
  }
  /** Instantiates the next processor's engine, if one is left; true when none is. Why one at a time: an engine takes
   * up to about 1 ms to instantiate (a sine or saw producer, Node 26 on an M5 Max), so a rack replacing another in an
   * AudioWorklet (RackSlot) is built one engine per quantum, never several in one 2.667 ms quantum. */
  build() {
    const r = this.unbuilt.shift();
    if (r) {
      const p = r.node.processor, engine = new Engine(p.module, this.sampleRate, p.channels, p.capacity);
      for (const [id, value] of p.params) engine.set(id, value);
      if (p.sample) engine.loadSample(p.sample);
      for (const [param, m] of r.mods) engine.modulate(param, m.range, p.defaults[param]);
      r.engine = engine;
      const on = p.bypass ? 1 : 0;
      r.bypass = { dry: new Delay(2, r.node.latency, this.maxBlockFrames), share: on, target: on, queue: [] };
    }
    return this.unbuilt.length === 0;
  }
  static {
    rackInternals = {
      shell: (plan, clock) => new PreparedRack(plan, clock),
      build: (rack) => rack.build(),
      start: (rack, frame) => {
        rack.position = frame;
      },
      run: (rack, input, output, frames, spans) => rack.run(input, output, frames, spans)
    };
  }
  /** A prepared rack from a compiled plan: engines instantiated, delay lines allocated. Synchronous, so an
   * AudioWorklet can call it on a plan posted to it. */
  static fromPlan(plan) {
    const rack = new PreparedRack(plan);
    while (!rack.build()) ;
    return rack;
  }
  /** compileRack, then fromPlan. */
  static async prepare(doc, options) {
    return PreparedRack.fromPlan(await compileRack(doc, options));
  }
  /** Queues events, all or none: false (nothing queued) when a node's queue lacks room for its share. */
  enqueue(events) {
    const share = /* @__PURE__ */ new Map(), baked = /* @__PURE__ */ new Map();
    for (const e of events) {
      if (!Number.isFinite(e.frame)) fail(`event frame ${e.frame} is not finite`);
      if (e.kind !== "base" && e.kind !== "reset" && e.kind !== "bypass" && e.kind !== "midi" && e.kind !== "trigger" && e.kind !== "curve") continue;
      const r = this.byId.get(e.node) ?? fail(`event for no node ${e.node}`);
      if (e.kind === "curve") {
        if (r.node.kind !== "curve") fail(`event: curve for ${r.node.id}, which is not a curve node`);
        if (!(e.fade === void 0 || Number.isFinite(e.fade) && e.fade >= 0 && e.fade <= 1)) fail(`event: curve fade ${e.fade} outside 0 to 1 s`);
        baked.set(e, "table" in e.curve ? e.curve : bakeCurve(e.curve, 1e-5));
        continue;
      }
      if (e.kind === "trigger") {
        if (r.node.kind !== "curve" || r.node.sync === "project") fail(`event: trigger for ${r.node.id}: only a free or one-shot curve takes one`);
        continue;
      }
      if (e.kind === "midi" || r.midi) {
        if (!r.midi || e.kind !== "midi" && e.kind !== "reset") fail(`event: ${e.kind} for ${r.node.id}: a midi node takes midi and reset, midi only a midi node`);
        if (e.kind === "midi" && !(Array.isArray(e.data) && e.data.length >= 1 && e.data.every((b) => Number.isInteger(b) && b >= 0 && b <= 255))) fail(`event: midi for ${r.node.id} needs bytes 0 to 255`);
        continue;
      }
      if (e.kind === "bypass") {
        if (!r.bypass || typeof e.on !== "boolean") fail("event: bypass takes a processor and on: true or false");
        continue;
      }
      if (r.node.kind === "gain") {
        if (e.kind === "reset" || !(e.param === "gain" && Number.isFinite(e.value) && Math.abs(e.value) <= 4)) fail(`event: gain node ${r.node.id} takes gain in [-4, 4]`);
        continue;
      }
      const engine = r.engine ?? fail(`event: node ${r.node.id} has no parameters`);
      if (e.kind === "base" && (!r.node.processor.names.includes(e.param) || !Number.isFinite(e.value))) fail(`event: ${r.node.id} has no parameter ${e.param}, or its value is not finite`);
      if (e.kind === "base" && r.node.processor.sync.some(([id]) => r.node.processor.names[id] === e.param)) fail(`event: ${r.node.id}.${e.param} follows the tempo`);
      share.set(engine, (share.get(engine) ?? 0) + 1);
    }
    for (const [engine, n] of share) if (engine.free < n) return false;
    for (const e of events) {
      if (e.kind !== "base" && e.kind !== "reset" && e.kind !== "bypass" && e.kind !== "midi" && e.kind !== "trigger" && e.kind !== "curve") {
        this.clock.schedule(e);
        continue;
      }
      const r = this.byId.get(e.node), frame = Math.max(this.position, Math.round(e.frame)) + r.node.arrival;
      const insert = (queue, item) => {
        let i = queue.length;
        while (i > 0 && queue[i - 1].frame > frame) i--;
        queue.splice(i, 0, item);
      };
      if (e.kind === "curve") insert(r.swaps, { frame, baked: baked.get(e), fade: Math.round((e.fade ?? 0) * this.sampleRate) });
      else if (e.kind === "trigger") {
        let i = r.triggers.length;
        while (i > 0 && r.triggers[i - 1] > frame) i--;
        r.triggers.splice(i, 0, frame);
      } else if (e.kind === "midi") insert(r.messages, { frame, data: [...e.data] });
      else if (r.midi) insert(r.messages, { frame, data: null });
      else if (e.kind === "bypass") insert(r.bypass.queue, { frame, on: e.on });
      else if (e.kind === "base" && r.node.kind === "gain") insert(r.queue, { frame, value: e.value });
      else if (e.kind === "base") r.engine.schedule(frame, r.node.processor.names.indexOf(e.param), e.value);
      else r.engine.schedule(frame, RESET, 0);
    }
    return true;
  }
  /** Runs `frames` (1 to maxBlockFrames) frames: `input` (two channels) in, the rack's output into `output`. */
  processInto(input, output, frames) {
    if (!(Number.isInteger(frames) && frames >= 1 && frames <= this.maxBlockFrames)) fail(`frames ${frames} outside 1 to ${this.maxBlockFrames}`);
    this.run(input, output, frames, this.clock.advance(frames));
  }
  /** processInto on the clock's spans for these frames, advanced by the caller (RackSlot runs two racks on one). */
  run(input, output, frames, spans) {
    const staging = this.staging;
    for (const r of this.running) {
      const { node } = r;
      if (node.kind === "input") {
        for (let c = 0; c < 2; c++) {
          if (input[c]) r.out[c].set(input[c].subarray(0, frames));
          else r.out[c].fill(0, 0, frames);
        }
        continue;
      }
      for (const x of staging) x.fill(0, 0, frames);
      for (const { cable, delay } of r.audio) delay.pass(this.running[cable.from].out, staging, cable.channels, cable.into, frames, cable.gain);
      for (const m of r.mods.values()) {
        m.sum.fill(0, 0, frames);
        for (const { cable, delay } of m.cables) delay.pass(this.running[cable.from].out, [m.sum], cable.channels, cable.into, frames, cable.gain);
      }
      if (node.kind === "output") for (let c = 0; c < 2; c++) output[c].set(staging[c].subarray(0, frames));
      else if (node.kind === "processor") {
        this.runEngine(r, frames, spans);
        this.mixBypass(r, frames);
      } else if (node.kind === "gain") this.runGain(r, frames);
      else if (node.kind === "curve") this.runCurve(r, spans, frames);
      else if (node.kind === "steps") stepSignal(node.pattern, spans, r.out[0], this.position);
      else if (r.midi) this.runMidi(r, frames);
    }
    for (const r of this.running) {
      const outs = r.node.kind === "output" ? output : r.out;
      for (let c = 0; c < r.peaks.length; c++) {
        const x = outs[c];
        let peak = r.peaks[c];
        for (let i = 0; i < frames; i++) peak = Math.max(peak, Math.abs(x[i]));
        r.peaks[c] = peak;
      }
      for (const { delay } of r.audio) delay.advance(frames);
      for (const m of r.mods.values()) for (const { delay } of m.cables) delay.advance(frames);
      r.bypass?.dry.advance(frames);
    }
    this.position += frames;
  }
  /** Telemetry (plans/01-existing-processors-20261210-bfd26955.md A3): the largest |sample| of each output channel of
   * every node since the last call, by node id; the rack's own output under `output`, its input under `input`. Each
   * call starts the next reading at 0. A NaN sample does not count. */
  meters() {
    const out = {};
    for (const r of this.running) {
      out[r.node.id] = Array.from(r.peaks);
      r.peaks.fill(0);
    }
    return out;
  }
  /** Telemetry (plans/01-existing-processors-20261210-bfd26955.md A3): each processor's own readings since the last
   * call (ProcessorSpec.telemetry: a limiter's or a gate's gain reduction), by node id and reading name; nodes without
   * readings are left out, and a bypassed processor, which still runs, still reports. Each call starts the readings
   * again from 0. Why readings from the cores rather than from the
   * audio: a reduction estimated from output over input also counts the input gain and the delay, and cannot see a
   * detector's decision; the core reports the gain it applied. */
  telemetry() {
    const out = {};
    for (const r of this.running) {
      const specs = telemetryOf(r.node);
      if (!specs.length || !r.engine) continue;
      out[r.node.id] = Object.fromEntries(specs.map((t, k) => [t.name, r.engine.telemetry[k]]));
      r.engine.clearTelemetry();
    }
    return out;
  }
  /** As telemetry, into `into`: each node's readings in plan order (telemetryOf), the larger of what `into` holds and
   * the reading. */
  drainTelemetry(into) {
    let k = 0;
    for (const r of this.running) {
      const n = telemetryOf(r.node).length;
      if (!n) continue;
      for (let t = 0; t < n; t++, k++) into[k] = Math.max(into[k], r.engine.telemetry[t]);
      r.engine.clearTelemetry();
    }
  }
  /** As meters, into `into`: each node's channels in plan order, the larger of what `into` holds and the reading. */
  drainPeaks(into) {
    let k = 0;
    for (const r of this.running) {
      for (const p of r.peaks) {
        into[k] = Math.max(into[k], p);
        k++;
      }
      r.peaks.fill(0);
    }
  }
  /** A processor's frames. A cabled or tempo-synced parameter steps once per window of MOD_STEP frames counted from
   * the rack's frame 0: a cable gives the window its sum at the frame before the window, the tempo its value at the
   * window's first frame. Why windows on the rack's frames, valued from before the window: both are known when the
   * window starts, whatever block it starts in, so any block split renders the same samples. */
  runEngine(r, frames, spans) {
    const engine = r.engine, sync = r.node.processor.sync, stepped = r.mods.size > 0 || sync.length > 0, ins = engine.inputs.length;
    for (let at = 0, n = 0; at < frames; at += n) {
      const frame = this.position + at, into = frame % MOD_STEP;
      n = Math.min(stepped ? MOD_STEP - into : engine.block, frames - at, engine.block);
      if (stepped && into === 0) for (const [param, m] of r.mods) engine.modulation(param, at > 0 ? m.sum[at - 1] : m.tail);
      if (sync.length && into === 0) {
        const span = spans.find((s) => frame < s.frame + s.frames) ?? spans[spans.length - 1];
        const bpm = span.tempo.bpmAt(this.clock.beatAt(span, frame));
        sync.forEach(([id, beats, hz], k) => {
          const value = hz ? bpm / (60 * beats) : 60 * beats / bpm;
          if (value !== r.synced[k]) engine.set(id, r.synced[k] = value);
        });
      }
      for (let c = 0; c < ins; c++) engine.inputs[c].set(this.staging[c].subarray(at, at + n));
      engine.process(n);
      for (let c = 0; c < r.node.outs; c++) r.out[c].set(engine.outputs[c].subarray(0, n), at);
    }
    for (const m of r.mods.values()) m.tail = m.sum[frames - 1];
  }
  /** Crossfades a processor's output with its input delayed by its latency, so bypass keeps the timeline, along a 5 ms
   * smoothstep: on tests/click.ts's measure a linear crossfade from a 440 Hz shift of a 220 Hz tone to the tone scored
   * 3.49, over the limit of 3. */
  mixBypass(r, frames) {
    const b = r.bypass, dry = this.dry, step = 1 / (BYPASS_FADE * this.sampleRate);
    for (const x of dry) x.fill(0, 0, frames);
    if (r.node.ins > 0) b.dry.pass(this.staging, dry, r.node.ins === 1 ? [0, 0] : [0, 1], [0, 1], frames, 1);
    if (b.share === 0 && b.target === 0 && !b.queue.length) return;
    for (let i = 0; i < frames; i++) {
      while (b.queue.length && b.queue[0].frame <= this.position + i) b.target = b.queue.shift().on ? 1 : 0;
      if (b.share !== b.target) b.share = b.target > b.share ? Math.min(b.target, b.share + step) : Math.max(b.target, b.share - step);
      const share = b.share * b.share * (3 - 2 * b.share);
      for (let c = 0; c < r.node.outs; c++) r.out[c][i] = b.share === 1 ? dry[c][i] : (1 - share) * r.out[c][i] + share * dry[c][i];
    }
  }
  /** A curve node, frame by frame: a swapped-in curve takes over on its frame (under a fade, the old curve's value
   * shares the output linearly), a trigger restarts a free or one-shot phase, and the phase gives the value: in project
   * mode from the playhead, as curveSignal computes it, otherwise from the node's own phase, which advances by the
   * current curve's rate (a rate in beats at each frame's tempo); a one-shot holds its end value from phase 1 on. */
  runCurve(r, spans, frames) {
    const oneshot = r.node.sync === "oneshot";
    let span = 0;
    for (let i = 0; i < frames; i++) {
      const frame = this.position + i;
      while (r.swaps.length && r.swaps[0].frame <= frame) {
        const s2 = r.swaps.shift();
        r.fadeFrom = s2.fade > 0 ? r.baked : null;
        r.fadeLeft = r.fadeTotal = s2.fade;
        r.baked = s2.baked;
      }
      while (r.triggers.length && r.triggers[0] <= frame) {
        r.triggers.shift();
        r.phase = 0;
        r.fired = true;
      }
      while (frame >= spans[span].frame + spans[span].frames) span++;
      const s = spans[span];
      let left = this.curveValue(r, r.baked, s, frame, false), right = this.curveValue(r, r.baked, s, frame, true);
      if (r.fadeFrom) {
        const share = (r.fadeTotal - r.fadeLeft + 1) / (r.fadeTotal + 1);
        left = share * left + (1 - share) * this.curveValue(r, r.fadeFrom, s, frame, false);
        right = share * right + (1 - share) * this.curveValue(r, r.fadeFrom, s, frame, true);
        if (--r.fadeLeft === 0) r.fadeFrom = null;
      }
      r.out[0][i] = left;
      r.out[1][i] = right;
      if (r.node.sync === "project") continue;
      const { rate } = r.baked.curve;
      r.phase += "hz" in rate ? rate.hz / this.sampleRate : s.tempo.bpmAt(this.clock.beatAt(s, frame)) / (60 * rate.beats * this.sampleRate);
      if (!oneshot) r.phase -= Math.floor(r.phase);
    }
  }
  /** Curve `b`'s value at `frame` for this node's sync mode; `right` adds the stereo phase (not in one-shot mode). */
  curveValue(r, b, s, frame, right) {
    const c = b.curve, shift = (c.phase ?? 0) + (right ? c.stereoPhase ?? 0 : 0);
    if (r.node.sync === "project") {
      const seconds = s.playing ? s.seconds + (frame - s.anchor) / s.sampleRate : s.tempo.secondsAt(s.from);
      const cycles = "beats" in c.rate ? (s.playing ? s.tempo.beatAt(seconds) : s.from) / c.rate.beats : seconds * c.rate.hz;
      return lookupCurve(b, cycles + shift);
    }
    if (r.node.sync === "oneshot") return !r.fired ? lookupCurve(b, 0) : r.phase >= 1 ? b.table[b.table.length - 1] : lookupCurve(b, r.phase);
    return lookupCurve(b, r.phase + shift);
  }
  /** A midi node: its messages applied on their frames, its four values held between them. */
  runMidi(r, frames) {
    const midi = r.midi, values = midi.values, end = this.position + frames;
    let at = 0;
    while (at < frames) {
      while (r.messages.length && r.messages[0].frame <= this.position + at) {
        const m = r.messages.shift();
        if (m.data) midi.message(m.data);
        else midi.release();
      }
      const next = Math.min(frames, (r.messages[0]?.frame ?? end) - this.position);
      for (let c = 0; c < 4; c++) r.out[c].fill(values[c], at, next);
      at = next;
    }
  }
  /** A gain node: a base event starts a smoothstep glide (3u^2 - 2u^3) from the gain it finds, its first step on the
   * event's frame and its last exactly on the target; cables add their modulation in the gain's range on top. Why a
   * smoothstep rather than a linear ramp: on tests/click.ts's measure a linear 5 ms ramp's corners score 4.2, over the
   * limit of 3, a smoothstep 1.1 (a step 966). */
  runGain(r, frames) {
    const [left, right] = this.staging, m = r.mods.get(0), glide = r.node.glide ?? 0;
    for (let i = 0; i < frames; i++) {
      while (r.queue.length && r.queue[0].frame <= this.position + i) {
        [r.from, r.target, r.done] = [r.base, r.queue.shift().value, 0];
        if (glide === 0) r.base = r.target;
      }
      if (glide > 0 && r.base !== r.target) {
        const u = ++r.done / glide;
        r.base = u >= 1 ? r.target : r.from + (r.target - r.from) * u * u * (3 - 2 * u);
      }
      const g = m ? modulated(m.range, r.base, m.sum[i]) : r.base;
      r.out[0][i] = left[i] * g;
      r.out[1][i] = right[i] * g;
    }
  }
}
const REPLACE_FADE = 0.02;
class RackSlot {
  /** The revision of the newest rack scheduled: 0 for the first, one more per accepted replacement. */
  revision = 0;
  /** The revision of the rack playing now. */
  playing = 0;
  current;
  clock;
  scratch;
  /** The rack giving way, and the fade's frames done and in all. */
  fading = null;
  /** Built racks waiting for their frame, in swap order. */
  waiting = [];
  preparing = null;
  constructor(rack) {
    this.current = rack;
    this.clock = rack.clock;
    this.scratch = [new Float32Array(rack.maxBlockFrames), new Float32Array(rack.maxBlockFrames)];
  }
  /** The next program frame the slot plays. */
  get position() {
    return this.clock.position;
  }
  /** The newest rack scheduled: the one `enqueue` addresses. */
  get rack() {
    return this.waiting[this.waiting.length - 1]?.rack ?? this.current;
  }
  /** Queues events for the newest rack scheduled (PreparedRack.enqueue). */
  enqueue(events) {
    return this.rack.enqueue(events);
  }
  /** Starts replacing the rack: `reply` is called once, at once on a refusal (a revision other than the slot's, a
   * replacement already being built, a plan for another sample rate or block size), otherwise from processInto when
   * the new rack is built and its events are queued, or refused. */
  replace(plan, options, reply) {
    const refuse = (error) => reply({ ok: false, revision: this.revision, ...error === void 0 ? {} : { error } });
    if (options.revision !== this.revision || this.preparing) return refuse();
    const { sampleRate, maxBlockFrames } = this.current;
    if (plan.sampleRate !== sampleRate || plan.maxBlockFrames !== maxBlockFrames) return refuse(`rack: a replacement needs sample rate ${sampleRate} and blocks of ${maxBlockFrames} frames`);
    const fade = options.fade ?? REPLACE_FADE;
    if (!(Number.isFinite(fade) && fade >= 0 && fade <= 1)) return refuse(`rack: replacement fade ${fade} outside 0 to 1 s`);
    if (options.frame !== void 0 && !Number.isFinite(options.frame)) return refuse(`rack: replacement frame ${options.frame} is not finite`);
    try {
      const tempo = options.tempo ? new TempoMap(options.tempo) : null;
      this.preparing = { rack: rackInternals.shell(plan, this.clock), ...options.frame === void 0 ? {} : { frame: options.frame }, fade: Math.round(fade * sampleRate), events: options.events ?? [], tempo, reply };
    } catch (e) {
      refuse(e instanceof Error ? e.message : String(e));
    }
  }
  /** PreparedRack.processInto for the rack playing, swapping and crossfading on the frames due, then one step of a
   * replacement's build. */
  processInto(input, output, frames) {
    if (!(Number.isInteger(frames) && frames >= 1 && frames <= this.current.maxBlockFrames)) fail(`frames ${frames} outside 1 to ${this.current.maxBlockFrames}`);
    for (let at = 0; at < frames; ) {
      const position = this.clock.position;
      while (this.waiting.length && this.waiting[0].frame <= position) {
        const next = this.waiting.shift();
        this.fading = next.fade > 0 ? { rack: this.current, done: 0, total: next.fade } : null;
        this.current = next.rack;
        this.playing = next.revision;
      }
      const fading = this.fading;
      const n = Math.min(frames - at, (this.waiting[0]?.frame ?? Infinity) - position, fading ? fading.total - fading.done : Infinity);
      const ins = at ? input.map((x) => x.subarray(at)) : input, outs = at ? output.map((x) => x.subarray(at)) : output;
      const spans = this.clock.advance(n);
      rackInternals.run(this.current, ins, outs, n, spans);
      if (fading) {
        rackInternals.run(fading.rack, ins, this.scratch, n, spans);
        for (let i = 0; i < n; i++) {
          const u = (fading.done + i + 1) / fading.total, share = u * u * (3 - 2 * u);
          for (let c = 0; c < 2; c++) outs[c][i] = (1 - share) * this.scratch[c][i] + share * outs[c][i];
        }
        fading.done += n;
        if (fading.done === fading.total) this.fading = null;
      }
      at += n;
    }
    this.prepareStep();
  }
  /** PreparedRack.meters of the rack playing. */
  meters() {
    return this.current.meters();
  }
  /** PreparedRack.drainPeaks of the rack playing. */
  drainPeaks(into) {
    this.current.drainPeaks(into);
  }
  /** PreparedRack.telemetry of the rack playing. */
  telemetry() {
    return this.current.telemetry();
  }
  /** PreparedRack.drainTelemetry of the rack playing. */
  drainTelemetry(into) {
    this.current.drainTelemetry(into);
  }
  /** One engine of the replacement being built; when it is complete, its frame is fixed and its events queued. */
  prepareStep() {
    const p = this.preparing;
    if (!p || !rackInternals.build(p.rack)) return;
    this.preparing = null;
    const now = this.clock.position, last = this.waiting[this.waiting.length - 1];
    const free = last ? last.frame + last.fade : this.fading ? now + this.fading.total - this.fading.done : now;
    const frame = Math.max(now, free, p.frame === void 0 ? now : Math.round(p.frame));
    rackInternals.start(p.rack, frame);
    try {
      if (!p.rack.enqueue(p.events)) return p.reply({ ok: false, revision: this.revision, error: "rack: too many events for one node queue" });
    } catch (e) {
      return p.reply({ ok: false, revision: this.revision, error: e instanceof Error ? e.message : String(e) });
    }
    if (p.tempo) this.clock.schedule({ frame, kind: "tempo", tempo: p.tempo });
    this.waiting.push({ rack: p.rack, frame, fade: p.fade, revision: ++this.revision });
    p.reply({ ok: true, revision: this.revision, frame });
  }
}
async function renderRack(doc, options) {
  const rack = await PreparedRack.prepare(doc, options);
  const input = options.input ?? [];
  const length = input[0]?.length ?? options.frames ?? 0;
  if (input.length && (input.length !== 2 || input[1].length !== length)) fail("input needs two channels of equal length");
  const latency = rack.outputLatencyFrames, total = length + Math.round(Math.max(0, options.tail ?? 0) * options.sampleRate);
  if (options.events && !rack.enqueue(options.events)) fail("too many events for one node queue");
  const out = [new Float32Array(total + latency), new Float32Array(total + latency)];
  const block = rack.maxBlockFrames, inBlock = [new Float32Array(block), new Float32Array(block)], outBlock = [new Float32Array(block), new Float32Array(block)];
  for (let at = 0; at < total + latency; at += block) {
    const n = Math.min(block, total + latency - at);
    for (let c = 0; c < 2; c++) {
      inBlock[c].fill(0);
      if (input[c] && at < length) inBlock[c].set(input[c].subarray(at, Math.min(length, at + n)));
    }
    rack.processInto(inBlock, outBlock, n);
    for (let c = 0; c < 2; c++) out[c].set(outBlock[c].subarray(0, n), at);
  }
  return out.map((x) => x.slice(latency));
}

export { MIDI_CONTROL_OUTPUTS as M, PreparedRack as P, RACK_INPUT as R, TempoMap as T, MeterMap as a, bakeCurve as b, compileRack as c, MidiControl as d, MusicalClock as e, RACK_OUTPUT as f, RackSlot as g, checkCurve as h, checkSteps as i, curveSignal as j, draw as k, evaluateCurve as l, meterChannels as m, lookupCurve as n, stepSignal as o, renderRack as r, stepLevel as s, telemetryOf as t };
