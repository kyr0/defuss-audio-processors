import { expect, test } from 'bun:test';
import { PcmStore } from '../../src/recorders/pcm.ts';

// requested 2026-12-09 (plans/2026-12-09_17-05_recorders.md R13): a take overdubs from the playhead on
const noise = (n: number, seed: number) => { let s = seed; return Float32Array.from({ length: n }, () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 2 ** 31 - 1; }); };

test('a write past the end appends; one inside adds to what is there; read is silence past the end', () => {
  const store = new PcmStore(2, 48000);
  const a = noise(100000, 1), b = noise(30000, 2);
  expect(store.write(0, [a, a])).toBe(100000);
  expect(store.write(90000, [b])).toBe(30000);
  expect(store.length).toBe(120000);
  const [l, r] = store.read(89990, 30020);
  for (let i = 0; i < 30020; i++) {
    const frame = 89990 + i, want = Math.fround((frame < 100000 ? a[frame]! : 0) + (frame >= 90000 && frame < 120000 ? b[frame - 90000]! : 0));
    expect(l![i]).toBe(want);
    expect(r![i]).toBe(want);
  }
  expect(store.read(120000, 4)[0]).toEqual(new Float32Array(4));
});

test('a write stops at the cap and reports the frames that fit; clear empties', () => {
  const store = new PcmStore(1, 1000, 2500);
  expect(store.write(2000, [noise(1000, 3)])).toBe(500);
  expect(store.length).toBe(2500);
  expect(store.duration).toBe(2.5);
  store.clear();
  expect(store.length).toBe(0);
  expect(store.peaks(0, 0, 100, 4).max).toEqual(new Float32Array(4));
});

test('peaks at any zoom hold the samples of their column: from the samples when a column is short, the pyramid when long', () => {
  const store = new PcmStore(1, 48000), x = noise(300000, 4);
  // written in pieces, one overlapping another, as takes and overdubs arrive
  store.write(0, [x.subarray(0, 120000)]);
  store.write(120000, [x.subarray(120000)]);
  const y = noise(50000, 5);
  store.write(200000, [y]);
  const all = store.read(0, store.length)[0]!;
  for (const [start, end, columns] of [[0, 300000, 200], [1000, 1040, 40], [12345, 98765, 333], [299000, 300000, 7]] as const) {
    const { min, max } = store.peaks(0, start, end, columns), per = (end - start) / columns;
    for (let x2 = 0; x2 < columns; x2++) {
      const a = Math.floor(start + x2 * per), b = Math.max(a + 1, Math.floor(start + (x2 + 1) * per));
      let lo = Infinity, hi = -Infinity;
      for (let i = a; i < b; i++) { lo = Math.min(lo, all[i]!); hi = Math.max(hi, all[i]!); }
      // a column's edges may take in up to a bin of the neighbours: it holds the column's extremes, within the window
      // widened by a column on each side
      expect(min[x2]).toBeLessThanOrEqual(lo);
      expect(max[x2]).toBeGreaterThanOrEqual(hi);
      let wlo = Infinity, whi = -Infinity;
      for (let i = Math.max(0, a - Math.ceil(per) - 64); i < Math.min(all.length, b + Math.ceil(per) + 64); i++) { wlo = Math.min(wlo, all[i]!); whi = Math.max(whi, all[i]!); }
      expect(min[x2]).toBeGreaterThanOrEqual(wlo);
      expect(max[x2]).toBeLessThanOrEqual(whi);
    }
  }
});
