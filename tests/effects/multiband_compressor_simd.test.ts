/** The SIMD128 paths of multiband_compressor (bands in lanes) and of the linkwitz_riley_filter module (both channels'
 * crossovers in lanes) against their scalar paths: each module built without -msimd128 takes the scalar code that
 * main shipped, and the two builds must give the same bits for every sample. Wasm leaves a NaN result's sign and
 * payload to the engine (.vae/MEMORY.md), so a NaN equals any NaN; every number must match bit for bit. Inputs mix
 * noise, a quiet passage that the lower thresholds lift, a burst at 30 times full scale, and silence long enough for
 * the crossovers and envelopes to decay through the 1e-20 flush threshold; events switch every band layout, move every
 * parameter (the crossovers included), and reset; the host splits processing into random blocks. */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { multibandCompressor as compressor } from '../../src/effects/multiband_compressor.ts';
import { linkwitzRileyFilter } from '../../src/filters/linkwitz_riley_filter.ts';
import { createEngine } from '../../src/offline.ts';
import { RESET, type ProcessorSpec } from '../../src/spec.ts';
import { compileWasm } from '../cc.ts';
import { noise, SR } from '../dsp.ts';

/** The module's scalar build: no -msimd128, so its `#ifdef __wasm_simd128__` paths drop out. */
function scalarBuild(source: string): WebAssembly.Module {
  const { wasm, stderr } = compileWasm(source);
  expect(stderr).toBe('');
  return new WebAssembly.Module(readFileSync(wasm));
}

const isNaN32 = (bits: number) => (bits & 0x7f800000) === 0x7f800000 && (bits & 0x7fffff) !== 0;
/** Index of the first sample whose bits differ (NaN against NaN counts as equal), or -1. */
function firstDifference(a: Float32Array, b: Float32Array): number {
  const x = new Uint32Array(a.buffer, a.byteOffset, a.length), y = new Uint32Array(b.buffer, b.byteOffset, b.length);
  if (x.length !== y.length) return 0;
  return x.findIndex((v, i) => v !== y[i] && !(isNaN32(v) && isNaN32(y[i]!)));
}

type Event = { frame: number; param: string; value: number };

/** Renders `input` through `module` in random block splits, with `events` (param 'reset' for a reset). */
function run(spec: ProcessorSpec, module: WebAssembly.Module, input: Float32Array[], events: Event[], seed: number): Float32Array[] {
  const engine = createEngine(spec, module, SR, input.length);
  for (const e of events) engine.schedule(e.frame, e.param === 'reset' ? RESET : spec.params.findIndex((p) => p.name === e.param), e.value);
  const length = input[0]!.length;
  const out = engine.outputs.map(() => new Float32Array(length));
  let s = seed;
  for (let at = 0; at < length; ) {
    s = (s * 1103515245 + 12345) % 2 ** 31;
    const n = Math.min(length - at, 1 + (s % engine.block));
    engine.inputs.forEach((b, c) => b.set(input[c]!.subarray(at, at + n)));
    engine.process(n);
    engine.outputs.forEach((b, c) => out[c]!.set(b.subarray(0, n), at));
    at += n;
  }
  return out;
}

/** Noise, then -70 dB, then a burst at 30 times full scale, then silence; per channel its own noise. */
function program(length: number, seed: number): Float32Array {
  const x = noise(length, seed, 0.8);
  return x.map((v, i) => (i < 60000 ? v : i < 90000 ? v * 3e-4 : i < 96000 ? v * 30 : 0));
}

