import { expect, test } from 'bun:test';
import { decodeWav, encodeWav } from '../../src/recorders/wav.ts';

// requested 2026-12-09 (plans/2026-12-09_17-05_recorders.md R6): the download of a take, its values as stored
test('a WAV of 32-bit floats: the header names the format, the rate and the channels; the frames interleave', () => {
  const l = Float32Array.of(0.5, -0.25, 0.125), r = Float32Array.of(-1, 1, 0.75), bytes = encodeWav(44100, [l, r]), v = new DataView(bytes.buffer);
  const tag = (at: number) => String.fromCharCode(...bytes.subarray(at, at + 4));
  expect([tag(0), tag(8), tag(12), tag(36)]).toEqual(['RIFF', 'WAVE', 'fmt ', 'data']);
  expect([v.getUint16(20, true), v.getUint16(22, true), v.getUint32(24, true), v.getUint16(34, true), v.getUint32(40, true)]).toEqual([3, 2, 44100, 32, 24]);
  expect(Array.from({ length: 6 }, (_, i) => v.getFloat32(44 + 4 * i, true))).toEqual([0.5, -1, -0.25, 1, 0.125, 0.75]);
});

// requested 2026-12-10 (a WAV file from disk through a pipeline in Node and Bun): decodeWav reads the WAV formats of
// the RIFF/WAVE spec's PCM and IEEE float tags; integer full scale is 2^(bits - 1), 8-bit samples are unsigned
/** A WAV file: `fmt ` with tag, channels, rate and bits (WAVE_FORMAT_EXTENSIBLE with `sub` as its SubFormat tag),
 * the chunks in `before` ahead of it, then `data` holding `data`. */
function wav(o: { type: number; channels: number; rate: number; bits: number; data: number[]; sub?: number; before?: [string, number][]; size?: number }): Uint8Array {
  const fmt = o.type === 0xfffe ? 40 : 16, extra = (o.before ?? []).reduce((s, [, n]) => s + 8 + n + (n & 1), 0);
  const bytes = new Uint8Array(12 + extra + 8 + fmt + 8 + o.data.length), v = new DataView(bytes.buffer);
  const put = (at: number, s: string) => [...s].forEach((ch, i) => v.setUint8(at + i, ch.charCodeAt(0)));
  put(0, 'RIFF'); v.setUint32(4, bytes.length - 8, true); put(8, 'WAVE');
  let at = 12;
  for (const [id, n] of o.before ?? []) { put(at, id); v.setUint32(at + 4, n, true); at += 8 + n + (n & 1); }
  put(at, 'fmt '); v.setUint32(at + 4, fmt, true); v.setUint16(at + 8, o.type, true); v.setUint16(at + 10, o.channels, true);
  v.setUint32(at + 12, o.rate, true); v.setUint32(at + 16, (o.rate * o.channels * o.bits) / 8, true);
  v.setUint16(at + 20, (o.channels * o.bits) / 8, true); v.setUint16(at + 22, o.bits, true);
  if (o.type === 0xfffe) { v.setUint16(at + 24, 22, true); v.setUint16(at + 26, o.bits, true); v.setUint16(at + 32, o.sub!, true); }
  at += 8 + fmt;
  put(at, 'data'); v.setUint32(at + 4, o.size ?? o.data.length, true); bytes.set(o.data, at + 8);
  return bytes;
}
const le = (bytes: number, ...values: number[]) => values.flatMap((x) => Array.from({ length: bytes }, (_, k) => (x >> (8 * k)) & 0xff));
const f64 = (...values: number[]) => [...new Uint8Array(Float64Array.from(values).buffer)];

test('decodeWav reads back what encodeWav writes, bit for bit, overs and all', () => {
  const l = Float32Array.of(0.5, -1.5, 1e-30, 2), r = Float32Array.of(-0, 0.1, -0.75, 3.25);
  const { sampleRate, channels } = decodeWav(encodeWav(44100, [l, r]));
  expect(sampleRate).toBe(44100);
  expect(channels).toEqual([l, r]);
});

test('decodeWav scales 8-, 16-, 24- and 32-bit integers by 2^(bits - 1) and splits interleaved channels', () => {
  const pcm = (bits: number, data: number[]) => decodeWav(wav({ type: 1, channels: 2, rate: 8000, bits, data })).channels.map((c) => Array.from(c));
  expect(pcm(8, [0, 128, 192, 255])).toEqual([[-1, 0.5], [0, 127 / 128]]);
  expect(pcm(16, le(2, -32768, 16384, 32767, -1))).toEqual([[-1, 32767 / 32768], [0.5, -1 / 32768]]);
  expect(pcm(24, le(3, -8388608, 4194304, 8388607, -1))).toEqual([[-1, Math.fround(8388607 / 8388608)], [0.5, Math.fround(-1 / 8388608)]]);
  expect(pcm(32, le(4, -2147483648, 1073741824, 2147483647, -1))).toEqual([[-1, Math.fround(2147483647 / 2147483648)], [0.5, Math.fround(-1 / 2147483648)]]);
  const { sampleRate, channels } = decodeWav(wav({ type: 3, channels: 1, rate: 96000, bits: 64, data: f64(0.25, -2) }));
  expect([sampleRate, Array.from(channels[0]!)]).toEqual([96000, [0.25, -2]]);
});

test('decodeWav takes the format of a WAVE_FORMAT_EXTENSIBLE header from its SubFormat and skips other chunks', () => {
  const { channels } = decodeWav(wav({ type: 0xfffe, sub: 1, channels: 1, rate: 48000, bits: 24, data: le(3, 4194304, -8388608), before: [['LIST', 5], ['JUNK', 4]] }));
  expect(Array.from(channels[0]!)).toEqual([0.5, -1]);
});

test('decodeWav reads a data chunk that claims more than the file holds to the end of the file', () => {
  const { channels } = decodeWav(wav({ type: 1, channels: 1, rate: 8000, bits: 16, data: le(2, 16384, -16384, 0), size: 0xffffffff }));
  expect(Array.from(channels[0]!)).toEqual([0.5, -0.5, 0]);
});

test('decodeWav refuses what it cannot read, naming why', () => {
  expect(() => decodeWav(new TextEncoder().encode('ID3\x03 not a wave file'))).toThrow('not a RIFF/WAVE file');
  expect(() => decodeWav(wav({ type: 7, channels: 1, rate: 8000, bits: 8, data: [0] }))).toThrow('format 7 with 8 bits is not supported');
  expect(() => decodeWav(wav({ type: 3, channels: 1, rate: 8000, bits: 16, data: [0, 0] }))).toThrow('format 3 with 16 bits');
  const noData = wav({ type: 1, channels: 1, rate: 8000, bits: 16, data: [] });
  noData.set([...'junk'].map((c) => c.charCodeAt(0)), 36);
  expect(() => decodeWav(noData)).toThrow('no data chunk');
});

test('encodeWav refuses channels of different lengths', () => {
  expect(() => encodeWav(48000, [new Float32Array(3), new Float32Array(2)])).toThrow('channels need equal lengths');
});
