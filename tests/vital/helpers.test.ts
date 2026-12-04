/** The shared Vital helpers of c/vital/ against Vital's own code: tests/fixtures/vital/<helper>/ holds a helper's
 * arguments and Vital's results on a grid (tools/vital-oracle/cases/vital.cpp, arm64, -ffp-contract=off), and
 * tests/vital/helpers.c exports the ports. Pure float arithmetic must match bit for bit (tolerance 0 ULP). Helpers
 * that call libm (sinf, tanf, powf, logf) run musl's libm in Wasm and Apple's in the oracle; their bounds below are the
 * measured worst cases on these grids, not a property of the arithmetic. */
import { describe, expect, test } from 'bun:test';
import { compileWasm } from '../cc.ts';
import { fixture } from '../vital.ts';

const { wasm, stderr } = compileWasm('tests/vital/helpers.c');
const instance = new WebAssembly.Instance(new WebAssembly.Module(await Bun.file(wasm).arrayBuffer()), {});
type Fn = (...args: number[]) => number;
const ex = instance.exports as unknown as Record<string, Fn> & { memory: WebAssembly.Memory };
const view = (ptr: string, n: number) => new Float32Array(ex.memory.buffer, ex[ptr]!(), n);

/** Distance in units in the last place between two float32 values (0 when the bits are equal). */
function ulps(a: number, b: number): number {
  const bits = new Int32Array(new Float32Array([a, b]).buffer);
  const order = (i: number) => (i < 0 ? -2147483648 - i : i);
  return Math.abs(order(bits[0]!) - order(bits[1]!));
}

/** Worst ULP distance between `actual` and Vital's `expected`, and where it occurs. */
function worst(actual: ArrayLike<number>, expected: Float32Array, args: Float32Array[]) {
  let max = 0, at = 0;
  for (let i = 0; i < expected.length; i++) {
    const d = ulps(actual[i]!, expected[i]!);
    if (d > max) {
      max = d;
      at = i;
    }
  }
  return { max, args: args.map((a) => a[at]), actual: actual[at], expected: expected[at] };
}

/** Runs export `name` on the fixture's argument channels and compares with its last channel. */
function grid(name: string, tolerance: number, fn: Fn = ex[name]!) {
  const { output } = fixture(`vital/${name}`, 'grid');
  const args = output.slice(0, -1), expected = output.at(-1)!;
  const actual = Float32Array.from(expected, (_, i) => fn(...args.map((a) => a[i]!)));
  const w = worst(actual, expected, args);
  expect({ name, ...w, ok: w.max <= tolerance }).toMatchObject({ ok: true });
  return w.max;
}

test('the helpers compile without warnings', () => expect(stderr).toBe(''));

describe('utils: exact arithmetic, bit for bit', () => {
  const exact = ['min', 'max', 'clamp', 'interpolate', 'mul_add', 'to_int', 'floor', 'ceil', 'round', 'round_to_int', 'mod'];
  for (const name of exact) test(name, () => void grid(name, 0));

  test('mul_add rounds twice: a fused multiply-add would differ on this grid', () => {
    const { output: [a, b, c, y] } = fixture('vital/mul_add', 'grid');
    const fused = (i: number) => Math.fround(a![i]! + b![i]! * c![i]!); // double product and sum: one rounding
    expect(y!.some((v, i) => v !== fused(i))).toBe(true);
  });

  for (const name of ['catmull', 'polynomial'])
    test(`${name} weights`, () => {
      const { output: [t, ...w] } = fixture(`vital/${name}`, 'grid');
      w.forEach((expected, k) => {
        const actual = Float32Array.from(t!, (x) => ex[name]!(x, k));
        expect({ name, k, ...worst(actual, expected!, [t!]) }).toMatchObject({ max: 0 });
      });
    });

  test('next_power_of_two equals Vital, which falls short for 2^k + 1 from k = 21 on', () => {
    grid('next_power_of_two', 0);
    const { output: [size, vital] } = fixture('vital/next_power_of_two', 'grid');
    const short = [...size!].filter((s, i) => vital![i]! < s);
    // logf(2^k + 1) * 1.44269504089f rounds to exactly k there, so Vital's Memory gets 2^k samples for 2^k + 1.
    expect(short).toEqual([2 ** 21 + 1, 2 ** 22 + 1, 2 ** 23 + 1]);
  });
});

describe('utils: libm per lane (musl in Wasm vs Apple libm in the oracle)', () => {
  const bounds: Record<string, number> = {
    sqrt: 0, sin: 1, cos: 1, tan: 1, pow: 1, db_to_magnitude: 1, cents_to_ratio: 1, midi_note_to_frequency: 1,
    frequency_to_midi_note: 2,
  };
  for (const [name, bound] of Object.entries(bounds)) test(`${name} within ${bound} ULP`, () => void grid(name, bound));
});

