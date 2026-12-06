/** c/lib/smooth.h against the one-pole it states, t + (v0 - t) a^n, computed in double precision here. */
import { expect, test } from 'bun:test';
import { compileWasm } from '../cc.ts';

const { wasm, stderr } = compileWasm('tests/lib/smooth.c');
const ex = new WebAssembly.Instance(new WebAssembly.Module(await Bun.file(wasm).arrayBuffer()), {}).exports as unknown as {
  coefficient(seconds: number, rate: number): number; coefficient2(seconds: number, rate: number): number;
  init(v: number, a: number, snap: number): void; set(t: number): void;
  init2(v: number, a: number, snap: number): void; set2(t: number): void; next2(): number; moving2(): number; value2(): number;
  reset(): void; next(): number; moving(): number; value(): number;
};
const f = Math.fround;

test('the test module compiles without warnings', () => expect(stderr).toBe(''));

test('the coefficient is exp(-1 / (seconds fs)), and 0 when there is no time', () => {
  for (const [s, fs] of [[0.01, 48000], [0.001, 44100], [0.0318309886, 96000], [2, 8000]] as const)
    expect(Math.abs(ex.coefficient(s, fs) - Math.exp(-1 / (f(s) * fs)))).toBeLessThan(1e-7);
  expect(ex.coefficient(0, 48000)).toBe(0);
  expect(ex.coefficient(-1, 48000)).toBe(0);
});

test('a jump glides as t + (v0 - t) a^n and then takes its target exactly', () => {
  const a = ex.coefficient(0.01, 48000), snap = 1e-4;
  ex.init(-12, a, snap);
  ex.next(); // no longer fresh
  ex.set(6);
  let n = 0, worst = 0, v = 0, last = -12;
  for (; n < 48000 && (v = ex.next()) !== 6; n++) {
    worst = Math.max(worst, Math.abs(v - (6 + (-12 - 6) * f(a) ** (n + 1))));
    last = v;
  }
  // Float rounding of each step accumulates over the glide's 2,000 samples: 1.1e-4 measured on this 18 dB jump.
  expect(worst).toBeLessThan(1e-5 * 18);
  // It ends where the model is within the snap, or earlier where a float step stalls: at |v - t| near
  // ulp(t) / (2 (1 - a)), 1.15e-4 for t = 6 (spacing 2^-21) here, above this snap.
  const stall = 2 ** -21 / (2 * (1 - f(a)));
  expect(n).toBeLessThanOrEqual(Math.ceil(Math.log(snap / 18) / Math.log(f(a))) + 1);
  expect(6 - last).toBeLessThanOrEqual(Math.max(snap, stall)); // the last value before the target
  expect(ex.moving()).toBe(0);
});

// Regression: with a snap below ulp(t) / (2 (1 - a)) the float glide stalled 1.1e-4 short of 6 and never ended.
test('a glide ends even with a snap smaller than float can resolve near the target', () => {
  for (const [from, to, seconds] of [[-12, 6, 0.01], [20, 20000, 0.0318309886], [0, 1, 0.5], [1e-3, -1e-3, 0.001]] as const) {
    ex.init(from, ex.coefficient(seconds, 48000), 0);
    ex.next();
    ex.set(to);
    let n = 0;
    while (ex.moving() && n < 10 * 48000) { ex.next(); n++; }
    expect({ from, to, ended: !ex.moving(), value: ex.value() }).toEqual({ from, to, ended: true, value: f(to) });
  }
});

test('a target changed mid-glide continues from the current value, without a step', () => {
  ex.init(0, ex.coefficient(0.005, 48000), 1e-6);
  ex.next();
  ex.set(1);
  let last = 0;
  for (let i = 0; i < 100; i++) last = ex.next();
  ex.set(-1);
  const next = ex.next();
  expect(Math.abs(next - last)).toBeLessThan(Math.abs(-1 - last) * (1 - ex.coefficient(0.005, 48000)) * 1.0001);
});

test('a parameter set while fresh, after init or a reset, jumps; one set after a sample glides', () => {
  ex.init(0.5, ex.coefficient(0.01, 48000), 1e-6);
  ex.set(0.9);
  expect(ex.value()).toBe(f(0.9));
  expect(ex.next()).toBe(f(0.9));
  ex.set(0.1);
  expect(ex.next()).not.toBe(f(0.1));
  ex.reset();
  expect(ex.value()).toBe(f(0.1));
  ex.set(0.7);
  expect(ex.next()).toBe(f(0.7));
});

