const CHUNK = 65536;
const BASE = 64;
class PcmStore {
  /** `maxFrames` caps the store (default 10 minutes): a write stops there. */
  constructor(channels, sampleRate, maxFrames = sampleRate * 600) {
    this.channels = channels;
    this.sampleRate = sampleRate;
    this.maxFrames = maxFrames;
    this.data = Array.from({ length: channels }, () => []);
    this.levels = Array.from({ length: channels }, () => []);
  }
  channels;
  sampleRate;
  maxFrames;
  /** Frames stored: the end of the furthest write. */
  length = 0;
  data;
  levels;
  /** Seconds stored. */
  get duration() {
    return this.length / this.sampleRate;
  }
  /** Adds `frames` (one array per channel; a missing channel takes the first) into the store from frame `at` on, and
   * returns how many frames fit under the cap. */
  write(at, frames) {
    const start = Math.max(0, Math.floor(at)), n = Math.max(0, Math.min(frames[0]?.length ?? 0, this.maxFrames - start));
    if (!n) return 0;
    for (let c = 0; c < this.channels; c++) {
      const src = frames[c] ?? frames[0], chunks = this.data[c];
      for (let i = 0; i < n; ) {
        const frame = start + i, k = Math.floor(frame / CHUNK), off = frame - k * CHUNK, m = Math.min(n - i, CHUNK - off);
        while (chunks.length <= k) chunks.push(new Float32Array(CHUNK));
        const chunk = chunks[k];
        for (let j = 0; j < m; j++) chunk[off + j] += src[i + j];
        i += m;
      }
    }
    this.length = Math.max(this.length, start + n);
    for (let c = 0; c < this.channels; c++) this.summarize(c, start, start + n);
    return n;
  }
  /** Copies frames [start, start + n) of each channel (silence past the end). */
  read(start, n) {
    return this.data.map((_, c) => this.channel(c, start, n));
  }
  /** Copies frames [start, start + n) of channel `c`. */
  channel(c, start, n) {
    const chunks = this.data[c], out = new Float32Array(Math.max(0, n));
    for (let i = 0; i < out.length; ) {
      const frame = start + i, k = Math.floor(frame / CHUNK), off = frame - k * CHUNK, m = Math.min(out.length - i, CHUNK - off);
      if (frame >= 0 && chunks[k]) out.set(chunks[k].subarray(off, off + m), i);
      i += m;
    }
    return out;
  }
  /** The whole store, one array per channel. */
  channelsData() {
    return this.read(0, this.length);
  }
  /** Empties the store. */
  clear() {
    this.length = 0;
    for (const c of this.data) c.length = 0;
    for (const l of this.levels) l.length = 0;
  }
  /** The minimum and maximum of channel `c` in each of `columns` equal parts of frames [start, end): from the
   * samples while a part holds fewer than a first-level bin, else from the pyramid's level whose bins fit the part
   * (a part's edges may take in part of a neighbouring bin). */
  peaks(c, start, end, columns) {
    const min = new Float32Array(columns), max = new Float32Array(columns), per = (end - start) / columns;
    let level = -1;
    while (BASE * 2 ** (level + 1) <= per && level + 1 < (this.levels[c]?.length ?? 0)) level++;
    for (let x = 0; x < columns; x++) {
      const a = Math.max(0, Math.floor(start + x * per)), b = Math.min(this.length, Math.max(a + 1, Math.floor(start + (x + 1) * per)));
      let lo = Infinity, hi = -Infinity;
      if (a < this.length) {
        if (level < 0) {
          for (const v of this.channel(c, a, b - a)) {
            if (v < lo) lo = v;
            if (v > hi) hi = v;
          }
        } else {
          const size = BASE * 2 ** level, l = this.levels[c][level];
          for (let k = Math.floor(a / size); k < Math.ceil(b / size) && k < l.min.length; k++) {
            if (l.min[k] < lo) lo = l.min[k];
            if (l.max[k] > hi) hi = l.max[k];
          }
        }
      }
      min[x] = lo === Infinity ? 0 : lo;
      max[x] = hi === -Infinity ? 0 : hi;
    }
    return { min, max };
  }
  /** Recomputes the pyramid of channel `c` over frames [from, to): the first level from the samples, each level
   * above from the two bins under it. */
  summarize(c, from, to) {
    const levels = this.levels[c];
    let bins = Math.ceil(this.length / BASE), lo = Math.floor(from / BASE), hi = Math.ceil(to / BASE);
    for (let level = 0; bins >= 1; level++) {
      let l = levels[level];
      if (!l || l.min.length < bins) {
        const grown = { min: new Float32Array(Math.max(bins, (l?.min.length ?? 0) * 2)), max: new Float32Array(Math.max(bins, (l?.min.length ?? 0) * 2)) };
        if (l) {
          grown.min.set(l.min);
          grown.max.set(l.max);
        }
        l = levels[level] = grown;
      }
      for (let k = lo; k < hi && k < bins; k++) {
        let a = Infinity, b = -Infinity;
        if (level === 0) {
          for (const v of this.channel(c, k * BASE, Math.min(BASE, this.length - k * BASE))) {
            if (v < a) a = v;
            if (v > b) b = v;
          }
        } else {
          const below = levels[level - 1], n = Math.ceil(this.length / (BASE * 2 ** (level - 1)));
          for (const j of [2 * k, 2 * k + 1]) if (j < n) {
            if (below.min[j] < a) a = below.min[j];
            if (below.max[j] > b) b = below.max[j];
          }
        }
        l.min[k] = a;
        l.max[k] = b;
      }
      if (bins === 1) break;
      bins = Math.ceil(bins / 2);
      lo = Math.floor(lo / 2);
      hi = Math.ceil(hi / 2);
    }
  }
}

