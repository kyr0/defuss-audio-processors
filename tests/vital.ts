/** Reference fixtures recorded from Vital's original modules (`make oracle`, tools/vital-oracle/) and the statistics
 * that describe a recorded signal. scripts/fixture-stats.ts stores stats() and a SHA-256 of every recorded input and
 * output in its JSON; module tests compare a port's output with the recorded samples and statistics. */
import { expect } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { create, type FFT } from '../src/analysis/fft.ts';
import type { ProcessorSpec } from '../src/spec.ts';

export const FIXTURES = join(import.meta.dir, 'fixtures');
/** Centers of the octave bands in Stats.bands, Hz; each band spans center / sqrt 2 to center * sqrt 2. */
export const BAND_CENTERS = [31.25, 62.5, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
const HISTOGRAM_BINS = 64;

export interface Histogram { min: number; max: number; bins: number[] }
export interface Stats {
  rms: number;
  peak: number;
  /** Mean value. */
  dc: number;
  /** Counts of samples in 64 equal bins over [min, max]; the last bin includes max. */
  histogram: Histogram;
  /** Energy per octave band in dB (10 log10 of the band's summed |X|^2 / n), over the zero-padded signal. */
  bands: number[];
}

export function readF32(path: string, channels: number): Float32Array[] {
  const bytes = readFileSync(path);
  const all = new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  const frames = all.length / channels;
  return Array.from({ length: channels }, (_, c) => all.slice(c * frames, (c + 1) * frames));
}

export function histogram(x: Float32Array, min: number, max: number): Histogram {
  const bins = Array.from({ length: HISTOGRAM_BINS }, () => 0);
  const width = (max - min) / HISTOGRAM_BINS || 1;
  for (const v of x) bins[Math.min(HISTOGRAM_BINS - 1, Math.max(0, Math.floor((v - min) / width)))]!++;
  return { min, max, bins };
}

const ffts = new Map<number, Promise<FFT>>();

export async function stats(x: Float32Array, sampleRate: number): Promise<Stats> {
  let sum = 0, energy = 0, peak = 0, min = Infinity, max = -Infinity;
  for (const v of x) {
    sum += v; energy += v * v; peak = Math.max(peak, Math.abs(v)); min = Math.min(min, v); max = Math.max(max, v);
  }
  let n = 32;
  while (n < x.length) n *= 2;
  if (!ffts.has(n)) ffts.set(n, create(n));
  const fft = await ffts.get(n)!;
  fft.time.fill(0).set(x);
  const X = fft.forward();
  const power = (k: number) => (k === 0 ? X[0]! ** 2 : k === n / 2 ? X[1]! ** 2 : X[2 * k]! ** 2 + X[2 * k + 1]! ** 2);
  const bands = BAND_CENTERS.map((fc) => {
    let e = 0;
    for (let k = Math.ceil((fc / Math.SQRT2) * n / sampleRate); k < Math.min(n / 2 + 1, (fc * Math.SQRT2 * n) / sampleRate); k++) e += power(k);
    return +(10 * Math.log10(e / n + 1e-30)).toFixed(4);
  });
  return { rms: Math.sqrt(energy / x.length), peak, dc: sum / x.length, histogram: histogram(x, min, max), bands };
}

export interface Fixture {
  json: {
    module: string; case: string; sampleRate: number; block: number; frames: number;
    input: { name: string; file: string } | null;
    params: Record<string, number>; events: { frame: number; param: string; value: number }[];
    output: { file: string; channels: number; stats?: Stats[] };
    [key: string]: unknown;
  };
  /** The recorded input signal, both channels, or null for a module without audio input. */
  input: Float32Array[] | null;
  output: Float32Array[];
}

export function fixture(module: string, name: string): Fixture {
  const dir = join(FIXTURES, module);
  const json = JSON.parse(readFileSync(join(dir, `${name}.json`), 'utf8')) as Fixture['json'];
  return {
    json,
    input: json.input ? readF32(join(dir, json.input.file), 2) : null,
    output: readF32(join(dir, json.output.file), json.output.channels),
  };
}

/** Asserts that `actual` matches the fixture sample by sample within `tolerance` (absolute), and that its RMS and its
 * octave bands within 40 dB of the strongest band match the recorded statistics (weaker bands can differ by decibels
 * while the samples stay within tolerance). */
export async function expectFixture(actual: Float32Array[], f: Fixture, tolerance: number): Promise<void> {
  expect(actual.length).toBe(f.output.length);
  for (let c = 0; c < actual.length; c++) {
    const a = actual[c]!, r = f.output[c]!;
    expect(a.length).toBe(r.length);
    let worst = 0, at = 0;
    for (let i = 0; i < r.length; i++) {
      const e = Math.abs(a[i]! - r[i]!);
      if (!(e <= worst)) {
        worst = e;
        at = i;
      }
    }
    expect({ case: f.json.case, channel: c, maxError: worst, at, ok: worst <= tolerance }).toMatchObject({ ok: true });
    const recorded = f.json.output.stats?.[c];
    if (!recorded) throw new Error(`${f.json.module}/${f.json.case}: no stats; run make oracle`);
    const s = await stats(a, f.json.sampleRate);
    expect(Math.abs(s.rms - recorded.rms)).toBeLessThanOrEqual(tolerance + 1e-6 * recorded.rms);
    const strongest = Math.max(...recorded.bands);
    s.bands.forEach((b, k) => {
      if (recorded.bands[k]! > strongest - 40) expect({ band: k, delta: Math.abs(b - recorded.bands[k]!) < 0.1 }).toEqual({ band: k, delta: true });
    });
  }
}

/** A module instance's exports as tests call them directly. */
export type Exports = { memory: WebAssembly.Memory } & Record<string, (...args: number[]) => number>;

/** Runs a recorded stereo case through one instance of `module` in blocks of the oracle's control block: the case's
 * params, then each event before its block ("reset" as a reset). `table`, for a test build with -DDAP_TEST_TABLE,
 * replaces the module's coefficient table with the one Vital recorded. It drives the raw exports rather than render():
 * the table must be written into the instance between init and the first sample, which render() offers no step for.
 * VERIFIED: on every recorded case with a reset (six filters' modulation or spread cases, comb_filter's reset case)
 * render() with `{ frame, reset: true }` events gives the same samples as this function. */
export function runCase(spec: ProcessorSpec, module: WebAssembly.Module, f: Fixture, table?: Float32Array): Float32Array[] {
  const ex = new WebAssembly.Instance(module, {}).exports as Exports;
  expect(ex.dap_init!(f.json.sampleRate, 2, 0)).toBe(0);
  if (table) new Float32Array(ex.memory.buffer, ex.dap_test_table!(), table.length).set(table);
  const id = (name: string) => spec.params.findIndex((p) => p.name === name);
  for (const [name, value] of Object.entries(f.json.params)) ex.dap_set!(id(name), value);
  const out = [0, 1].map(() => new Float32Array(f.json.frames));
  const block = f.json.block;
  for (let b = 0; b < f.json.frames; b += block) {
    for (const e of f.json.events.filter((e) => e.frame === b))
      if (e.param === 'reset') ex.dap_reset!();
      else ex.dap_set!(id(e.param), e.value);
    for (let c = 0; c < 2; c++) new Float32Array(ex.memory.buffer, ex.dap_input!(c), block).set(f.input![c]!.subarray(b, b + block));
    ex.dap_process!(0, block);
    for (let c = 0; c < 2; c++) out[c]!.set(new Float32Array(ex.memory.buffer, ex.dap_output!(c), block), b);
  }
  return out;
}
