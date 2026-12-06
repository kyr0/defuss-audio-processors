import { describe, expect, test } from 'bun:test';
import { parametricEq } from '../../src/effects/parametric_eq.ts';
import { biquadResponse, cookbook, db, impulse, noise, response, same, sine, SR } from '../dsp.ts';

type Coefs = [number[], number[]];
const TYPES = { off: 0, bell: 1, lowShelf: 2, highShelf: 3, lowCut: 4, highCut: 5, notch: 6, bandPass: 7 } as const;
const CHANNELS = { stereo: 0, mid: 1, side: 2, left: 3, right: 4 } as const;

/** M. Vicanek, "Matched Second Order Digital Filters" (2016), section 4.4, in the paper's own form: poles by impulse
 * invariance (eq. 12), numerator from eq. 44, 45 and 29. */
function matchedBell(f0: number, Q: number, gainDb: number, sr: number): Coefs {
  const G = 10 ** (gainDb / 20), w0 = (2 * Math.PI * f0) / sr, q = 1 / (2 * Math.sqrt(G) * Q);
  const a1 = q <= 1 ? -2 * Math.exp(-q * w0) * Math.cos(Math.sqrt(1 - q * q) * w0)
    : -2 * Math.exp(-q * w0) * Math.cosh(Math.sqrt(q * q - 1) * w0);
  const a2 = Math.exp(-2 * q * w0);
  const A0 = (1 + a1 + a2) ** 2, A1 = (1 - a1 + a2) ** 2, A2 = -4 * a2;
  const p1 = Math.sin(w0 / 2) ** 2, p0 = 1 - p1, p2 = 4 * p0 * p1;
  const R1 = (A0 * p0 + A1 * p1 + A2 * p2) * G * G, R2 = (-A0 + A1 + 4 * (p0 - p1) * A2) * G * G;
  const B0 = A0, B2 = (R1 - R2 * p1 - B0) / (4 * p1 * p1), B1 = R2 + B0 + 4 * (p1 - p0) * B2;
  const W = 0.5 * (Math.sqrt(B0) + Math.sqrt(B1));
  const b0 = 0.5 * (W + Math.sqrt(W * W + B2)), b1 = 0.5 * (Math.sqrt(B0) - Math.sqrt(B1)), b2 = -B2 / (4 * b0);
  return [[b0, b1, b2], [1, a1, a2]];
}

/** M. Vicanek, "Matched Two-Pole Digital Shelving Filters" (2025), appendix A.1 and A.2, with b2 normalized by 1/a0
 * as eq. 5 and A.2 have it (A.1 prints 1/a0^2). */
function matchedShelf(f0: number, gainDb: number, low: boolean, sr: number): Coefs {
  const gain = 10 ** (gainDb / 20), fc = f0 / (sr / 2);
  const g = low ? 1 / gain : gain, invg = 1 / g, fc4 = fc ** 4;
  const hny = (fc4 + g) / (fc4 + invg);
  const f1 = fc / Math.sqrt(0.16 + 1.543 * fc * fc), f14 = f1 ** 4;
  const h1 = (fc4 + f14 * g) / (fc4 + f14 * invg), phi1 = Math.sin((Math.PI / 2) * f1) ** 2;
  const f2 = fc / Math.sqrt(0.947 + 3.806 * fc * fc), f24 = f2 ** 4;
  const h2 = (fc4 + f24 * g) / (fc4 + f24 * invg), phi2 = Math.sin((Math.PI / 2) * f2) ** 2;
  const d1 = (h1 - 1) * (1 - phi1), c11 = -phi1 * d1, c12 = phi1 * phi1 * (hny - h1);
  const d2 = (h2 - 1) * (1 - phi2), c21 = -phi2 * d2, c22 = phi2 * phi2 * (hny - h2);
  const alfa1 = (c22 * d1 - c12 * d2) / (c11 * c22 - c12 * c21);
  const aa1 = (d1 - c11 * alfa1) / c12, bb1 = hny * aa1, aa2 = 0.25 * (alfa1 - aa1), bb2 = 0.25 * (alfa1 - bb1);
  const v = 0.5 * (1 + Math.sqrt(aa1)), w = 0.5 * (1 + Math.sqrt(bb1));
  const a0 = 0.5 * (v + Math.sqrt(v * v + aa2)), inva0 = 1 / a0, s = (low ? gain : 1) * inva0;
  const b0 = 0.5 * (w + Math.sqrt(w * w + bb2));
  return [[b0 * s, (1 - w) * s, (-0.25 * bb2 / b0) * s], [1, (1 - v) * inva0, -0.25 * aa2 * inva0 * inva0]];
}

