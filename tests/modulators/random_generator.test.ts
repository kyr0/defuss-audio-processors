import { describe, expect, test } from 'bun:test';
import { compileWasm } from '../cc.ts';

const { wasm, stderr } = compileWasm('tests/modulators/random_generator.c');
const ex = new WebAssembly.Instance(new WebAssembly.Module(await Bun.file(wasm).arrayBuffer()), {}).exports as unknown as {
  seed(s: number, min: number, max: number): void; draw(): number; next(): number;
};

describe("Vital's random generator (c/vital/random_generator.h)", () => {
  test('compiles without warnings', () => expect(stderr).toBe(''));

  test("mt19937 meets the C++ standard's check: the 10,000th draw after the default seed 5489 is 4123659995", () => {
    ex.seed(5489, 0, 1);
    for (let i = 1; i < 10000; i++) ex.draw();
    expect(ex.draw() >>> 0).toBe(4123659995);
  });

  test("next() is libc++'s uniform_real_distribution<float>: (max - min) * float(u) / 2^32 + min", () => {
    const draws: number[] = [];
    ex.seed(42, 0, 1);
    for (let i = 0; i < 1000; i++) draws.push(ex.draw() >>> 0);
    ex.seed(42, -1, 1);
    for (const u of draws) expect(ex.next()).toBe(Math.fround(Math.fround(2 * Math.fround(Math.fround(u) / 2 ** 32)) - 1));
  });
});