function encodeWav(sampleRate, channels) {
  const frames = channels[0]?.length ?? 0, data = frames * channels.length * 4;
  if (channels.some((c) => c.length !== frames)) throw new RangeError("encodeWav: channels need equal lengths");
  const bytes = new Uint8Array(44 + data), out = new DataView(bytes.buffer);
  const put = (at, s) => [...s].forEach((ch, i) => out.setUint8(at + i, ch.charCodeAt(0)));
  put(0, "RIFF");
  out.setUint32(4, 36 + data, true);
  put(8, "WAVE");
  put(12, "fmt ");
  out.setUint32(16, 16, true);
  out.setUint16(20, 3, true);
  out.setUint16(22, channels.length, true);
  out.setUint32(24, sampleRate, true);
  out.setUint32(28, sampleRate * channels.length * 4, true);
  out.setUint16(32, channels.length * 4, true);
  out.setUint16(34, 32, true);
  put(36, "data");
  out.setUint32(40, data, true);
  for (let i = 0; i < frames; i++) channels.forEach((c, k) => out.setFloat32(44 + 4 * (i * channels.length + k), c[i], true));
  return bytes;
}
const PCM = 1, FLOAT = 3, EXTENSIBLE = 65534;
function sampleReader(type, bits) {
  if (type === PCM && bits === 8) return (v, at) => (v.getUint8(at) - 128) / 128;
  if (type === PCM && bits === 16) return (v, at) => v.getInt16(at, true) / 32768;
  if (type === PCM && bits === 24) return (v, at) => (v.getUint8(at) | v.getUint8(at + 1) << 8 | v.getInt8(at + 2) << 16) / 8388608;
  if (type === PCM && bits === 32) return (v, at) => v.getInt32(at, true) / 2147483648;
  if (type === FLOAT && bits === 32) return (v, at) => v.getFloat32(at, true);
  if (type === FLOAT && bits === 64) return (v, at) => v.getFloat64(at, true);
  return void 0;
}
function decodeWav(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (at) => String.fromCharCode(...bytes.subarray(at, at + 4));
  if (bytes.length < 12 || tag(0) !== "RIFF" || tag(8) !== "WAVE") throw new Error("decodeWav: not a RIFF/WAVE file");
  let format;
  for (let at = 12; at + 8 <= bytes.length; ) {
    const id = tag(at), body = at + 8, size = Math.min(view.getUint32(at + 4, true), bytes.length - body);
    if (id === "fmt ") {
      if (size < 16) throw new Error("decodeWav: fmt chunk shorter than 16 bytes");
      const tagged = view.getUint16(body, true);
      const type = tagged === EXTENSIBLE && size >= 26 ? view.getUint16(body + 24, true) : tagged;
      format = { type, channels: view.getUint16(body + 2, true), sampleRate: view.getUint32(body + 4, true), bits: view.getUint16(body + 14, true) };
    } else if (id === "data") {
      if (!format) throw new Error("decodeWav: data chunk before the fmt chunk");
      const { type, channels: count, sampleRate, bits } = format, read = sampleReader(type, bits);
      if (!read) throw new Error(`decodeWav: format ${type} with ${bits} bits is not supported (integer PCM of 8, 16, 24 or 32 bits, or 32- or 64-bit float)`);
      if (count < 1 || !(sampleRate > 0)) throw new Error(`decodeWav: ${count} channels at ${sampleRate} Hz`);
      const width = bits / 8, stride = width * count, frames = Math.floor(size / stride);
      const channels = Array.from({ length: count }, () => new Float32Array(frames));
      for (let i = 0; i < frames; i++) for (let c = 0; c < count; c++) channels[c][i] = read(view, body + i * stride + c * width);
      return { sampleRate, channels };
    }
    at = body + size + (size & 1);
  }
  throw new Error("decodeWav: no data chunk");
}

export { PcmStore as P, decodeWav as d, encodeWav as e };
