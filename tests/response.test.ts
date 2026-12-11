/** measureResponse (plans/01-existing-processors-20261210-bfd26955.md A5): the parametric EQ's measured complex response
 * follows its public controls, and a band on the left channel leaves the right one alone. */
import { describe, expect, test } from 'bun:test';
import { parametricEq } from '../src/effects/parametric_eq.ts';
import { measureResponse } from '../src/response.ts';

const SR = 48000;

describe('measureResponse on parametric_eq', () => {
  test('a bell of +6 dB at 1 kHz: +6 dB and zero phase at its center, 0 dB two decades away', async () => {
    const r = await measureResponse(parametricEq, { b1Type: 1, b1Frequency: 1000, b1Gain: 6, b1Q: 1 }, { sampleRate: SR, frequencies: [1000, 10, 20000 * 0.98] });
    expect(Math.abs(r.gainDb[0]! - 6)).toBeLessThan(0.05);
    expect(Math.abs(r.phase[0]!)).toBeLessThan(0.01);
    expect(Math.abs(r.gainDb[1]!)).toBeLessThan(0.05);
  });
  test('a 24 dB/oct low cut at 1 kHz is a Butterworth: -3.01 dB at the cutoff, -24.1 dB an octave below', async () => {
    const r = await measureResponse(parametricEq, { b1Type: 4, b1Frequency: 1000, b1Slope: 1 }, { sampleRate: SR, frequencies: [1000, 500, 4000] });
    expect(Math.abs(r.gainDb[0]! + 3.01)).toBeLessThan(0.05);
    expect(Math.abs(r.gainDb[1]! + 10 * Math.log10(1 + 2 ** 8))).toBeLessThan(0.1);
    expect(Math.abs(r.gainDb[2]!)).toBeLessThan(0.05);
  });
  test('every band off: 0 dB and zero phase everywhere', async () => {
    const r = await measureResponse(parametricEq, {}, { sampleRate: SR, frequencies: [30, 1000, 15000] });
    expect([...r.gainDb].every((g) => Math.abs(g) < 1e-6) && [...r.phase].every((p) => Math.abs(p) < 1e-9)).toBe(true);
  });
  test('a band on the left channel leaves the right one bit for bit', async () => {
    const x = Float32Array.from({ length: 4800 }, (_, i) => Math.sin(i * 0.37) * 0.4), y = Float32Array.from({ length: 4800 }, (_, i) => Math.cos(i * 0.11) * 0.4);
    const [l, r] = await parametricEq.render({ sampleRate: SR, input: [x, y], params: { b1Type: 1, b1Frequency: 1000, b1Gain: 12, b1Channel: 3 } });
    expect([r!.every((v, i) => v === y[i]), l!.some((v, i) => v !== x[i])]).toEqual([true, true]);
    const left = await measureResponse(parametricEq, { b1Type: 1, b1Frequency: 1000, b1Gain: 12, b1Q: 1, b1Channel: 3 }, { sampleRate: SR, frequencies: [1000], output: 1 });
    expect(Math.abs(left.gainDb[0]!)).toBeLessThan(1e-6);
  });
});
