import { describe, expect, test } from 'bun:test';
import { copyFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { distortion } from '../../src/effects/distortion.ts';
import { defineProcessor } from '../../src/processor.ts';
import { compileWasm } from '../cc.ts';
import { clickScore } from '../click.ts';
import { noise, response, same, sine, SR } from '../dsp.ts';
import { expectFixture, fixture } from '../vital.ts';

const N = 6400;
/** A ramp from -1.5 to 1.5: the transfer curve's input, one value per sample. */
const ramp = Float32Array.from({ length: N }, (_, i) => -1.5 + (3 * i) / (N - 1));
const gain = (db: number) => 10 ** (db / 20);
/** The curve at 1x, Vital's rate. */
const curve = async (type: number, drive: number, input = ramp) =>
  (await distortion.render({ sampleRate: SR, input: [input], params: { type, drive, oversampling: 0 } }))[0]!;
/** Largest |y - f(x)| over the ramp, where `where(x)` holds (everywhere by default). */
const worst = (y: Float32Array, f: (x: number) => number, where?: (x: number) => boolean) =>
  Math.max(...Array.from(ramp, (x, i) => (!where || where(x) ? Math.abs(y[i]! - f(x)) : 0)));

/** A test build of the module, copied to its own file (render() caches modules by URL). */
const build = (name: string, flags: string[]) => {
  const { wasm, stderr } = compileWasm('wasm/effects/distortion.c', ['-fno-slp-vectorize', '-DNDEBUG', ...flags]);
  const file = wasm.replace(/distortion\.wasm$/, `distortion-${name}.wasm`);
  copyFileSync(wasm, file);
  return { stderr, processor: defineProcessor({ ...distortion.spec, wasm: pathToFileURL(file) }) };
};
/** Every drive change a jump at its sample: the processor as Vital's recordings drive it, without the module's
 * smoother in front. */
const unsmoothed = build('unsmoothed', ['-msimd128', '-DDAP_DISTORTION_GLIDE=0']);
/** Without SIMD128: each lane calls the scalar curve. */
const scalar = build('scalar', []);

/** The plan's aliasing figure: a sine at 0.5 on an exact bin of a 65,536-point FFT at 48 kHz (5000.2 Hz is bin 6827,
 * 999.8 Hz bin 1365), Blackman-Harris windowed after 8,192 samples of settling, in double precision; the power
 * outside 8 bins around each harmonic below Nyquist over the power within 8 bins of the fundamental, in dB. */
async function aliasing(f: number, params: Record<string, number>): Promise<number> {
  const n = 65536, skip = 8192, bin = Math.round((f * n) / SR);
  const x = sine(n + skip, (bin * SR) / n, 0.5);
  const [y] = await distortion.render({ sampleRate: SR, input: [x], params });
  const re = new Float64Array(n), im = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const t = (2 * Math.PI * i) / n;
    re[i] = y![skip + i]! * (0.35875 - 0.48829 * Math.cos(t) + 0.14128 * Math.cos(2 * t) - 0.01168 * Math.cos(3 * t));
  }
  for (let i = 1, j = 0; i < n; i++) {
    let b = n >> 1;
    for (; j & b; b >>= 1) j ^= b;
    j ^= b;
    if (i < j) [re[i], re[j]] = [re[j]!, re[i]!];
  }
  for (let len = 2; len <= n; len <<= 1)
    for (let i = 0; i < n; i += len)
      for (let k = 0; k < len / 2; k++) {
        const a = (-2 * Math.PI * k) / len, c = Math.cos(a), s = Math.sin(a), u = i + k, v = u + len / 2;
        const tr = re[v]! * c - im[v]! * s, ti = re[v]! * s + im[v]! * c;
        [re[v], im[v], re[u], im[u]] = [re[u]! - tr, im[u]! - ti, re[u]! + tr, im[u]! + ti];
      }
  const near = new Uint8Array(n / 2 + 1);
  for (let h = bin; h <= n / 2; h += bin) near.fill(1, Math.max(0, h - 8), Math.min(n / 2, h + 8) + 1);
  let outside = 0, fundamental = 0;
  for (let k = 0; k <= n / 2; k++) {
    const p = re[k]! ** 2 + im[k]! ** 2;
    if (!near[k]) outside += p;
    else if (Math.abs(k - bin) <= 8) fundamental += p;
  }
  return 10 * Math.log10(outside / fundamental);
}

