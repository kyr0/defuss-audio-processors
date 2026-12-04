// Minimal PCM WAV codec for the e2e consumer: 16-bit integer in, 32-bit float out.
// VERIFIED: make e2e decodes input/e2e.wav with it and writes output/*.wav.

/** Decodes a 16-bit PCM WAV into one Float32Array per channel. */
export function decodeWav(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (at) => String.fromCharCode(...bytes.subarray(at, at + 4));
  if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE') throw new Error('not a RIFF/WAVE file');
  let format;
  for (let at = 12; at + 8 <= bytes.length; at += 8 + view.getUint32(at + 4, true) + (view.getUint32(at + 4, true) & 1)) {
    const size = view.getUint32(at + 4, true);
    if (tag(at) === 'fmt ') format = { type: view.getUint16(at + 8, true), channels: view.getUint16(at + 10, true), sampleRate: view.getUint32(at + 12, true), bits: view.getUint16(at + 22, true) };
    if (tag(at) === 'data') {
      if (!format || format.type !== 1 || format.bits !== 16) throw new Error('only 16-bit PCM is supported');
      const frames = size / (2 * format.channels);
      const channels = Array.from({ length: format.channels }, () => new Float32Array(frames));
      for (let i = 0; i < frames; i++)
        for (let c = 0; c < format.channels; c++) channels[c][i] = view.getInt16(at + 8 + 2 * (i * format.channels + c), true) / 32768;
      return { sampleRate: format.sampleRate, channels };
    }
  }
  throw new Error('no data chunk');
}

/** Encodes channels as an IEEE float32 WAV. */
export function encodeWav(sampleRate, channels) {
  const frames = channels[0].length;
  const data = frames * channels.length * 4;
  const out = new DataView(new ArrayBuffer(44 + data));
  const put = (at, s) => [...s].forEach((ch, i) => out.setUint8(at + i, ch.charCodeAt(0)));
  put(0, 'RIFF'); out.setUint32(4, 36 + data, true); put(8, 'WAVE');
  put(12, 'fmt '); out.setUint32(16, 16, true); out.setUint16(20, 3, true); out.setUint16(22, channels.length, true);
  out.setUint32(24, sampleRate, true); out.setUint32(28, sampleRate * channels.length * 4, true);
  out.setUint16(32, channels.length * 4, true); out.setUint16(34, 32, true);
  put(36, 'data'); out.setUint32(40, data, true);
  for (let i = 0; i < frames; i++) channels.forEach((c, k) => out.setFloat32(44 + 4 * (i * channels.length + k), c[i], true));
  return new Uint8Array(out.buffer);
}
