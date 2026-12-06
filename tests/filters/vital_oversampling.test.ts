/** The `oversampling` parameter of the Vital filters with a drive (svf, ladder, sallen_key, dirty, diode and phaser
 * filters; c/lib/vital_filter.h): what it costs in delay, what it buys in aliasing, and when a change applies. */
import { describe, expect, test } from 'bun:test';
import { diodeFilter } from '../../src/filters/diode_filter.ts';
import { dirtyFilter } from '../../src/filters/dirty_filter.ts';
import { ladderFilter } from '../../src/filters/ladder_filter.ts';
import { phaserFilter } from '../../src/filters/phaser_filter.ts';
import { sallenKeyFilter } from '../../src/filters/sallen_key_filter.ts';
import { svfFilter } from '../../src/filters/svf_filter.ts';
import { createEngine } from '../../src/offline.ts';
import type { Processor } from '../../src/processor.ts';
import { impulse, noise, response, same, SR } from '../dsp.ts';
import { aliasing } from './vital_filter.ts';

/** Each module, its cutoff at 18 kHz (the phaser filter takes MIDI notes), and its aliasing figures at drive 18, 5000.2
 * and 999.8 Hz, measured 2026-12-06 at 1x (= 5c848f2), 2x and 4x (tests/filters/vital_filter.ts, the plan's method). */
const MODULES: [string, Processor, number, Record<'1x' | '2x' | '4x', [number, number]>][] = [
  ['ladder_filter', ladderFilter, 18000, { '1x': [-3.2, -4.3], '2x': [-51.8, -128.3], '4x': [-83.9, -107.8] }],
  ['dirty_filter', dirtyFilter, 18000, { '1x': [-21.0, -47.2], '2x': [-56.5, -126.5], '4x': [-84.3, -133.5] }],
  ['diode_filter', diodeFilter, 18000, { '1x': [-20.1, -70.7], '2x': [-38.4, -105.5], '4x': [-81.1, -121.4] }],
  ['svf_filter', svfFilter, 18000, { '1x': [-17.4, -52.1], '2x': [-38.3, -88.3], '4x': [-65.0, -109.1] }],
  ['sallen_key_filter', sallenKeyFilter, 18000,
    { '1x': [-31.4, -105.3], '2x': [-63.1, -133.0], '4x': [-86.9, -134.9] }],
  ['phaser_filter', phaserFilter, 133.27, { '1x': [-14.6, -45.3], '2x': [-36.9, -79.3], '4x': [-53.9, -101.5] }],
];

/** Renders `input` through a fresh engine in blocks of random length (1 to 256 frames), with `events`. */
function split(p: Processor, module: WebAssembly.Module, input: Float32Array[],
  events: { frame: number; param: string; value: number }[]) {
  const engine = createEngine(p.spec, module, SR, input.length);
  for (const e of events) engine.schedule(e.frame, p.spec.params.findIndex((q) => q.name === e.param), e.value);
  const out = engine.outputs.map(() => new Float32Array(input[0]!.length));
  let seed = 3;
  for (let at = 0; at < input[0]!.length;) {
    seed = (seed * 1103515245 + 12345) % 2 ** 31;
    const n = Math.min(input[0]!.length - at, 1 + (seed % engine.block));
    engine.inputs.forEach((b, c) => b.set(input[c]!.subarray(at, at + n)));
    engine.process(n);
    engine.outputs.forEach((b, c) => out[c]!.set(b.subarray(0, n), at));
    at += n;
  }
  return out;
}

describe('oversampling of the Vital filters', () => {
  // The svf's shelving style at 0 dB passes its input unchanged (its weights reduce to 1 times the input), so the module
  // shows the halfbands alone: flat, and delayed at low frequencies by c/lib/halfband.h's 3.114 base samples (2x) and
  // 4.356 (4x). Measured 3.1142 and 4.3560 at 20 and 200 Hz, gain within 1e-4 dB to 21.6 kHz.
  test('2x and 4x cost a delay of 3.114 and 4.356 samples and nothing in level; 1x is the input itself', async () => {
    for (const [oversampling, delay] of [[0, 0], [1, 3.114], [2, 4.356]] as const) {
      const x = impulse(8192, 1024);
      const [y] = await svfFilter.render({ sampleRate: SR, input: [x], params: { style: 5, gain: 0, oversampling } });
      if (oversampling === 0) expect(same(y!, x)).toBe(true);
      const h = y!.subarray(1024);
      for (const hz of [20, 200]) {
        const [re, im] = response(h, hz);
        expect(Math.abs(-Math.atan2(im, re) / ((2 * Math.PI * hz) / SR) - delay)).toBeLessThan(2e-3);
      }
      for (const hz of [20, 1000, 10000, 20000, 21600])
        expect(Math.abs(20 * Math.log10(Math.hypot(...response(h, hz))))).toBeLessThan(1e-3);
    }
  });

  for (const [name, p, cutoff, measured] of MODULES) {
    test(`${name}: at drive 18 and cutoff 18 kHz, 2x and 4x alias at least 15 dB less than 1x at 5 kHz`, async () => {
      for (const [oversampling, key] of [[0, '1x'], [1, '2x'], [2, '4x']] as const) {
        const params = { cutoff, drive: 18, oversampling };
        const figures = [await aliasing(p, 5000.2, params), await aliasing(p, 999.8, params)];
        // within 1 dB of the measurement above (or better)
        figures.forEach((f, k) =>
          expect({ key, k, f: f <= measured[key][k]! + 1 ? 'ok' : f }).toMatchObject({ f: 'ok' }));
        if (oversampling) expect(figures[0]!).toBeLessThan(measured['1x'][0] - 15);
      }
    });

    // An oversampling change waits for the next 64-sample boundary of the cores' grid, so the output does not depend
    // on how the host splits its calls: changes at frames 777 (to 4x) and 3001 (to 1x) take effect at 832 and 3008.
    test(`${name}: an oversampling change applies at the next 64-sample boundary, in any block split`, async () => {
      const input = [noise(6000, 5, 0.5), noise(6000, 6, 0.5)];
      const events = [
        { frame: 777, param: 'oversampling', value: 2 },
        { frame: 3001, param: 'oversampling', value: 0 },
      ];
      const whole = await p.render({ sampleRate: SR, input, events });
      const plain = await p.render({ sampleRate: SR, input });
      const module = await p.load();
      split(p, module, input, events).forEach((y, c) => expect(same(y, whole[c]!)).toBe(true));
      whole.forEach((y, c) => {
        expect(same(y.subarray(0, 832), plain[c]!.subarray(0, 832))).toBe(true);
        expect(y[832]).not.toBe(plain[c]![832]);
      });
    });
  }
});
