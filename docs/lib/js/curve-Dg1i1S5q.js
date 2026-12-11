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
function curveShape(curve, maxError = 1e-3) {
  return powerPoints(curve, maxError, 100, 20, true, "curveShape");
}
function powerPoints(curve, maxError, limit, maxPower, smoothing, name) {
  if (curve.domain !== "unipolar") throw new RangeError(`${name}: the modules play unipolar curves`);
  const { points } = curve, n = points.length;
  const smooth = smoothing && points.some((p) => p.segment === "power" && p.smooth) && points.every((p) => p.segment === "hold" || p.segment === "cubic" || p.segment === "power" && p.smooth);
  const ease = (t) => smooth ? (1 - Math.cos(Math.PI * t)) / 2 : t;
  const main = [], wrap = [];
  const put = (x, y, power) => (x >= 1 && n > 0 ? wrap : main).push({ x: x >= 1 ? x - 1 : x, y, power });
  const full = () => new RangeError(`${name}: the curve needs more than ${limit} points at this error`);
  for (let i = 0; i < n; i++) {
    const a = points[i], x0 = a.x, x1 = endX(points, i), b = endPoint(points, i);
    if (x1 === x0 || a.segment === "line" || a.segment === "power" && !!a.smooth === smooth && Math.abs(a.power ?? 0) <= maxPower) {
      put(x0, a.y, a.segment === "power" ? a.power ?? 0 : 0);
      continue;
    }
    if (a.segment === "hold") {
      put(x0, a.y, 0);
      if (b.y !== a.y) put(x1, a.y, 0);
      continue;
    }
    const value = (x) => segmentValue(points, i, (x - x0) / (x1 - x0)), starts = [];
    const split = (xa, xb, depth) => {
      const ya = value(xa), yb = value(xb);
      let worst = 0;
      for (let j = 1; j < 10; j++) worst = Math.max(worst, Math.abs(ya + (yb - ya) * ease(j / 10) - value(xa + (xb - xa) * j / 10)));
      if (worst <= maxError || depth >= 16) return void starts.push(xa);
      split(xa, (xa + xb) / 2, depth + 1);
      split((xa + xb) / 2, xb, depth + 1);
    };
    split(x0, x1, 0);
    if (main.length + wrap.length + starts.length > limit) throw full();
    for (const x of starts) put(x, value(x), 0);
  }
  const out = [...wrap, ...main];
  if (out.length > limit) throw full();
  return { points: out.map((p) => ({ x: Math.min(1, Math.max(0, p.x)), y: p.y, power: p.power })), smooth };
}
function envelopeCurve({ loop, points }) {
  if (!(loop > 0) || points.length < 1 || points.length > 16) throw new RangeError("envelopeCurve: a loop above 0 and 1 to 16 points");
  const at = [];
  points.forEach((p, i) => at.push(Math.min(Math.max(p.time, i ? at[i - 1] : p.time), loop)));
  return checkCurve({
    format: "defuss-curve",
    version: 1,
    domain: "unipolar",
    rate: { beats: loop },
    points: points.flatMap((p, i) => {
      if (i > 0 && i + 1 < points.length && at[i - 1] === at[i] && at[i + 1] === at[i]) return [];
      const c = p.curve ?? 0;
      return [{ id: `p${i + 1}`, x: at[i] / loop, y: p.value, segment: "power", power: c === 0 ? 0 : -8 * c }];
    })
  });
}
function envelopeOf(curve, maxError = 1e-3) {
  if (!("beats" in curve.rate)) throw new RangeError("envelopeOf: the envelope runs in beats");
  const loop = curve.rate.beats, { points } = powerPoints(curve, maxError, 16, 8, false, "envelopeOf");
  return { loop, points: points.map((p) => ({ time: p.x * loop, value: p.y, curve: p.power === 0 ? 0 : -p.power / 8 })) };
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

export { curveShape as a, bakeCurve as b, checkCurve as c, curveSignal as d, envelopeCurve as e, envelopeOf as f, evaluateCurve as g, lookupCurve as l };
