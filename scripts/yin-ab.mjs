// A/B timing of the YIN module's two difference functions, per analysis: the FFT build (wasm/yin.wasm) against the
// direct SIMD build (tmp/yin-direct.wasm, early exit at the first accepted dip). With a hop of 256 samples every
// process(256) call runs exactly one analysis, and each call is timed. Variants alternate in rounds inside one
// process, so drift of the host affects both alike. Writes JSON to argv[2].
// VERIFIED: the README and ARCH.md YIN timings come from this script.
import { writeFileSync } from 'node:fs';
import { createEngine, load } from '../dist/index.js';
import { yin } from '../dist/analysis/yin.js';

const SR = 48000;
const HOP = 256;
const ROUNDS = 10;
const CALLS = 200; // per round and variant
const variants = {
  fft: yin.spec,
  direct: { ...yin.spec, wasm: new URL('../tmp/yin-direct.wasm', import.meta.url) },
};
let seed = 1;
const rand = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 31 - 1;
const signal = (fn) => Float32Array.from({ length: SR * 2 }, (_, i) => fn(i / SR));
const signals = {
  // a whistle: a sine gliding 1 to 3 kHz and back within 2 s, with a little breath noise
  whistle: signal((t) => 0.4 * Math.sin(2 * Math.PI * (1000 * t + 500 * t * t * (t < 1 ? 1 : -1) + (t < 1 ? 0 : 2000 * (t - 1)))) + 0.02 * rand()),
  voiced: signal((t) => 0.4 * Math.sin(2 * Math.PI * 220 * t) + 0.2 * Math.sin(2 * Math.PI * 440 * t) + 0.1 * Math.sin(2 * Math.PI * 660 * t)),
  noise: signal(() => 0.3 * rand()),
};
const cases = [
  { name: 'whistle 512', n: 512, params: { fmin: 600, fmax: 6000 }, signals: ['whistle', 'noise'] },
  ...[512, 1024, 2048, 4096].map((n) => ({ name: `full range ${n}`, n, params: { fmin: (2 * SR) / n, fmax: 2000 }, signals: ['voiced', 'noise'] })),
];
const quantile = (sorted, q) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
const runtime = typeof Bun !== 'undefined' ? `bun ${Bun.version}` : `node ${process.version}`;
const results = { runtime, hop: HOP, calls: ROUNDS * CALLS, cases: [] };

for (const c of cases)
  for (const name of c.signals) {
    const x = signals[name];
    const engines = {};
    for (const [v, spec] of Object.entries(variants))
      engines[v] = createEngine(spec, await load(spec), SR, 1, { ...c.params, threshold: 0.1, hop: HOP / SR }, c.n / SR);
    const times = { fft: [], direct: [] };
    const run = (engine, out, calls) => {
      for (let k = 0; k < calls; k++) {
        const at = (k * HOP) % (x.length - HOP);
        engine.inputs[0].set(x.subarray(at, at + HOP));
        const t0 = performance.now();
        engine.process(HOP);
        out?.push(performance.now() - t0);
      }
    };
    for (const engine of Object.values(engines)) run(engine, null, 20 * CALLS); // warm-up past the engines' tier-up
    for (let r = 0; r < ROUNDS; r++) for (const v of Object.keys(engines)) run(engines[v], times[v], CALLS);
    const row = { case: c.name, signal: name };
    for (const [v, t] of Object.entries(times)) {
      t.sort((a, b) => a - b);
      row[v] = { p50us: +(quantile(t, 0.5) * 1000).toFixed(2), p95us: +(quantile(t, 0.95) * 1000).toFixed(2) };
    }
    results.cases.push(row);
  }
writeFileSync(process.argv[2], JSON.stringify(results, null, 2));
console.log(`${runtime}: µs per analysis (p50 / p95), hop ${HOP}`);
for (const r of results.cases)
  console.log(`${`${r.case}, ${r.signal}`.padEnd(26)} fft ${r.fft.p50us} / ${r.fft.p95us}   direct ${r.direct.p50us} / ${r.direct.p95us}`);
