import { describe, expect, test } from 'bun:test';
import { createEngine } from '../../src/offline.ts';
import { decimator } from '../../src/filters/decimator.ts';
import { iirHalfbandDecimator } from '../../src/filters/iir_halfband_decimator.ts';
import { RESET } from '../../src/spec.ts';
import { compileWasm } from '../cc.ts';
import { noise, response, same, sine, SR } from '../dsp.ts';
import { expectFixture, fixture, type Fixture } from '../vital.ts';

const { wasm, stderr } = compileWasm('tests/filters/decimator_core.c', ['-msimd128']);
const core = new WebAssembly.Instance(new WebAssembly.Module(await Bun.file(wasm).arrayBuffer()), {}).exports as Record<string, (...a: number[]) => number>;

/** The core's decimated sample y after every frame (what the module held until 2026-12-07), one fresh core per
 * channel, with the parameter events applied before their frame as the engine applies them. */
function trace(input: Float32Array[], oversampling: number, events: Fixture['json']['events'] = []): Float32Array[] {
  return input.map((x) => {
    core.init!();
    core.set!(oversampling);
    return Float32Array.from(x, (v, n) => {
      for (const e of events) if (e.frame === n && e.param === 'oversampling') core.set!(e.value);
      return core.tick!(v);
    });
  });
}

/** Amplitude of `hz` in `x`, whole cycles of every integer frequency when x is a second long. */
const level = (x: Float32Array, hz: number) => { const [re, im] = response(x, hz, SR); return 20 * Math.log10((2 * Math.hypot(re, im)) / x.length); };

/** The decimated stream of a trace: frame F m + F - 1 of each group, with F = 2^oversampling following the
 * parameter events, which apply on 64-frame boundaries. */
function decimated(y: Float32Array, oversampling: number, events: Fixture['json']['events'] = []): Float32Array {
  const picked: number[] = [];
  let factor = 2 ** oversampling;
  for (let b = 0; b < y.length; b += 64) {
    for (const e of events) if (e.param === 'oversampling' && e.frame <= b && e.frame > b - 64) factor = 2 ** e.value;
    for (let m = 0; m < 64 / factor; m++) picked.push(y[b + factor * m + factor - 1]!);
  }
  return Float32Array.from(picked);
}

