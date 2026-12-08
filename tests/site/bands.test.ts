import { describe, expect, test } from 'bun:test';
import { affectedBands, bell, crossoverBands } from '../../site/bands.ts';
import { noteHz } from '../../src/ui/units.ts';

const close = (a: readonly number[], b: readonly number[]) => a.every((v, i) => Math.abs(v / b[i]! - 1) < 1e-9);

// Requested 2026-12-07: the output spectrum marks where a module changes the sound, e.g. the exciter's band and the
// band its harmonics land in, as columns that can overlap.
describe('affected bands', () => {
  test('the exciter: its band up to tone, and its harmonics from the second, or the third with odd ones only', () => {
    const p = { frequency: 1500, tone: 20000, even: 0.5, amount: 1 };
    expect(affectedBands('effects/exciter', p)).toEqual([[1500, 20000], [3000, 20000]]);
    expect(affectedBands('effects/exciter', { ...p, even: 0 })).toEqual([[1500, 20000], [4500, 20000]]);
    expect(affectedBands('effects/exciter', { ...p, tone: 4000 })).toEqual([[1500, 4000], [3000, 4000]]);
    expect(affectedBands('effects/exciter', { ...p, amount: 0 })).toEqual([]);
  });

  test('a bell spans its half-gain bandwidth, N = 2 asinh(1 / (2 Q)) / ln 2 octaves around f', () => {
    const [lo, hi] = bell(1000, Math.SQRT1_2);
    expect(Math.log2(hi / lo)).toBeCloseTo(1.9002, 3);
    expect(Math.sqrt(lo * hi)).toBeCloseTo(1000, 9);
    expect(Math.log2(bell(1000, 10)[1] / bell(1000, 10)[0])).toBeCloseTo(0.1442, 3);
  });

  test('the parametric EQ marks each band that changes something: bells and shelves with gain, cuts, notches', () => {
    const off = Object.fromEntries(Array.from({ length: 8 }, (_, i) => i + 1).flatMap((k) => [[`b${k}Type`, 0], [`b${k}Frequency`, 1000], [`b${k}Q`, 1], [`b${k}Gain`, 0]]));
    expect(affectedBands('effects/parametric_eq', off)).toEqual([]);
    const p = { ...off, b1Type: 4, b1Frequency: 80, b2Type: 1, b2Gain: -6, b2Q: 1.4, b2Frequency: 300, b3Type: 1, b3Frequency: 900, b7Type: 3, b7Frequency: 8000, b7Gain: 6 };
    const bands = affectedBands('effects/parametric_eq', p);
    expect(bands.length).toBe(3); // the bell at 0 dB changes nothing
    expect(bands[0]).toEqual([20, 80]);
    expect(close(bands[1]!, bell(300, 1.4))).toBe(true);
    expect(bands[2]).toEqual([8000, 24000]);
  });

  test('the equalizer: a shelf or cut below and above, the band as a bell or notch, at the notes it is set to', () => {
    const flat = { lowMode: 0, lowCutoff: 40, lowGain: 0, bandMode: 0, bandCutoff: 70, bandGain: 0, bandResonance: 0.3, highMode: 0, highCutoff: 110, highGain: 0 };
    expect(affectedBands('effects/equalizer', flat)).toEqual([]);
    const bands = affectedBands('effects/equalizer', { ...flat, lowMode: 1, bandMode: 1, highGain: 3 });
    expect(bands[0]).toEqual([20, noteHz(40)]);
    expect(Math.sqrt(bands[1]![0] * bands[1]![1])).toBeCloseTo(noteHz(70), 6);
    expect(bands[2]).toEqual([noteHz(110), 24000]);
  });

  test('the dynamic EQs mark their band wherever the static gain or the range moves it', () => {
    const p = { type: 0, frequency: 7000, q: 1, gain: 0, range: -12 };
    expect(close(affectedBands('effects/dynamic_eq', p)[0]!, bell(7000, 1))).toBe(true);
    expect(affectedBands('effects/sidechain_eq', { ...p, type: 1, frequency: 100 })).toEqual([[20, 100]]);
    expect(affectedBands('effects/dynamic_eq', { ...p, range: 0 })).toEqual([]);
  });

  test('modules that do not act on bands have none', () => {
    expect(affectedBands('effects/reverb', { wet: 1 })).toEqual([]);
  });
});

// requested 2026-12-07: the crossover card's out screen marks where it changes the spectrum, as the EQs' do
describe('crossover bands', () => {
  test('a picked low band marks the highs it mutes, a picked high band the lows, both at unity none', () => {
    expect(crossoverBands(1000, 1, 0)).toEqual([[1000, 24000]]);
    expect(crossoverBands(1000, 0, 1)).toEqual([[20, 1000]]);
    expect(crossoverBands(1000, 1, 1)).toEqual([]);
  });
  test('a level knob away from 0 dB marks its side', () => {
    expect(crossoverBands(500, 10 ** (-6 / 20), 1)).toEqual([[20, 500]]);
    expect(crossoverBands(500, 1, 10 ** (0.01 / 20))).toEqual([]);
  });
});
