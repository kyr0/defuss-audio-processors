// Writes input/e2e.wav: 1 s, 48 kHz, stereo 16-bit: an impulse, a 50 Hz to 12 kHz sweep and a noise burst (left),
// the sweep alone at half level (right). Committed, so every run reads the same bytes. VERIFIED: rerunning it
// rewrites the committed file byte for byte.
import { writeFileSync } from 'node:fs';

const sr = 48000;
const frames = sr;
const pcm = new Int16Array(frames * 2);
let seed = 1;
for (let i = 0; i < frames; i++) {
  const t = i / sr;
  const phase = (2 * Math.PI * 50 * 0.6 * (Math.pow(240, t / 0.6) - 1)) / Math.log(240);
  const sweep = t < 0.6 ? 0.5 * Math.sin(phase) : 0;
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  const burst = t >= 0.7 && t < 0.8 ? 0.4 * (seed / 2 ** 31 - 1) : 0;
  pcm[2 * i] = Math.round(32767 * ((i === 0 ? 0.9 : 0) + sweep + burst));
  pcm[2 * i + 1] = Math.round(32767 * 0.5 * sweep);
}
const header = new DataView(new ArrayBuffer(44));
const put = (at: number, s: string) => [...s].forEach((c, i) => header.setUint8(at + i, c.charCodeAt(0)));
put(0, 'RIFF'); header.setUint32(4, 36 + pcm.byteLength, true); put(8, 'WAVE');
put(12, 'fmt '); header.setUint32(16, 16, true); header.setUint16(20, 1, true); header.setUint16(22, 2, true);
header.setUint32(24, sr, true); header.setUint32(28, sr * 4, true); header.setUint16(32, 4, true); header.setUint16(34, 16, true);
put(36, 'data'); header.setUint32(40, pcm.byteLength, true);
writeFileSync(new URL('../input/e2e.wav', import.meta.url), Buffer.concat([new Uint8Array(header.buffer), new Uint8Array(pcm.buffer)]));
