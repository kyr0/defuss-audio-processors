import { describe, expect, test } from 'bun:test';
import { mixer } from '../../src/utilities/mixer.ts';
import { noise, same, sine, SR } from '../dsp.ts';

// Requested 2026-12-07: a mixer of eight slots (off, mono or stereo), summed at unity; stereo output adds the mono slots
// to both channels; mode auto gives mono only when every used slot is mono; mode mono downmixes each stereo slot with
// a downmix that keeps the low end where the channels cancel; switches of mode and slots do not click.

type Params = Record<string, number>;
type Event = { frame: number; param: string; value: number } | { frame: number; reset: true };
const silence = (n: number) => new Float32Array(n);
/** The 16 input channels from slot contents: [left, right] for a stereo slot, [mono] for a mono slot. */
const inputs = (n: number, slots: Record<number, Float32Array[]>) =>
  Array.from({ length: 16 }, (_, c) => slots[(c >> 1) + 1]?.[c & 1] ?? silence(n));
const run = (n: number, slots: Record<number, Float32Array[]>, params: Params, events: Event[] = []) =>
  mixer.render({ sampleRate: SR, input: inputs(n, slots), params, events: events as never, tail: 0 }).then(([l, r]) => [l!, r!] as const);
const level = (y: Float32Array, from = SR, to = y.length) => { let s = 0; for (let i = from; i < to; i++) s += y[i]! ** 2; return s / (to - from); };
const db = (v: number) => 10 * Math.log10(v);
const maxDiff = (a: Float32Array, b: ArrayLike<number>) => { let m = 0; for (let i = 0; i < a.length; i++) m = Math.max(m, Math.abs(a[i]! - b[i]!)); return m; };
/** The 55 Hz test tone at 0.5 with its phase moved by `deg`. */
const tone = (n: number, deg: number) => Float32Array.from({ length: n }, (_, i) => 0.5 * Math.sin((2 * Math.PI * 55 * i) / SR + (deg * Math.PI) / 180));

describe('mixer: sums at unity', () => {
  test('defaults: slot 1 stereo, the rest off, auto: the output is slot 1, bit for bit', async () => {
    const n = 4096, a = noise(n, 1, 0.5), b = noise(n, 2, 0.5);
    const [l, r] = await run(n, { 1: [a, b], 2: [noise(n, 3), noise(n, 4)], 5: [noise(n, 5), noise(n, 6)] }, {});
    expect([same(l, a), same(r, b)]).toEqual([true, true]);
  });

  test("the user's example: one mono and two stereo slots give left = L2 + L3 + m1 and right = R2 + R3 + m1", async () => {
    const n = 4096, m = noise(n, 1, 0.3), l2 = noise(n, 2, 0.3), r2 = noise(n, 3, 0.3), l3 = noise(n, 4, 0.3), r3 = noise(n, 5, 0.3);
    const [l, r] = await run(n, { 1: [m], 2: [l2, r2], 3: [l3, r3] }, { in1: 1, in2: 2, in3: 2 });
    expect(maxDiff(l, l2.map((v, i) => v + l3[i]! + m[i]!))).toBeLessThan(2e-7);
    expect(maxDiff(r, r2.map((v, i) => v + r3[i]! + m[i]!))).toBeLessThan(2e-7);
  });

  test('auto: all used slots mono gives mono (the sum on both channels); mode stereo doubles them the same way', async () => {
    const n = 4096, a = noise(n, 1, 0.3), b = noise(n, 2, 0.3);
    const want = a.map((v, i) => v + b[i]!);
    for (const mode of [0, 2]) {
      const [l, r] = await run(n, { 1: [a, noise(n, 9)], 4: [b, noise(n, 8)] }, { mode, in1: 1, in4: 1 });
      expect({ mode, left: maxDiff(l, want) < 2e-7, same: same(l, r) }).toEqual({ mode, left: true, same: true });
    }
  });

  test('mode mono: a stereo slot of equal channels gives that signal exactly; mono slots add to it on both channels', async () => {
    const n = 8192, x = noise(n, 1, 0.5), m = noise(n, 2, 0.2);
    const [l, r] = await run(n, { 2: [x, x] }, { mode: 1, in1: 0, in2: 2 });
    expect([same(l, x), same(r, x)]).toEqual([true, true]);
    const [l2, r2] = await run(n, { 1: [m], 2: [x, x] }, { mode: 1, in1: 1, in2: 2 });
    expect(maxDiff(l2, m.map((v, i) => v + x[i]!))).toBeLessThan(2e-7);
    expect(same(l2, r2)).toBe(true);
  });

  test('mode mono: a source on one channel only comes out at half, as (L + R) / 2 gives it', async () => {
    const n = 8192, x = noise(n, 1, 0.5);
    for (const slot of [[x, silence(n)], [silence(n), x]]) {
      const [l] = await run(n, { 1: slot }, { mode: 1 });
      expect(same(l, x.map((v) => 0.5 * v))).toBe(true);
    }
  });
});