describe('distortion (Vital port)', () => {
  test('the test builds compile without warnings', () => {
    expect(unsmoothed.stderr).toBe('');
    expect(scalar.stderr).toBe('');
  });

  // Vital's arithmetic in Vital's order with the futils polynomials (no libm): equal bit for bit at 1x, the rate of the
  // recordings, with the drive steps reaching the processor as steps, as the oracle feeds them.
  for (const name of ['soft_clip_sine', 'hard_clip_sine', 'linear_fold_sweep', 'sin_fold_sweep', 'bit_crush_noise',
    'down_sample_sweep', 'types_noise'])
    test(`${name}: equals Vital's output`, async () => {
      const f = fixture('effects/distortion', name);
      const params = { ...f.json.params, oversampling: 0 };
      const y = await unsmoothed.processor.render({ sampleRate: SR, input: f.input!, params, events: f.json.events });
      await expectFixture(y, f, 0);
    });

  const drives = [-30, -12, 0, 12, 24, 30];

  test('soft clip is tanh(g x) within Vital rational fit, which tends to 1.0081 instead of 1', async () => {
    for (const drive of drives) {
      const y = await curve(0, drive);
      // Measured: at most 4.4e-4 from tanh while |g x| <= 6. Beyond, the fit dips by about 1e-4 near 6, then rises
      // past 1 toward the ratio of its leading coefficients, 0.8212 / 0.8146 = 1.00808 (1.0059 at g x = 60).
      expect(worst(y, (x) => Math.tanh(gain(drive) * x), (x) => Math.abs(gain(drive) * x) <= 6)).toBeLessThan(5e-4);
      expect(Math.max(...y.map(Math.abs))).toBeLessThan(1.00808);
    }
  });

  test('hard clip is g x clamped to [-1, 1]', async () => {
    // g comes from Vital's exp2 polynomial: measured within 2.8e-7 of the exact clamp.
    for (const drive of drives)
      expect(worst(await curve(1, drive), (x) => Math.max(-1, Math.min(1, gain(drive) * x)))).toBeLessThan(5e-7);
  });

  test('linear fold is a triangle of g x with period 4: g x within [-1, 1], folded back at +-1', async () => {
    // Measured up to 9.6e-6 at 30 dB, where g x reaches 47 and float32 keeps about 6 digits of the folded phase.
    const triangle = (v: number) => (2 / Math.PI) * Math.asin(Math.sin((Math.PI * v) / 2));
    for (const drive of drives) expect(worst(await curve(2, drive), (x) => triangle(gain(drive) * x))).toBeLessThan(2e-5);
  });

  test('sine fold is sin(pi g x / 2) within Vital parabolic sine', async () => {
    // futils::sin1 is a parabola refined once: measured at most 9.3e-4 from sin.
    for (const drive of drives)
      expect(worst(await curve(3, drive), (x) => Math.sin((Math.PI * gain(drive) * x) / 2))).toBeLessThan(1e-3);
  });

  test('bit crush rounds x to the nearest multiple of ((drive + 30) / 60)^2', async () => {
    // The step is computed in float32: measured within 3e-7 of the multiple of the exact step.
    for (const drive of drives) {
      const q = Math.max(((drive + 30) / 60) ** 2, 32 / 2 ** 31);
      expect(worst(await curve(4, drive), (x) => q * Math.round(x / q))).toBeLessThan(5e-7);
    }
  });

  test('down sample holds the first sample of a pair every P = max(0.99 / (1 - d)^2, 1) rate / 88200 pairs', async () => {
    const x = Float32Array.from({ length: 8192 }, (_, i) => -1 + (2 * i) / 8192); // every sample distinct
    for (const drive of [-30, -12, 0, 6, 12, 24, 29]) {
      const y = await curve(5, drive, x);
      const d = (drive + 30) / 60;
      const P = (Math.max(0.99 / (1 - d) ** 2, 1) * SR) / 88200;
      // The hold takes x at an even index, so it changes only on even samples; every update is a change.
      const updates: number[] = [];
      y.forEach((v, n) => {
        if (n === 0 ? v !== 0 : v !== y[n - 1]) updates.push(n);
      });
      for (const n of updates) expect({ n, held: y[n] }).toEqual({ n, held: x[n]! });
      expect(updates.every((n) => n % 2 === 0)).toBe(true);
      // The counter adds 1 per pair and drops by P per update: floor(pairs / P) updates, ceil or floor P pairs apart.
      // Below one pair (P 0.54 at -30 dB) the counter never falls below P again, so every pair updates.
      expect(updates.length).toBe(P < 1 ? 4096 : Math.floor(4096 / P));
      for (let k = 1; k < updates.length; k++) {
        const pairs = (updates[k]! - updates[k - 1]!) / 2;
        expect(pairs === Math.max(1, Math.floor(P)) || pairs === Math.ceil(P)).toBe(true);
      }
    }
  });

  test('a type event takes effect at the next 64-sample boundary, a drive event at its sample', async () => {
    const x = ramp.subarray(0, 512);
    for (const oversampling of [0, 1]) {
      const params = { oversampling };
      const [base] = await distortion.render({ sampleRate: SR, input: [x], params });
      const [typed] = await distortion.render({ sampleRate: SR, input: [x], params, events: [{ frame: 100, param: 'type', value: 1 }] });
      expect(same(typed!.subarray(0, 128), base!.subarray(0, 128))).toBe(true);
      expect(typed![128]).not.toBe(base![128]);
      const [driven] = await distortion.render({ sampleRate: SR, input: [x], params, events: [{ frame: 100, param: 'drive', value: 12 }] });
      expect(same(driven!.subarray(0, 100), base!.subarray(0, 100))).toBe(true);
      expect(driven![100 + 4 * oversampling]).not.toBe(base![100 + 4 * oversampling]);
    }
  });

  test("the drive glides in dB from its event's sample along Vital's 5 Hz one-pole", async () => {
    // Hard clip below the clip level is g x: the output over the input gives the gain, 2^(drive / 6.02) through
    // Vital's exp2 polynomial (within 6.5e-6 of 10^(drive / 20)). The drive follows d[n] = t + (d0 - t) a^(n + 1), a =
    // exp(-2 pi 5 / 48000), from the event's sample on. Measured within 1.9e-4 of the model's gain (0.0016 dB): the
    // glide runs in float32, and c/lib/smooth.h ends it once a step no longer moves the value, 1.5e-3 dB short of 24.
    const at = 1000, x = Float32Array.from({ length: 30000 }, (_, i) => 0.005 * (1 + (i % 7)));
    const a = Math.exp((-2 * Math.PI * 5) / SR);
    for (const [from, to] of [[0, -24], [-6, 24]] as const) {
      const [y] = await distortion.render({ sampleRate: SR, input: [x], params: { type: 1, drive: from, oversampling: 0 },
        events: [{ frame: at, param: 'drive', value: to }] });
      let error = 0;
      for (let n = at; n < x.length; n++) {
        const model = gain(to + (from - to) * a ** (n - at + 1));
        error = Math.max(error, Math.abs(y![n]! / x[n]! / model - 1));
      }
      expect(error).toBeLessThan(3e-4);
      expect(y![at - 1]! / x[at - 1]!).toBeCloseTo(gain(from), 4);
    }
  });

  test('without events, the module computes what the build without the smoother computes, at every oversampling', async () => {
    const input = [noise(9000, 3, 0.8), noise(9000, 4, 0.8)];
    for (const oversampling of [0, 1, 2])
      for (const type of [0, 1, 2, 3, 4, 5]) {
        const params = { type, drive: 7, oversampling };
        const a = await distortion.render({ sampleRate: SR, input, params });
        const b = await unsmoothed.processor.render({ sampleRate: SR, input, params });
        expect({ oversampling, type, same: a.every((y, c) => same(y, b[c]!)) }).toEqual({ oversampling, type, same: true });
      }
  });

  test('a drive change reaches the output smoothly: click scores below 3 at every oversampling', async () => {
    // tests/click.ts: a jump from 0 dB to -15 or +15 dB (25% and 75% of the range). Unsmoothed, the jump scored 35.7
    // and 13.2 (soft clip, 1x).
    for (const oversampling of [0, 1, 2])
      for (const type of [0, 1, 2, 3, 4, 5])
        for (const target of [-15, 15]) {
          const score = await clickScore(distortion, 'drive', target, { type, oversampling });
          expect({ oversampling, type, target, ok: score < 3 }).toEqual({ oversampling, type, target, ok: true });
        }
  });

  test('oversampling cuts the aliasing of the soft and hard clips', async () => {
    // Measured (2026-12-06), dB at 5000.2 / 999.8 Hz, drive 18: soft clip 1x -17.9 / -76.0, 2x -51.9 / -112.9, 4x
    // -81.9 / -138.4; hard clip 1x -15.0 / -41.1, 2x -33.4 / -55.9, 4x -48.7 / -68.4; the docs preset (soft clip, drive
    // 12) 1x -28.2 / -93.6, 2x -76.2 / -134.4, 4x -93.0 / -141.0. Bounds 1 dB above.
    const bounds: [number, number, number, number, number][] = [ // type, drive, oversampling, 5 kHz, 1 kHz
      [0, 18, 0, -17, -75], [0, 18, 1, -50.9, -111.9], [0, 18, 2, -80.9, -137.4],
      [1, 18, 0, -14, -40.1], [1, 18, 1, -32.4, -54.9], [1, 18, 2, -47.7, -67.4],
      [0, 12, 0, -27.2, -92.6], [0, 12, 1, -75.2, -133.4], [0, 12, 2, -92, -140],
    ];
    for (const [type, drive, oversampling, high, low] of bounds) {
      const params = { type, drive, oversampling };
      expect({ params, high: (await aliasing(5000.2, params)) < high }).toEqual({ params, high: true });
      expect({ params, low: (await aliasing(999.8, params)) < low }).toEqual({ params, low: true });
    }
  });

  test('below the clip level the oversampled path passes the input, delayed by the halfbands only', async () => {
    // Hard clip at -12 dB keeps |g x| <= 0.25: a linear path through the upsampling and downsampling halfbands of
    // c/lib/halfband.h, unity within 1e-5 dB to 0.45 fs, delayed at DC by 3.114 base samples at 2x and 4.356 at 4x.
    const f = 50, x = sine(SR, f, 1);
    for (const [oversampling, delay] of [[1, 3.114], [2, 4.356]] as const) {
      const [y] = await distortion.render({ sampleRate: SR, input: [x], params: { type: 1, drive: -12, oversampling } });
      const seg = y!.subarray(SR / 2), ref = x.subarray(SR / 2);
      const [yr, yi] = response(seg, f), [xr, xi] = response(ref, f);
      expect(Math.hypot(yr, yi) / Math.hypot(xr, xi)).toBeCloseTo(gain(-12), 4);
      const lag = ((Math.atan2(xi, xr) - Math.atan2(yi, yr)) * SR) / (2 * Math.PI * f);
      expect(Math.abs(lag - delay)).toBeLessThan(0.01);
    }
  });

  test('the build without SIMD128 computes the same bits, every type, every oversampling, gliding drive', async () => {
    const input = [noise(6000, 5, 1.2), noise(6000, 6, 1.2), noise(6000, 7, 1.2)];
    for (const oversampling of [0, 1, 2])
      for (const type of [0, 1, 2, 3, 4, 5]) {
        const options = { sampleRate: SR, input, params: { type, drive: -3, oversampling },
          events: [{ frame: 1000, param: 'drive', value: 21 }, { frame: 3333, param: 'drive', value: -20 }, { frame: 4500, reset: true as const }] };
        const a = await distortion.render(options), b = await scalar.processor.render(options);
        expect({ oversampling, type, same: a.every((y, c) => same(y, b[c]!)) }).toEqual({ oversampling, type, same: true });
      }
  });

  test('one NaN or infinite input sample leaves the output finite again from the next block', async () => {
    const x = sine(4096, 440, 0.5);
    x[100] = NaN;
    x[1000] = Infinity;
    for (const oversampling of [1, 2]) {
      const [y] = await distortion.render({ sampleRate: SR, input: [x], params: { oversampling } });
      expect(y!.subarray(2048).every(Number.isFinite)).toBe(true);
    }
  });
});
