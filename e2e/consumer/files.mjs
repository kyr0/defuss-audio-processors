// The package's WAV files on disk as a Node user reads and writes them, and the output of examples/drum-enhance.mjs
// run from the installed package in Node and in Bun. Arguments: the example's input WAV (16-bit PCM), its Node and
// Bun outputs, and a folder to write into. VERIFIED: make e2e runs it and fails on a false or wrong field.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { decodeWav, encodeWav, readWav, writeWav } from 'defuss-audio-processors';
import { decodeWav as ownDecode } from './wav.mjs';

const [input, fromNode, fromBun, outDir] = process.argv.slice(2);
const same = (a, b) => a.length === b.length && a.every((c, k) => c.length === b[k].length && c.every((v, i) => Object.is(v, b[k][i])));

// readWav reads the 16-bit input as the consumer's own decoder does; writeWav and readWav, and the pure codec, round-trip
const take = await readWav(input), own = ownDecode(readFileSync(input));
const copy = join(outDir, 'e2e-files.wav');
await writeWav(copy, take.sampleRate, take.channels);
const back = await readWav(copy), pure = decodeWav(encodeWav(take.sampleRate, take.channels));

const node = await readWav(fromNode), bun = await readWav(fromBun);
let sum = 0, finite = true;
for (const c of node.channels) for (const v of c) {
  sum += v * v;
  finite &&= Number.isFinite(v);
}
console.log(JSON.stringify({
  readWav: take.sampleRate === own.sampleRate && same(take.channels, own.channels),
  roundTrip: back.sampleRate === take.sampleRate && same(back.channels, take.channels) && same(pure.channels, take.channels),
  example: {
    channels: node.channels.length, frames: node.channels[0].length, inputFrames: take.channels[0].length,
    sampleRate: node.sampleRate, inputRate: take.sampleRate, finite, rms: Math.sqrt(sum / (2 * node.channels[0].length)),
    nodeIsBun: same(node.channels, bun.channels),
  },
}));