/** Analog prototypes |H(j 2 pi f)|: the bell of the paper's eq. 42 and the Butterworth shelves (RBJ, Q = 1/sqrt 2). */
function analog(kind: 'bell' | 'lowShelf' | 'highShelf', f: number, f0: number, gainDb: number, Q = Math.SQRT1_2): number {
  const G = 10 ** (gainDb / 20), w = f / f0, r = Math.sqrt(G);
  const mag = (re: number, im: number) => Math.hypot(re, im);
  if (kind === 'bell') return mag(1 - w * w, (w * r) / Q) / mag(1 - w * w, w / (r * Q));
  const A = r, k = Math.sqrt(2 * A); // A = 10^(dB/40)
  if (kind === 'highShelf') return (A * mag(1 - A * w * w, k * w)) / mag(A - w * w, k * w);
  return (A * mag(A - w * w, k * w)) / mag(1 - A * w * w, k * w);
}

const filterIr = ([b, a]: Coefs, n: number) => {
  const y = new Float64Array(n);
  for (let i = 0; i < n; i++)
    y[i] = (i === 0 ? b[0]! : 0) + (i === 1 ? b[1]! : 0) + (i === 2 ? b[2]! : 0) - a[1]! * (y[i - 1] ?? 0) - a[2]! * (y[i - 2] ?? 0);
  return y;
};
const biquadDb = (c: Coefs, f: number, sr: number) => db(...biquadResponse(c[0], c[1], f, sr));
const logGrid = (lo: number, hi: number, n: number) => Array.from({ length: n }, (_, i) => lo * (hi / lo) ** (i / (n - 1)));
/** Params that make band 1 the given filter, every other band off. */
const band1 = (type: number, frequency: number, gain = 0, q = Math.SQRT1_2, slope = 1) =>
  ({ b1Type: type, b1Frequency: frequency, b1Gain: gain, b1Q: q, b1Slope: slope });
async function ir(params: Record<string, number>, n: number, sr = SR): Promise<Float32Array> {
  const [y] = await parametricEq.render({ sampleRate: sr, input: [impulse(n)], params });
  return y!;
}
const maxAbs = (a: ArrayLike<number>, b: ArrayLike<number>) => {
  let e = 0;
  for (let i = 0; i < a.length; i++) e = Math.max(e, Math.abs(a[i]! - b[i]!));
  return e;
};

