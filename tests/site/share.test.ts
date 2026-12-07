import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BUFFERS, DEFAULT_BUFFER, formatShare, holdPeak, renderShare, trim, windowShare, type Load } from '../../site/share.ts';

const RATE = 48000;

// Requested 2026-12-07: a BUFFER select of 8 to 8192 ms (default 32 ms) beside SHARE, the time the modules needed of
// that buffer and its percentage, e.g. "2 ms (6.2%)".
describe('the footer share', () => {
  test('the buffer offers 8 ms to 8192 ms in powers of two, 32 ms by default, as the page lists them', () => {
    expect([...BUFFERS]).toEqual([8, 16, 32, 64, 128, 256, 512, 1024, 2048, 4096, 8192]);
    expect(DEFAULT_BUFFER).toBe(32);
    const html = readFileSync(join(import.meta.dir, '../../site/index.html'), 'utf8');
    const options = [...html.matchAll(/<option value="(\d+)"( selected)?>(\d+) ms<\/option>/g)];
    expect(options.map((m) => Number(m[1]))).toEqual([...BUFFERS]);
    expect(options.filter((m) => m[2]).map((m) => Number(m[1]))).toEqual([DEFAULT_BUFFER]);
  });

  test('live, the share is the time counted over the newest samples that span the buffer', () => {
    // 1 ms of processing per 16 ms of audio (768 frames), sampled every 16 ms
    const loads: Load[] = Array.from({ length: 100 }, (_, i) => ({ ms: i, frames: i * 768 }));
    expect(windowShare(loads, 32, RATE)).toEqual({ ms: 2, share: 1 / 16, full: true });
    // a faster stretch at the end shows in a short buffer and averages out in a long one
    loads.push({ ms: 103, frames: 100 * 768 });
    expect(windowShare(loads, 16, RATE)!.share).toBeCloseTo(4 / 16, 12);
    expect(windowShare(loads, 1024, RATE)!.share).toBeCloseTo(67 / 1024, 12);
  });

  test('while the samples span less than the buffer, the share comes from all of them, not full; none without audio', () => {
    expect(windowShare([], 32, RATE)).toBeNull();
    expect(windowShare([{ ms: 0, frames: 0 }], 32, RATE)).toBeNull();
    expect(windowShare([{ ms: 0, frames: 0 }, { ms: 1, frames: 480 }], 8192, RATE)).toEqual({ ms: 819.2, share: 0.1, full: false });
  });

  // Requested 2026-12-07: PEAK SHARE holds the worst BUFFER instead of flipping with the latest one.
  test('the peak holds the highest share of the full buffers', () => {
    const a = { ms: 1, share: 0.03, full: true }, b = { ms: 2, share: 0.06, full: true }, partial = { ms: 9, share: 0.3, full: false };
    expect(holdPeak(null, null)).toBeNull();
    expect(holdPeak(null, a)).toBe(a);
    expect(holdPeak(a, b)).toBe(b);
    expect(holdPeak(b, a)).toBe(b);
    expect(holdPeak(a, partial)).toBe(a);
    expect(holdPeak(null, partial)).toBeNull();
  });

  test('a render counts the whole render against the audio it made', () => {
    expect(renderShare({ ms: 50, frames: 10 * RATE }, 32, RATE)).toEqual({ ms: 0.16, share: 0.005 });
    expect(renderShare({ ms: 5, frames: 0 }, 32, RATE)).toBeNull();
  });

  // Requested 2026-12-07: always "## ns / ms" and "#.##%", so the readout keeps its form.
  test('the readout names a whole number of ms, µs or ns and the percentage with two decimals', () => {
    expect(formatShare({ ms: 2, share: 0.0625 })).toBe('2 ms (6.25%)');
    expect(formatShare({ ms: 12.4, share: 0.3875 })).toBe('12 ms (38.75%)');
    expect(formatShare({ ms: 0.16, share: 0.005 })).toBe('160 µs (0.50%)');
    expect(formatShare({ ms: 0.0004, share: 0.00005 })).toBe('400 ns (0.01%)');
  });

  test('trimming keeps the samples the longest buffer needs', () => {
    const loads: Load[] = Array.from({ length: 1000 }, (_, i) => ({ ms: i, frames: i * 768 }));
    trim(loads, RATE);
    const span = loads.at(-1)!.frames - loads[0]!.frames;
    expect(span).toBeGreaterThanOrEqual((8192 / 1000) * RATE);
    expect(span).toBeLessThan((8192 / 1000) * RATE * 1.05 + 2 * 768);
  });
});
