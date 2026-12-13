// src/pack.ts
var alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
function bytes(s) {
  if (s.length % 4)
    throw Error("Invalid base64 length");
  const end = s.length - (s.endsWith("==") ? 2 : s.endsWith("=") ? 1 : 0);
  const out = new Uint8Array(Math.floor(end * 6 / 8));
  let bits = 0, value = 0, j = 0;
  for (let i = 0;i < end; i++) {
    const n = alphabet.indexOf(s[i]);
    if (n < 0)
      throw Error("Invalid base64 character");
    value = value << 6 | n;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[j++] = value >> bits & 255;
    }
  }
  return out;
}
var recordName = (r) => Array.from(r.subarray(0, 10), (b) => b >= 32 && b < 127 ? String.fromCharCode(b) : " ").join("").trimEnd();
var nameOf = (s) => recordName(bytes(s));
function integer(x, low, high) {
  return Number.isSafeInteger(x) && x >= low && x <= high;
}
function readPack(buffer) {
  const view = new DataView(buffer);
  if (buffer.byteLength < 8 || view.getUint32(0) !== 1145919281)
    throw Error("Expected DMW1 pack");
  const length = view.getUint32(4, true), start = 8 + Math.ceil(length / 4) * 4;
  if (start > buffer.byteLength || (buffer.byteLength - start) % 2)
    throw Error("Truncated pack");
  const meta = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 8, length)));
  if (meta.version !== 1 || !Array.isArray(meta.samples) || !Array.isArray(meta.banks) || !meta.sounds)
    throw Error("Invalid pack directory");
  const pcm = new Int16Array(buffer, start);
  for (const s of meta.samples) {
    if (!integer(s.channels, 1, 2) || !integer(s.frames, 1, 1073741823) || !integer(s.rate, 8000, 384000) || !integer(s.offset, 0, pcm.length - s.frames * s.channels))
      throw Error("Sample outside pack");
  }
  for (const zones of Object.values(meta.sounds))
    for (const z of zones) {
      const s = meta.samples[z.sample];
      if (!s || !integer(z.sample, 0, meta.samples.length - 1) || !integer(z.root, 0, 127) || !integer(z.lo, 0, z.hi) || !integer(z.hi, 0, 127) || !integer(z.velLo ?? 1, 1, z.velHi ?? 127) || !integer(z.velHi ?? 127, 1, 127) || !integer(z.start ?? 0, 0, s.frames - 1) || !Number.isFinite(z.gain ?? 1) || Math.abs(z.tune ?? 0) > 2400 || !Number.isFinite(z.tune ?? 0))
        throw Error("Invalid sample zone");
      if (z.loopStart !== undefined || z.loopEnd !== undefined) {
        if (!integer(z.loopStart, 0, s.frames - 1) || !integer(z.loopEnd, z.loopStart + 1, s.frames) || (z.start ?? 0) >= z.loopEnd)
          throw Error("Invalid forward loop");
      }
    }
  for (const b of meta.banks) {
    if (!["lm1", "lm1-card", "i3"].includes(b.model))
      throw Error("Unknown bank model");
    if (b.programs.some((x) => bytes(x).length !== (b.model === "i3" ? 164 : 143)) || b.combis.some((x) => bytes(x).length !== 124) || b.globalData && bytes(b.globalData).length !== 861)
      throw Error("Invalid bank record size");
  }
  return { meta, pcm };
}
function layerPatches(baseBuffer, patchBuffer) {
  const base = readPack(baseBuffer), patch = readPack(patchBuffer);
  if (patch.pcm.length || Object.keys(patch.meta.sounds).length)
    throw Error("Expected PCM-free patch overlay");
  const uniqueBanks = new Map(base.meta.banks.map((b) => [b.id, b]));
  for (const b of patch.meta.banks)
    uniqueBanks.set(b.id, b);
  const meta = {
    ...base.meta,
    label: "Supplied patches · libre PCM",
    banks: [...uniqueBanks.values()],
    foreign: [...base.meta.foreign, ...patch.meta.foreign],
    i3Map: patch.meta.i3Map ?? base.meta.i3Map,
    provenance: "Base sample set: " + base.meta.provenance + "; patches: " + patch.meta.provenance,
    patchSources: patch.meta.sources ?? []
  };
  const json = new TextEncoder().encode(JSON.stringify(meta)), start = 8 + Math.ceil(json.length / 4) * 4;
  const result = new ArrayBuffer(start + base.pcm.byteLength), v = new DataView(result);
  v.setUint32(0, 1145919281);
  v.setUint32(4, json.length, true);
  new Uint8Array(result, 8, json.length).set(json);
  new Int16Array(result, start).set(base.pcm);
  return result;
}
// src/lm1/program.ts
var clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
var signed = (n) => n << 24 >> 24;
var THRU = 33;
var effectId = (pattern) => pattern < THRU ? pattern + 1 : 0;
var dry = () => {
  const r = new Uint8Array(25);
  r[0] = r[1] = THRU;
  return effects(r, 0);
};
function effects(r, o) {
  const enable = r[o + 8];
  const slot = (i) => ({ id: effectId(r[o + i]), mix: [
    enable & 1 << 2 * i ? clamp(r[o + 2 + 2 * i] / 100, 0, 1) : 0,
    enable & 2 << 2 * i ? clamp(r[o + 3 + 2 * i] / 100, 0, 1) : 0
  ], data: r.slice(o + 9 + i * 8, o + 17 + i * 8) });
  return { slots: [slot(0), slot(1)], serial: !!(enable & 16), returns: [r[o + 6], r[o + 7]] };
}
function normalizeI3(b, map) {
  const r = new Uint8Array(143);
  r.set(b.slice(0, 12));
  r[12] = map[b[12] + 256 * b[13]] ?? 255;
  r[14] = map[b[15] + 256 * b[16]] ?? 255;
  if (r[10] === 2) {
    const kit = b[12] + 256 * b[13];
    r[12] = kit < 4 ? kit : kit === 8 ? 0 : kit % 4;
  }
  [13, 15, 16, 17, 18].forEach((to, i) => r[to] = b[[14, 17, 18, 19, 20][i]]);
  r[19] = b[41] & 131 | 96;
  r[20] = b[42];
  r[21] = b[43];
  r[22] = b[45];
  r.set(b.slice(29, 33), 23);
  r[27] = b[33];
  r[28] = b[47];
  r[29] = b[34];
  r[30] = b[35];
  r[31] = b[36];
  r[32] = b[37];
  r[33] = b[38];
  r[34] = b[48];
  r[36] = b[39];
  for (let i = 0;i < 2; i++) {
    const o = 40 * i, from = 47 * i;
    r.set(b.slice(21, 29), o + 63);
    r.set(b.slice(50 + from, 82 + from), o + 71);
  }
  r[38] = r[39] = THRU;
  return r;
}
function programData(bank, slot, map = {}) {
  if (!bank.programs[slot])
    throw Error("Unknown program slot " + slot);
  const b = bytes(bank.programs[slot]);
  return bank.model === "i3" ? normalizeI3(b, map) : b;
}
function soundFor(r, osc, card) {
  const index = r[12 + 2 * osc];
  return card && index < 100 && r[11] & (osc ? 64 : 16) ? index + 100 : index;
}
function timbres(raw, channel) {
  const type = raw[10], count = type === 4 ? 8 : type === 0 ? 1 : 2, result = [];
  for (let i = 0;i < count; i++) {
    const o = 36 + i * 11;
    if (type === 4 && raw[o + 10] & 16)
      continue;
    result.push({
      slot: raw[o],
      volume: raw[o + 1] / 99,
      pan: raw[o + 4] & 15,
      transpose: signed(raw[o + 2]),
      fine: signed(raw[o + 3]),
      lo: raw[o + 6],
      hi: raw[o + 5],
      minVel: raw[o + 8],
      maxVel: raw[o + 7],
      channel: type === 4 ? raw[o + 10] & 15 : channel,
      group: i,
      instrumentPan: !!(raw[o + 4] & 128),
      filter: raw[o + 9]
    });
  }
  return result;
}
function drumHit(global, kit, note) {
  if (!global)
    return;
  const start = 21 + kit % 4 * 210;
  let best = -1, top = 128;
  for (let i = 0;i < 30; i++) {
    const o = start + i * 7, key = global[o + 1];
    if (global[o] && key >= note && key < top) {
      best = o;
      top = key;
    }
  }
  if (best < 0)
    return;
  return {
    sound: "drum:" + global[best],
    pan: global[best + 2],
    semitones: note - top + signed(global[best + 3]) * 0.1,
    gain: clamp(1 + signed(global[best + 4]) / 60, 0, 2),
    decay: signed(global[best + 5])
  };
}
var majorRatios = [1, 16 / 15, 9 / 8, 6 / 5, 5 / 4, 4 / 3, 45 / 32, 3 / 2, 8 / 5, 5 / 3, 9 / 5, 15 / 8];
var minorRatios = [1, 16 / 15, 9 / 8, 6 / 5, 5 / 4, 4 / 3, 45 / 32, 3 / 2, 8 / 5, 5 / 3, 16 / 9, 15 / 8];
function scaleCents(global, key, strike) {
  if (!global)
    return 0;
  const type = global[5];
  if (type === 4)
    return clamp(signed(global[7 + key % 12]), -50, 50);
  if (type === 2 || type === 3) {
    const pos = (key - global[6] % 12 + 12) % 12;
    return 1200 * Math.log2((type === 2 ? majorRatios : minorRatios)[pos]) - 100 * pos;
  }
  if (type === 1) {
    let v = Math.imul(strike + key * 193, 73244475);
    v = Math.imul(v ^ v >>> 16, 73244475);
    return ((v >>> 0) / 4294967295 - 0.5) * 10;
  }
  return 0;
}
var CUTOFF_PER_SEMITONE = 99 / 120;
var egTime = (x) => x <= 0 ? 0 : 0.0023 * (2 ** (x / 8.9) - 1);
var pitchLevel = (v) => signed(v) * 12 / 99;
var lfoRate = (x) => 0.08 * 2 ** (x / 12);
function timeTracking(raw, o, k, vel, stage, amp) {
  const at = amp ? 101 : 99, base = amp ? 90 : 75, center = raw[(amp ? 87 : 72) + o];
  let exponent = 0;
  for (let j = 0;j < 2; j++) {
    const mask = raw[at + o + j];
    if (mask & 1 << stage) {
      const x = j ? (vel - 64) / 63 : (k - center) / 48;
      exponent += x * (mask & 16 << stage ? 1 : -1) * raw[base + o + j] / 32;
    }
  }
  return 2 ** clamp(exponent, -4, 4);
}
function voiceParams(raw, osc, z, s, rate, key, vel, pan, level, fine, drumSemis, drumDecay = 0) {
  const p = new Float32Array(56), o = osc * 40, v = vel / 127, panPos = clamp(pan / 10, 0, 1);
  p[0] = z.start ?? 0;
  p[1] = z.loopStart ?? 0;
  p[2] = z.loopEnd ?? 0;
  const semi = (z.fixed ? 0 : key - z.root) + 12 * signed(raw[13 + osc * 2]) + osc * signed(raw[16]) + drumSemis;
  p[3] = s.rate / rate * 2 ** ((semi + ((z.tune ?? 0) + osc * signed(raw[17]) + fine) / 100) / 12);
  const sensitivity = signed(raw[89 + o]) / 99;
  const velocityGain = sensitivity >= 0 ? 1 - sensitivity * (1 - v) : 1 + sensitivity * v;
  p[4] = level * (z.gain ?? 1) * Math.min(99, raw[86 + o] * 2 ** clamp(signed(raw[88 + o]) * (key - raw[87 + o]) / (99 * 48), -4, 2)) / 99 * velocityGain;
  p[5] = pan > 10 ? pan === 13 ? 0 : pan === 12 ? 0.707 : 1 : Math.cos(panPos * Math.PI / 2);
  p[6] = pan > 10 ? pan === 11 ? 0 : pan === 12 ? 0.707 : 1 : Math.sin(panPos * Math.PI / 2);
  p[7] = pan > 10 ? 2 : 0;
  p[8] = osc ? egTime(raw[18]) : 0;
  p[9] = raw[11] & 2;
  for (let j = 0;j < 4; j++) {
    p[10 + 2 * j] = egTime(clamp(raw[92 + o + 2 * j] + (j === 1 ? drumDecay : 0), 0, 99)) * timeTracking(raw, o, key, vel, j, true);
    p[11 + 2 * j] = j < 3 ? raw[93 + o + 2 * j] / 99 : 0;
    p[18 + 2 * j] = egTime(raw[78 + o + 2 * j]) * timeTracking(raw, o, key, vel, j, false);
    p[19 + 2 * j] = signed(raw[79 + o + 2 * j]) / 99;
  }
  const pitchScale = 1 + signed(raw[70 + o]) / 99 * (v - 1), pt = 2 ** ((0.5 - v) * signed(raw[69 + o]) / 32);
  p[26] = pitchLevel(raw[63 + o]) * pitchScale;
  p.set([
    egTime(raw[64 + o]) * pt,
    pitchLevel(raw[65 + o]) * pitchScale,
    egTime(raw[66 + o]) * pt,
    0,
    0,
    0,
    egTime(raw[67 + o]) * pt,
    pitchLevel(raw[68 + o]) * pitchScale
  ], 27);
  p[35] = raw[71 + o] + (1 + 2 * signed(raw[73 + o]) / 99) * (key - raw[72 + o]) * CUTOFF_PER_SEMITONE;
  p[36] = raw[74 + o] * (1 + (v - 1) * signed(raw[77 + o]) / 99);
  const enabled = 32 << osc;
  p.set([
    raw[19] & 3,
    lfoRate(raw[20]),
    egTime(raw[21]),
    raw[19] & enabled ? raw[22] * 0.065 : 0,
    raw[23] & 3,
    lfoRate(raw[24]),
    egTime(raw[25]),
    raw[23] & enabled ? raw[26] * 0.48 : 0,
    signed(raw[32]),
    signed(raw[27]),
    signed(raw[29]),
    signed(raw[31]) / 99,
    raw[28] * 0.06,
    raw[30] * 0.5,
    raw[34] * 0.08,
    raw[36] * 0.45,
    signed(raw[33]),
    raw[19] & 128,
    raw[23] & 128
  ], 37);
  return p;
}

