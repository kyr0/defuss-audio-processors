/** WAV files for the sample recorder's download (moved from the docs site on 2026-12-09, which encodes its renders
 * the same way): 32-bit float PCM, the channels interleaved, so a take comes out with the values it holds.
 * Reading a WAV needs no code here: `BaseAudioContext.decodeAudioData` reads it at the context's rate.
 * VERIFIED: tests/recorders/wav.test.ts. */

/** Encodes channels as a 32-bit float WAV. */
export function encodeWav(sampleRate: number, channels: readonly Float32Array[]): Uint8Array {
  const frames = channels[0]?.length ?? 0, data = frames * channels.length * 4;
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
