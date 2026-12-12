import { describe, expect, test } from 'bun:test';
import { presets } from 'defuss-reverb/bank';
import { getPreset } from 'defuss-reverb/programs';
import { defussReverb } from '../../src/effects/defuss_reverb.ts';
import { decayTime } from '../../src/response.ts';
import { impulse, noise, same, SR } from '../dsp.ts';

const stereoImpulse = (length: number) => [impulse(length), impulse(length)];
const values = defussReverb.spec.params.find((p) => p.name === 'mode')!.values!;

describe('defuss_reverb', () => {
  test('its Wasm (the package\'s SIMD build) imports nothing', async () => {
    expect(WebAssembly.Module.imports(await defussReverb.load())).toEqual([]);
  });

  for (const [mode, decay, within] of [['Classic Plate', 1, 0.1], ['Classic Plate', 2.5, 0.25], ['Concert Hall', 1, 0.15], ['Concert Hall', 2.5, 0.35]] as const)
    test(`${mode} at decay ${decay} s measures within ${within} s of it`, async () => {
      const [l] = await defussReverb.render({
        sampleRate: SR, input: stereoImpulse(SR / 10), tail: 2 * decay + 1,
        params: { mode: values.indexOf(mode), decay, wet: 1, gainMatch: 0, preDelay: 0 },
      });
      // Observed (2026-12-12): Classic Plate 1.034 and 2.289 s, Concert Hall 0.872 and 2.182 s.
      expect(Math.abs(decayTime(l!, SR) - decay)).toBeLessThan(within);
    });

  test('a preset alone sounds as the preset with its every value: a host may write a program\'s values to its knobs', async () => {
    for (const k of [0, 20, 61]) {
      const alone = await defussReverb.render({ sampleRate: SR, input: stereoImpulse(SR / 10), tail: 1, params: { preset: k } });
      const all = await defussReverb.render({ sampleRate: SR, input: stereoImpulse(SR / 10), tail: 1, params: getPreset(k) });
      alone.forEach((c, i) => expect(same(c, all[i]!)).toBe(true));
    }
  });

  test('its MIDI map: program change, the five controllers and note 60', () => {
    const midi = defussReverb.spec.midi!;
    expect(midi([0xc3, 5])).toEqual([{ param: 'preset', value: 5 }]);
    // a program the bank does not have is ignored
    expect(midi([0xc0, presets.length])).toEqual([]);
    expect(midi([0xb0, 91, 127])).toEqual([{ param: 'wet', value: 1 }]);
    expect(midi([0xb0, 74, 0])).toEqual([{ param: 'brightness', value: -9 }]);
    expect(midi([0xb0, 71, 127])[0]!.value).toBeCloseTo(30, 5);
    expect(midi([0xb0, 1, 127])).toEqual([{ param: 'modDepth', value: 2 }]);
    expect(midi([0xb0, 64, 64])).toEqual([{ param: 'freeze', value: 1 }]);
    expect(midi([0xb0, 64, 63])).toEqual([{ param: 'freeze', value: 0 }]);
    expect(midi([0x90, 60, 100])).toEqual([{ param: 'freeze', value: 1 }]);
    expect(midi([0x90, 60, 0])).toEqual([{ param: 'freeze', value: 0 }]);
    expect(midi([0x80, 60, 64])).toEqual([{ param: 'freeze', value: 0 }]);
    expect(midi([0x90, 61, 100])).toEqual([]);
    expect(midi([0xf8])).toEqual([]);
  });

  test('a freeze the MIDI map sets holds the tail', async () => {
    const hold = defussReverb.spec.midi!([0xb0, 64, 127])[0]!;
    const params = { ...getPreset('909 Clap'), wet: 1, gainMatch: 0 };
    // a second of noise, then silence; freeze engages while the noise plays, as defuss-reverb's own test does
    const input = [noise(SR, 1, 0.5), noise(SR, 2, 0.5)];
    const free = await defussReverb.render({ sampleRate: SR, input, tail: 3, params });
    const held = await defussReverb.render({ sampleRate: SR, input, tail: 3, params, events: [{ frame: SR / 2, param: hold.param, value: hold.value }] });
    const energy = (x: Float32Array) => x.subarray(3 * SR, 4 * SR).reduce((s, v) => s + v * v, 0);
    // 909 Clap's tail is gone 2 s after the noise ends; a frozen one still sounds
    expect(energy(held[0]!)).toBeGreaterThan(100 * energy(free[0]!) + 1e-6);
  });
});