// src/lm1/effects.ts
var effectNames = [
  "Dry",
  "Hall 1",
  "Hall 2",
  "Hall 3",
  "Room 1",
  "Room 2",
  "Live stage",
  "Early reflections 1",
  "Early reflections 2",
  "Early reflections 3",
  "Stereo delay",
  "Cross delay",
  "Stereo chorus 1",
  "Stereo chorus 2",
  "Flanger 1",
  "Flanger 2",
  "Phaser 1",
  "Phaser 2",
  "Tremolo 1",
  "Tremolo 2",
  "Three-band EQ",
  "Overdrive",
  "Distortion",
  "Exciter",
  "Symphonic ensemble",
  "Rotary speaker",
  "Delay / hall",
  "Delay / room",
  "Delay / early reflections",
  "Delay / delay",
  "Delay / chorus",
  "Delay / flanger",
  "Delay / phaser",
  "Delay / tremolo"
];

class Line {
  data;
  pos = 0;
  constructor(size) {
    this.data = new Float32Array(Math.max(3, Math.ceil(size) + 2));
  }
  read(delay) {
    const len = this.data.length;
    let at = this.pos - clamp(delay, 1, len - 2);
    if (at < 0)
      at += len;
    const whole = Math.floor(at), i = whole % len, f = at - whole;
    return this.data[i] + (this.data[(i + 1) % len] - this.data[i]) * f;
  }
  write(x) {
    this.data[this.pos] = x;
    if (++this.pos === this.data.length)
      this.pos = 0;
  }
}

