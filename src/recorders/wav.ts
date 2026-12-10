/** WAV files: the encoder for the sample recorder's download (moved from the docs site on 2026-12-09, which encodes its
 * renders the same way) writes 32-bit float PCM, the channels interleaved, so a take comes out with the values it
 * holds; the decoder reads the WAV files that Node and Bun hand in from disk (src/files.ts), where no decodeAudioData
 * exists. VERIFIED: tests/recorders/wav.test.ts. */

import type { Recording } from '../engine.ts';

/** Encodes channels of equal length as a 32-bit float WAV. */
export function encodeWav(sampleRate: number, channels: readonly Float32Array[]): Uint8Array {
  const frames = channels[0]?.length ?? 0, data = frames * channels.length * 4;
  if (channels.some((c) => c.length !== frames)) throw new RangeError('encodeWav: channels need equal lengths');
  const bytes = new Uint8Array(44 + data), out = new DataView(bytes.buffer);
  const put = (at: number, s: string) => [...s].forEach((ch, i) => out.setUint8(at + i, ch.charCodeAt(0)));
  put(0, 'RIFF'); out.setUint32(4, 36 + data, true); put(8, 'WAVE');
  put(12, 'fmt '); out.setUint32(16, 16, true); out.setUint16(20, 3, true); out.setUint16(22, channels.length, true);
  out.setUint32(24, sampleRate, true); out.setUint32(28, sampleRate * channels.length * 4, true);
  out.setUint16(32, channels.length * 4, true); out.setUint16(34, 32, true);
  put(36, 'data'); out.setUint32(40, data, true);
  for (let i = 0; i < frames; i++) channels.forEach((c, k) => out.setFloat32(44 + 4 * (i * channels.length + k), c[i]!, true));
  return bytes;
}

const PCM = 1, FLOAT = 3, EXTENSIBLE = 0xfffe;

/** One sample at a byte offset as a float, for a format tag and a sample size in bits; undefined when unsupported. */
function sampleReader(type: number, bits: number): ((view: DataView, at: number) => number) | undefined {
  if (type === PCM && bits === 8) return (v, at) => (v.getUint8(at) - 128) / 128; // 8-bit PCM is unsigned around 128
  if (type === PCM && bits === 16) return (v, at) => v.getInt16(at, true) / 32768;
  if (type === PCM && bits === 24) return (v, at) => (v.getUint8(at) | (v.getUint8(at + 1) << 8) | (v.getInt8(at + 2) << 16)) / 8388608;
  if (type === PCM && bits === 32) return (v, at) => v.getInt32(at, true) / 2147483648;
  if (type === FLOAT && bits === 32) return (v, at) => v.getFloat32(at, true);
  if (type === FLOAT && bits === 64) return (v, at) => v.getFloat64(at, true);
  return undefined;
}

/** Decodes a WAV file into one array per channel: integer PCM of 8, 16, 24 or 32 bits, or 32- or 64-bit floats, in a
 * plain or a WAVE_FORMAT_EXTENSIBLE header. Integers scale by 2^(bits - 1), so -1 is the most negative sample; floats
 * keep their values, overs included. Chunks other than `fmt ` and `data` are skipped. A data chunk that claims more
 * bytes than the file holds (a crashed or streamed recording) reads to the file's end. */
export function decodeWav(bytes: Uint8Array): Recording {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (at: number) => String.fromCharCode(...bytes.subarray(at, at + 4));
  if (bytes.length < 12 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE') throw new Error('decodeWav: not a RIFF/WAVE file');
  let format: { type: number; channels: number; sampleRate: number; bits: number } | undefined;
  for (let at = 12; at + 8 <= bytes.length; ) {
    const id = tag(at), body = at + 8, size = Math.min(view.getUint32(at + 4, true), bytes.length - body);
    if (id === 'fmt ') {
      if (size < 16) throw new Error('decodeWav: fmt chunk shorter than 16 bytes');
      const tagged = view.getUint16(body, true);
      // WAVE_FORMAT_EXTENSIBLE names the format in the first two bytes of its SubFormat GUID, 24 bytes into the chunk
      const type = tagged === EXTENSIBLE && size >= 26 ? view.getUint16(body + 24, true) : tagged;
      format = { type, channels: view.getUint16(body + 2, true), sampleRate: view.getUint32(body + 4, true), bits: view.getUint16(body + 14, true) };
    } else if (id === 'data') {
      if (!format) throw new Error('decodeWav: data chunk before the fmt chunk');
      const { type, channels: count, sampleRate, bits } = format, read = sampleReader(type, bits);
      if (!read) throw new Error(`decodeWav: format ${type} with ${bits} bits is not supported (integer PCM of 8, 16, 24 or 32 bits, or 32- or 64-bit float)`);
      if (count < 1 || !(sampleRate > 0)) throw new Error(`decodeWav: ${count} channels at ${sampleRate} Hz`);
      const width = bits / 8, stride = width * count, frames = Math.floor(size / stride);
      const channels = Array.from({ length: count }, () => new Float32Array(frames));
      for (let i = 0; i < frames; i++) for (let c = 0; c < count; c++) channels[c]![i] = read(view, body + i * stride + c * width);
      return { sampleRate, channels };
    }
    at = body + size + (size & 1); // chunks are padded to an even length
  }
  throw new Error('decodeWav: no data chunk');
}
