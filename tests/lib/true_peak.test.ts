/** c/lib/true_peak.h against ITU-R BS.1770-4 (10/2015) Annex 2: the interpolation filter as printed there, the
 * oversampling factor per rate, the timing of a reading, and tone readings against the tone's amplitude. */
import { describe, expect, test } from 'bun:test';
import { compileWasm } from '../cc.ts';
import { noise, response } from '../dsp.ts';
import { db, idealPeak } from './loudness_reference.ts';

const { wasm, stderr } = compileWasm('tests/lib/loudness.c');
const ex = new WebAssembly.Instance(new WebAssembly.Module(await Bun.file(wasm).arrayBuffer()), {}).exports as unknown as {
  memory: WebAssembly.Memory;
  tp_run(sr: number, n: number): number;
  tp_coeff(p: number, k: number): number;
  input(): number;
  peak_output(): number;
};

/** True-peak readings of x at sr, and the oversampling factor. */
function run(x: Float32Array, sr: number): [Float32Array, number] {
  new Float32Array(ex.memory.buffer, ex.input(), x.length).set(x);
  const factor = ex.tp_run(sr, x.length);
  return [new Float32Array(ex.memory.buffer, ex.peak_output(), x.length).slice(), factor];
}

/** Annex 2's table, row m = tap m, column p = phase p, as printed. */
const ANNEX = [
  [0.001708984375, -0.0291748046875, -0.0189208984375, -0.00830078125],
  [0.010986328125, 0.029296875, 0.0330810546875, 0.014892578125],
  [-0.0196533203125, -0.0517578125, -0.0582275390625, -0.0266113281250],
  [0.033203125, 0.089111328125, 0.1015625, 0.047607421875],
  [-0.0594482421875, -0.16650390625, -0.2003173828125, -0.102294921875],
  [0.1373291015625, 0.465087890625, 0.77978515625, 0.97216796875],
  [0.97216796875, 0.77978515625, 0.465087890625, 0.1373291015625],
  [-0.102294921875, -0.2003173828125, -0.16650390625, -0.0594482421875],
  [0.047607421875, 0.1015625, 0.089111328125, 0.033203125],
  [-0.0266113281250, -0.0582275390625, -0.0517578125, -0.0196533203125],
  [0.014892578125, 0.0330810546875, 0.029296875, 0.010986328125],
  [-0.00830078125, -0.0189208984375, -0.0291748046875, 0.001708984375],
];

test('the test module compiles without warnings', () => expect(stderr).toBe(''));

describe('true peak', () => {
  test('the interpolator is Annex 2\'s table, exactly, oldest sample first', () => {
    for (let p = 0; p < 4; p++)
      for (let k = 0; k < 12; k++) expect(ex.tp_coeff(p, k)).toBe(ANNEX[11 - k]![p]!);
  });

  test('each phase\'s gain ripples within +-0.25 dB from DC to 0.4 fs', () => {
    let lo = 0, hi = 0;
    for (let p = 0; p < 4; p++)
      for (let f = 0; f <= 0.4; f += 0.005) {
        const g = db(Math.hypot(...response(ANNEX.map((row) => row[p]!).reverse(), f, 1)));
        lo = Math.min(lo, g);
        hi = Math.max(hi, g);
      }
    expect([lo, hi].map((v) => Math.round(v * 1000) / 1000)).toEqual([-0.238, 0.221]);
  });

  test('oversampling: 4x below 88.2 kHz, 2x from 88.2 kHz, none from 176.4 kHz', () => {
    const x = new Float32Array(16);
    expect([32000, 44100, 48000, 88200, 96000, 176400, 192000].map((sr) => run(x, sr)[1])).toEqual([4, 4, 4, 2, 2, 1, 1]);
  });

  test('a reading covers x[n - 6] to x[n - 5] and depends on x[n - 11 .. n]; at 1x it is |x[n]|', () => {
    const x = new Float32Array(200);
    x[100] = -1;
    const [y] = run(x, 48000);
    const nonzero = [...y.keys()].filter((i) => y[i] !== 0);
    expect([nonzero[0], nonzero.at(-1), y[106]]).toEqual([100, 111, 1]);
    const [z] = run(x, 192000);
    expect([...z.keys()].filter((i) => z[i] !== 0)).toEqual([100]);
    expect(z[100]).toBe(1);
  });

  test('a reading is never below the sample it covers', () => {
    const x = noise(20000, 4, 0.9);
    for (const sr of [48000, 96000]) {
      const [y] = run(x, sr);
      expect(y.every((v, i) => i < 6 || v >= Math.abs(x[i - 6]!))).toBe(true);
    }
  });

  test('steady tones up to 0.4 fs read their amplitude within +-0.25 dB at 44.1, 48 and 96 kHz', () => {
    for (const sr of [44100, 48000, 96000])
      for (const f of [0.01, 0.05, 0.1, 0.17, 0.25, 0.3, 0.37, 0.4]) {
        const x = Float32Array.from({ length: 8192 }, (_, i) => 0.5 * Math.sin(2 * Math.PI * f * 1.0013 * i + 0.3));
        const [y] = run(x, sr);
        const reading = db(Math.max(...y.subarray(100)) / 0.5);
        expect({ sr, f, ok: Math.abs(reading) <= 0.25 }).toEqual({ sr, f, ok: true });
      }
  });

  test('on a transient the reading lies within -0.7 and +0.25 dB of the band-limited peak', () => {
    // A 1 ms burst of a 15 kHz tone at 48 kHz (0.31 fs), at 40 sub-sample offsets.
    for (let k = 0; k < 40; k++) {
      const x = Float32Array.from({ length: 256 }, (_, i) => {
        const t = i - 128 + k / 40;
        return Math.abs(t) < 24 ? 0.5 * Math.cos((Math.PI * t) / 48) ** 2 * Math.sin(2 * Math.PI * 0.3125 * t + k) : 0;
      });
      const [y] = run(x, 48000);
      const error = db(Math.max(...y) / idealPeak(x));
      expect({ k, ok: error > -0.7 && error < 0.25 }).toEqual({ k, ok: true });
    }
  });
});