class Network {
  lines;
  lengths;
  damp = new Float64Array(4);
  gains;
  smooth;
  constructor(rate, size, rt, damping) {
    this.lengths = [0.0311, 0.0377, 0.0437, 0.0529].map((t) => Math.max(3, Math.round(t * size * rate)));
    this.lines = this.lengths.map((n) => new Line(n));
    this.gains = this.lengths.map((n) => Math.exp(-6.907755 * n / (rate * rt)));
    this.smooth = 1 - Math.exp(-2 * Math.PI * (1700 + (1 - damping) * 10500) / rate);
  }
  tick(x, side) {
    let sum = 0;
    for (let i = 0;i < 4; i++) {
      const y = this.lines[i].read(this.lengths[i]);
      this.damp[i] += this.smooth * (y - this.damp[i]);
      sum += this.damp[i];
    }
    for (let i = 0;i < 4; i++)
      this.lines[i].write(x * (i & 1 ? -0.53 : 0.65) + this.gains[i] * (sum * 0.5 - this.damp[i]));
    return 0.48 * (this.damp[side] + this.damp[2] - this.damp[3]);
  }
}

class Unit {
  id;
  d;
  line;
  net;
  state = new Float64Array(6);
  rate;
  side;
  echo = 0;
  phase;
  speed;
  smooth = 0;
  low = 0;
  mid = 0;
  feedback = 0;
  lcoef;
  hcoef;
  bassGain;
  trebleGain;
  eqB0 = 1;
  eqB1 = 0;
  eqB2 = 0;
  eqA1 = 0;
  eqA2 = 0;
  eqZ1 = 0;
  eqZ2 = 0;
  constructor(id, d, rate, side) {
    this.id = id;
    this.d = d;
    this.rate = rate;
    this.side = side;
    this.line = new Line(rate * (id >= 7 && id <= 9 ? 1.02 : id === 10 || id === 11 || id <= 6 ? 0.86 : 0.09));
    this.phase = side && d[2] & 2 ? Math.PI : 0;
    const speed = d[1] ?? 0;
    this.speed = 2 * Math.PI / rate * (speed < 100 ? 0.03 * (speed + 1) : speed < 200 ? 3.1 + (speed - 100) * 0.1 : 14 + speed - 200);
    if (id === 24)
      this.speed = 2 * Math.PI * 0.72 / rate;
    if (id === 25)
      this.speed = 2 * Math.PI * (0.7 + clamp(d[0] / 99, 0, 1) * 5.4) * 2 ** (signed(d[2]) / 24) / rate;
    if (id >= 1 && id <= 6)
      this.net = new Network(rate, [1, 1.04, 1.13, 1.31, 0.65, 0.79, 0.92][id] * (side ? 1.037 : 1), clamp(0.2 + 0.1 * d[0], 0.2, 9.9), clamp(d[2] / 99, 0, 1));
    const lows = id === 20 ? [250, 500, 1000][d[4]] ?? 500 : 360;
    const highs = id === 20 ? [1000, 2000, 4000][d[5]] ?? 2000 : 3200;
    const eqBoth = id <= 15 || id === 18 || id === 19 || id === 20 || id === 21 || id === 23;
    this.trebleGain = eqBoth ? 10 ** (clamp(signed(d[6]), -12, 12) / 20) : 1;
    this.bassGain = eqBoth || id === 22 ? 10 ** (clamp(signed(d[7]), -12, 12) / 20) : 1;
    if (id === 20 || id === 21) {
      const mid = [500, 1000, 2000][d[0]] ?? 1000;
      const w = 2 * Math.PI * mid / rate, alpha = Math.sin(w) / Math.SQRT2;
      const A = 10 ** (clamp(signed(d[1]), -12, 12) / 40), a0 = 1 + alpha / A;
      this.eqB0 = (1 + alpha * A) / a0;
      this.eqB1 = -2 * Math.cos(w) / a0;
      this.eqB2 = (1 - alpha * A) / a0;
      this.eqA1 = this.eqB1;
      this.eqA2 = (1 - alpha / A) / a0;
    }
    this.lcoef = 1 - Math.exp(-2 * Math.PI * lows / rate);
    this.hcoef = 1 - Math.exp(-2 * Math.PI * highs / rate);
  }
  process(x, otherDelay) {
    const id = this.id, d = this.d, rate = this.rate;
    if (id === 0 || id > 25)
      return x;
    let y = x;
    this.phase += this.speed;
    if (this.phase > 2 * Math.PI)
      this.phase -= 2 * Math.PI;
    const phi = this.phase, tri = 2 / Math.PI * Math.asin(Math.sin(phi));
    const mod = d[2] & 1 ? tri : Math.sin(phi);
    if (id <= 6) {
      const pre = rate * 0.001 * d[3], source = pre > 0 ? this.line.read(pre) : x;
      const early = this.line.read(pre + rate * (this.side ? 0.019 : 0.013));
      this.line.write(x);
      y = this.net.tick(source, this.side) + early * d[4] / 125;
    } else if (id <= 9) {
      const delay = (0.1 + 0.01 * clamp(d[0], 0, 70)) * rate, pre = 0.001 * d[1] * rate;
      y = (pre ? this.line.read(pre) : x) * (id === 9 ? 0.11 : id === 8 ? 0.34 : 0.52);
      for (let j = 1;j <= 7; j++) {
        const spread = (j + (this.side ? 0.11 : 0)) / 7.2;
        const magnitude = id === 8 ? 0.25 : id === 9 ? 0.09 + 0.038 * j : 0.39 / (1 + j * 0.42);
        y += this.line.read(pre + delay * spread) * magnitude * (j % 3 === 0 ? -1 : 1);
      }
      this.line.write(x);
    } else if (id <= 11) {
      const offset = this.side ? 4 : 0;
      const ms = clamp(d[offset] + 256 * d[offset + 1], 0, 500);
      y = ms === 0 ? x : this.line.read(ms * 0.001 * rate);
      this.echo = y;
      const feedback = id === 11 ? otherDelay : y;
      this.smooth += (1 - 0.96 * clamp(d[3] / 99, 0, 1)) * (feedback - this.smooth);
      this.line.write(x + this.smooth * clamp(signed(d[2]) / 100, -0.97, 0.97));
    } else if (id <= 15 || id === 24 || id === 25) {
      const flange = id === 14 || id === 15;
      const depth = d[0] / 99;
      const center = flange ? 0.0006 + 0.000045 * d[4] : id === 25 ? 0.003 : 0.009 + 0.00012 * d[4];
      const width = (flange ? 0.00055 : Math.min(0.005, center * 0.7)) * depth;
      const v = this.line.read(rate * (center + width * mod));
      if (id === 24)
        y = (v + this.line.read(rate * (0.018 + 0.003 * Math.sin(phi * 1.61 + 2)))) * 0.6;
      else if (id === 25)
        y = v * (0.75 + 0.25 * Math.sin(phi + (this.side ? Math.PI : 0)));
      else
        y = v;
      this.line.write(x + (flange ? clamp(signed(d[3]) / 100, -0.96, 0.96) * v : 0));
    } else if (id <= 17) {
      let z = x + this.feedback * clamp(signed(d[3]) / 100, -0.92, 0.92);
      const f = clamp(200 + 24 * d[4] + (1 + mod) * d[0] * 12, 20, rate * 0.38);
      const a = (1 - Math.tan(Math.PI * f / rate)) / (1 + Math.tan(Math.PI * f / rate));
      for (let j = 0;j < (id === 16 ? 4 : 6); j++) {
        const v = -a * z + this.state[j];
        this.state[j] = z + a * v;
        z = v;
      }
      this.feedback = z;
      y = (x + z) * 0.5;
    } else if (id <= 19)
      y = x * (1 - clamp(d[0] / 99, 0, 1) * (0.5 + 0.5 * mod));
    else if (id === 21 || id === 22) {
      const drive = 1 + d[2] * (id === 21 ? 0.09 : 0.27);
      y = Math.tanh(x * drive) * (d[3] / 99);
    } else if (id === 23) {
      this.smooth += 0.1 * (x - this.smooth);
      const high = x - this.smooth;
      y = x + (Math.tanh(high * (3 + d[1])) - high) * signed(d[0]) / 100;
    }
    if (id === 20 || id === 21) {
      const eq = this.eqB0 * y + this.eqZ1;
      this.eqZ1 = this.eqB1 * y - this.eqA1 * eq + this.eqZ2;
      this.eqZ2 = this.eqB2 * y - this.eqA2 * eq;
      y = eq;
    }
    this.low += this.lcoef * (y - this.low);
    this.mid += this.hcoef * (y - this.mid);
    return this.low * this.bassGain + (this.mid - this.low) + (y - this.mid) * this.trebleGain;
  }
}