describe('parametricEq', () => {
  test('every band off passes the input bit for bit, and so do bells and shelves at 0 dB', async () => {
    const input = [noise(6000, 1, 0.5), sine(6000, 440, 0.25), noise(6000, 3, 1e-30)];
    const flat: Record<string, number> = {};
    for (let k = 1; k <= 8; k++) flat[`b${k}Type`] = [TYPES.bell, TYPES.lowShelf, TYPES.highShelf][k % 3]!;
    for (const params of [{}, flat]) {
      const out = await parametricEq.render({ sampleRate: SR, input, params });
      out.forEach((y, c) => expect(same(y, input[c]!)).toBe(true));
    }
    const negativeZero = new Float32Array([-0, 0, -0]);
    const [z] = await parametricEq.render({ sampleRate: SR, input: [negativeZero] });
    expect(same(z!, negativeZero)).toBe(true);
  });

  test('bells and shelves are the matched biquads, computed here in double from the papers\' equations', async () => {
    const n = 16384;
    const cases: [keyof typeof TYPES, number, number, number, number][] = [
      ['bell', 100, 1, 12, 48000], ['bell', 1000, 0.3, -24, 48000], ['bell', 5000, 4, 9, 44100],
      ['bell', 12000, 0.707, -6, 48000], ['bell', 19000, 2, 18, 44100], ['bell', 3000, 0.1, -12, 48000],
      ['lowShelf', 80, 0, 6, 48000], ['lowShelf', 2000, 0, -18, 44100], ['highShelf', 8000, 0, 9, 48000],
      ['highShelf', 15000, 0, -24, 44100], ['highShelf', 200, 0, 24, 48000],
    ];
    for (const [kind, f0, q, gain, sr] of cases) {
      const ref = kind === 'bell' ? matchedBell(f0, q, gain, sr) : matchedShelf(f0, gain, kind === 'lowShelf', sr);
      const y = await ir(band1(TYPES[kind], f0, gain, q), n, sr);
      const r = filterIr(ref, n);
      const peak = Math.max(...r.map(Math.abs));
      expect({ kind, f0, q, gain, sr, error: maxAbs(y, r) / peak < 2e-6 }).toEqual({ kind, f0, q, gain, sr, error: true });
    }
  });

  test('the matched designs follow their analog prototypes within 0.1 dB up to 0.4 fs on the stated region', () => {
    for (const sr of [44100, 48000]) {
      const freqs = logGrid(20, 0.4 * sr, 200);
      const worst = (c: Coefs, kind: 'bell' | 'lowShelf' | 'highShelf', f0: number, gain: number, q?: number) =>
        Math.max(...freqs.map((f) => Math.abs(biquadDb(c, f, sr) - 20 * Math.log10(analog(kind, f, f0, gain, q)))));
      // Shelves: every gain, corners up to 5 kHz (0.0002 dB up to 1 kHz).
      for (const f0 of logGrid(20, 5000, 16))
        for (const gain of [-24, -12, -3, 3, 12, 24])
          for (const low of [true, false]) {
            const e = worst(matchedShelf(f0, gain, low, sr), low ? 'lowShelf' : 'highShelf', f0, gain);
            expect(e).toBeLessThan(f0 <= 1000 ? 0.0003 : 0.1);
          }
      // Bells: Q >= 0.707 up to 1 kHz at any gain; Q >= 2 up to 5 kHz at +-12 dB; Q >= 5 up to 11 kHz at +-12 dB.
      const regions: [number[], number, number[]][] = [
        [[0.707, 1, 2, 5, 18], 1000, [-24, -12, -3, 3, 12, 24]],
        [[2, 5, 18], 5000, [-12, -6, 6, 12]],
        [[5, 10, 18], 11000, [-12, -6, 6, 12]],
      ];
      for (const [qs, top, gains] of regions)
        for (const f0 of logGrid(20, top, 12))
          for (const q of qs)
            for (const gain of gains) expect(worst(matchedBell(f0, q, gain, sr), 'bell', f0, gain, q)).toBeLessThan(0.1);
    }
  });

  test('a matched bell is never further from its prototype than the bilinear (RBJ) bell of the same setting', () => {
    for (const sr of [44100, 48000]) {
      const freqs = logGrid(20, 0.4 * sr, 120);
      for (const f0 of logGrid(20, 20000, 14))
        for (const q of [0.1, 0.3, 0.707, 2, 8, 18])
          for (const gain of [-24, -6, 6, 24]) {
            const target = freqs.map((f) => 20 * Math.log10(analog('bell', f, f0, gain, q)));
            const err = (c: Coefs) => Math.max(...freqs.map((f, i) => Math.abs(biquadDb(c, f, sr) - target[i]!)));
            const rbj = cookbook('bell', f0, q, gain, sr);
            expect(err(matchedBell(f0, q, gain, sr))).toBeLessThanOrEqual(err([rbj[0], rbj[1]]) + 1e-9);
          }
    }
  });

  test('the module meets the analog bell and shelves end to end (impulse response magnitude)', async () => {
    const cases: [keyof typeof TYPES, number, number, number][] = [
      ['bell', 300, 1, 12], ['bell', 4000, 5, -9], ['bell', 9000, 10, 6], ['lowShelf', 150, 0, 9], ['highShelf', 3000, 0, -12],
    ];
    for (const [kind, f0, q, gain] of cases) {
      const y = await ir(band1(TYPES[kind], f0, gain, q), 32768);
      for (const f of logGrid(20, 0.4 * SR, 60)) {
        const e = Math.abs(db(...response(y, f)) - 20 * Math.log10(analog(kind as 'bell', f, f0, gain, q)));
        expect({ kind, f0, f, ok: e < 0.1 }).toEqual({ kind, f0, f, ok: true });
      }
    }
  });

  test('cuts are bilinear Butterworth filters: -3.01 dB at the corner and 12 N dB per warped octave', async () => {
    for (const [type, fc] of [[TYPES.lowCut, 1000], [TYPES.highCut, 1000], [TYPES.lowCut, 200], [TYPES.highCut, 12000]] as const)
      for (const slope of [0, 1, 2, 3]) {
        const order = 2 * (slope + 1);
        const y = await ir(band1(type, fc, 0, Math.SQRT1_2, slope), 32768);
        const t = (f: number) => Math.tan((Math.PI * f) / SR);
        const expected = (f: number) => {
          const r = type === TYPES.highCut ? t(f) / t(fc) : t(fc) / t(f);
          return -10 * Math.log10(1 + r ** (2 * order));
        };
        for (const f of logGrid(30, 0.45 * SR, 50)) {
          const want = expected(f);
          if (want < -80) continue; // deeper, float rounding of the coefficients dominates (0.1 dB at -99 dB)
          expect({ type, slope, f, e: Math.abs(db(...response(y, f)) - want) < 0.01 }).toEqual({ type, slope, f, e: true });
        }
        expect(db(...response(y, fc))).toBeCloseTo(-10 * Math.log10(2), 2);
        // The slope: over the warped octave from 1.5 to 3 times the corner (shallower for the high cut, whose warped
        // frequency runs to infinity at Nyquist), the drop is the Butterworth's, 11.3, 23.9, 36.1 and 48.2 dB.
        const at = (m: number) => (type === TYPES.highCut ? (2 * Math.atan(t(fc) * m) * SR) / (2 * Math.PI) : fc / m);
        const drop = db(...response(y, at(1.5))) - db(...response(y, at(3)));
        expect(Math.abs(drop - (expected(at(1.5)) - expected(at(3))))).toBeLessThan(0.05);
        expect(Math.abs(drop - 6.0206 * order)).toBeLessThan(0.75);
      }
  });

  test('Q makes the last cut section resonant; notch and band pass are the RBJ responses', async () => {
    const cascade = (sections: Coefs[], f: number) => sections.reduce((s, c) => s + biquadDb(c, f, SR), 0);
    const cases: [number, number, number, number, (f: number) => number][] = [
      [TYPES.lowCut, 500, 4, 1, (f) => cascade([cookbook('highpass', 500, 0.5411961, 0), cookbook('highpass', 500, 1.306563 * 4 * Math.SQRT2, 0)], f)],
      [TYPES.highCut, 3000, 0.3, 0, (f) => cascade([cookbook('lowpass', 3000, 0.3, 0)], f)],
      [TYPES.notch, 1000, 2, 0, (f) => cascade([cookbook('notch', 1000, 2, 0)], f)],
      [TYPES.bandPass, 2500, 8, 0, (f) => cascade([cookbook('bandpass', 2500, 8, 0)], f)],
    ];
    for (const [type, f0, q, slope, want] of cases) {
      const y = await ir(band1(type, f0, 0, q, slope), 32768);
      for (const f of logGrid(30, 0.45 * SR, 50)) {
        const w = want(f);
        if (w < -80) continue;
        expect({ type, f, ok: Math.abs(db(...response(y, f)) - w) < 0.01 }).toEqual({ type, f, ok: true });
      }
    }
  });

  test('bands cascade: two bands give the product of their responses', async () => {
    const params = { ...band1(TYPES.bell, 1000, 6, 2), b8Type: TYPES.highShelf, b8Frequency: 6000, b8Gain: -6 };
    const y = await ir(params, 16384);
    const b = matchedBell(1000, 2, 6, SR), s = matchedShelf(6000, -6, false, SR);
    for (const f of logGrid(30, 0.45 * SR, 40))
      expect(Math.abs(db(...response(y, f)) - biquadDb(b, f, SR) - biquadDb(s, f, SR))).toBeLessThan(0.001);
  });

  test('channels run in SIMD lanes independently, beyond four channels too', async () => {
    const params = { ...band1(TYPES.bell, 700, 3, 9), b2Type: TYPES.lowCut, b2Frequency: 60 };
    const input = Array.from({ length: 6 }, (_, c) => noise(3000, c + 1, 0.5));
    const all = await parametricEq.render({ sampleRate: SR, input, params });
    for (let c = 0; c < input.length; c++) {
      const [mono] = await parametricEq.render({ sampleRate: SR, input: [input[c]!], params });
      expect(same(all[c]!, mono!)).toBe(true);
    }
  });

  test('a swept bell stays continuous: no step larger than the input\'s own', async () => {
    const n = 48000;
    const x = sine(n, 997, 0.5);
    const events = Array.from({ length: 480 }, (_, i) => ({ frame: i * 100, param: 'b1Frequency', value: 200 * 50 ** (i / 479) }));
    const [y] = await parametricEq.render({ sampleRate: SR, input: [x], params: band1(TYPES.bell, 200, 18, 4), events });
    let step = 0;
    for (let i = 1; i < n; i++) step = Math.max(step, Math.abs(y![i]! - y![i - 1]!));
    // A 997 Hz sine at 0.5 moves by at most 0.066 per sample; +18 dB (x7.9) bounds the filtered one by 0.52.
    expect(step).toBeLessThan(0.53);
  });
  describe('b<k>Channel: stereo, mid, side, left or right per band', () => {
    const n = 12000, l = noise(n, 41, 0.5), r = noise(n, 42, 0.5);
    const mid = Float32Array.from(l, (v, i) => Math.fround(Math.fround(v + r[i]!) * 0.5));
    const side = Float32Array.from(l, (v, i) => Math.fround(Math.fround(v - r[i]!) * 0.5));
    const midOf = (a: Float32Array, b: Float32Array) => Float64Array.from(a, (v, i) => (v + b[i]!) / 2);
    const sideOf = (a: Float32Array, b: Float32Array) => Float64Array.from(a, (v, i) => (v - b[i]!) / 2);
    const bands = [band1(TYPES.bell, 700, 9, 2), band1(TYPES.highShelf, 5000, -12), band1(TYPES.lowCut, 300, 0, Math.SQRT1_2, 3)];
    const mono = async (x: Float32Array, params: Record<string, number>) => (await parametricEq.render({ sampleRate: SR, input: [x], params }))[0]!;

    test('a mid band filters the mid and leaves the side as it was; a side band the reverse (within float rounding)', async () => {
      for (const params of bands) {
        for (const [channel, filtered, kept] of [[CHANNELS.mid, mid, side], [CHANNELS.side, side, mid]] as const) {
          const [yl, yr] = await parametricEq.render({ sampleRate: SR, input: [l, r], params: { ...params, b1Channel: channel } });
          const [f, k] = channel === CHANNELS.mid ? [midOf(yl!, yr!), sideOf(yl!, yr!)] : [sideOf(yl!, yr!), midOf(yl!, yr!)];
          // the kept signal comes back through L = M + S, R = M - S in float: 2.98e-8 measured
          expect({ channel, params, ok: maxAbs(k, kept) < 1e-7 }).toEqual({ channel, params, ok: true });
          // the filtered one is the band applied to it alone (1.49e-8 measured)
          expect({ channel, params, ok: maxAbs(f, await mono(filtered, params)) < 1e-7 }).toEqual({ channel, params, ok: true });
          expect(maxAbs(f, filtered)).toBeGreaterThan(0.01);
        }
      }
    });

    test('a left band filters the first channel of a pair as a mono render does, and passes the second bit for bit; a right band the reverse', async () => {
      for (const params of bands) {
        const [ll, lr] = await parametricEq.render({ sampleRate: SR, input: [l, r], params: { ...params, b1Channel: CHANNELS.left } });
        expect(same(ll!, await mono(l, params)) && same(lr!, r)).toBe(true);
        const [rl, rr] = await parametricEq.render({ sampleRate: SR, input: [l, r], params: { ...params, b1Channel: CHANNELS.right } });
        expect(same(rl!, l) && same(rr!, await mono(r, params))).toBe(true);
      }
    });

    test('bands of every kind in one chain multiply as their own renders, stereo bands in mid/side form included', async () => {
      const chain = { ...band1(TYPES.bell, 700, 9, 2), b1Channel: CHANNELS.mid, b2Type: TYPES.highShelf, b2Frequency: 5000, b2Gain: -6,
        b3Type: TYPES.lowCut, b3Frequency: 200, b3Channel: CHANNELS.side, b4Type: TYPES.bell, b4Frequency: 3000, b4Gain: 4, b4Channel: CHANNELS.left };
      const [yl, yr] = await parametricEq.render({ sampleRate: SR, input: [l, r], params: chain });
      // the same bands one at a time, each render feeding the next
      let x = [l, r];
      for (const k of [1, 2, 3, 4]) {
        const one = Object.fromEntries(Object.entries(chain).filter(([p]) => p.startsWith(`b${k}`)).map(([p, v]) => [`b1${p.slice(2)}`, v]));
        x = await parametricEq.render({ sampleRate: SR, input: x, params: one });
      }
      expect(maxAbs(yl!, x[0]!)).toBeLessThan(1e-6); // 1.49e-7 measured: the renders convert to mid/side and back each
      expect(maxAbs(yr!, x[1]!)).toBeLessThan(1e-6);
    });

    test('mono and more channels: pairs (1, 2), (3, 4), ... render as each pair alone, bit for bit; an unpaired channel is a mid', async () => {
      const input = Array.from({ length: 7 }, (_, c) => noise(4000, c + 51, 0.5));
      for (const channel of Object.values(CHANNELS)) {
        const params = { ...band1(TYPES.bell, 900, 8, 1.5), b1Channel: channel, b2Type: TYPES.lowShelf, b2Gain: 5 };
        const all = await parametricEq.render({ sampleRate: SR, input, params });
        for (const c of [0, 2, 4]) {
          const pair = await parametricEq.render({ sampleRate: SR, input: [input[c]!, input[c + 1]!], params });
          expect({ channel, c, ok: same(all[c]!, pair[0]!) && same(all[c + 1]!, pair[1]!) }).toEqual({ channel, c, ok: true });
        }
        // the seventh channel and a mono input: stereo and mid bands filter it, side, left and right pass it
        const alone = await mono(input[6]!, params);
        const asStereo = await mono(input[6]!, { ...params, b1Channel: CHANNELS.stereo });
        const shelfOnly = await mono(input[6]!, { ...params, b1Type: TYPES.off });
        const filtered = channel === CHANNELS.stereo || channel === CHANNELS.mid;
        expect({ channel, ok: same(all[6]!, alone) && same(alone, filtered ? asStereo : shelfOnly) }).toEqual({ channel, ok: true });
      }
    });

    test('a NaN or an infinity in one channel reaches its partner through mid/side bands only until the end of its 64-frame chunk', async () => {
      const bad = Float32Array.from(l);
      bad[5000] = NaN;
      bad[9000] = Infinity;
      const params = { ...band1(TYPES.bell, 700, 9), b1Channel: CHANNELS.mid, b2Type: TYPES.highShelf, b2Gain: 6, b2Channel: CHANNELS.side,
        b3Type: TYPES.lowCut, b3Frequency: 60, b3Slope: 3, b4Type: TYPES.bell, b4Frequency: 3000, b4Gain: 5, b4Channel: CHANNELS.left };
      const out = await parametricEq.render({ sampleRate: SR, input: [bad, r], params });
      for (const y of out) {
        const broken = y.map((v) => (Number.isFinite(v) ? 0 : 1)).lastIndexOf(1);
        expect(broken).toBe(9023); // 9000 lies in the chunk of frames 8960 to 9023
      }
    });

    test('a band moving between left/right and mid/side form converts its state: switching a band to mid on a centered input changes nothing, bit for bit', async () => {
      const x = noise(n, 61, 0.5); // L = R: the side is 0, so a mid band does what a stereo band does
      const params = { ...band1(TYPES.bell, 400, 12, 3), b2Type: TYPES.highShelf, b2Frequency: 3000, b2Gain: 9, b3Type: TYPES.lowCut, b3Frequency: 80, b3Slope: 3 };
      const steady = await parametricEq.render({ sampleRate: SR, input: [x, x], params });
      const events = [{ frame: 3000, param: 'b1Channel', value: CHANNELS.mid }, { frame: 7000, param: 'b1Channel', value: CHANNELS.stereo }];
      const switched = await parametricEq.render({ sampleRate: SR, input: [x, x], params, events });
      // b2 and b3 run in mid/side form from 3000 to 7000, their states converted there and back; with L = R every
      // conversion is exact (M = (x + x) / 2 = x, S = 0), so the output is the steady one bit for bit
      switched.forEach((y, c) => expect(same(y, steady[c]!)).toBe(true));
    });
  });
});
