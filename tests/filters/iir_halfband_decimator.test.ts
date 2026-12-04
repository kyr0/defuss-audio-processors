import { describe, expect, test } from 'bun:test';
import { createEngine } from '../../src/offline.ts';
import { iirHalfbandDecimator } from '../../src/filters/iir_halfband_decimator.ts';
import { RESET } from '../../src/spec.ts';
import { noise, response, same, sine, SR } from '../dsp.ts';
import { expectFixture, fixture } from '../vital.ts';

/** The decimated stream: frame 2m + 1 of the held output carries y[m]. */
const decimated = (y: Float32Array) => Float32Array.from({ length: y.length >> 1 }, (_, m) => y[2 * m + 1]!);

const TAPS_9 = [[0.167135116548925, 0.0413554705262319], [0.742130012538075, 0.3878932830211427]].map((pair) => pair.map(Math.fround));
const TAPS_25 = [
  [0.093022421467960, 0.024388383731296], [0.312318050871736, 0.194029987625265], [0.548379093159427, 0.433855675727187],
  [0.737198546150414, 0.650124972769370], [0.872234992057129, 0.810418671775866], [0.975497791832324, 0.925979700943193],
].map((pair) => pair.map(Math.fround));

/** The header's formula in double precision: y[m] = (A_even(x[2m]) + A_odd(x[2m + 1])) / 2, each branch a chain of
 * allpasses y = x[-1] + a (x - y[-1]) at the low rate, with the module's float coefficients. */
function reference(x: Float32Array, taps: number[][]): number[] {
  const inputs = taps.map(() => [0, 0]), outputs = taps.map(() => [0, 0]);
  const y: number[] = [];
  for (let m = 0; 2 * m + 1 < x.length; m++) {
    const r = [x[2 * m]!, x[2 * m + 1]!];
    taps.forEach((a, k) => {
      for (const j of [0, 1]) {
        const next = inputs[k]![j]! + a[j]! * (r[j]! - outputs[k]![j]!);
        inputs[k]![j] = r[j]!;
        outputs[k]![j] = r[j] = next;
      }
    });
    y.push((r[0]! + r[1]!) / 2);
  }
  return y;
}

/** |H(f)| in dB of the full-rate lowpass (A_odd(z^2) + z^-1 A_even(z^2)) / 2 at 48 kHz. */
function gainDb(taps: number[][], hz: number): number {
  const w = (2 * Math.PI * hz) / SR;
  type C = [number, number];
  const mul = (a: C, b: C): C => [a[0] * b[0] - a[1] * b[1], a[0] * b[1] + a[1] * b[0]];
  const div = (a: C, b: C): C => { const d = b[0] ** 2 + b[1] ** 2; return [(a[0] * b[0] + a[1] * b[1]) / d, (a[1] * b[0] - a[0] * b[1]) / d]; };
  const z2: C = [Math.cos(2 * w), -Math.sin(2 * w)];
  const allpass = (a: number): C => div([a + z2[0], z2[1]], [1 + a * z2[0], a * z2[1]]);
  let even: C = [1, 0], odd: C = [1, 0];
  for (const [a, b] of taps) {
    even = mul(even, allpass(a!));
    odd = mul(odd, allpass(b!));
  }
  const delayed = mul([Math.cos(w), -Math.sin(w)], even);
  return 20 * Math.log10(Math.hypot(odd[0] + delayed[0], odd[1] + delayed[1]) / 2);
}