describe('mixer: the downmix keeps the low end', () => {
  // The header's measurements at 55 Hz: an allpass flip of one channel below the 200 Hz corner, chosen by the energy it
  // keeps. (L + R) / 2 loses everything at 180 degrees, 8.3 dB at 135 and 3.0 dB at 90.
  test('anti-phase, +-135 and +-90 degrees at 55 Hz lose at most 0.33, 0.08 and 1.23 dB', async () => {
    const n = 2 * SR;
    const loss = async (deg: number) => { const [y] = await run(n, { 1: [tone(n, 0), tone(n, deg)] }, { mode: 1 }); return -db(level(y) / level(tone(n, 0))); };
    expect(await loss(180)).toBeLessThan(0.33);
    for (const deg of [135, -135]) expect({ deg, ok: (await loss(deg)) < 0.08 }).toEqual({ deg, ok: true });
    for (const deg of [90, -90]) expect({ deg, ok: (await loss(deg)) < 1.23 }).toEqual({ deg, ok: true });
  });

  test("the downmix equals a double model of the header's equations on anti-phase bass under a centered tone", async () => {
    const n = SR, bass = tone(n, 0), center = sine(n, 440, 0.2);
    const L = bass.map((v, i) => v + center[i]!), R = bass.map((v, i) => -v + center[i]!);
    const [y] = await run(n, { 1: [L, R] }, { mode: 1 });
    // the model: out = (L + R) / 2 + (cL LP(L) + cR LP(R)) / 2, LP the bilinear first-order lowpass at 200 Hz, the choice
    // from one-pole averages (50 ms) of L LP(R), R LP(L), LP(L)^2 and LP(R)^2 with margin 0.3, c gliding by smooth2
    const k = Math.tan((Math.PI * 200) / SR), b = k / (1 + k), a = (k - 1) / (k + 1), w = 1 - Math.exp(-1 / (0.05 * SR));
    const g = Math.exp(-1 / (0.005 * SR));
    let xl = 0, yl = 0, xr = 0, yr = 0, elr = 0, erl = 0, pl = 0, pr = 0, flip = 0, ml = 0, cl = 0, mr = 0, cr = 0, worst = 0;
    for (let i = 0; i < n; i++) {
      const l = L[i]!, r = R[i]!, lpl = b * (l + xl) - a * yl, lpr = b * (r + xr) - a * yr;
      xl = l; yl = lpl; xr = r; yr = lpr;
      elr += w * (l * lpr - elr); erl += w * (r * lpl - erl); pl += w * (lpl * lpl - pl); pr += w * (lpr * lpr - pr);
      const ref = 0.5 * (pl + pr), now = flip === 1 ? -elr : flip === 2 ? -erl : 0, best = -elr >= -erl ? 1 : 2;
      if (Math.max(-elr, -erl) > now + 0.3 * ref && best !== flip) flip = best;
      else if (flip && now < -0.3 * ref) flip = 0;
      const tl = flip === 2 ? -2 : 0, tr = flip === 1 ? -2 : 0;
      ml = tl + g * (ml - tl); cl = ml + g * (cl - ml); mr = tr + g * (mr - tr); cr = mr + g * (cr - mr);
      worst = Math.max(worst, Math.abs(y![i]! - (0.5 * (l + r) + 0.5 * (cl * lpl + cr * lpr))));
    }
    expect(worst).toBeLessThan(1e-5);
    expect(-db(level(y!, SR / 2) / level(bass.map((v, i) => v + center[i]!), SR / 2))).toBeLessThan(0.5); // the bass is back
  });

  test('decorrelated noise keeps the level (L + R) / 2 gives it, within 0.05 dB over 10 s', async () => {
    const n = 10 * SR, a = noise(n, 1, 0.5), b = noise(n, 2, 0.5);
    const [y] = await run(n, { 1: [a, b] }, { mode: 1 });
    expect(Math.abs(db(level(y) / level(a.map((v, i) => 0.5 * (v + b[i]!)))))).toBeLessThan(0.05);
  });

  test('mode stereo and auto with a stereo slot leave stereo slots untouched; mono slots are doubled', async () => {
    const n = 4096, a = tone(n, 0), b = tone(n, 180), m = noise(n, 3, 0.2);
    for (const mode of [0, 2]) {
      const [l, r] = await run(n, { 1: [a, b], 2: [m] }, { mode, in2: 1 });
      expect({ mode, l: maxDiff(l, a.map((v, i) => v + m[i]!)) < 2e-7, r: maxDiff(r, b.map((v, i) => v + m[i]!)) < 2e-7 })
        .toEqual({ mode, l: true, r: true });
    }
  });
});

