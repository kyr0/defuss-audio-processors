/** Analysis as control and its cache (plans/01-existing-processors-20261210-bfd26955.md A8). */
import { describe, expect, test } from 'bun:test';
import { analysisKey, cachedAnalysis } from '../src/analysis-cache.ts';
import { floorParams, learnFloor, pitchControl, prefilteredFollower } from '../src/analysis-control.ts';
import { yin } from '../src/analysis/yin.ts';
import { trapezoidalSvf } from '../src/filters/trapezoidal_svf.ts';
import { envelopeFollower } from '../src/modulators/envelope_follower.ts';
import { renderRack } from '../src/rack.ts';

const SR = 48000;
const sine = (n: number, hz: number, level = 0.5) => Float32Array.from({ length: n }, (_, i) => level * Math.sin((2 * Math.PI * hz * i) / SR));
const noise = (n: number, seed: number, level: number) => { let s = seed; return Float32Array.from({ length: n }, () => level * ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32 - 0.5)); };

describe('pitchControl', () => {
  /** A 220 Hz tone (A3, note 57) for 0.25 s, noise for 0.5 s, the tone again. */
  const x = new Float32Array(SR);
  x.set(sine(12000, 220));
  x.set(noise(24000, 5, 0.02), 12000);
  x.set(sine(12000, 220).map((v, i) => 0.5 * Math.sin((2 * Math.PI * 220 * (36000 + i)) / SR)), 36000);
  test('voiced frames give the note (57 / 127) and the indicator; the noise holds it, or after a 0.1 s hold falls back', async () => {
    const [hz, confidence] = await yin.render({ sampleRate: SR, input: [x] });
    const held = pitchControl(hz!, confidence!, { sampleRate: SR }), short = pitchControl(hz!, confidence!, { sampleRate: SR, hold: 0.1, fallback: 48 });
    expect(held.note[6000]! * 127).toBeCloseTo(57, 3);
    expect([held.voiced[6000], held.voiced[24000], held.voiced[40000]]).toEqual([1, 0, 1]);
    // the last voiced frame is the onset of the noise, which yin still reads as voiced, 0.1 semitone sharp
    expect(Math.abs(held.note[30000]! * 127 - 57)).toBeLessThan(0.2);
    expect(short.note[30000]! * 127).toBeCloseTo(48, 4);
    expect(short.note[40000]! * 127).toBeCloseTo(57, 3);
  });
  test('before the first voiced frame the fallback; a confidence outside (0, 1] is refused', () => {
    const { note, voiced } = pitchControl(new Float32Array(4), new Float32Array(4), { sampleRate: SR, fallback: 64 });
    expect(Array.from(note, (v) => Math.round(v * 127))).toEqual([64, 64, 64, 64]);
    expect(voiced.every((v) => v === 0)).toBe(true);
    expect(() => pitchControl(new Float32Array(1), new Float32Array(1), { sampleRate: SR, confidence: 0 })).toThrow('confidence');
  });
});

describe('learnFloor', () => {
  const room = [noise(SR, 1, 0.01), noise(SR, 2, 0.02)];
  test('the louder channel\'s RMS of the quiet span; applied as the follower\'s low with a margin, only to that input at that rate', () => {
    const floor = learnFloor(room, SR, { inputId: 'mic-a', from: 0.1, to: 0.6 });
    // uniform noise of peak 0.01: RMS 0.02 / sqrt(12), -44.8 dBFS
    expect(floor.floorDb).toBeCloseTo(20 * Math.log10(0.02 / Math.sqrt(12)), 0);
    expect(floorParams(floor, { sampleRate: SR, inputId: 'mic-a' }).low).toBeCloseTo(floor.floorDb + 6, 9);
    expect(() => floorParams(floor, { sampleRate: SR, inputId: 'mic-b' })).toThrow('learn the floor again');
    expect(() => floorParams(floor, { sampleRate: 44100, inputId: 'mic-a' })).toThrow('learn the floor again');
    expect(() => learnFloor(room, SR, { inputId: 'mic-a', from: 0.5, to: 2 })).toThrow('inside the input');
  });
});

describe('prefilteredFollower', () => {
  test('behind a 1 kHz highpass the follower ignores a 100 Hz tone and follows a 4 kHz one', async () => {
    const processors = { 'filters/trapezoidal_svf': trapezoidalSvf, 'modulators/envelope_follower': envelopeFollower };
    const follow = async (hz: number) => {
      const f = prefilteredFollower('f', 'input', { highpass: 1000, params: { low: -60, high: 0 } }), x = sine(SR / 2, hz);
      return (await renderRack({ nodes: f.nodes, audio: [...f.audio, { from: 'f', to: 'output' }] }, { sampleRate: SR, processors, input: [x, x] }))[0]![SR / 4]!;
    };
    expect(await follow(100)).toBeLessThan(0.45);
    expect(await follow(4000)).toBeGreaterThan(0.85);
    expect(prefilteredFollower('g', 'input', { lowpass: 200 }).nodes.map((n) => n.id)).toEqual(['g.lowpass', 'g']);
  });
});

describe('cachedAnalysis', () => {
  test('a result is kept under the recording\'s hash, the analysis\'s version and its settings; a change in any runs it again', async () => {
    const store = new Map<string, unknown>(), a = { sampleRate: SR, channels: [sine(4800, 440)] }, b = { sampleRate: SR, channels: [sine(4800, 441)] };
    let runs = 0;
    const run = async () => ++runs;
    const ask = (r: typeof a, version: number, settings: Record<string, unknown>) => cachedAnalysis(store, r, { name: 'key_detect', version, settings }, run);
    expect([await ask(a, 1, { x: 1, y: 2 }), await ask(a, 1, { y: 2, x: 1 })]).toEqual([1, 1]);
    expect([await ask(a, 1, { x: 2, y: 2 }), await ask(a, 2, { x: 1, y: 2 }), await ask(b, 1, { x: 1, y: 2 })]).toEqual([2, 3, 4]);
    expect(await analysisKey(a, { name: 'tempo_detect', version: 3 })).toMatch(/^tempo_detect@3:[0-9a-f]{64}:\[\]$/);
  });
});