describe('the SIMD builds equal the scalar builds bit for bit', () => {
  test('multiband_compressor: 1 to 5 channels, every band layout and parameter, resets, decay through the flush threshold', async () => {
    const scalar = scalarBuild('wasm/effects/multiband_compressor.c');
    const vector = await compressor.load();
    // 2.5 s of silence after the burst: the crossovers' and envelopes' states fall below 1e-20 and are flushed to 0.
    const length = 216000;
    const events: Event[] = [
      { frame: 5000, param: 'attack', value: 0.1 }, { frame: 5000, param: 'release', value: 0.9 },
      { frame: 9000, param: 'lowUpperThreshold', value: -40 }, { frame: 9000, param: 'lowUpperRatio', value: 0.3 },
      { frame: 13000, param: 'bandUpperThreshold', value: -10 }, { frame: 13000, param: 'bandLowerRatio', value: -0.7 },
      { frame: 17000, param: 'highLowerThreshold', value: -20 }, { frame: 17000, param: 'highUpperRatio', value: 0.5 },
      { frame: 21000, param: 'lowGain', value: -12 }, { frame: 21000, param: 'highGain', value: 30 },
      { frame: 25000, param: 'mix', value: 0.4 }, { frame: 27000, param: 'reset', value: 0 },
      { frame: 30000, param: 'enabledBands', value: 1 }, { frame: 36000, param: 'bandGain', value: 3 },
      { frame: 40000, param: 'enabledBands', value: 2 }, { frame: 46000, param: 'reset', value: 0 },
      { frame: 50000, param: 'enabledBands', value: 3 }, { frame: 55000, param: 'mix', value: 1 },
      { frame: 58000, param: 'enabledBands', value: 0 }, { frame: 59000, param: 'attack', value: 1 },
      { frame: 60000, param: 'lowLowerThreshold', value: -60 }, { frame: 60000, param: 'lowLowerRatio', value: 1 },
      { frame: 60000, param: 'bandLowerThreshold', value: -55 }, { frame: 60000, param: 'bandLowerRatio', value: 1 },
      { frame: 60000, param: 'highLowerRatio', value: 1 }, { frame: 60000, param: 'release', value: 0 },
      // The crossovers in every layout; at 43000 the 900 Hz low crossover pushes the high one from 1000 to 1800 Hz.
      { frame: 19000, param: 'lowCrossover', value: 300 }, { frame: 23000, param: 'highCrossover', value: 6000 },
      { frame: 33000, param: 'lowCrossover', value: 900 }, { frame: 43000, param: 'highCrossover', value: 1000 },
      { frame: 52000, param: 'lowCrossover', value: 40 }, { frame: 56000, param: 'highCrossover', value: 16000 },
    ];
    for (let channels = 1; channels <= 5; channels++) {
      const input = Array.from({ length: channels }, (_, c) => program(length, c + 1));
      const v = run(compressor.spec, vector, input, events, 7 + channels);
      const s = run(compressor.spec, scalar, input, events, 7 + channels);
      s.forEach((r, c) => expect({ channels, c, at: firstDifference(v[c]!, r) }).toEqual({ channels, c, at: -1 }));
      // The tail is flushed to exact zeros, so the comparison covered the flush threshold.
      expect(v.every((y) => y.subarray(length - 1000).every((x) => x === 0))).toBe(true);
    }
  });

  test('multiband_compressor: each band layout from the stream start, mono and stereo', async () => {
    // A layout set before the first sample takes effect at frame 0, so the first block's ramp-in runs in every layout.
    const scalar = scalarBuild('wasm/effects/multiband_compressor.c');
    const vector = await compressor.load();
    for (let layout = 0; layout < 4; layout++)
      for (const channels of [1, 2]) {
        const input = Array.from({ length: channels }, (_, c) => program(100000, 10 + c).subarray(50000));
        const events = [{ frame: 0, param: 'enabledBands', value: layout }];
        const v = run(compressor.spec, vector, input, events, layout + 1);
        const s = run(compressor.spec, scalar, input, events, layout + 1);
        s.forEach((r, c) => expect({ layout, channels, c, at: firstDifference(v[c]!, r) }).toEqual({ layout, channels, c, at: -1 }));
      }
  });

  test('linkwitz_riley_filter: cutoff events, a reset, decay through the flush threshold', async () => {
    const scalar = scalarBuild('wasm/filters/linkwitz_riley_filter.c');
    const length = 200000;
    const input = [1, 2].map((s) => noise(length, s, 0.9).map((x, i) => (i < 20000 || (i > 30000 && i < 31000) ? x : 0)));
    const events: Event[] = [
      { frame: 3000, param: 'cutoff', value: 120 }, { frame: 7000, param: 'cutoff', value: 20 },
      { frame: 11000, param: 'cutoff', value: 18000 }, { frame: 15000, param: 'cutoff', value: 2500 },
      { frame: 30000, param: 'reset', value: 0 }, { frame: 30500, param: 'cutoff', value: 60 },
    ];
    const v = run(linkwitzRileyFilter.spec, await linkwitzRileyFilter.load(), input, events, 3);
    const s = run(linkwitzRileyFilter.spec, scalar, input, events, 3);
    s.forEach((r, c) => expect({ c, at: firstDifference(v[c]!, r) }).toEqual({ c, at: -1 }));
    expect(v.every((y) => y.subarray(length - 1000).every((x) => x === 0))).toBe(true);
  });
});