describe('mixer: switches crossfade', () => {
  /** The jump score of tests/click.ts for a switch of `param` at the test sine's peak: the largest second difference of
   * either output in the 12,000 frames from the switch, over the largest the module held at either setting reaches. */
  const F = 24_055;
  const score = async (slots: Record<number, Float32Array[]>, params: Params, param: string, to: number) => {
    const n = 48_000;
    const [jump, held, after] = await Promise.all([run(n, slots, params, [{ frame: F, param, value: to }]), run(n, slots, params), run(n, slots, { ...params, [param]: to })]);
    const peak = (y: Float32Array) => { let m = 0; for (let i = F - 1; i < F + 12_000; i++) m = Math.max(m, Math.abs(y[i]! - 2 * y[i - 1]! + y[i - 2]!)); return m; };
    let s = 0;
    for (const c of [0, 1]) s = Math.max(s, peak(jump[c]!) / Math.max(1e-7, peak(held[c]!), peak(after[c]!)));
    return s;
  };
  const n = 48_000, l = sine(n, 220, 0.5), r = sine(n, 330, 0.5), anti = l.map((v) => -v), m = sine(n, 275, 0.5);
  const cases: [string, Record<number, Float32Array[]>, Params, string, number][] = [
    ['slot off -> stereo', { 2: [l, r] }, { in1: 0 }, 'in2', 2],
    ['slot stereo -> off', { 1: [l, r] }, {}, 'in1', 0],
    ['slot stereo -> mono (auto turns mono with it)', { 1: [l, r] }, {}, 'in1', 1],
    ['slot mono -> stereo', { 1: [l, r] }, { in1: 1 }, 'in1', 2],
    ['slot off -> mono', { 1: [l, r], 3: [m] }, {}, 'in3', 1],
    ['mode auto -> mono', { 1: [l, r] }, {}, 'mode', 1],
    ['mode mono -> stereo', { 1: [l, r] }, { mode: 1 }, 'mode', 2],
    ['mode stereo -> mono, anti-phase slot', { 1: [l, anti] }, { mode: 2 }, 'mode', 1],
    ['mode mono -> auto, anti-phase slot', { 1: [l, anti] }, { mode: 1 }, 'mode', 0],
    ['mode auto -> mono with a mono slot', { 1: [l, r], 2: [m] }, { in2: 1 }, 'mode', 1],
  ];
  for (const [name, slots, params, param, to] of cases)
    test(`${name}: score below 3`, async () => {
      expect(await score(slots, params, param, to)).toBeLessThan(3);
    });

  test('a switch reaches the new setting exactly within 100 ms and does not start before its frame', async () => {
    const [l2, r2] = await run(n, { 1: [l, r] }, {}, [{ frame: F, param: 'mode', value: 1 }]);
    const [lm] = await run(n, { 1: [l, r] }, { mode: 1 });
    expect([same(l2.subarray(0, F), l.subarray(0, F)), same(r2.subarray(0, F), r.subarray(0, F))]).toEqual([true, true]);
    expect(l2[F + 1] !== lm[F + 1]).toBe(true); // still on its way at the switch
    const done = F + 0.1 * SR;
    // the downmix starts fresh at the switch, which a render in mono from the start does not, so compare with tolerance
    expect(maxDiff(l2.subarray(done), lm.subarray(done))).toBeLessThan(1e-6);
    expect(same(l2.subarray(done), r2.subarray(done))).toBe(true);
  });
});

describe('mixer: parameters and reset', () => {
  test('values round to the nearest choice: 1.4 is mono, 1.6 stereo', async () => {
    const n = 2048, a = noise(n, 1, 0.5), b = noise(n, 2, 0.5);
    const [l14, r14] = await run(n, { 1: [a, b] }, { in1: 1.4 });
    const [l16, r16] = await run(n, { 1: [a, b] }, { in1: 1.6 });
    expect([same(l14, a), same(r14, a), same(l16, a), same(r16, b)]).toEqual([true, true, true, true]);
  });

  test('a reset at frame n gives the same samples from n on as a fresh render of the rest, downmix included', async () => {
    const len = 3 * SR, at = 50_000, bass = tone(len, 0), anti = bass.map((v) => -v), c = noise(len, 3, 0.1);
    const L = bass.map((v, i) => v + c[i]!), R = anti.map((v, i) => v + c[i]!);
    const events: Event[] = [{ frame: 20_000, param: 'in2', value: 1 }, { frame: at, reset: true }];
    const [lr, rr] = await run(len, { 1: [L, R], 2: [c] }, { mode: 1 }, events);
    const [lf, rf] = await run(len - at, { 1: [L.subarray(at), R.subarray(at)], 2: [c.subarray(at)] }, { mode: 1, in2: 1 });
    expect([same(lr.subarray(at), lf), same(rr.subarray(at), rf)]).toEqual([true, true]);
  });
});