describe('iir_halfband_decimator (Vital port)', () => {
  // Vital's operations in Vital's order: equal bit for bit while the allpass state stays above 1e-20.
  for (const name of ['sweep', 'sweep_sharp', 'switch'])
    test(`${name}: every decimated sample equals Vital's`, async () => {
      const f = fixture('filters/iir_halfband_decimator', name);
      const out = await iirHalfbandDecimator.render({ sampleRate: SR, input: f.input!, params: f.json.params, events: f.json.events });
      await expectFixture(out.map(decimated), f, 0);
    });

  // The order-25 impulse response decays below 1e-20 from decimated sample 1,764 on, where dap_flush zeroes the state
  // that Vital keeps: measured 4.9e-21 at most.
  test("impulse: equals Vital's within 1e-20, the flushed tail", async () => {
    const f = fixture('filters/iir_halfband_decimator', 'impulse');
    const out = await iirHalfbandDecimator.render({ sampleRate: SR, input: f.input!, params: f.json.params });
    await expectFixture(out.map(decimated), f, 1e-20);
  });

  for (const [sharp, taps] of [[0, TAPS_9], [1, TAPS_25]] as const)
    test(`sharp ${sharp}: the polyphase allpass formula in double precision, within float rounding`, async () => {
      const x = noise(8192, 3, 0.5);
      const [y] = await iirHalfbandDecimator.render({ sampleRate: SR, input: [x], params: { sharp } });
      const ref = reference(x, taps);
      const worst = Math.max(...decimated(y!).map((v, m) => Math.abs(v - ref[m]!)));
      expect(worst).toBeLessThan(1e-6); // measured 6.1e-8 (order 9) and 1.9e-7 (order 25) on noise at 0.5
    });

  // Tones of whole cycles per second, measured on the decimated stream after a second of settling. (12 kHz itself lands
  // on the output's Nyquist frequency, where the measured level depends on the phase.)
  const toneGain = async (sharp: number, hz: number) => {
    const [y] = await iirHalfbandDecimator.render({ sampleRate: SR, input: [sine(2 * SR, hz)], params: { sharp } });
    const [re, im] = response(decimated(y!).subarray(SR / 2), hz, SR / 2);
    return 20 * Math.log10((2 * Math.hypot(re, im)) / (SR / 2));
  };

  test('passband, transition and stopband follow |H(f)|: order 9 is -24.7 dB at 14 kHz, order 25 below -100 dB', async () => {
    for (const [sharp, taps] of [[0, TAPS_9], [1, TAPS_25]] as const)
      for (const hz of [1000, 9000, 11000, 13000, 14000]) {
        const expected = gainDb(taps, hz);
        const measured = await toneGain(sharp, hz);
        if (expected > -100) expect({ sharp, hz, delta: Math.abs(measured - expected) < 0.01 }).toEqual({ sharp, hz, delta: true });
        else expect({ sharp, hz, below: measured < -100 }).toEqual({ sharp, hz, below: true });
      }
    expect(gainDb(TAPS_9, 14000)).toBeCloseTo(-24.68, 2);
    expect(gainDb(TAPS_9, 12000)).toBeCloseTo(-3.01, 2);
  });

  test('the output holds each decimated sample for two frames, from the frame that completes its pair', async () => {
    const x = noise(512, 5, 0.5);
    const [y] = await iirHalfbandDecimator.render({ sampleRate: SR, input: [x] });
    expect(y![0]).toBe(0);
    for (let m = 0; 2 * m + 2 < y!.length; m++) expect(y![2 * m + 2]).toBe(y![2 * m + 1]!);
  });

  test('sharp takes effect at the next 64-sample boundary', async () => {
    const input = [noise(512, 7, 0.5)];
    const [plain] = await iirHalfbandDecimator.render({ sampleRate: SR, input });
    const [late] = await iirHalfbandDecimator.render({ sampleRate: SR, input, events: [{ frame: 100, param: 'sharp', value: 1 }] });
    expect(same(late!.subarray(0, 129), plain!.subarray(0, 129))).toBe(true);
    expect(late![129]).not.toBe(plain![129]!);
  });

  test('a reset at frame f gives what a fresh instance gives for input that is silent before f', async () => {
    const x = noise(1024, 9, 0.5);
    for (const at of [300, 301]) {
      const engine = createEngine(iirHalfbandDecimator.spec, await iirHalfbandDecimator.load(), SR, 1, { sharp: 1 });
      engine.schedule(at, RESET, 0);
      const out = new Float32Array(1024);
      for (let b = 0; b < 1024; b += 256) {
        engine.inputs[0]!.set(x.subarray(b, b + 256));
        engine.process(256);
        out.set(engine.outputs[0]!.subarray(0, 256), b);
      }
      const silent = x.slice();
      silent.fill(0, 0, at);
      const [fresh] = await iirHalfbandDecimator.render({ sampleRate: SR, input: [silent], params: { sharp: 1 } });
      expect(same(out.subarray(at), fresh!.subarray(at))).toBe(true);
    }
  });
});