test('a constant value comes back bit for bit, -0 included, for a million samples', () => {
  for (const v of [-0, 0.70710678, 261.6255798, -96]) {
    ex.init(v, ex.coefficient(0.01, 48000), 1e-6);
    let same = true;
    for (let i = 0; i < 1_000_000 && same; i++) same = Object.is(ex.next(), f(v));
    expect({ v, same }).toEqual({ v, same: true });
  }
});

test('no time constant: every change is a jump', () => {
  ex.init(1, 0, 0);
  ex.next();
  ex.set(3);
  expect(ex.next()).toBe(3);
});

// Two stages (requested 2026-12-06 with the click survey): two one-poles in series, each with half the time constant.
test('two stages glide as two one-poles in series and start without a corner', () => {
  const a = ex.coefficient2(0.01, 48000);
  expect(Math.abs(a - Math.exp(-2 / (0.01 * 48000)))).toBeLessThan(1e-7);
  ex.init2(-12, a, 1e-4);
  ex.next2();
  ex.set2(6);
  const af = f(a);
  let m = -12, v = -12, worst = 0, n = 0, out = 0;
  const first = ex.next2();
  // The one-pole's first step is (1 - a) of the jump; the cascade's is (1 - a)^2 of it: no corner in the value.
  expect(Math.abs(first - (-12 + 18 * (1 - af) ** 2))).toBeLessThan(1e-5);
  m = 6 + af * (m - 6); v = m + af * (v - m);
  for (out = first; n < 48000 && out !== 6; n++) {
    worst = Math.max(worst, Math.abs(out - v));
    out = ex.next2();
    m = 6 + af * (m - 6); v = m + af * (v - m);
  }
  expect(worst).toBeLessThan(1e-5 * 18);
  // It ends where the model's remaining distance 18 (1 + u) e^-u (u in stage time constants) reaches the snap, or
  // within a few samples more where a float step stalls (as the one-pole above).
  let u = 0;
  while (18 * (1 + u) * Math.exp(-u) > 1e-4) u += 1e-3;
  expect(n).toBeLessThan(Math.ceil(u * 0.005 * 48000) + 200);
  expect(ex.moving2()).toBe(0);
  expect(ex.value2()).toBe(6);
});

test('two stages: every glide ends, a target changed mid-glide continues smoothly, a constant comes back bit for bit', () => {
  for (const [from, to, seconds] of [[-12, 6, 0.01], [20, 20000, 0.0318309886], [0, 1, 0.5], [1e-3, -1e-3, 0.001]] as const) {
    ex.init2(from, ex.coefficient2(seconds, 48000), 0);
    ex.next2();
    ex.set2(to);
    let n = 0;
    while (ex.moving2() && n < 10 * 48000) { ex.next2(); n++; }
    expect({ from, to, ended: !ex.moving2(), value: ex.value2() }).toEqual({ from, to, ended: true, value: f(to) });
  }
  const a = ex.coefficient2(0.005, 48000);
  ex.init2(0, a, 1e-6);
  ex.next2();
  ex.set2(1);
  const ys: number[] = [];
  for (let i = 0; i < 100; i++) ys.push(ex.next2());
  ex.set2(-1);
  for (let i = 0; i < 3; i++) ys.push(ex.next2());
  // The slope turns over gradually: no second difference across the retarget exceeds 2 (1 - a)^2 of the distance.
  const d2 = ys.slice(2).map((y, i) => Math.abs(y - 2 * ys[i + 1]! + ys[i]!));
  expect(Math.max(...d2)).toBeLessThan(2 * 2 * (1 - f(a)) ** 2);
  for (const v of [-0, 0.70710678, 261.6255798, -96]) {
    ex.init2(v, ex.coefficient2(0.01, 48000), 1e-6);
    let same = true;
    for (let i = 0; i < 1_000_000 && same; i++) same = Object.is(ex.next2(), f(v));
    expect({ v, same }).toEqual({ v, same: true });
  }
  ex.init2(0.5, a, 1e-6);
  ex.set2(0.9);
  expect(ex.next2()).toBe(f(0.9)); // fresh: a jump
});
