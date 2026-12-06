import { describe, expect, test } from 'bun:test';
import { customShape, synthLfo } from '../../src/modulators/synth_lfo.ts';
import { jumpScores } from '../click.ts';
import { SR } from '../dsp.ts';
import { expectFixture, fixture } from '../vital.ts';

/** Vital's triangle shape: 0 at phase 0, 1 at phase 0.5. */
const triangle = (phase: number) => 1 - Math.abs(1 - 2 * (phase - Math.floor(phase)));
const maxError = (y: Float32Array, f: (n: number) => number) => y.reduce((w, v, n) => Math.max(w, Math.abs(v - f(n))), 0);
/** The inputs the recordings ran with (tools/vital-oracle/cases/modulators.cpp) where the spec's defaults, Vital's,
 * differ: a free-running rate and no smoothing. Every case here starts from them. */
const RECORDED = { sync: 0, tempo: 8, smoothMode: 0, smoothTime: 0 };

describe('synth_lfo (Vital port)', () => {
  // Vital's arithmetic in Vital's order; the line table and the futils exp2 involve no libm, nor does the keytrack
  // note used here (powf agreed on it). The smooth shapes ease through sinf: musl's in Wasm against Apple's in the
  // oracle, measured 1.19e-7 (sin) and 5.96e-8 (custom), 1 ULP at the values involved.
  const tolerance: Record<string, number> = { sin: 2.5e-7, custom: 2.5e-7 };
  for (const name of ['shapes', 'sin', 'custom', 'fade', 'envelope', 'sustain', 'loops', 'tempo', 'clock'])
    test(`${name}: equals Vital's output sample for sample`, async () => {
      const f = fixture('modulators/synth_lfo', name);
      const { frames, params, events } = f.json;
      const y = await synthLfo.render({ sampleRate: SR, frames, params: { ...RECORDED, ...params }, events });
      await expectFixture(y, f, tolerance[name] ?? 0);
    });

  // Requested 2026-12-06 (plans/2026-12-06_22-30_clicks-everywhere.md: fix every click). Vital switches its smoothing
  // to the new time at once, and off below a half-life of 0.2 ms: turning smoothTime down from a long time stepped the
  // output from the lagging smoothed value to the shape (a jump score of 769 for 16 s to 0). Here smoothTime glides,
  // two stages over 10 ms stepped once per block, toward 0 for any time Vital treats as none.
  test("smooth: Vital's output, except while smoothTime glides from 2 ms to none after 2048", async () => {
    const f = fixture('modulators/synth_lfo', 'smooth');
    const { frames, params, events } = f.json; // smoothTime 2 ms, then 0.5 and 0.9 ms at 2048 and 3072: both none
    const y = await synthLfo.render({ sampleRate: SR, frames, params: { ...RECORDED, ...params }, events });
    for (let c = 0; c < 2; c++) {
      const vital = f.output[c]!, differs: number[] = [];
      y[c]!.forEach((v, n) => Object.is(v, vital[n]) || differs.push(n));
      // the glide reaches a time whose smoothing is below a float step of the output by 3741 (measured 2026-12-06)
      expect([differs[0], differs.at(-1)! < 3776]).toEqual([2048, true]);
    }
  });

  test('turning smoothTime down to 0 does not step the output: jump and turn scores below 3, from 1 to 100 Hz', async () => {
    const q = synthLfo.spec.params.find((p) => p.name === 'smoothTime')!;
    const rates: Record<string, number>[] = [{}, { sync: 0, frequency: 5 }, { sync: 0, frequency: 20 }, { sync: 0, frequency: 100 }];
    for (const params of rates)
      for (const [from, to] of [[q.max, 0], [q.default, 0], [0.16, 0], [0, 0.16]] as const) {
        const s = await jumpScores(synthLfo, 'smoothTime', from, to, { asGain: true, params });
        expect({ params, from, to, smooth: s.jump < 3 && s.turn < 3 }).toEqual({ params, from, to, smooth: true });
      }
  });

  test('a 100 Hz triangle follows its phase over one second; stereo offsets the channels by +-stereo/2', async () => {
    const [left, right] = await synthLfo.render({ sampleRate: SR, frames: SR, params: { ...RECORDED, frequency: 100, stereo: 0.5, gate: 1 } });
    // The 2048-value table lags the shape's corners by one entry: within 1.5e-3 of the ideal (measured 9.8e-4).
    expect(maxError(left!, (n) => triangle((100 * n) / SR + 0.25))).toBeLessThan(1.5e-3);
    expect(maxError(right!, (n) => triangle((100 * n) / SR - 0.25))).toBeLessThan(1.5e-3);
  });

  test('tempo rates: a 1/4 note at 120 bpm is 2 Hz, dotted 4/3 Hz, triplet 3 Hz; keytrack note 69 is 440 Hz', async () => {
    for (const [params, hz] of [
      [{ sync: 1, tempo: 8, bpm: 120 }, 2], [{ sync: 2, tempo: 8, bpm: 120 }, 4 / 3],
      [{ sync: 3, tempo: 8, bpm: 120 }, 3], [{ sync: 4, note: 69 }, 440],
    ] as const) {
      const [y] = await synthLfo.render({ sampleRate: SR, frames: SR, params: { ...RECORDED, ...params, gate: 1 } });
      expect({ params, error: maxError(y!, (n) => triangle((hz * n) / SR)) < 1.5e-3 }).toEqual({ params, error: true });
    }
  });

  test('customShape events draw a shape: the triangle drawn as three points equals the triangle preset', async () => {
    const params = { ...RECORDED, frequency: 33, gate: 1 };
    const [preset] = await synthLfo.render({ sampleRate: SR, frames: 4096, params });
    const [drawn] = await synthLfo.render({
      sampleRate: SR, frames: 4096, params, events: customShape([{ x: 0, y: 0 }, { x: 0.5, y: 1 }, { x: 1, y: 0 }]),
    });
    expect(drawn).toEqual(preset!);
  });

  test('envelope mode plays one cycle and holds its end; sustainEnvelope stops at the phase while the gate is held', async () => {
    const [once] = await synthLfo.render({ sampleRate: SR, frames: 4096, params: { ...RECORDED, frequency: 50, mode: 2, gate: 1 } });
    expect(once![480]).toBeCloseTo(1, 5); // half of the 960-sample cycle
    expect(Math.abs(once![960]!)).toBeLessThan(1e-7); // the cycle's end, within the interpolation's rounding
    expect(once!.subarray(961).every((v) => v === 0)).toBe(true);
    const [held] = await synthLfo.render({
      sampleRate: SR, frames: 8192, params: { ...RECORDED, frequency: 50, mode: 3, phase: 0.5, gate: 1 },
      events: [{ frame: 4096, param: 'gate', value: 0 }],
    });
    expect(held!.subarray(500, 4097).every((v) => v === 1)).toBe(true); // the triangle's top, phase 0.5
    expect(held![4400]).toBeLessThan(0.5);
    expect(held!.subarray(4600).every((v) => v === 0)).toBe(true); // the end of the shape
  });

  test('a gate event restarts the cycle at the next 64-sample boundary', async () => {
    const [y] = await synthLfo.render({ sampleRate: SR, frames: 2048, params: { ...RECORDED, frequency: 30 }, events: [{ frame: 1000, param: 'gate', value: 1 }] });
    expect(y![1023]).toBeGreaterThan(0.7); // still the free-running cycle
    expect(y![1024]).toBe(0); // phase 0 of the triangle
  });

  test('a reset keeps the shape: a gate after it plays what a fresh instance plays', async () => {
    const params = { ...RECORDED, frequency: 70, shape: 2, fade: 0.01, gate: 1 };
    const [left] = await synthLfo.render({
      sampleRate: SR, frames: 4096, params,
      events: [{ frame: 1024, reset: true }, { frame: 1024, param: 'gate', value: 1 }],
    });
    const [fresh] = await synthLfo.render({ sampleRate: SR, frames: 4096 - 1024, params });
    expect(left!.subarray(1024)).toEqual(fresh!);
  });
});