class Slot {
  units;
  spec;
  left = 0;
  right = 0;
  constructor(s, rate) {
    this.spec = s;
    if (s.id < 26 || s.id > 33)
      this.units = [new Unit(s.id, s.data, rate, 0), new Unit(s.id, s.data, rate, 1)];
    else {
      const second = [1, 4, 7, 10, 12, 14, 16, 18][s.id - 26], p = s.data.slice(4);
      const right = new Uint8Array(8);
      right.set(p);
      if (second === 10) {
        right[4] = p[0];
        right[5] = p[1];
      }
      if (second === 16) {
        right[3] = p[2];
      }
      if (second === 18) {
        right[3] = p[2];
      }
      this.units = [new Unit(10, s.data, rate, 0), new Unit(second, right, rate, 1)];
    }
  }
  tick(l, r) {
    const [u, v] = this.units, fromL = u.echo, fromR = v.echo;
    const wl = u.process(l, fromR), wr = v.process(r, fromL);
    this.left = l + (wl - l) * this.spec.mix[0];
    this.right = r + (wr - r) * this.spec.mix[1];
  }
}

class EffectRack {
  route;
  a;
  b;
  serial;
  gains;
  bypass = false;
  constructor(route, rate) {
    this.route = route;
    this.a = new Slot(route.slots[0], rate);
    this.b = new Slot(route.slots[1], rate);
    this.serial = route.serial;
    this.gains = route.returns.flatMap((n) => n === 0 ? [0, 0] : [clamp((n - 1) / 100, 0, 1), clamp((101 - n) / 100, 0, 1)]);
  }
  process(b, n) {
    const g = this.gains;
    for (let i = 0;i < n; i++) {
      const l = b[0][i], r = b[1][i], c = b[2][i], d = b[3][i];
      if (this.bypass) {
        b[0][i] = l + c * g[0] + d * g[2];
        b[1][i] = r + c * g[1] + d * g[3];
        continue;
      }
      this.a.tick(l, r);
      if (this.serial) {
        this.b.tick(this.a.left + c * g[0] + d * g[2], this.a.right + c * g[1] + d * g[3]);
        b[0][i] = this.b.left;
        b[1][i] = this.b.right;
      } else {
        this.b.tick(c, d);
        b[0][i] = this.a.left + this.b.left * g[0] + this.b.right * g[2];
        b[1][i] = this.a.right + this.b.left * g[1] + this.b.right * g[3];
        b[2][i] = this.b.left;
        b[3][i] = this.b.right;
      }
    }
  }
}

// src/limiter.ts
class Limiter {
  ceiling;
  latency;
  need;
  gains;
  frames;
  recover;
  at = 0;
  released = 1;
  constructor(rate, ceiling = 0.98, releaseSeconds = 0.15) {
    this.ceiling = ceiling;
    const n = Math.max(1, Math.round(rate / 1000));
    this.latency = n - 1;
    this.need = new Float64Array(n).fill(1);
    this.gains = new Float64Array(n).fill(1);
    this.frames = new Float64Array(4 * n);
    this.recover = 1 - Math.exp(-1 / (releaseSeconds * rate));
  }
  push(a, b, c, d, out) {
    const n = this.need.length, i = this.at, f = this.frames;
    const peak = Math.max(Math.abs(a), Math.abs(b), Math.abs(c), Math.abs(d));
    this.need[i] = peak > this.ceiling ? this.ceiling / peak : 1;
    let hold = 1, sum = 0;
    for (let k = 0;k < n; k++)
      if (this.need[k] < hold)
        hold = this.need[k];
    this.released = Math.min(hold, this.released + (1 - this.released) * this.recover);
    this.gains[i] = this.released;
    for (let k = 0;k < n; k++)
      sum += this.gains[k];
    f[4 * i] = a;
    f[4 * i + 1] = b;
    f[4 * i + 2] = c;
    f[4 * i + 3] = d;
    const o = 4 * ((i + 1) % n), g = sum / n;
    out[0] = f[o] * g;
    out[1] = f[o + 1] * g;
    out[2] = f[o + 2] * g;
    out[3] = f[o + 3] * g;
    this.at = (i + 1) % n;
  }
}

