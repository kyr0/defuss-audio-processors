/** c/lib/dynamics.h against the equations it cites (Giannoulis, Massberg and Reiss, JAES 60(6), 2012), computed in
 * double precision here. tests/lib/dynamics.c exports its functions. */
import { expect, test } from 'bun:test';
import { compileWasm } from '../cc.ts';
import { staticCurve } from './dynamics_reference.ts';

const { wasm, stderr } = compileWasm('tests/lib/dynamics.c');
const ex = new WebAssembly.Instance(new WebAssembly.Module(await Bun.file(wasm).arrayBuffer()), {}).exports as unknown as
  Record<'db' | 'power_db' | 'gain' | 'coefficient', (x: number, y?: number) => number> &
  { follow: (x: number, a: number, r: number) => number; follow_reset: () => void; reduction: (l: number, t: number, r: number, w: number) => number } &
  { glide_init: (c: number, fs: number) => void; glide_set: (c: number) => void; glide_next: () => number };
const f = Math.fround;

test('the test module compiles without warnings', () => expect(stderr).toBe(''));

test('the gain reduction is x_G - y_G of the paper\'s soft-knee curve', () => {
  for (const [t, r, w] of [[-24, 4, 6], [-24, 4, 0], [-30, 100, 0], [-20, 1.5, 24], [-10, 100, 24], [-40, 2, 6]]) {
    let worst = 0;
    for (let x = -120; x <= 20; x += 0.01) {
      const level = f(x);
      const expected = level - staticCurve(level, f(t!), f(r!), f(w!));
      worst = Math.max(worst, Math.abs(ex.reduction(level, t!, r!, w!) - expected));
    }
    expect({ t, r, w, worst: worst < 1e-4 }).toEqual({ t, r, w, worst: true });
  }
  // Ratio 1: exactly no reduction at any level and knee.
  for (const w of [0, 6, 24]) for (let x = -120; x <= 20; x += 0.37) expect(ex.reduction(f(x), -24, 1, w)).toBe(0);
  // A hard knee gives nothing at the threshold itself, a soft knee half of its corner value.
  expect(ex.reduction(-24, -24, 4, 0)).toBe(0);
  expect(ex.reduction(-24, -24, 4, 8)).toBeCloseTo(0.75 * 4 ** 2 / 16, 6);
});

test('levels in dB: 20 log10 for magnitudes, 10 log10 for powers, floored at -120 dB', () => {
  let worst = 0;
  for (let m = 1e-6; m < 64; m *= 1.001) worst = Math.max(worst, Math.abs(ex.db(f(m)) - 20 * Math.log10(f(m))));
  expect(worst).toBeLessThan(1e-4);
  worst = 0;
  for (let p = 1e-12; p < 4096; p *= 1.003) worst = Math.max(worst, Math.abs(ex.power_db(f(p)) - 10 * Math.log10(f(p))));
  expect(worst).toBeLessThan(1e-4);
  for (const m of [0, -0, 1e-7, 1e-30, NaN]) expect(ex.db(m)).toBeCloseTo(-120, 4);
  for (const p of [0, 1e-13, NaN]) expect(ex.power_db(p)).toBeCloseTo(-120, 4);
  expect(ex.db(-0.5)).toBeCloseTo(-120, 4); // a magnitude is never negative; a negative one counts as the floor
  expect(ex.db(Infinity)).toBeCloseTo(180, 4); // the ceiling keeps an infinite sample finite in dB
  expect(ex.power_db(Infinity)).toBeCloseTo(180, 4);
});

test('dB to gain within 1e-4 dB, exactly 1 at 0 dB, clamped far outside', () => {
  let worst = 0;
  for (let d = -120; d <= 48; d += 0.013) worst = Math.max(worst, Math.abs(20 * Math.log10(ex.gain(f(d))) - f(d)));
  expect(worst).toBeLessThan(1e-4);
  expect(ex.gain(0)).toBe(1);
  expect(ex.gain(-0)).toBe(1);
  expect(ex.gain(1e6)).toBe(ex.gain(240));
  expect(ex.gain(-1e6)).toBe(ex.gain(-240));
  expect(ex.gain(-240)).toBeGreaterThan(0);
});

