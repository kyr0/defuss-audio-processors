import { describe, expect, test } from 'bun:test';
import { createEngine } from '../../src/offline.ts';
import { decimator } from '../../src/filters/decimator.ts';
import { iirHalfbandDecimator } from '../../src/filters/iir_halfband_decimator.ts';
import { RESET } from '../../src/spec.ts';
import { noise, response, same, sine, SR } from '../dsp.ts';
import { expectFixture, fixture, type Fixture } from '../vital.ts';

/** The decimated stream of a held output: frame F m + F - 1 of each group, with F = 2^oversampling following the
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
  // The IIR half-band stages in Vital's order, including Vital's stage bookkeeping on switches: equal bit for bit.
  for (const name of ['sweep_2x', 'sweep_4x', 'noise_8x', 'switch'])
    test(`${name}: every decimated sample equals Vital's`, async () => {
      const f = fixture('filters/decimator', name);
      const out = await decimator.render({ sampleRate: SR, input: f.input!, params: f.json.params, events: f.json.events });
      await expectFixture(out.map((y) => decimated(y, f.json.params.oversampling!, f.json.events)), f, 0);
    });

  test('by 2 it is the sharp half-band decimator', async () => {
    const input = [noise(2048, 3, 0.5)];
    const [a] = await decimator.render({ sampleRate: SR, input, params: { oversampling: 1 } });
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
      const [y] = await decimator.render({ sampleRate: SR, input: [sine(4 * SR, hz)], params: { oversampling: 2 } });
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

  test('each decimated sample is held for 2^oversampling frames from the frame that completes its group', async () => {
    for (const oversampling of [1, 2, 3]) {
      const F = 2 ** oversampling;
      const [y] = await decimator.render({ sampleRate: SR, input: [noise(1024, 5, 0.5)], params: { oversampling } });
      expect(y!.subarray(0, F - 1).every((v) => v === 0)).toBe(true);
      for (let n = F - 1; n < 1024; n++) expect(y![n]).toBe(y![F * Math.floor((n + 1) / F) - 1]!);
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
