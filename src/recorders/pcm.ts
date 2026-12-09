/** A sample recorder's store (plans/2026-12-09_17-05_recorders.md): PCM frames per channel in chunks, written
 * additively so a take overdubs what is there (a write past the end adds to silence, which is an append), with a cap
 * on its length, and a pyramid of minima and maxima that draws any stretch of it at any zoom from a few values a
 * column.
 * Why chunks rather than one growing array: a growing array copies the whole take each time it grows; chunks of a
 * fixed size never move once written.
 * Why a pyramid rather than scanning the samples per column: a column of a whole hour would read 1.3 million frames
 * per redraw, 20 redraws a second; the pyramid reads the one level whose bins fit the column.
 * VERIFIED: tests/recorders/pcm.test.ts. */

/** Frames per chunk: 2^16. */
const CHUNK = 65536;
/** Frames per bin of the pyramid's first level; each level above doubles it. */
const BASE = 64;

interface Level { min: Float32Array; max: Float32Array }

export class PcmStore {
  /** Frames stored: the end of the furthest write. */
  length = 0;
  private readonly data: Float32Array[][];
  private readonly levels: Level[][];

  /** `maxFrames` caps the store (default 10 minutes): a write stops there. */
  constructor(readonly channels: number, readonly sampleRate: number, readonly maxFrames = sampleRate * 600) {
    this.data = Array.from({ length: channels }, () => []);
    this.levels = Array.from({ length: channels }, () => []);
  }

  /** Seconds stored. */
  get duration(): number {
    return this.length / this.sampleRate;
  }

  /** Adds `frames` (one array per channel; a missing channel takes the first) into the store from frame `at` on, and
   * returns how many frames fit under the cap. */
  write(at: number, frames: readonly Float32Array[]): number {
    const start = Math.max(0, Math.floor(at)), n = Math.max(0, Math.min(frames[0]?.length ?? 0, this.maxFrames - start));
    if (!n) return 0;
    for (let c = 0; c < this.channels; c++) {
      const src = frames[c] ?? frames[0]!, chunks = this.data[c]!;
      for (let i = 0; i < n;) {
        const frame = start + i, k = Math.floor(frame / CHUNK), off = frame - k * CHUNK, m = Math.min(n - i, CHUNK - off);
        while (chunks.length <= k) chunks.push(new Float32Array(CHUNK));
        const chunk = chunks[k]!;
        for (let j = 0; j < m; j++) chunk[off + j]! += src[i + j]!;
        i += m;
      }
    }
    this.length = Math.max(this.length, start + n);
    for (let c = 0; c < this.channels; c++) this.summarize(c, start, start + n);
    return n;
  }

  /** Copies frames [start, start + n) of each channel (silence past the end). */
  read(start: number, n: number): Float32Array[] {
    return this.data.map((_, c) => this.channel(c, start, n));
  }

  /** Copies frames [start, start + n) of channel `c`. */
  private channel(c: number, start: number, n: number): Float32Array {
    const chunks = this.data[c]!, out = new Float32Array(Math.max(0, n));
    for (let i = 0; i < out.length;) {
      const frame = start + i, k = Math.floor(frame / CHUNK), off = frame - k * CHUNK, m = Math.min(out.length - i, CHUNK - off);
      if (frame >= 0 && chunks[k]) out.set(chunks[k]!.subarray(off, off + m), i);
      i += m;
    }
    return out;
  }

  /** The whole store, one array per channel. */
  channelsData(): Float32Array[] {
    return this.read(0, this.length);
  }

  /** Empties the store. */
  clear(): void {
    this.length = 0;
    for (const c of this.data) c.length = 0;
    for (const l of this.levels) l.length = 0;
  }

  /** The minimum and maximum of channel `c` in each of `columns` equal parts of frames [start, end): from the
   * samples while a part holds fewer than a first-level bin, else from the pyramid's level whose bins fit the part
   * (a part's edges may take in part of a neighbouring bin). */
  peaks(c: number, start: number, end: number, columns: number): { min: Float32Array; max: Float32Array } {
    const min = new Float32Array(columns), max = new Float32Array(columns), per = (end - start) / columns;
    let level = -1;
    while (BASE * 2 ** (level + 1) <= per && level + 1 < (this.levels[c]?.length ?? 0)) level++;
    for (let x = 0; x < columns; x++) {
      const a = Math.max(0, Math.floor(start + x * per)), b = Math.min(this.length, Math.max(a + 1, Math.floor(start + (x + 1) * per)));
      let lo = Infinity, hi = -Infinity;
      if (a < this.length) {
        if (level < 0) {
          for (const v of this.channel(c, a, b - a)) { if (v < lo) lo = v; if (v > hi) hi = v; }
        } else {
          const size = BASE * 2 ** level, l = this.levels[c]![level]!;
          for (let k = Math.floor(a / size); k < Math.ceil(b / size) && k < l.min.length; k++) { if (l.min[k]! < lo) lo = l.min[k]!; if (l.max[k]! > hi) hi = l.max[k]!; }
        }
      }
      min[x] = lo === Infinity ? 0 : lo;
      max[x] = hi === -Infinity ? 0 : hi;
    }
    return { min, max };
  }

  /** Recomputes the pyramid of channel `c` over frames [from, to): the first level from the samples, each level
   * above from the two bins under it. */
  private summarize(c: number, from: number, to: number): void {
    const levels = this.levels[c]!;
    let bins = Math.ceil(this.length / BASE), lo = Math.floor(from / BASE), hi = Math.ceil(to / BASE);
    for (let level = 0; bins >= 1; level++) {
      let l = levels[level];
      if (!l || l.min.length < bins) {
        const grown: Level = { min: new Float32Array(Math.max(bins, (l?.min.length ?? 0) * 2)), max: new Float32Array(Math.max(bins, (l?.min.length ?? 0) * 2)) };
        if (l) { grown.min.set(l.min); grown.max.set(l.max); }
        l = levels[level] = grown;
      }
      for (let k = lo; k < hi && k < bins; k++) {
        let a = Infinity, b = -Infinity;
        if (level === 0) {
          for (const v of this.channel(c, k * BASE, Math.min(BASE, this.length - k * BASE))) { if (v < a) a = v; if (v > b) b = v; }
        } else {
          const below = levels[level - 1]!, n = Math.ceil(this.length / (BASE * 2 ** (level - 1)));
          for (const j of [2 * k, 2 * k + 1]) if (j < n) { if (below.min[j]! < a) a = below.min[j]!; if (below.max[j]! > b) b = below.max[j]!; }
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
