/** De-essing racks (plans/01-existing-processors-20261210-bfd26955.md A5): a learned threshold, the sibilance presets
 * on a voice-like tone with 7 kHz bursts, four bands at most, and the delta. */
import { describe, expect, test } from 'bun:test';
import { dynamicEqRack, DYNAMIC_EQ, learnThreshold, SIBILANCE } from '../src/deesser.ts';
import { dynamicEq } from '../src/effects/dynamic_eq.ts';
import { renderRack } from '../src/rack.ts';
import { dftAt } from '../src/response.ts';

const SR = 48000, N = SR;
const processors = { [DYNAMIC_EQ]: dynamicEq };
/** A voice-like tone (200 Hz, eight harmonics at 1/h) at 0.3, with 7 kHz noise bursts of 60 ms at 0.25 every 250 ms. */
const voice = (() => {
  let s = 9;
  const x = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    let v = 0;
    for (let h = 1; h <= 8; h++) v += Math.sin((2 * Math.PI * 200 * h * i) / SR) / h;
    x[i] = 0.3 * v / 2.7;
  }
  const bursts: [number, number][] = [];
  for (let at = 6000; at + 2880 < N; at += 12000) {
    bursts.push([at, at + 2880]);
    for (let i = at; i < at + 2880; i++) {
      s = (s * 1664525 + 1013904223) >>> 0;
      x[i] = x[i]! + 0.25 * Math.sin((2 * Math.PI * 7000 * i) / SR) * (0.5 + (s / 2 ** 32));
    }
  }
  return { x, bursts };
})();
const rms = (x: Float32Array, a: number, b: number) => Math.sqrt(x.subarray(a, b).reduce((e, v) => e + v * v, 0) / (b - a));
const db = (a: number, b: number) => 20 * Math.log10(a / b);

describe('de-essing racks', () => {
  test('a threshold learned from the voice\'s usual level in the band; with it the high preset cuts the bursts at 7 kHz by more than 4 dB and leaves the voice between them within 0.1 dB', async () => {
    const band = { ...SIBILANCE.high! }, threshold = await learnThreshold(dynamicEq, band, [voice.x, voice.x], SR);
    // the voice's harmonics (up to 1.6 kHz) leak into the detector's 7.5 kHz band at about -39 dB; plus the 6 dB margin
    expect(threshold).toBeGreaterThan(-40);
    expect(threshold).toBeLessThan(-25);
    const [y] = await renderRack(dynamicEqRack([{ ...band, threshold }]), { sampleRate: SR, processors, input: [voice.x, voice.x] });
    const [a, b] = voice.bursts[1]!, at7k = (x: Float32Array) => { const { re, im } = dftAt(x.subarray(a + 480, b), SR, [7000]); return Math.hypot(re[0]!, im[0]!); };
    expect(db(at7k(y!), at7k(voice.x))).toBeLessThan(-4);
    // between bursts, after the release
    expect(Math.abs(db(rms(y!, b + 4800, b + 8000), rms(voice.x, b + 4800, b + 8000)))).toBeLessThan(0.1);
  });
  test('delta puts out the input minus the result: their sum is the input within 1e-6', async () => {
    const bands = [SIBILANCE.low!, SIBILANCE.high!];
    const [y] = await renderRack(dynamicEqRack(bands), { sampleRate: SR, processors, input: [voice.x, voice.x] });
    const [d] = await renderRack(dynamicEqRack(bands, { delta: true }), { sampleRate: SR, processors, input: [voice.x, voice.x] });
    expect(voice.x.reduce((m, v, i) => Math.max(m, Math.abs(y![i]! + d![i]! - v)), 0)).toBeLessThan(1e-6);
  });
  test('one to four bands', () => {
    expect(() => dynamicEqRack([])).toThrow('1 to 4');
    expect(() => dynamicEqRack(Array.from({ length: 5 }, () => SIBILANCE.high!))).toThrow('1 to 4');
    expect(dynamicEqRack(Array.from({ length: 4 }, () => SIBILANCE.high!)).nodes.length).toBe(4);
  });
});