// src/loudness.ts
function kWeighting(rate) {
  let K = Math.tan(Math.PI * 1681.974450955533 / rate), Q = 0.7071752369554196;
  const Vh = 10 ** (3.999843853973347 / 20), Vb = Vh ** 0.4996667741545416, a0 = 1 + K / Q + K * K;
  const shelf = [
    (Vh + Vb * K / Q + K * K) / a0,
    2 * (K * K - Vh) / a0,
    (Vh - Vb * K / Q + K * K) / a0,
    2 * (K * K - 1) / a0,
    (1 - K / Q + K * K) / a0
  ];
  K = Math.tan(Math.PI * 38.13547087602444 / rate);
  Q = 0.5003270373238773;
  const a = 1 + K / Q + K * K, highpass = [1, -2, 1, 2 * (K * K - 1) / a, (1 - K / Q + K * K) / a];
  return [shelf, highpass];
}
function momentaryLoudness(channels, rate) {
  const filters = kWeighting(rate), hop = Math.round(rate / 10), blocks = new Float64Array(Math.floor((channels[0]?.length ?? 0) / hop));
  for (const x of channels) {
    let y = Float64Array.from(x);
    for (const [b0, b1, b2, a1, a2] of filters) {
      let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
      for (let i = 0;i < y.length; i++) {
        const v = b0 * y[i] + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
        x2 = x1;
        x1 = y[i];
        y2 = y1;
        y1 = v;
        y[i] = v;
      }
    }
    for (let b = 0;b < blocks.length; b++)
      for (let i = b * hop;i < (b + 1) * hop; i++)
        blocks[b] += y[i] * y[i];
  }
  let loudest = 0;
  for (let b = 0;b + 4 <= blocks.length; b++)
    loudest = Math.max(loudest, (blocks[b] + blocks[b + 1] + blocks[b + 2] + blocks[b + 3]) / (4 * hop));
  return loudest > 0 ? -0.691 + 10 * Math.log10(loudest) : -Infinity;
}

// src/device.ts
var CEILING = 0.98;
var TARGET_LUFS = -14.5;
var REFERENCE_KEYS = [36, 48, 60, 72, 84];
var REFERENCE_VELOCITY = 100;
var REFERENCE_SECONDS = 0.5;
var TRIM_LIMIT = 16;
var basic = (channel) => ({
  slot: 0,
  volume: 1,
  pan: 5,
  transpose: 0,
  fine: 0,
  lo: 0,
  hi: 127,
  minVel: 1,
  maxVel: 127,
  channel,
  group: channel,
  instrumentPan: true,
  filter: 15
});
var captureProgram = () => {
  const r = new Uint8Array(143);
  r[32] = 2;
  r[71] = 99;
  r[86] = 99;
  r[89] = 65;
  r[93] = 99;
  r[95] = 99;
  r[97] = 99;
  r[98] = 46;
  return r;
};

