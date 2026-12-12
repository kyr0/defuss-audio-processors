/** Color and noise readings (plans/01-existing-processors-20261210-bfd26955.md A7): the harmonics a saturator or the
 * exciter adds, and the noise presets' levels and correlations. */
import { describe, expect, test } from 'bun:test';
import { adaaSaturate } from '../src/effects/adaa_saturate.ts';
import { exciter } from '../src/effects/exciter.ts';
import { NOISE_PRESETS, noise } from '../src/producers/noise.ts';
import { harmonics, stereoLevels } from '../src/response.ts';

const SR = 48000;

describe('harmonics', () => {
  test('a dry path adds none and keeps the level: mix 0 reads -6 dBFS within 0.01 dB and every harmonic under -150 dB', async () => {
    const { fundamentalDb, harmonicsDb } = await harmonics(adaaSaturate, { mix: 0 }, { sampleRate: SR });
    expect(Math.abs(fundamentalDb + 6)).toBeLessThan(0.01);
    expect(harmonicsDb.every((v) => v < -150)).toBe(true);
  });
  test('the symmetric curves add odd harmonics only; the cubic adds the third alone; more drive, a stronger third', async () => {
    for (const shape of [0, 1, 2]) {
      // drive 9 dB: the -6 dBFS sine peaks at 1.4, past the hard clip's corner at 1
      const { harmonicsDb: [h2, h3, h4] } = await harmonics(adaaSaturate, { shape, drive: 9 }, { sampleRate: SR });
      expect(h2! < -150 && h4! < -150).toBe(true);
      expect(h3!).toBeGreaterThan(-40);
    }
    // within its polynomial range (the sine peaking under 1) the cubic adds the third alone
    const cubic = await harmonics(adaaSaturate, { shape: 2, drive: 6 }, { sampleRate: SR });
    expect(cubic.harmonicsDb[1]!).toBeGreaterThan(-40);
    expect(cubic.harmonicsDb[3]!).toBeLessThan(-150);
    const soft = await harmonics(adaaSaturate, {}, { sampleRate: SR }), hot = await harmonics(adaaSaturate, { drive: 12 }, { sampleRate: SR });
    expect(hot.harmonicsDb[1]!).toBeGreaterThan(soft.harmonicsDb[1]! + 10);
  });
  test('the exciter\'s even balance adds a second harmonic: at 0.3 it is more than 30 dB stronger than at 0', async () => {
    const even = await harmonics(exciter, { even: 0.3 }, { sampleRate: SR, hz: 3000 }), odd = await harmonics(exciter, { even: 0 }, { sampleRate: SR, hz: 3000 });
    expect(even.harmonicsDb[0]!).toBeGreaterThan(odd.harmonicsDb[0]! + 30);
  });
  test('a harmonic past Nyquist is refused', async () => {
    expect(harmonics(adaaSaturate, {}, { sampleRate: SR, hz: 6000 })).rejects.toThrow('past Nyquist');
  });
});

describe('noise presets', () => {
  test('each preset reads its level in dBFS RMS on both channels and its correlation: within 0.3 dB and 0.04, brown within 1.5 dB and 0.1', async () => {
    // brown noise's power lies below about 20 Hz, so 2 s hold few independent cycles and its reading wanders (measured
    // -29.8 to -31.1 dB at -30 over 2 and 8 s)
    for (const [name, params] of Object.entries(NOISE_PRESETS)) {
      const out = await noise.render({ sampleRate: SR, frames: 2 * SR, params }), brown = params.color === 2;
      const { rmsDb, correlation } = stereoLevels(out, 0.2 * SR);
      for (const v of rmsDb) expect([name, Math.abs(v - params.level!) < (brown ? 1.5 : 0.3)]).toEqual([name, true]);
      expect([name, Math.abs(correlation - (params.correlation ?? 0)) < (brown ? 0.1 : 0.04)]).toEqual([name, true]);
    }
  });
  test('another seed, another sequence at the same level', async () => {
    const a = await noise.render({ sampleRate: SR, frames: 2 * SR, params: { ...NOISE_PRESETS['air'], seed: 0 } });
    const b = await noise.render({ sampleRate: SR, frames: 2 * SR, params: { ...NOISE_PRESETS['air'], seed: 7 } });
    expect(a[0]!.some((v, i) => v !== b[0]![i])).toBe(true);
    expect(Math.abs(stereoLevels(a, 0.2 * SR).rmsDb[0]! - stereoLevels(b, 0.2 * SR).rmsDb[0]!)).toBeLessThan(0.1);
  });
  test('silence reads -Infinity dBFS and no correlation', () => {
    expect(stereoLevels([new Float32Array(10), new Float32Array(10)])).toEqual({ rmsDb: [-Infinity, -Infinity], correlation: 0 });
  });
});