describe('decimator (Vital port)', () => {
  test('the test core compiles without warnings', () => expect(stderr).toBe(''));

  // The IIR half-band stages in Vital's order, including Vital's stage bookkeeping on switches: equal bit for bit.
  for (const name of ['sweep_2x', 'sweep_4x', 'noise_8x', 'switch'])
    test(`${name}: every decimated sample equals Vital's`, async () => {
      const f = fixture('filters/decimator', name);
      const out = trace(f.input!, f.json.params.oversampling!, f.json.events);
      await expectFixture(out.map((y) => decimated(y, f.json.params.oversampling!, f.json.events)), f, 0);
    });

  test('by 2 its decimated samples are the sharp half-band decimator\'s', async () => {
    const input = [noise(2048, 3, 0.5)];
    const [a] = trace(input, 1);
    const [b] = await iirHalfbandDecimator.render({ sampleRate: SR, input, params: { sharp: 1 } });
    expect(same(a!, b!)).toBe(true);
  });

  test('by 4 the response is the plain stage at 48 kHz times the sharp stage at 24 kHz', async () => {
    // |H(f)| of a stage, (A_odd(z^2) + z^-1 A_even(z^2)) / 2 at its input rate.
    const stage = (taps: number[][], hz: number, rate: number) => {
      const w = (2 * Math.PI * hz) / rate;
      type C = [number, number];
      const mul = (a: C, b: C): C => [a[0] * b[0] - a[1] * b[1], a[0] * b[1] + a[1] * b[0]];
      const div = (a: C, b: C): C => { const d = b[0] ** 2 + b[1] ** 2; return [(a[0] * b[0] + a[1] * b[1]) / d, (a[1] * b[0] - a[0] * b[1]) / d]; };
      const z2: C = [Math.cos(2 * w), -Math.sin(2 * w)];
      let even: C = [1, 0], odd: C = [1, 0];
      for (const [a, b] of taps) {
        even = mul(even, div([a! + z2[0], z2[1]], [1 + a! * z2[0], a! * z2[1]]));
        odd = mul(odd, div([b! + z2[0], z2[1]], [1 + b! * z2[0], b! * z2[1]]));
      }
      const delayed = mul([Math.cos(w), -Math.sin(w)], even);
      return Math.hypot(odd[0] + delayed[0], odd[1] + delayed[1]) / 2;
    };
    const plain = [[0.167135116548925, 0.0413554705262319], [0.742130012538075, 0.3878932830211427]];
    const sharp = [
      [0.093022421467960, 0.024388383731296], [0.312318050871736, 0.194029987625265], [0.548379093159427, 0.433855675727187],
      [0.737198546150414, 0.650124972769370], [0.872234992057129, 0.810418671775866], [0.975497791832324, 0.925979700943193],
    ];
    for (const hz of [500, 4000, 5500, 6500, 7000]) {
      // A second of settling, then three seconds of whole cycles at the output rate.
      const [y] = trace([sine(4 * SR, hz)], 2);
      const tail = decimated(y!, 2).subarray(SR / 4);
      const [re, im] = response(tail, hz, SR / 4);
      const measured = 20 * Math.log10((2 * Math.hypot(re, im)) / tail.length);
      const expected = 20 * Math.log10(stage(plain, hz, SR) * stage(sharp, hz, SR / 2));
      if (expected > -100) expect({ hz, delta: Math.abs(measured - expected) < 0.01 }).toEqual({ hz, delta: true });
      else expect({ hz, below: measured < -100 }).toEqual({ hz, below: true });
    }
  });

  test('oversampling 0 passes the input through', async () => {
    const x = noise(1024, 4, 0.5);
    const [y] = await decimator.render({ sampleRate: SR, input: [x], params: { oversampling: 0 } });
    expect(same(y!, x)).toBe(true);
  });

  // Reported 2026-12-07: the held output aliased audibly at 4x and 8x. The output rebuilds the input rate through the
  // half-band interpolators: a tone in the decimated band comes out at its level, and every image of it at
  // k 48 kHz / F +- f stays 90 dB below it (measured 98.5 dB or more; the hold left 6 to 24 dB).
  test('its output carries a tone in the decimated band without images', async () => {
    for (const [oversampling, hz] of [[1, 1000], [1, 4000], [2, 1000], [2, 4000], [3, 1000]] as const) {
      const F = 2 ** oversampling;
      const [y] = await decimator.render({ sampleRate: SR, input: [sine(2 * SR, hz, 0.5)], params: { oversampling } });
      const tail = y!.subarray(SR), tone = level(tail, hz);
      expect({ F, hz, tone: Math.abs(tone - 20 * Math.log10(0.5)) < 0.05 }).toEqual({ F, hz, tone: true });
      for (let k = 1; k < F; k++)
        for (const image of [(k * SR) / F - hz, (k * SR) / F + hz].filter((f) => f < SR / 2))
          expect({ F, hz, image, below: level(tail, image) < tone - 90 }).toEqual({ F, hz, image, below: true });
    }
  });

  test('the output starts on the frame that completes the first group', async () => {
    for (const oversampling of [1, 2, 3]) {
      const F = 2 ** oversampling;
      const [y] = await decimator.render({ sampleRate: SR, input: [noise(64, 5, 0.5)], params: { oversampling } });
      expect({ F, silent: y!.subarray(0, F - 1).every((v) => v === 0), starts: y![F - 1] !== 0 }).toEqual({ F, silent: true, starts: true });
    }
  });

  test('oversampling takes effect at the next 64-sample boundary', async () => {
    const input = [noise(512, 7, 0.5)];
    const [plain] = await decimator.render({ sampleRate: SR, input });
    const [late] = await decimator.render({ sampleRate: SR, input, events: [{ frame: 100, param: 'oversampling', value: 2 }] });
    expect(same(late!.subarray(0, 128), plain!.subarray(0, 128))).toBe(true);
    expect(same(late!.subarray(128, 192), plain!.subarray(128, 192))).toBe(false);
  });

  test('a reset at frame f gives what a fresh instance gives for input that is silent before f', async () => {
    const x = noise(1024, 9, 0.5);
    for (const at of [301, 302, 303, 304]) {
      const engine = createEngine(decimator.spec, await decimator.load(), SR, 1, { oversampling: 3 });
      engine.schedule(at, RESET, 0);
      const out = new Float32Array(1024);
      for (let b = 0; b < 1024; b += 256) {
        engine.inputs[0]!.set(x.subarray(b, b + 256));
        engine.process(256);
        out.set(engine.outputs[0]!.subarray(0, 256), b);
      }
      const silent = x.slice();
      silent.fill(0, 0, at);
      const [fresh] = await decimator.render({ sampleRate: SR, input: [silent], params: { oversampling: 3 } });
      expect(same(out.subarray(at), fresh!.subarray(at))).toBe(true);
    }
  });
});
