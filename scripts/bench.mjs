// Times offline rendering of the built package (dist/) in whatever runtime runs this file: 20 s of stereo noise at
// 48 kHz per processor (mono for single-input ones, four channels for the four-input loudness_match, sidechain_compressor
// and vocoder, 20 s of output for generators),
// best of 5 renders after one warm-up.
// Every processor in the package's exports runs; `chosen` gives some of them non-default settings (the modules whose
// defaults pass the input untouched get active ones), `scheduled` sample-accurate events. Writes JSON to argv[2].
// VERIFIED: the README speed table comes from this script (Node 26.13.1 and Bun 1.4.3, 2026-12-04; the rows of the EDM
// plan's processors 2026-12-05).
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
  defuss_reverb: [{ decay: 2 }],
  yin: [{ hop: 0.01 }],
  // Eight bands on: a 24 dB/octave low cut, six bells and a high shelf.
  parametric_eq: [{ b1Type: 4, b2Type: 1, b2Gain: 3, b3Type: 1, b3Gain: -3, b4Type: 1, b4Gain: 3, b5Type: 1, b5Gain: -3,
    b6Type: 1, b6Gain: 3, b7Type: 1, b7Gain: -3, b8Type: 3, b8Gain: -2 }],
  stereo_imager: [{ width: 1.5, monoBelow: 120 }],
  stutter: [{ active: 1 }],
  tape_stop: [{ stopTime: 2, startTime: 2 }],
};
// tape_stop: a stop every 5 s and a start 2 s later, so the slowdown and spin-up ramps fill 80% of the render.
const scheduled = {
  tape_stop: Array.from({ length: SECONDS / 5 }, (_, k) => [
    { frame: (5 * k + 0.5) * SR, param: 'stop', value: 1 },
    { frame: (5 * k + 2.5) * SR, param: 'stop', value: 0 },
  ]).flat(),
};
const { exports } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const all = [];
for (const [key, e] of Object.entries(exports)) {
  if (key === '.' || key === './worklet') continue;
  for (const v of Object.values(await import(new URL(`.${e.import.slice(1)}`, new URL('../', import.meta.url)).href)))
    // the Wasm modules: an instrument of another package (src/instrument.ts) runs in its own engine
    if (v && v.spec?.wasm && typeof v.render === 'function' && !all.includes(v)) all.push(v);
}
for (const [p, params] of all.flatMap((p) => (chosen[p.spec.name] ?? [{}]).map((params) => [p, params]))) {
  // More than two inputs (loudness_match's reference and signal, the sidechain's audio and key, the vocoder's carrier and
  // modulator) get one noise per extra channel.
  const input = p.spec.inputs === 0 ? [] : p.spec.inputs === 1 ? [stereo[0]]
    : p.spec.inputs > 2 ? Array.from({ length: p.spec.inputs }, (_, c) => stereo[c] ?? noise(c + 1)) : stereo;
  let t0 = performance.now();
  await WebAssembly.compile(await (await import('node:fs/promises')).readFile(p.spec.wasm));
  const compileMs = performance.now() - t0;
  const frames = input.length ? undefined : SR * SECONDS, events = scheduled[p.spec.name];
  await p.render({ sampleRate: SR, input, params, frames, events });
  const times = [];
  for (let i = 0; i < 5; i++) {
    t0 = performance.now();
    await p.render({ sampleRate: SR, input, params, frames, events });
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
