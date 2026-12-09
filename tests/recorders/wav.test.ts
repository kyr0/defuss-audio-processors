import { expect, test } from 'bun:test';
import { encodeWav } from '../../src/recorders/wav.ts';

// requested 2026-12-09 (plans/2026-12-09_17-05_recorders.md R6): the download of a take, its values as stored
test('a WAV of 32-bit floats: the header names the format, the rate and the channels; the frames interleave', () => {
  const l = Float32Array.of(0.5, -0.25, 0.125), r = Float32Array.of(-1, 1, 0.75), bytes = encodeWav(44100, [l, r]), v = new DataView(bytes.buffer);
  const tag = (at: number) => String.fromCharCode(...bytes.subarray(at, at + 4));
  expect([tag(0), tag(8), tag(12), tag(36)]).toEqual(['RIFF', 'WAVE', 'fmt ', 'data']);
  expect([v.getUint16(20, true), v.getUint16(22, true), v.getUint32(24, true), v.getUint16(34, true), v.getUint32(40, true)]).toEqual([3, 2, 44100, 32, 24]);
  expect(Array.from({ length: 6 }, (_, i) => v.getFloat32(44 + 4 * i, true))).toEqual([0.5, -1, -0.25, 1, 0.125, 0.75]);
});
