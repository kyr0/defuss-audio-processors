// Times offline rendering of the built package (dist/) in whatever runtime runs this file: 20 s of stereo noise at
// 48 kHz per processor (mono for the plate and yin), best of 5 renders after one warm-up. Writes JSON to argv[2].
// VERIFIED: the README speed table comes from this script (Node 26.13.1, 2026-12-04).
import { writeFileSync } from 'node:fs';
import { delay } from '../dist/delay.js';
import { onepole } from '../dist/onepole.js';
import { plate } from '../dist/plate.js';
import { saturate } from '../dist/saturate.js';
import { svf } from '../dist/svf.js';
import { yin } from '../dist/yin.js';

const SR = 48000;
const SECONDS = 20;
const noise = (seed) => {
  const x = new Float32Array(SR * SECONDS);
  let s = seed;
  for (let i = 0; i < x.length; i++) x[i] = 0.5 * ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 31 - 1);
  return x;
};
const stereo = [noise(1), noise(2)];
const runtime = typeof Bun !== 'undefined' ? `bun ${Bun.version}` : `node ${process.version}`;
const results = { runtime, seconds: SECONDS, sampleRate: SR, processors: {} };
for (const [p, params] of [
  [onepole, { cutoff: 2000 }],
  [svf, { mode: 5, cutoff: 2000, q: 2, gain: 6 }],
  [saturate, { shape: 0, drive: 12 }],
  [saturate, { shape: 2, drive: 12 }],
  [delay, { time: 0.3 }],
  [plate, { decay: 2 }],
  [yin, { hop: 0.01 }],
]) {
  const input = p.spec.inputs === 1 ? [stereo[0]] : stereo;
  let t0 = performance.now();
  await WebAssembly.compile(await (await import('node:fs/promises')).readFile(p.spec.wasm));
  const compileMs = performance.now() - t0;
  await p.render({ sampleRate: SR, input, params });
  const times = [];
  for (let i = 0; i < 5; i++) {
    t0 = performance.now();
    await p.render({ sampleRate: SR, input, params });
    times.push(performance.now() - t0);
  }
  const best = Math.min(...times);
  const samples = SR * SECONDS * input.length;
  const key = `${p.spec.name}${params.shape !== undefined ? `-${['tanh', 'hard', 'cubic'][params.shape]}` : ''}`;
  results.processors[key] = {
    bestMs: +best.toFixed(1),
    realtime: +((SECONDS * 1000) / best).toFixed(0),
    nsPerSample: +((best * 1e6) / samples).toFixed(2),
    compileMs: +compileMs.toFixed(2),
  };
}
writeFileSync(process.argv[2], JSON.stringify(results, null, 2));
console.log(runtime);
for (const [k, v] of Object.entries(results.processors)) console.log(`${k.padEnd(14)} ${String(v.realtime).padStart(6)}x realtime  ${v.nsPerSample} ns/sample  compile ${v.compileMs} ms`);
