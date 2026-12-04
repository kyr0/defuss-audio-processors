import { describe, expect, test } from 'bun:test';
import { envelope } from '../../src/modulators/envelope.ts';
import { SR } from '../dsp.ts';
import { expectFixture, fixture } from '../vital.ts';

const linear = { decayPower: 0, releasePower: 0 };
const maxError = (y: Float32Array, from: number, to: number, f: (n: number) => number) => {
  let worst = 0;
  for (let n = from; n <= to; n++) worst = Math.max(worst, Math.abs(y[n]! - f(n)));
  return worst;
};

describe('envelope (Vital port)', () => {
  // Vital's arithmetic in Vital's order with the futils exp2 polynomial (no libm): equal bit for bit.
  for (const name of ['linear', 'curves', 'dahdsr', 'retrigger', 'changes'])
    test(`${name}: equals Vital's output sample for sample`, async () => {
      const f = fixture('modulators/envelope', name);
      const { frames, params, events } = f.json;
      const y = await envelope.render({ sampleRate: SR, frames, params, events });
      await expectFixture(y, f, 0);
    });

  test('linear stages: 10 ms attack to 1 on sample 480, 20 ms decay to the sustain, 15 ms release to 0', async () => {
    const [y] = await envelope.render({
      sampleRate: SR, frames: 4096, params: { attack: 0.01, decay: 0.02, sustain: 0.5, release: 0.015, ...linear, gate: 1 },
      events: [{ frame: 3000, param: 'gate', value: 0 }],
    });
    // The futils exp2 polynomial and float accumulation keep each stage within 2e-6 of its line (measured 1.8e-6).
    expect(maxError(y!, 0, 480, (n) => n / 480)).toBeLessThan(2e-6);
    expect(y![480]).toBe(1);
    expect(maxError(y!, 480, 1440, (n) => 1 - (0.5 * (n - 480)) / 960)).toBeLessThan(1e-6);
    expect([...y!.subarray(1441, 3001)].every((v) => v === 0.5)).toBe(true);
    expect(maxError(y!, 3000, 3720, (n) => 0.5 * (1 - (n - 3000) / 720))).toBeLessThan(1e-6);
    expect([...y!.subarray(3720)].every((v) => v === 0)).toBe(true);
  });

  test("a power bends a stage along Vital's curve (e^(p x) - 1) / (e^p - 1), the attack with p = -attackPower", async () => {
    const [y] = await envelope.render({ sampleRate: SR, frames: 1024, params: { attack: 0.01, attackPower: 3, gate: 1 } });
    const curve = (x: number, p: number) => (Math.exp(p * x) - 1) / (Math.exp(p) - 1);
    // futils::exp is a polynomial: within 5e-6 of e^x here (measured 4.4e-6); the curve starts fast (0.82 halfway).
    expect(maxError(y!, 0, 470, (n) => curve(n / 480, -3))).toBeLessThan(5e-6);
    expect(y![240]).toBeGreaterThan(0.8);
  });

  test('a gate event acts on its own sample; delay and hold end at the next 64-sample block end', async () => {
    const [on] = await envelope.render({ sampleRate: SR, frames: 1100, params: { attack: 0.01 }, events: [{ frame: 1000, param: 'gate', value: 1 }] });
    expect([on![999], on![1000]]).toEqual([0, 0]);
    expect(on![1001]).toBeCloseTo(1 / 480, 7);
    // delay 3 ms = 144 samples: the attack starts on sample 192, the end of the block that holds sample 144
    const [d] = await envelope.render({ sampleRate: SR, frames: 256, params: { delay: 0.003, attack: 0.001, gate: 1 } });
    expect(d![192]).toBe(0);
    expect(d![193]).toBeCloseTo(1 / 48, 6);
    // hold 3 ms after a 1 ms attack would end on sample 193; the decay starts at the block end, 256
    const [h] = await envelope.render({
      sampleRate: SR, frames: 512, params: { attack: 0.001, hold: 0.003, decay: 0.01, sustain: 0.5, ...linear, gate: 1 },
    });
    expect([h![49], h![255], h![256]]).toEqual([1, 1, 1]);
    expect(h![257]).toBeLessThan(1);
  });

  test('a kill fades from the current value to 0 in 50 ms', async () => {
    const [y] = await envelope.render({
      sampleRate: SR, frames: 4000, params: { attack: 0.001, decay: 0.001, sustain: 0.7, gate: 1 },
      events: [{ frame: 1000, param: 'kill', value: 1 }],
    });
    expect(maxError(y!, 1000, 3400, (n) => 0.7 * (1 - (n - 1000) / 2400))).toBeLessThan(2e-6);
    expect([...y!.subarray(3401)].every((v) => v === 0)).toBe(true);
  });

  test('a parameter event takes effect at the next 64-sample boundary', async () => {
    const params = { attack: 0.001, decay: 0.001, sustain: 0.8, gate: 1 };
    const [y] = await envelope.render({ sampleRate: SR, frames: 512, params, events: [{ frame: 300, param: 'sustain', value: 0.2 }] });
    expect([y![300], y![319], y![320]]).toEqual([Math.fround(0.8), Math.fround(0.8), Math.fround(0.8)]);
    // the sustain glides from 0.8 to 0.2 across the block that starts at 320, as Vital's does across a process() call
    expect(y![321]).toBeLessThan(Math.fround(0.8));
    expect(y![352]).toBeCloseTo(0.5, 5);
    expect(y![384]).toBeCloseTo(0.2, 6);
  });

  test('a reset returns to the initial state on its sample: 0 until the next note-on', async () => {
    const [y] = await envelope.render({
      sampleRate: SR, frames: 2048, params: { gate: 1, attack: 0.001 },
      events: [{ frame: 1000, reset: true }, { frame: 1500, param: 'gate', value: 1 }],
    });
    expect(y![999]).toBe(1);
    expect(y!.subarray(1000, 1501).every((v) => v === 0)).toBe(true);
    expect(y![1501]).toBeGreaterThan(0);
  });
});
