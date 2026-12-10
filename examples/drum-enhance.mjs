// Slight drum enhancement: a WAV file from disk through a saturator and a compressor, written as a 32-bit float WAV.
//
//   make build                                          once in this repository: the Wasm modules and dist/
//   node examples/drum-enhance.mjs [in.wav] [out.wav]   or: bun examples/drum-enhance.mjs [in.wav] [out.wav]
//
// Defaults, from any folder: this repository's docs/audio/groove.wav (the docs site's drums and bass) to its
// output/groove-enhanced.wav. The output has the input's rate and length, in stereo (a mono file plays on both sides).
// VERIFIED: make e2e runs this script from the packed package in Node and in Bun on a mono drum recording; both write
// the same samples, in stereo, as many frames as the input holds.
import { mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readWav, renderRack, writeWav } from 'defuss-audio-processors';
import { adaaSaturate } from 'defuss-audio-processors/effects/adaa_saturate';
import { sidechainCompressor } from 'defuss-audio-processors/effects/sidechain_compressor';

const inRepo = (path) => fileURLToPath(new URL(`../${path}`, import.meta.url));
const [from = inRepo('docs/audio/groove.wav'), to = inRepo('output/groove-enhanced.wav')] = process.argv.slice(2);

// The pipeline is a rack: input, saturator, compressor, output. A rack lines up parallel paths by their latency, so a
// dry path for parallel compression is one more cable ({ from: 'input', to: 'output' }).
const pipeline = {
  nodes: [
    // Parallel tanh saturation: 30% of the input driven 9 dB into the curve adds harmonics to the hits; 2x
    // oversampling (oversampling: 1) keeps the harmonics of sharp transients from aliasing.
    { id: 'saturator', kind: 'processor', processor: 'effects/adaa_saturate',
      params: { shape: 0, drive: 9, output: -6, mix: 0.3, oversampling: 1 } },
    // source: 1 (internal) makes the sidechain compressor an ordinary one that hears the drums themselves. The 10 ms
    // attack lets each hit's transient through before the gain comes down, so the hits stand out from their tails;
    // 3 dB of makeup brings the groove back to about its input loudness, for a fair comparison.
    { id: 'compressor', kind: 'processor', processor: 'effects/sidechain_compressor',
      params: { source: 1, threshold: -18, ratio: 3, knee: 6, attack: 0.01, release: 0.12, makeup: 3 } },
  ],
  audio: [
    { from: 'input', to: 'saturator' },
    { from: 'saturator', to: 'compressor' },
    { from: 'compressor', to: 'output' },
  ],
};

const { sampleRate, channels } = await readWav(from);
const input = channels.length === 1 ? [channels[0], channels[0]] : channels.slice(0, 2); // a rack is stereo
const output = await renderRack(pipeline, {
  sampleRate,
  input,
  processors: { 'effects/adaa_saturate': adaaSaturate, 'effects/sidechain_compressor': sidechainCompressor },
});
await mkdir(dirname(to), { recursive: true });
await writeWav(to, sampleRate, output);

/** Peak and RMS level over all channels, in dBFS. */
function levels(chs) {
  let peak = 0, sum = 0, n = 0;
  for (const c of chs) for (const v of c) {
    peak = Math.max(peak, Math.abs(v));
    sum += v * v;
    n++;
  }
  const db = (x) => (20 * Math.log10(x)).toFixed(1);
  return `peak=${db(peak)}dBFS rms=${db(Math.sqrt(sum / n))}dBFS`;
}
console.log(`${new Date().toISOString()} INFO enhanced from=${from} to=${to} rate=${sampleRate} frames=${output[0].length}`);
console.log(`${new Date().toISOString()} INFO input ${levels(input)}`);
console.log(`${new Date().toISOString()} INFO output ${levels(output)}`);