class Workstation {
  rate;
  pack;
  bank;
  mode = "program";
  selected = 0;
  rack;
  master = 0.66;
  cutoffOffset = 0;
  releaseScale = 1;
  lastMissingSound = "";
  compensation = false;
  measureInline = true;
  core;
  samplesBase;
  params;
  buses;
  parts = [];
  receiveChannel = 0;
  tag = 0;
  held = new Map;
  vol = new Float32Array(16).fill(1);
  expression = new Float32Array(16).fill(1);
  limiter;
  frame = new Float64Array(4);
  trim = 1;
  applied = 1;
  smooth;
  trims = new Map;
  selection = "";
  bankMsb = new Uint8Array(16);
  internal;
  card;
  global;
  systemGlobal;
  constructor(wasm, pack, rate = 48000) {
    if (!Number.isInteger(rate) || rate < 8000 || rate > 192000)
      throw Error("Unsupported render rate");
    this.rate = rate;
    this.pack = pack;
    this.limiter = new Limiter(rate, CEILING);
    this.smooth = 1 - Math.exp(-1 / (0.01 * rate));
    this.core = new WebAssembly.Instance(wasm, { math: { exp: Math.exp, exp2: (x) => 2 ** x } }).exports;
    const c = this.core;
    this.samplesBase = Number(c.__heap_base.value) + 7 & ~7;
    const extra = Math.ceil((this.samplesBase + pack.pcm.byteLength - c.memory.buffer.byteLength) / 65536);
    if (extra > 0)
      c.memory.grow(extra);
    new Int16Array(c.memory.buffer, this.samplesBase, pack.pcm.length).set(pack.pcm);
    c.init(rate);
    this.params = new Float32Array(c.memory.buffer, c.params(), 72);
    this.buses = [0, 1, 2, 3].map((i) => new Float32Array(c.memory.buffer, c.bus_ptr(i), 256));
    this.rack = new EffectRack(dry(), rate);
    this.internal = pack.meta.banks.find((b) => b.label.toLowerCase() === "lm1preld") ?? pack.meta.banks.find((b) => b.model === "lm1" && b.programs.length);
    if (this.internal?.globalData)
      this.systemGlobal = bytes(this.internal.globalData);
    this.card = pack.meta.banks.find((b) => b.model === "lm1-card");
    const start = this.internal ?? pack.meta.banks.find((b) => b.programs.length);
    if (start)
      this.selectProgram(start.id, 0);
    else if (Object.keys(pack.meta.sounds).length)
      this.selectSound(pack.meta.sounds.capture ? "capture" : Object.keys(pack.meta.sounds)[0]);
  }
  get activeVoices() {
    return this.core.active_voices();
  }
  get latency() {
    return this.limiter.latency;
  }
  resolve(id) {
    const bank = this.pack.meta.banks.find((b) => b.id === id);
    if (!bank)
      throw Error("Unknown bank " + id);
    return bank;
  }
  reset() {
    this.core.silence();
    this.held.clear();
  }
  panic() {
    this.reset();
    const previous = this.rack;
    this.rack = new EffectRack(previous.route, this.rate);
    this.rack.bypass = previous.bypass;
  }
  setGlobalBank(id) {
    const b = this.resolve(id);
    if (!b.globalData)
      throw Error("Bank has no global data");
    this.global = bytes(b.globalData);
    this.trims.clear();
  }
  part(bank, slot, t) {
    const label = bank.label.toLowerCase();
    const gm = label.includes("_gm") ? this.pack.meta.banks.find((b) => b.label.toLowerCase() === "gm_glo") : undefined;
    const raw = programData(bank, slot, this.pack.meta.i3Map);
    let global = bank.globalData ?? gm?.globalData ?? this.internal?.globalData;
    if (!bank.globalData && !gm && global && raw[10] === 2) {
      const kit = bytes(global).subarray(21 + raw[12] % 4 * 210);
      if (!Array.from({ length: 30 }, (_, i) => kit[7 * i]).some(Boolean))
        global = this.pack.meta.banks.find((b) => b.label.toLowerCase() === "lm1_all")?.globalData ?? global;
    }
    return { ...t, raw, card: bank.model === "lm1-card", i3: bank.model === "i3", global: global ? bytes(global) : undefined };
  }
  selectProgram(id, slot, ch = 0) {
    const b = this.resolve(id), p = this.part(b, slot, basic(ch));
    this.reset();
    this.bank = b;
    this.selected = slot;
    this.receiveChannel = ch;
    this.mode = "program";
    this.parts = [p];
    this.rack = new EffectRack(effects(p.raw, 38), this.rate);
    this.selectionChanged("program:" + id + ":" + slot);
  }
  selectSound(key) {
    if (!this.pack.meta.sounds[key])
      throw Error("Unknown multisound " + key);
    this.reset();
    this.mode = "capture";
    this.bank = undefined;
    this.selected = 0;
    this.parts = [{ ...basic(0), raw: captureProgram(), card: false, capture: key }];
    this.receiveChannel = 0;
    this.rack = new EffectRack(dry(), this.rate);
    this.selectionChanged("sound:" + key);
  }
  selectCombi(id, slot, internalId, cardId, ch = 0) {
    const bank = this.resolve(id);
    if (!bank.combis[slot])
      throw Error("Unknown combination slot");
    const raw = bytes(bank.combis[slot]);
    const peer = bank.label.toLowerCase().includes("gmmix") ? this.pack.meta.banks.find((b) => b.label.toLowerCase() === "lm1_gmmix") : undefined;
    const internal = internalId ? this.resolve(internalId) : bank.model !== "lm1-card" && bank.programs.length ? bank : peer ?? this.internal;
    const card = cardId ? this.resolve(cardId) : this.card;
    const parts = [];
    for (const t of timbres(raw, ch)) {
      const b = t.slot >= 100 ? card : internal;
      if (!b || !b.programs[t.slot % 100])
        throw Error("Unresolved " + (t.slot >= 100 ? "card" : "internal") + " program " + t.slot % 100);
      parts.push(this.part(b, t.slot % 100, t));
    }
    this.reset();
    this.parts = parts;
    this.bank = bank;
    this.selected = slot;
    this.receiveChannel = ch;
    this.mode = "combi";
    this.rack = new EffectRack(effects(raw, 11), this.rate);
    this.selectionChanged(["combi", id, slot, internal?.id, card?.id].join(":"));
  }
  setMulti(id, slots, channels, levels, pans, transpose, detune) {
    if (slots.length > 8 || slots.length < 1)
      throw Error("Expected 1 to 8 tracks");
    if (slots.some((n) => !Number.isInteger(n) || n < 0 || n > 199 || n >= 100 && !this.card))
      throw Error("Unresolved track program");
    const bank = this.resolve(id), parts = slots.map((slot, i) => this.part(slot >= 100 && this.card ? this.card : bank, slot % 100, {
      ...basic(channels?.[i] ?? i),
      group: i,
      volume: levels?.[i] ?? 1,
      pan: pans?.[i] ?? 5,
      transpose: transpose?.[i] ?? 0,
      fine: detune?.[i] ?? 0
    }));
    this.reset();
    this.bank = bank;
    this.mode = "multi";
    this.parts = parts;
    this.rack = new EffectRack(dry(), this.rate);
    this.selectionChanged("");
  }
  setCompensation(on) {
    this.compensation = on;
    this.compensate();
  }
  get selectionKey() {
    return this.selection;
  }
  get gainTrim() {
    return this.trims.get(this.selection) ?? 1;
  }
  get appliedGain() {
    return this.applied;
  }
  applyTrim(selection, trim) {
    if (!Number.isFinite(trim) || trim <= 0)
      return;
    this.trims.set(selection, trim);
    if (selection === this.selection)
      this.compensate(false);
  }
  selectionChanged(selection) {
    this.selection = selection;
    this.compensate(true);
  }
  compensate(selected = false) {
    let trim = 1;
    if (this.compensation && this.selection) {
      const known = this.trims.get(this.selection);
      if (known !== undefined)
        trim = known;
      else if (this.measureInline) {
        trim = this.measure();
        this.trims.set(this.selection, trim);
      }
    }
    this.trim = trim;
    if (selected)
      this.applied = trim;
  }
  measure() {
    const { route, bypass } = this.rack, frames = Math.round(REFERENCE_SECONDS * this.rate), [l, r] = this.buses;
    const left = new Float32Array(frames), right = new Float32Array(frames);
    let loudest = -Infinity;
    for (const key of REFERENCE_KEYS) {
      this.reset();
      this.rack = new EffectRack(route, this.rate);
      this.noteOn(key, REFERENCE_VELOCITY, this.receiveChannel);
      for (let i = 0;i < frames; i += 256) {
        const n = Math.min(256, frames - i);
        this.core.render(n);
        this.rack.process(this.buses, n);
        left.set(l.subarray(0, n), i);
        right.set(r.subarray(0, n), i);
      }
      loudest = Math.max(loudest, momentaryLoudness([left, right], this.rate));
    }
    this.reset();
    this.rack = new EffectRack(route, this.rate);
    this.rack.bypass = bypass;
    return Number.isFinite(loudest) ? clamp(10 ** ((TARGET_LUFS - loudest) / 20), 1 / TRIM_LIMIT, TRIM_LIMIT) : 1;
  }
  noteOn(key, velocity, ch = 0) {
    if (!Number.isInteger(key) || !Number.isInteger(ch) || ch < 0 || ch > 15 || key < 0 || key > 127)
      return;
    if (velocity <= 0) {
      this.noteOff(key, ch);
      return;
    }
    const vel = clamp(Math.round(velocity), 1, 127), tag = ++this.tag;
    const voiceKey = ch * 128 + key;
    const tags = this.held.get(voiceKey) ?? [];
    tags.push(tag);
    this.held.set(voiceKey, tags);
    for (const part of this.parts) {
      if (part.channel !== ch || key < part.lo || key > part.hi || vel < part.minVel || vel > part.maxVel)
        continue;
      const global = this.global ?? part.global, raw = part.raw;
      const tuning = this.global ?? (part.card ? this.systemGlobal : part.global);
      const note = clamp(key + part.transpose + (tuning ? signed(tuning[1]) : 0), 0, 127);
      const drum = raw[10] === 2 ? drumHit(global, raw[12], note) : undefined;
      if (raw[10] === 2 && !drum)
        continue;
      if (raw[11] & 1)
        this.core.silence_group(part.group);
      for (let osc = 0;osc < (raw[10] === 1 ? 2 : 1); osc++) {
        const wave = soundFor(raw, osc, part.card);
        const sound = part.capture ?? drum?.sound ?? (part.i3 && wave >= 161 && wave <= 249 ? "drum:" + (wave - 160) : String(wave));
        const zones = this.pack.meta.sounds[sound];
        if (!zones) {
          this.lastMissingSound = sound;
          continue;
        }
        const pitched = clamp(note + 12 * signed(raw[13 + 2 * osc]) + osc * signed(raw[16]), 0, 127);
        const z = zones.find((r) => pitched >= r.lo && pitched <= r.hi && vel >= (r.velLo ?? 1) && vel <= (r.velHi ?? 127));
        if (!z)
          continue;
        const s = this.pack.meta.samples[z.sample], pan = drum && part.instrumentPan ? drum.pan : part.pan;
        const p = voiceParams(raw, osc, z, s, this.rate, note, vel, pan, part.volume * (drum?.gain ?? 1), part.fine + (tuning ? signed(tuning[0]) : 0) + scaleCents(tuning, note, tag), drum?.semitones ?? 0, drum?.decay);
        p[35] += this.cutoffOffset;
        p[16] *= this.releaseScale;
        this.params.set(p);
        this.params[56] = part.capture ? 1 : 0;
        this.params[57] = part.filter;
        this.core.trigger(this.samplesBase + 2 * s.offset, s.frames, s.channels, tag, ch, part.group);
      }
    }
  }
  noteOff(key, ch = 0) {
    const k = ch * 128 + key, t = this.held.get(k);
    if (!t?.length)
      return;
    this.core.note_off(t.shift());
    if (!t.length)
      this.held.delete(k);
  }
  midi(msg) {
    const status = msg[0] ?? 0, ch = status & 15, a = msg[1] ?? 0, b = msg[2] ?? 0, op = status >> 4, c = this.core;
    if (op < 8 || op > 14 || msg.length < (op === 12 || op === 13 ? 2 : 3) || a < 0 || a > 127 || b < 0 || b > 127)
      return;
    if (op === 9) {
      if (b)
        this.noteOn(a, b, ch);
      else
        this.noteOff(a, ch);
    } else if (op === 8)
      this.noteOff(a, ch);
    else if (op === 14) {
      const v = a + 128 * b - 8192;
      c.controller(ch, 0, v / (v < 0 ? 8192 : 8191));
    } else if (op === 13)
      c.controller(ch, 3, a / 127);
    else if (op === 12 && a < 100 && this.bank) {
      if (this.mode === "combi" && ch === this.receiveChannel) {
        if (this.bank.combis[a])
          this.selectCombi(this.bank.id, a, undefined, undefined, ch);
      } else {
        const bank = this.bankMsb[ch] === 1 && this.card ? this.card : this.bank;
        if (!bank.programs[a])
          return;
        if (this.mode === "program" && this.parts[0]?.channel === ch)
          this.selectProgram(bank.id, a, ch);
        if (this.mode === "multi" || this.mode === "combi") {
          for (const p of this.parts)
            if (p.channel === ch && p.filter & 1)
              Object.assign(p, this.part(bank, a, p));
        }
      }
    } else if (op === 11) {
      if (a === 0)
        this.bankMsb[ch] = b;
      else if (a === 1)
        c.controller(ch, 1, b / 127);
      else if (a === 2 || a === 74)
        c.controller(ch, 2, a === 2 ? b / 127 : (b - 64) / 63);
      else if (a === 7 || a === 11) {
        (a === 7 ? this.vol : this.expression)[ch] = b / 127;
        c.controller(ch, 4, this.vol[ch] * this.expression[ch]);
      } else if (a === 10)
        c.controller(ch, 5, (b - 64) / (b < 64 ? 64 : 63));
      else if (a === 64)
        c.controller(ch, 6, b >= 64 ? 1 : 0);
      else if (a === 120 || a === 123) {
        if (a === 120)
          c.silence_channel(ch);
        for (const [k, t] of this.held)
          if (k >> 7 === ch) {
            if (a === 123)
              for (const id of t)
                c.note_off(id);
            this.held.delete(k);
          }
      } else if (a === 121) {
        this.expression[ch] = 1;
        for (const k of [0, 1, 2, 3, 5, 6])
          c.controller(ch, k, 0);
        c.controller(ch, 4, this.vol[ch]);
      }
    }
  }
  render(left, right, offset = 0, count = left.length - offset, aux) {
    if (!Number.isInteger(offset) || !Number.isInteger(count) || offset < 0 || count < 0 || offset + count > Math.min(left.length, right.length, aux?.[0].length ?? Infinity, aux?.[1].length ?? Infinity))
      throw Error("Invalid render range");
    for (let i = 0;i < count; i += 256) {
      const n = Math.min(256, count - i);
      this.core.render(n);
      this.rack.process(this.buses, n);
      const [b0, b1, b2, b3] = this.buses, o = this.frame;
      for (let j = 0;j < n; j++) {
        if (this.applied !== this.trim)
          this.applied = Math.abs(this.trim - this.applied) < 0.000001 ? this.trim : this.applied + (this.trim - this.applied) * this.smooth;
        const m = this.master * this.applied;
        this.limiter.push(b0[j] * m, b1[j] * m, aux ? b2[j] * m : 0, aux ? b3[j] * m : 0, o);
        const at = offset + i + j;
        left[at] = o[0];
        right[at] = o[1];
        if (aux) {
          aux[0][at] = o[2];
          aux[1][at] = o[3];
        }
      }
    }
  }
}
// src/sequence.ts
function framesFromTicks(events, ppq, rate, bpm = 120) {
  let t = 0, seconds = 0, us = 60000000 / bpm;
  const result = [];
  for (const e of [...events].sort((a, b) => a.tick - b.tick)) {
    seconds += (e.tick - t) * us / (ppq * 1e6);
    t = e.tick;
    if (e.tempo) {
      us = e.tempo;
      continue;
    }
    result.push({ frame: Math.round(seconds * rate), data: e.data });
  }
  return result;
}
function readMidi(buffer, rate) {
  const u = new Uint8Array(buffer), v = new DataView(buffer);
  if (u.length < 14 || v.getUint32(0) !== 1297377380 || v.getUint32(4) < 6 || v.getUint16(8) > 1)
    throw Error("Expected type 0 or 1 SMF");
  const ppq = v.getUint16(12);
  if (!ppq || ppq & 32768)
    throw Error("Expected metrical PPQN timing");
  const out = [];
  let p = 8 + v.getUint32(4);
  for (let track = 0;track < v.getUint16(10); track++) {
    if (p + 8 > u.length || v.getUint32(p) !== 1297379947)
      throw Error("Invalid MIDI track");
    const end = p + 8 + v.getUint32(p + 4);
    p += 8;
    if (end > u.length)
      throw Error("Truncated MIDI track");
    const take = () => {
      if (p >= end)
        throw Error("Truncated MIDI event");
      return u[p++];
    };
    const vlq = () => {
      let x = 0;
      for (let i = 0;i < 4; i++) {
        const b = take();
        x = x * 128 + (b & 127);
        if (b < 128)
          return x;
      }
      throw Error("Invalid VLQ");
    };
    let tick = 0, running = 0;
    while (p < end) {
      tick += vlq();
      let status = u[p];
      if (status >= 128)
        p++;
      else
        status = running;
      if (status === 255 || status === 240 || status === 247) {
        running = 0;
        const type = status === 255 ? take() : -1, len = vlq();
        if (p + len > end)
          throw Error("Truncated meta event");
        if (type === 81 && len === 3) {
          const tempo = u[p] * 65536 + u[p + 1] * 256 + u[p + 2];
          if (tempo)
            out.push({ tick, data: [], tempo });
        }
        p += len;
      } else if (status >= 128 && status < 240) {
        running = status;
        const a = take(), count = status >> 4 === 12 || status >> 4 === 13 ? 1 : 2;
        const data = count === 1 ? [status, a] : [status, a, take()];
        if (data.slice(1).some((n) => n > 127))
          throw Error("Invalid SMF channel data");
        out.push({ tick, data });
      } else
        throw Error("Invalid SMF running status");
    }
  }
  return framesFromTicks(out, ppq, rate);
}
function readSong(bank, song, rate) {
  if (!bank.sequence || song < 0 || song >= 10 || !Number.isInteger(song))
    throw Error("Unknown LM-1 song");
  const seq = bytes(bank.sequence), v = new DataView(seq.buffer), s = 96 * song, beats = seq[s + 16] || 4;
  if (seq.length < 1522)
    throw Error("Truncated sequence controller data");
  const events = [], channels = [], slots = [], levels = [], pans = [], transpose = [], detune = [];
  const dataLength = seq.length - 1522, address = (off) => v.getUint16(off, true);
  function trackEvents(start, end, ch, barTicks, baseTick, expand) {
    if (start > end || end > dataLength || start % 4 || end % 4)
      throw Error("Invalid LM-1 sequence address");
    let bar = 0;
    const tied = new Map;
    for (let p = 1522 + start;p < 1522 + end; p += 4) {
      const a = address(p), b = address(p + 2), kind = a >>> 12, t = baseTick + bar * barTicks + (a & 511);
      if (kind >= 8) {
        const note = b >> 9 & 127, len = b & 511, velocity = a >> 9 & 127;
        if (!tied.has(note))
          events.push({ tick: t, data: [144 + ch, note, velocity] });
        if (len >= 510) {
          tied.set(note, t);
          if (len === 510) {
            events.push({ tick: baseTick + (bar + 1) * barTicks, data: [128 + ch, note, 0] });
            tied.delete(note);
          }
        } else {
          events.push({ tick: t + Math.max(1, len), data: [128 + ch, note, 0] });
          tied.delete(note);
        }
      } else if (kind === 1)
        events.push({ tick: t, data: [224 + ch, b & 127, b >> 8 & 127] });
      else if (kind === 2)
        events.push({ tick: t, data: [208 + ch, b & 127] });
      else if (kind === 3)
        events.push({ tick: t, data: [192 + ch, b & 127] });
      else if (kind === 4) {
        const cc = b & 127, value = b >> 8 & 127;
        if (cc === 107 && value)
          events.push({ tick: t, tempo: 60000000 / value, data: [] });
        else
          events.push({ tick: t, data: [176 + ch, cc, value] });
      } else if (kind === 6) {
        bar = a & 255;
        const index = b & 127, mode = b >> 14 & 3;
        if (expand && mode === 3 && index < 100) {
          const begin = address(1320 + 2 * index), stop = address(1322 + 2 * index);
          trackEvents(begin, stop, ch, (seq[960 + index * 2] || beats) * 48, baseTick + bar * barTicks, false);
        }
      } else if (kind === 7)
        break;
    }
    for (const [note, last] of tied)
      events.push({ tick: Math.max(last + 1, baseTick + (bar + 1) * barTicks), data: [128 + ch, note, 0] });
  }
  for (let tr = 0;tr < 8; tr++) {
    const ch = seq[s + tr] & 15, state = seq[s + 8 + tr] & 3, o = s + 56 + 5 * tr;
    channels.push(ch);
    slots.push(seq[o]);
    levels.push(state & 1 ? seq[o + 1] / 99 : 0);
    pans.push(seq[o + 4] & 15);
    transpose.push(signed(seq[o + 2]));
    detune.push(signed(seq[o + 3]));
    if (state & 1) {
      const start = address(1160 + 2 * (song * 8 + tr)), end = address(1162 + 2 * (song * 8 + tr));
      trackEvents(start, end, ch, beats * 48, 0, true);
    }
  }
  return {
    name: recordName(seq.subarray(s + 20, s + 30)).trim(),
    channels,
    slots,
    levels,
    pans,
    transpose,
    detune,
    route: effects(seq, s + 31),
    events: framesFromTicks(events, 48, rate, Math.max(40, seq[s + 17]))
  };
}
function pianoPhrase(rate) {
  const notes = [];
  const hit = (beat, note, vel, len) => {
    notes.push({ tick: beat * 96, data: [144, note, vel] }, { tick: (beat + len) * 96, data: [128, note, 0] });
  };
  [[48, 64], [55, 80], [60, 96], [66, 108], [72, 112], [78, 88]].forEach(([n, v], i) => hit(i * 0.55, n, v, 0.4));
  for (const [i, chord] of [[53, 60, 65, 69], [48, 55, 60, 64], [55, 62, 67, 71], [50, 57, 62, 65]].entries()) {
    const b = 4 + i * 2;
    for (const n of chord) {
      hit(b, n, 101, 0.62);
      hit(b + 1, n, 83, 0.27);
      hit(b + 1.5, n, 108, 0.38);
    }
  }
  return framesFromTicks(notes, 96, rate, 118);
}
// src/offline.ts
function renderEvents(device, events, frames) {
  if (!Number.isSafeInteger(frames) || frames < 0)
    throw Error("Invalid render duration");
  const left = new Float32Array(frames), right = new Float32Array(frames);
  let at = 0;
  for (const e of [...events].sort((a, b) => a.frame - b.frame)) {
    if (!Number.isSafeInteger(e.frame) || e.frame < 0)
      throw Error("Invalid MIDI event frame");
    if (e.frame >= frames)
      break;
    device.render(left, right, at, e.frame - at);
    at = e.frame;
    device.midi(e.data);
  }
  device.render(left, right, at);
  return { left, right, rate: device.rate };
}
function encodeWav(left, right, rate) {
  if (left.length !== right.length)
    throw Error("Stereo lengths differ");
  const size = left.length * 4, buf = new ArrayBuffer(44 + size), v = new DataView(buf);
  const text = (i, s) => {
    for (const c of s)
      v.setUint8(i++, c.charCodeAt(0));
  };
  text(0, "RIFF");
  v.setUint32(4, 36 + size, true);
  text(8, "WAVEfmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 2, true);
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 4, true);
  v.setUint16(32, 4, true);
  v.setUint16(34, 16, true);
  text(36, "data");
  v.setUint32(40, size, true);
  for (let i = 0;i < left.length; i++)
    for (let c = 0;c < 2; c++) {
      const x = c ? right[i] : left[i];
      if (!Number.isFinite(x))
        throw Error("Non-finite PCM");
      v.setInt16(44 + 4 * i + 2 * c, Math.min(32767, Math.max(-32768, Math.round(x * 32768))), true);
    }
  return new Uint8Array(buf);
}
// src/lm1/sysex.ts
function encodeLM1Dump(bank, kind, slot, channel = 0) {
  if (bank.model === "i3")
    throw Error("This encoder expects native LM-1 records");
  if (!Number.isInteger(channel) || channel < 0 || channel > 15)
    throw Error("Expected zero-based MIDI channel");
  const records = kind === "combi" ? bank.combis : bank.programs;
  if (slot !== undefined && (!Number.isInteger(slot) || !records[slot]))
    throw Error("Unknown bank slot");
  if (slot === undefined && ![50, 100].includes(records.length))
    throw Error("Expected 50 or 100 records for a native bank dump");
  const raw = slot !== undefined ? bytes(records[slot]) : Uint8Array.from(records.flatMap((record) => Array.from(bytes(record))));
  const fn = slot === undefined ? kind === "combi" ? 77 : 76 : kind === "combi" ? 73 : 64;
  const head = [240, 66, 48 | channel, 25, fn];
  if (slot === undefined)
    head.push(records.length === 50 ? 2 : 0);
  const out = [...head];
  for (let i = 0;i < raw.length; i += 7) {
    const n = Math.min(7, raw.length - i);
    let mask = 0;
    for (let j = 0;j < n; j++)
      mask |= raw[i + j] >> 7 << j;
    out.push(mask);
    for (let j = 0;j < n; j++)
      out.push(raw[i + j] & 127);
  }
  out.push(247);
  return Uint8Array.from(out);
}
export {
  CUTOFF_PER_SEMITONE,
  EffectRack,
  Limiter,
  THRU,
  Workstation,
  bytes,
  clamp,
  drumHit,
  dry,
  effectNames,
  effects,
  egTime,
  encodeLM1Dump,
  encodeWav,
  framesFromTicks,
  layerPatches,
  momentaryLoudness,
  nameOf,
  normalizeI3,
  pianoPhrase,
  programData,
  readMidi,
  readPack,
  readSong,
  recordName,
  renderEvents,
  scaleCents,
  signed,
  soundFor,
  timbres,
  voiceParams
};
