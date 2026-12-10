// Real-time budget of a representative rack (plans/01-existing-processors-20261210-bfd26955.md A9): a bass pumped by a
// drawn curve and a saw lead gated by MIDI, through a ladder filter an LFO moves, chorus, a tempo-synced delay and a
// reverb, into a limiter, on the musical clock at 120 BPM with a note every beat. Each render quantum of 128 frames at
// 48 kHz is one PreparedRack.processInto call, the call the rack worklet makes, timed with performance.now() after a
// warm-up; the report gives median, p95, p99 and worst callback times against the quantum's deadline (2.667 ms) and
// the quanta over it. Uses the built package (dist/: make build) in whatever runtime runs this file; writes JSON to
// argv[2]. Why offline: an AudioWorklet's own counters cannot resolve one quantum's time (A9), and the rack runs the
// same code in both.
// VERIFIED: on 2026-12-10 (Apple M5 Max, load average 11.6) Node 26.13.1 p99 0.098 ms and Bun 1.4.3 p99 0.078 ms, no quantum
// over the deadline (ARCH.md, Racks).
import { cpus, loadavg } from 'node:os';
import { writeFileSync } from 'node:fs';
import { PreparedRack } from '../dist/index.js';

const SR = 48000, QUANTUM = 128, WARMUP = 10, SECONDS = 120;
const paths = ['producers/sine', 'producers/saw', 'modulators/synth_lfo', 'filters/ladder_filter', 'effects/chorus', 'effects/delay', 'effects/reverb', 'effects/limiter'];
const processors = {};
for (const path of paths)
  for (const v of Object.values(await import(new URL(`../dist/${path}.js`, import.meta.url).href))) if (v?.spec && v?.render) processors[path] = v;

const unit = { min: 0, max: 1, scale: { kind: 'linear' } };
const doc = {
  tempo: [{ beat: 0, bpm: 120 }],
  nodes: [
    { id: 'bass', kind: 'processor', processor: 'producers/sine', params: { note: 33, level: -10 } },
    { id: 'pump', kind: 'curve', curve: { format: 'defuss-curve', version: 1, domain: 'unipolar', rate: { beats: 1 }, points: [{ id: 'a', x: 0, y: 0, segment: 'power', power: 3 }, { id: 'b', x: 0.5, y: 1, segment: 'hold' }] } },
    { id: 'bassGain', kind: 'gain', gain: 0 },
    { id: 'lead', kind: 'processor', processor: 'producers/saw', params: { note: 69, level: -18 } },
    { id: 'keys', kind: 'midi' },
    { id: 'leadGain', kind: 'gain', gain: 0 },
    { id: 'lfo', kind: 'processor', processor: 'modulators/synth_lfo', params: { sync: 0, frequency: 0.5 } },
    { id: 'filter', kind: 'processor', processor: 'filters/ladder_filter', params: { cutoff: 1200, resonance: 0.3 } },
    { id: 'chorus', kind: 'processor', processor: 'effects/chorus' },
    { id: 'delay', kind: 'processor', processor: 'effects/delay', sync: { frequency: { beats: 0.75, unit: 'Hz' } } },
    { id: 'reverb', kind: 'processor', processor: 'effects/reverb' },
    { id: 'master', kind: 'processor', processor: 'effects/limiter', capacity: 0.005 },
  ],
  audio: [
    { from: 'bass', to: 'bassGain' }, { from: 'bassGain', to: 'master' },
    { from: 'lead', to: 'leadGain' }, { from: 'leadGain', to: 'filter' }, { from: 'filter', to: 'chorus' }, { from: 'chorus', to: 'delay' },
    { from: 'delay', to: 'reverb' }, { from: 'reverb', to: 'master' }, { from: 'master', to: 'output' },
  ],
  mod: [
    { from: 'pump', to: 'bassGain', param: 'gain', amount: 1, range: unit },
    { from: 'keys', to: 'leadGain', param: 'gain', amount: 1, range: unit },
    { from: 'lfo', to: 'filter', param: 'cutoff', amount: 0.4 },
  ],
};
const beat = SR / 2, total = (WARMUP + SECONDS) * SR;
const events = [{ frame: 0, kind: 'play' }];
for (let b = 0; b * beat < total; b++) events.push({ frame: b * beat, kind: 'midi', node: 'keys', data: [0x90, 60 + (b % 8), 100] }, { frame: b * beat + beat / 2, kind: 'midi', node: 'keys', data: [0x80, 60 + (b % 8), 0] });

const rack = await PreparedRack.prepare(doc, { sampleRate: SR, processors, maxBlockFrames: QUANTUM });
if (!rack.enqueue(events)) throw new Error('rack bench: events refused');
const input = [new Float32Array(QUANTUM), new Float32Array(QUANTUM)], output = [new Float32Array(QUANTUM), new Float32Array(QUANTUM)];
const load = loadavg()[0];
for (let at = 0; at < WARMUP * SR; at += QUANTUM) rack.processInto(input, output, QUANTUM);
const times = new Float64Array(Math.floor((SECONDS * SR) / QUANTUM));
let peak = 0;
for (let k = 0; k < times.length; k++) {
  const t0 = performance.now();
  rack.processInto(input, output, QUANTUM);
  times[k] = performance.now() - t0;
  for (const x of output[0]) peak = Math.max(peak, Math.abs(x));
}
const sorted = Float64Array.from(times).sort(), at = (q) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
const deadline = (QUANTUM / SR) * 1000, round = (ms) => Math.round(ms * 1e4) / 1e4;
const report = {
  runtime: typeof Bun !== 'undefined' ? `bun ${Bun.version}` : `node ${process.version}`, cpu: cpus()[0]?.model, loadAverage: [load, loadavg()[0]].map((l) => Math.round(l * 10) / 10),
  sampleRate: SR, quantum: QUANTUM, seconds: SECONDS, quanta: times.length, latencyFrames: rack.outputLatencyFrames, outputPeak: peak,
  deadlineMs: round(deadline), ms: { median: round(at(0.5)), p95: round(at(0.95)), p99: round(at(0.99)), worst: round(sorted[sorted.length - 1]) },
  p99ShareOfDeadline: round(at(0.99) / deadline), missed: times.filter((t) => t > deadline).length,
};
writeFileSync(process.argv[2] ?? 'output/rack-bench.json', JSON.stringify(report, null, 2));
console.log(JSON.stringify(report));
