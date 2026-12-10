// Interleaved A/B timing of one processor's Wasm builds, in whatever runtime runs this file (needs dist/: make build):
//   node scripts/ab.mjs <module> <a.wasm> <b.wasm> [more.wasm ...] [name=value ...] [--channels=N] [--rounds=N]
//        [--seconds=S] [--out=file.json]
// Each build gets its own engine on bench.mjs's input (LCG noise at 48 kHz, one seed per channel; channels default to
// the spec's inputs, else stereo). After an untimed warm-up of WARMUP seconds per build (thousands of process calls,
// past the engines' tier-up), the builds render the same S seconds in alternating rounds whose order rotates, so host
// drift hits all alike. Reports median and p95 ns per sample per build, each median's ratio to the first build's, and
// whether fresh 2 s renders (same params, no events) of all builds are bit-identical to the first's.
// VERIFIED: a rerun on 2026-12-04 (Node 26.13.1, 20 rounds) reproduced ladder_filter's stereo speedup against a
// fresh build of 6ae67c9, 35.06 -> 17.42 ns/sample, with identical output.
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createEngine, load } from '../dist/index.js';

const SR = 48000;
const WARMUP = 20;
const args = process.argv.slice(2);
const option = (name, fallback) => Number(args.find((a) => a.startsWith(`--${name}=`))?.split('=')[1] ?? fallback);
const [name, ...files] = args.filter((a) => !a.startsWith('--') && !a.includes('='));
const params = Object.fromEntries(args.filter((a) => !a.startsWith('--') && a.includes('=')).map((a) => [a.split('=')[0], Number(a.split('=')[1])]));
const rounds = option('rounds', 30), seconds = option('seconds', 1);
const out = args.find((a) => a.startsWith('--out='))?.slice(6);
if (!name || files.length < 2) throw new Error('usage: ab.mjs <module> <a.wasm> <b.wasm> [...] [name=value ...] [--channels=N] [--rounds=N] [--seconds=S] [--out=file.json]');

const { exports } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
let spec;
for (const [key, e] of Object.entries(exports))
  if (key !== '.' && key !== './worklet' && !key.includes('*')) // a pattern export (./ui/*) names no file
    for (const v of Object.values(await import(new URL(`.${e.import.slice(1)}`, new URL('../', import.meta.url)).href)))
      if (v?.spec?.name === name) spec = v.spec;
if (!spec) throw new Error(`no processor named ${name} in the package's exports`);

const channels = option('channels', spec.inputs === 0 ? spec.outputs : spec.inputs ?? 2);
const noise = (seed, length) => {
  const x = new Float32Array(length);
  let s = seed;
  for (let i = 0; i < length; i++) x[i] = 0.5 * ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 31 - 1);
  return x;
};
const input = Array.from({ length: spec.inputs === 0 ? 0 : channels }, (_, c) => noise(c + 1, SR * 2));
const variants = await Promise.all(files.map(async (file) => {
  const s = { ...spec, wasm: pathToFileURL(resolve(file)) };
  return { file, spec: s, module: await load(s) };
}));

/** Renders `frames` of the input through `engine` in its blocks; returns the outputs when `keep` is set. */
function run(engine, frames, keep) {
  const kept = keep ? engine.outputs.map(() => new Float32Array(frames)) : null;
  for (let at = 0; at < frames; at += engine.block) {
    const n = Math.min(engine.block, frames - at), from = at % (input[0]?.length ?? 1);
    engine.inputs.forEach((b, c) => b.set(input[c].subarray(from, from + n)));
    engine.process(n);
    kept?.forEach((k, c) => k.set(engine.outputs[c].subarray(0, n), at));
  }
  return kept;
}

const fresh = (v) => createEngine(v.spec, v.module, SR, channels, params);
const reference = variants.map((v) => run(fresh(v), SR * 2, true));
const same = (a, b) => a.length === b.length && a.every((x, c) => Buffer.compare(Buffer.from(x.buffer), Buffer.from(b[c].buffer)) === 0);
const engines = variants.map(fresh);
for (const engine of engines) for (let k = 0; k < WARMUP / seconds; k++) run(engine, SR * seconds);
const times = variants.map(() => []);
for (let r = 0; r < rounds; r++)
  for (let j = 0; j < variants.length; j++) {
    const v = (r + j) % variants.length;
    const t0 = performance.now();
    run(engines[v], SR * seconds);
    times[v].push(((performance.now() - t0) * 1e6) / (SR * seconds * Math.max(1, channels)));
  }

const quantile = (sorted, q) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
const runtime = typeof Bun !== 'undefined' ? `bun ${Bun.version}` : `node ${process.version}`;
const rows = variants.map((v, k) => {
  const t = times[k].sort((a, b) => a - b);
  return { file: v.file, medianNs: +quantile(t, 0.5).toFixed(2), p95Ns: +quantile(t, 0.95).toFixed(2), identical: same(reference[k], reference[0]) };
});
for (const row of rows) row.ratio = +(row.medianNs / rows[0].medianNs).toFixed(3);
const result = { runtime, module: name, channels, params, rounds, seconds, warmup: WARMUP, variants: rows };
if (out) writeFileSync(out, JSON.stringify(result, null, 2));
console.log(`${runtime}: ${name}, ${channels} ch, ${rounds} rounds of ${seconds} s, ns/sample (median / p95), ratio to the first`);
for (const r of rows) console.log(`${r.file.padEnd(40)} ${String(r.medianNs).padStart(7)} / ${String(r.p95Ns).padStart(7)}  x${r.ratio}${r.identical ? '' : '  OUTPUT DIFFERS'}`);