test('the smooth branching follower: step response, exact settling, branch choice', () => {
  const fs = 48000;
  const a = ex.coefficient(0.005, fs), r = ex.coefficient(0.05, fs);
  expect(a).toBe(f(Math.exp(-1 / (0.005 * fs))));
  expect(ex.coefficient(0, fs)).toBe(0);
  expect(ex.coefficient(-1, fs)).toBe(0);
  // Rising: attack coefficient; y_n = L (1 - a^(n+1)) within 1e-6 L (the distance's roundings accumulate: 2.3e-7).
  ex.follow_reset();
  let y = 0, worst = 0, n = 0;
  for (; n < 2000; n++) {
    y = ex.follow(0.5, a, r);
    worst = Math.max(worst, Math.abs(y - 0.5 * (1 - a ** (n + 1))) / 0.5);
  }
  expect(worst).toBeLessThan(1e-6);
  for (; n < 100000 && y !== 0.5; n++) y = ex.follow(0.5, a, r);
  expect(y).toBe(0.5); // reaches the input exactly, where input + a (y - input) stalls 3.6e-6 short of it
  expect(n).toBeLessThan(12000); // the distance flushes below 1e-20: 0.5 a^n < 1e-20 for n > 9800
  // Falling: release coefficient, y_k = lo + (0.5 - lo) r^(k+1).
  const lo = f(0.1);
  for (let k = 0; k < 2000; k++) expect(Math.abs(ex.follow(lo, a, r) - (lo + (0.5 - lo) * r ** (k + 1)))).toBeLessThan(5e-7);
  // Coefficient 0 returns the input itself in either direction.
  ex.follow_reset();
  expect(ex.follow(0.5, 0, r)).toBe(0.5);
  expect(ex.follow(0.1, a, 0)).toBe(f(0.1));
  expect(ex.follow(0.5, 0, r)).toBe(0.5);
  // A moving input: the value equals y = input + a (y - input) computed in double within 2e-6 of the peak (1.2e-6).
  ex.follow_reset();
  let ref = 0, peak = 0, err = 0;
  for (let k = 0; k < 20000; k++) {
    const x = f(Math.abs(Math.sin(k * 0.01)) * (k < 10000 ? 0.8 : 0.1));
    ref = x + (x > ref ? a : r) * (ref - x);
    err = Math.max(err, Math.abs(ex.follow(x, a, r) - ref));
    peak = Math.max(peak, x);
  }
  expect(err / peak).toBeLessThan(2e-6);
});

// Requested 2026-12-06 (plans/2026-12-06_22-30_clicks-everywhere.md): a follower's coefficient glides, so a time
// constant changed to 0 ("follow at once") no longer snaps the follower in one sample.
test('a coefficient glide: the first set jumps, later ones take two stages over 10 ms and end on the target', () => {
  const fs = 48000, a = f(Math.exp(f(-1 / f(0.005 * fs))));
  ex.glide_init(0, fs);
  ex.glide_set(0.25);
  expect(ex.glide_next()).toBe(0.25); // set while fresh: at once
  // From 1 to 0: a^n (1 + n (1 - a)) of the way remains after n samples, within 1e-6; the first step is (1 - a)^2.
  ex.glide_init(1, fs);
  ex.glide_next();
  ex.glide_set(0);
  let v = ex.glide_next(), worst = 0, n = 1;
  expect(Math.abs(1 - v - (1 - a) ** 2)).toBeLessThan(1e-7);
  for (; v !== 0 && n < 10000; n++, v = ex.glide_next()) worst = Math.max(worst, Math.abs(v - a ** n * (1 + n * (1 - a))));
  expect(worst).toBeLessThan(1e-6);
  // it ends once both stages are within 1e-7: e^-u (1 + u) < 1e-7 at u = 19.1 time constants of a stage, 4,590
  // samples (95.6 ms; 4,589 measured)
  expect(v).toBe(0);
  expect(n).toBeLessThan(4600);
});
