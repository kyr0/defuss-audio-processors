// Times offline rendering of the built package (dist/) in whatever runtime runs this file: 20 s of stereo noise at
// 48 kHz per processor (mono for single-input ones, four channels for loudness_match, 20 s of output for generators),
// best of 5 renders after one warm-up.
// Every processor in the package's exports runs; `chosen` gives some of them non-default settings. Writes JSON to argv[2].
// VERIFIED: the README speed table comes from this script (Node 26.13.1, 2026-12-04).
import { readFileSync, writeFileSync } from 'node:fs';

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
const chosen = {
  onepole_filter: [{ cutoff: 2000 }],
  trapezoidal_svf: [{ mode: 5, cutoff: 2000, q: 2, gain: 6 }],
  adaa_saturate: [{ shape: 0, drive: 12 }, { shape: 2, drive: 12 }],
  delay_line: [{ time: 0.3 }],
  plate: [{ decay: 2 }],
  yin: [{ hop: 0.01 }],
};
const { exports } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const all = [];
for (const [key, e] of Object.entries(exports)) {
  if (key === '.' || key === './worklet') continue;
  for (const v of Object.values(await import(new URL(`.${e.import.slice(1)}`, new URL('../', import.meta.url)).href)))
    if (v && v.spec && typeof v.render === 'function' && !all.includes(v)) all.push(v);
}
for (const [p, params] of all.flatMap((p) => (chosen[p.spec.name] ?? [{}]).map((params) => [p, params]))) {
  // More than two inputs (loudness_match: reference and signal pairs) get one noise per extra channel.
  const input = p.spec.inputs === 0 ? [] : p.spec.inputs === 1 ? [stereo[0]]
    : p.spec.inputs > 2 ? Array.from({ length: p.spec.inputs }, (_, c) => stereo[c] ?? noise(c + 1)) : stereo;
  let t0 = performance.now();
  await WebAssembly.compile(await (await import('node:fs/promises')).readFile(p.spec.wasm));
  const compileMs = performance.now() - t0;
  const frames = input.length ? undefined : SR * SECONDS;
  await p.render({ sampleRate: SR, input, params, frames });
  const times = [];
  for (let i = 0; i < 5; i++) {
    t0 = performance.now();
    await p.render({ sampleRate: SR, input, params, frames });
    times.push(performance.now() - t0);
  }
  const best = Math.min(...times);
  const samples = SR * SECONDS * Math.max(1, input.length);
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
