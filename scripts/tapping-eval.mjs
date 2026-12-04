// The tap detector's evaluation with this port, next to the original's recorded results, and the speed of the offline
// detector, original against port, in whatever runtime runs this file (needs dist/: make build):
//   node scripts/tapping-eval.mjs [--original=<defuss-drum-machine dir>] [--rounds=N] [--out=file.json]
//   bun scripts/tapping-eval.mjs ...
// Tables: the evaluation of tests/analysis/tapping/evaluate.mjs run on the port (the original's evaluate.mjs and
// baseline.mjs, ported), each line beside the original's from tests/fixtures/analysis/tapping/reference.json, plus how
// many recorded tap lists the port reproduces frame for frame.
// Speed: detectTaps over the 16 composite takes (154 s at 24 kHz) with the original's calibrated profiles, both
// implementations in one process. After WARMUP untimed rounds each, they alternate round by round, the order rotating,
// so host drift hits both alike (the method of scripts/ab.mjs); reports the median and p95 ms per round and times
// realtime. The original (--original, default plans/defuss-drum-machine) needs its built dist/; without it only the
// port runs.
// VERIFIED: a run on 2026-12-04 at 23:55 UTC (Node 26.13.1 and Bun 1.4.3, 20 rounds, load average near 6) printed every
// table equal to the original's, 86 of 86 tap lists equal, and the original taking 7.63x (Node) and 7.25x (Bun) the
// port's time.
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { compositeTakes, evaluate, tapRow } from '../tests/analysis/tapping/evaluate.mjs';
import { scaleRms, wav } from '../tests/analysis/tapping/scenes.mjs';

const root = resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);
const option = (name, fallback) => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const rounds = Number(option('rounds', 20)), WARMUP = 3;
const originalDir = resolve(option('original', join(root, 'plans/defuss-drum-machine')));
const out = option('out', undefined);
const runtime = typeof Bun !== 'undefined' ? `bun ${Bun.version}` : `node ${process.version}`;
const log = (msg, kv = {}) => console.log(`${new Date().toISOString()} INFO ${msg}`, ...Object.entries(kv).map(([k, v]) => `${k}=${v}`));

const port = await import(pathToFileURL(join(root, 'dist/analysis/tapping.js')).href);
const reference = JSON.parse(readFileSync(join(root, 'tests/fixtures/analysis/tapping/reference.json'), 'utf8'));
const run = await evaluate({ ...port, spectrum: (rate) => port.TapSpectrum.open(rate) });

// Tables.
const row = (name, t) => `${name.padEnd(56)} ${String(t.tp).padStart(4)} ${String(t.fp).padStart(5)} ${String(t.fn).padStart(6)} ${t.f1.toFixed(4).padStart(7)} ${`${t.medianAbsMs.toFixed(2)} / ${t.p95AbsMs.toFixed(2)}`.padStart(15)}`;
const names = { lowBand: 'Low-band peaks with upper-band contrast', kurtosis: 'Positive change in kurtosis', roomOnly: 'Multiband attack, room calibration only', calibrated: 'Multiband attack and personal tap calibration' };
console.log(`\nDetector (400 contacts in 16 takes, ±25 ms)                 Hits Extra Missed      F1  Median/p95 ms`);
for (const [m, name] of Object.entries(names)) {
  console.log(row(`${name}, port`, run.results.totals[m]));
  console.log(row(`${name}, original`, reference.results.totals[m]));
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const tables = Object.fromEntries(Object.keys(reference.results).map((k) => [k, same(run.results[k], reference.results[k])]));
const frames = (c) => c.taps.map((t) => t.slice(0, 3).join('/')).join(' ');
const cases = Object.keys(run.cases), equalCases = cases.filter((n) => frames(run.cases[n]) === frames(reference.cases[n]));
const { tempo } = run.results;
console.log(`\nKick grid: ${tempo.correctSteps}/${tempo.expectedSteps} sixteenth steps, max BPM error ${tempo.maxBpmError.toFixed(3)}`);
console.log(`Tables equal to the original's: ${Object.entries(tables).map(([k, v]) => `${k} ${v ? 'yes' : 'NO'}`).join(', ')}`);
console.log(`Tap lists equal frame for frame (frame, reported frame, velocity): ${equalCases.length}/${cases.length}\n`);

// Speed.
const ambient = scaleRms(wav('709869'), 0.0026);
const inputs = compositeTakes(ambient).flatMap(({ label, takes }) => takes.map((t) => ({ pcm: t.pcm, profile: reference.profiles[`${label}/trained`] })));
const seconds = inputs.reduce((s, x) => s + x.pcm.length, 0) / 24000;
const variants = [{ name: 'port', api: port }];
if (existsSync(join(originalDir, 'dist/tapping.js'))) variants.unshift({ name: 'original', api: await import(pathToFileURL(join(originalDir, 'dist/tapping.js')).href) });
else log('original not found, timing the port only', { dir: originalDir });
const pass = async (api) => {
  const taps = [];
  for (const { pcm, profile } of inputs) taps.push(...(await api.detectTaps(pcm, profile)).map(tapRow));
  return taps;
};
const results = await Promise.all(variants.map((v) => pass(v.api)));
const identicalFrames = results.every((r) => same(r.map((t) => t.slice(0, 3)), results[0].map((t) => t.slice(0, 3))));
for (const v of variants) for (let k = 0; k < WARMUP; k++) await pass(v.api);
const times = variants.map(() => []);
for (let r = 0; r < rounds; r++)
  for (let j = 0; j < variants.length; j++) {
    const v = (r + j) % variants.length, t0 = performance.now();
    await pass(variants[v].api);
    times[v].push(performance.now() - t0);
  }
const quantile = (sorted, q) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
const speed = variants.map((v, k) => {
  const t = times[k].sort((a, b) => a - b), median = quantile(t, 0.5);
  return { name: v.name, medianMs: +median.toFixed(2), p95Ms: +quantile(t, 0.95).toFixed(2), realtime: Math.round((seconds * 1000) / median) };
});
for (const s of speed) s.ratio = +(s.medianMs / speed.at(-1).medianMs).toFixed(2);
console.log(`Offline detector over ${seconds.toFixed(1)} s of takes (${runtime}, ${rounds} rounds): taps of both equal frame for frame: ${identicalFrames}`);
for (const s of speed) console.log(`  ${s.name.padEnd(9)} median ${s.medianMs} ms, p95 ${s.p95Ms} ms, ${s.realtime}x realtime, ${s.ratio}x the port's time`);
const wasmBytes = statSync(join(root, 'wasm/analysis/tapping.wasm')).size;
console.log(`  tapping.wasm ${wasmBytes} bytes`);
if (out) {
  writeFileSync(out, JSON.stringify({ runtime, date: new Date().toISOString(), totals: run.results.totals, tables, equalCases: equalCases.length, cases: cases.length, seconds, rounds, warmup: WARMUP, identicalFrames, speed, wasmBytes }, null, 2));
  log('written', { out });
}