describe('futils: Vital approximations, bit for bit', () => {
  const exact = ['exp2', 'log2', 'exp', 'fast_pow', 'midi_offset_to_ratio', 'fast_db_to_magnitude', 'quick_tanh', 'tanh',
    'hard_tanh', 'algebraic_sat', 'fast_sin', 'sin1', 'equal_power_fade', 'equal_power_fade_inverse', 'sin_interpolate',
    'power_scale'];
  for (const name of exact) test(name, () => void grid(name, 0));

  test('exp_half(-x) equals exp2(x)', () => void grid('exp2', 0, (x) => ex.exp_half!(-x)));

  test('pan_amplitude, left and right', () => {
    const { output: [pan, left, right] } = fixture('vital/pan_amplitude', 'grid');
    [left, right].forEach((expected, side) => {
      const actual = Float32Array.from(pan!, (p) => ex.pan_amplitude!(p, side));
      expect({ side, ...worst(actual, expected!, [pan!]) }).toMatchObject({ max: 0 });
    });
  });
});

describe('filter helpers', () => {
  // musl's tanf and Apple's differ by 1 ULP on 258 of the table's 2052 entries; lookups at ratios in [0, 1] then
  // differ by up to 2 ULP. Ratios below 0 extrapolate with weights near 1e10, so there a 1-ULP table difference
  // changes the result by thousands and only the recorded-table check below applies.
  test('the one-pole coefficient table (tanf) within 1 ULP of Vital entry for entry', () =>
    void grid('one_pole_filter_coefficient', 1));

  test('coefficient lookup within 2 ULP for ratios in [0, 1]', () => {
    const { output: [ratio, expected] } = fixture('vital/coefficient_lookup', 'grid');
    const keep = [...ratio!.keys()].filter((i) => ratio![i]! >= 0);
    const pick = (a: Float32Array) => Float32Array.from(keep, (i) => a[i]!);
    const actual = Float32Array.from(keep, (i) => ex.coefficient_lookup!(ratio![i]!));
    expect(worst(actual, pick(expected!), [pick(ratio!)]).max).toBeLessThanOrEqual(2);
  });

  test("coefficient lookup through Vital's recorded table: bit for bit, ratios below 0 included", () => {
    const table = fixture('vital/one_pole_filter_coefficient', 'grid').output[1]!;
    view('recorded_ptr', table.length).set(table);
    expect(grid('coefficient_lookup', 0, (r) => ex.recorded_coefficient_lookup!(r))).toBe(0);
  });

  test('one-pole computeCoefficient (tanf) within 1 ULP', () =>
    void grid('one_pole_coefficient', 1, (hz) => ex.one_pole_coefficient!(hz, 48000)));

  test('FilterState::loadSettings: drive, drive percent, pass blend, style', () => {
    const [drive, outDrive, outPercent, blend, outBlend, style, outStyle] = fixture('vital/filter_state', 'grid').output;
    const field = (k: number) =>
      Float32Array.from(drive!, (_, i) => ex.filter_state!(drive![i]!, blend![i]!, style![i]!, k));
    [outDrive, outPercent, outBlend, outStyle].forEach((expected, k) =>
      expect({ k, ...worst(field(k), expected!, [drive!, blend!, style!]) }).toMatchObject({ max: 0 }));
  });

  for (const name of ['1000hz', '12000hz'])
    test(`one-pole ticks on noise at ${name}: tick_basic and quickTanh-saturated tick`, () => {
      const f = fixture('vital/one_pole', name);
      const n = f.output[0]!.length;
      view('in_ptr', n).set(f.input![0]!);
      const coefficient = f.json.params.coefficient!; // Vital's, so the check does not depend on tanf
      f.output.forEach((expected, saturated) => {
        ex.one_pole!(coefficient, saturated, 4, n);
        expect({ name, saturated, ...worst(view('out_ptr', n), expected, []) }).toMatchObject({ max: 0 });
      });
    });

  test('memory get() over the whole range of past, after the buffer wrapped', () => {
    const f = fixture('vital/memory', 'noise');
    const [past, expected] = f.output;
    const n = past!.length;
    view('in_ptr', n).set(f.input![0]!);
    view('aux_ptr', n).set(past!);
    expect(ex.memory_get!(f.json.params.size!, n)).toBe(1024);
    expect(worst(view('out_ptr', n), expected!, [past!])).toMatchObject({ max: 0 });
  });

  test('memory readSamples and clearMemory, and get() next to the cleared range', () => {
    const f = fixture('vital/memory', 'clear_read');
    const [before, after, past, got] = f.output;
    const { size, pushes, readOffset, clear } = f.json.params;
    view('in_ptr', pushes!).set(f.input![0]!.subarray(0, pushes));
    view('aux_ptr', 200).set(past!);
    ex.memory_clear_read!(size!, pushes!, 200, readOffset!, clear!);
    const out = view('out_ptr', 600);
    expect(after!.some((v) => v === 0) && after!.some((v) => v !== 0)).toBe(true); // the read spans the cleared range
    [before, after, got].forEach((expected, k) =>
      expect({ k, ...worst(out.subarray(200 * k, 200 * k + 200), expected!, [past!]) }).toMatchObject({ max: 0 }));
  });
});
