// Renders input/e2e.wav through every processor with the installed package, as a Node user would.
// VERIFIED: make e2e runs it and fails on silent or non-finite output.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { delay } from 'defuss-audio-processors/delay';
import { onepole } from 'defuss-audio-processors/onepole';
import { plate } from 'defuss-audio-processors/plate';
import { saturate } from 'defuss-audio-processors/saturate';
import { svf } from 'defuss-audio-processors/svf';
import { decodeWav, encodeWav } from './wav.mjs';

const [wavPath, outDir] = process.argv.slice(2);
const { sampleRate, channels } = decodeWav(readFileSync(wavPath));
const mono = [Float32Array.from(channels[0], (v, i) => 0.5 * (v + channels[1][i]))];
const jobs = [
  [onepole, { input: channels, params: { mode: 1, cutoff: 200 } }],
  [svf, { input: channels, params: { mode: 0, cutoff: 800, q: 4 }, events: [{ frame: sampleRate / 2, param: 'cutoff', value: 4000 }] }],
  [saturate, { input: channels, params: { shape: 0, drive: 18 } }],
  [delay, { input: channels, params: { time: 0.125 }, tail: 0.25 }],
  [plate, { input: mono, params: { decay: 1.5 }, tail: 2 }],
];
const report = {};
for (const [processor, options] of jobs) {
  const started = performance.now();
  const output = await processor.render({ sampleRate, ...options });
  const ms = performance.now() - started;
  writeFileSync(join(outDir, `${processor.spec.name}.wav`), encodeWav(sampleRate, output));
  const rms = output.map((c) => Math.sqrt(c.reduce((e, v) => e + v * v, 0) / c.length));
  if (!rms.every((v) => v > 1e-4 && Number.isFinite(v))) throw new Error(`${processor.spec.name}: silent or non-finite output`);
  report[processor.spec.name] = { channels: output.length, frames: output[0].length, rms, ms: Math.round(ms) };
}
writeFileSync(join(outDir, 'e2e-offline.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report));
