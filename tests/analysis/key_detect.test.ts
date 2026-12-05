import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { camelot, detectKey, KeyDetector, keyName, keyProfile, type KeyProfile, type Mode } from '../../src/analysis/key_detect.ts';

const TAU = 2 * Math.PI;
const PROFILES: KeyProfile[] = ['edma', 'bgate', 'krumhansl', 'temperley'];

/** The profiles as printed in their sources, from the tonic up: Faraldo's thesis (UPF 2017) Figure 6.5 (EDMA) and
 * Figure 6.12 (BGATE); Krumhansl and Kessler (1982) as in the thesis's Figure 3.1; Temperley's Kostka-Payne profiles
 * (Music and Probability, 2007) at three decimals as in music21, which the thesis's Figure 3.7 prints at two. */
const PRINTED: Record<KeyProfile, [number[], number[]]> = {
  edma: [[1.0, 0.29, 0.5, 0.4, 0.6, 0.56, 0.32, 0.8, 0.32, 0.45, 0.42, 0.39], [1.0, 0.31, 0.44, 0.58, 0.33, 0.49, 0.29, 0.78, 0.43, 0.29, 0.53, 0.32]],
  bgate: [[1.0, 0.0, 0.42, 0.0, 0.53, 0.37, 0.0, 0.77, 0.0, 0.38, 0.21, 0.3], [1.0, 0.0, 0.36, 0.39, 0.0, 0.38, 0.0, 0.74, 0.27, 0.0, 0.42, 0.23]],
  krumhansl: [[6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88], [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17]],
  temperley: [[0.748, 0.06, 0.488, 0.082, 0.67, 0.46, 0.096, 0.715, 0.104, 0.366, 0.057, 0.4], [0.712, 0.084, 0.474, 0.618, 0.049, 0.46, 0.105, 0.747, 0.404, 0.067, 0.133, 0.33]],
};
/** Figure 3.7 of the thesis: the Kostka-Payne profiles at two decimals. */
const KOSTKA_PAYNE_2 = [[0.75, 0.06, 0.49, 0.08, 0.67, 0.46, 0.1, 0.71, 0.1, 0.37, 0.06, 0.4], [0.71, 0.08, 0.47, 0.62, 0.05, 0.46, 0.1, 0.75, 0.4, 0.07, 0.13, 0.33]];

/** The Camelot wheel: number, then the major key (B) and the minor key (A) on it. */
const WHEEL: [number, string, string][] = [
  [1, 'B major', 'G# minor'], [2, 'F# major', 'Eb minor'], [3, 'Db major', 'Bb minor'], [4, 'Ab major', 'F minor'],
  [5, 'Eb major', 'C minor'], [6, 'Bb major', 'G minor'], [7, 'F major', 'D minor'], [8, 'C major', 'A minor'],
  [9, 'G major', 'E minor'], [10, 'D major', 'B minor'], [11, 'A major', 'F# minor'], [12, 'E major', 'C# minor'],
];

/** I-IV-V-I (major) or i-iv-V-i (minor, harmonic-minor V) of additive tones (harmonics 1-4 at 1/h), each chord 1 s:
 * a bass note an octave below the root and a root-position triad with its root between G3 and F#4. */
function cadence(tonic: number, mode: Mode, rate: number): Float32Array {
  const third = mode === 'minor' ? 3 : 4, n = 4 * rate, x = new Float32Array(n);
  const chords = [[0, third, 7], [5, 5 + third, 12], [7, 11, 14], [0, third, 7]];
  chords.forEach((c, k) => {
    const root = 55 + ((((tonic + c[0]!) % 12) - 7 + 12) % 12);
    for (const m of [root - 12, ...c.map((v) => root + v - c[0]!)]) {
      const f = 440 * 2 ** ((m - 69) / 12);
      for (let i = 0; i < rate; i++) {
        const t = i / rate, env = Math.min(1, t / 0.01) * Math.exp(-t / 0.8) * Math.min(1, (1 - t) / 0.02);
        let v = 0;
        for (let h = 1; h <= 4; h++) v += Math.sin(TAU * h * f * t) / h;
        x[k * rate + i]! += 0.12 * env * v;
      }
    }
  });
  return x;
}

/** Pearson correlation of a and b. */
function pearson(a: readonly number[], b: readonly number[]): number {
  const ma = a.reduce((s, v) => s + v, 0) / a.length, mb = b.reduce((s, v) => s + v, 0) / b.length;
  let ab = 0, aa = 0, bb = 0;
  for (let i = 0; i < a.length; i++) {
    ab += (a[i]! - ma) * (b[i]! - mb);
    aa += (a[i]! - ma) ** 2;
    bb += (b[i]! - mb) ** 2;
  }
  return ab / Math.sqrt(aa * bb);
}

/** A PCM16 WAV file as planar float channels. */
function wav(url: URL): { sampleRate: number; channels: Float32Array[] } {
  const b = readFileSync(url);
  let channels = 0, rate = 0;
  for (let i = 12; i < b.length;) {
    const id = b.toString('ascii', i, i + 4), size = b.readUInt32LE(i + 4);
    if (id === 'fmt ') {
      channels = b.readUInt16LE(i + 10);
      rate = b.readUInt32LE(i + 12);
    }
    if (id === 'data') {
      const n = size / 2 / channels;
      return { sampleRate: rate, channels: Array.from({ length: channels }, (_, c) => Float32Array.from({ length: n }, (_, k) => b.readInt16LE(i + 8 + 2 * (k * channels + c)) / 32768)) };
    }
    i += 8 + size + (size & 1);
  }
  throw new Error('no data chunk');
}

test('the profiles are the printed ones', async () => {
  for (const p of PROFILES) {
    expect(await keyProfile(p, 'major')).toEqual(PRINTED[p][0]);
    expect(await keyProfile(p, 'minor')).toEqual(PRINTED[p][1]);
  }
  PRINTED.temperley.forEach((row, m) => row.forEach((v, d) => expect(Math.abs(v - KOSTKA_PAYNE_2[m]![d]!)).toBeLessThanOrEqual(0.005 + 1e-12)));
});

test('keyName and camelot follow the Camelot wheel for all 24 keys', () => {
  const names = new Set<string>();
  for (let t = 0; t < 12; t++)
    for (const mode of ['major', 'minor'] as const) {
      const name = keyName(t, mode), code = camelot(t, mode), row = WHEEL.find((w) => w[mode === 'major' ? 1 : 2] === name)!;
      expect(row).toBeDefined();
      expect(code).toBe(`${row[0]}${mode === 'major' ? 'B' : 'A'}`);
      names.add(name);
    }
  expect(names.size).toBe(24);
  expect(() => camelot(12, 'major')).toThrow(RangeError);
  expect(() => keyName(0, 'dorian' as Mode)).toThrow(RangeError);
});

describe('cadences in all 24 keys rank their key first (the plan proof)', () => {
  for (const rate of [44100, 48000])
    test(`at ${rate} Hz, every profile and chroma`, async () => {
      for (const mode of ['major', 'minor'] as const)
        for (let t = 0; t < 12; t++) {
          const recording = { sampleRate: rate, channels: [cadence(t, mode, rate)] };
          for (const profile of PROFILES)
            for (const chroma of ['fusion', 'nnls', 'peak'] as const) {
              const r = await detectKey(recording, { profile, chroma });
              expect([r.keys[0]!.key, profile, chroma]).toEqual([keyName(t, mode), profile, chroma]);
            }
        }
    }, 60000);
});

test('scores are the Pearson correlations of the returned chroma with the rotated profiles; 24 distinct keys, best first', async () => {
  const r = await detectKey({ sampleRate: 48000, channels: [cadence(2, 'minor', 48000)] }, { profile: 'krumhansl' });
  expect(Math.max(...r.chroma)).toBe(1);
  expect(new Set(r.keys.map((k) => k.key)).size).toBe(24);
  for (let i = 1; i < 24; i++) expect(r.keys[i]!.score).toBeLessThanOrEqual(r.keys[i - 1]!.score);
  for (const k of r.keys) {
    const profile = PRINTED.krumhansl[k.mode === 'major' ? 0 : 1];
    const rotated = Array.from({ length: 12 }, (_, p) => profile[(p - k.tonic + 12) % 12]!);
    expect(Math.abs(k.score - pearson(r.chroma, rotated))).toBeLessThan(1e-12);
    expect(k.key).toBe(keyName(k.tonic, k.mode));
    expect(k.camelot).toBe(camelot(k.tonic, k.mode));
  }
});

test('docs/audio/keys.wav (C, Am, F, G) reads C major with EDMA, BGATE and Krumhansl', async () => {
  const keys = wav(new URL('../../docs/audio/keys.wav', import.meta.url));
  for (const profile of ['edma', 'bgate', 'krumhansl'] as const) expect((await detectKey(keys, { profile })).keys[0]!.key).toBe('C major');
});

test('silence has no key and an all-zero chroma', async () => {
  expect(await detectKey({ sampleRate: 44100, channels: [new Float32Array(44100)] })).toEqual({ keys: [], chroma: Array.from({ length: 12 }, () => 0) });
  expect(await detectKey({ sampleRate: 44100, channels: [new Float32Array(0)] })).toEqual({ keys: [], chroma: Array.from({ length: 12 }, () => 0) });
});

test('channels are averaged: a stereo pair reads as its mono mean', async () => {
  const a = cadence(7, 'major', 44100), b = cadence(4, 'minor', 44100);
  const mean = Float32Array.from(a, (v, i) => (v + b[i]!) / 2);
  expect(await detectKey({ sampleRate: 44100, channels: [a, b] })).toEqual(await detectKey({ sampleRate: 44100, channels: [mean] }));
});

// Regression (review of 2026-12-05): the pending buffer was sized by the resampler's whole filter, millions of samples at
// a rate coprime to 22,050 Hz; it is now sized by the finishing outputs, which key_end checks before it writes them.
test('rates from 8 to 192 kHz, coprime ones included, finish within the pending buffer and read the cadence\'s key', async () => {
  for (const rate of [8000, 11025, 32000, 44101, 96000, 191999]) {
    const r = await detectKey({ sampleRate: rate, channels: [cadence(0, 'major', rate)] });
    expect(`${rate}: ${r.keys[0]?.key}`).toBe(`${rate}: C major`);
  }
}, 60_000);

test('KeyDetector: any split of the input ranks as the whole; result() reads the complete segments without ending', async () => {
  const x = cadence(9, 'minor', 48000), whole = await detectKey({ sampleRate: 48000, channels: [x] });
  const d = await KeyDetector.open({ sampleRate: 48000, channels: 2 });
  let seed = 11;
  for (let at = 0; at < x.length;) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const n = 1 + (seed % 30000), part = x.subarray(at, at + n);
    d.push([part, part]);
    at += n;
  }
  expect(d.result().keys[0]!.key).toBe('A minor');
  expect(d.finish()).toEqual(whole);
  expect(() => d.push(x)).toThrow('already finished');
});

test('inputs are checked', async () => {
  const rec = { sampleRate: 48000, channels: [new Float32Array(1000)] };
  await expect(detectKey(rec, { profile: 'shaath' as KeyProfile })).rejects.toThrow(RangeError);
  await expect(detectKey(rec, { chroma: 'hpcp' as 'nnls' })).rejects.toThrow(RangeError);
  await expect(detectKey({ sampleRate: 7999, channels: [new Float32Array(10)] })).rejects.toThrow(RangeError);
  await expect(detectKey({ sampleRate: 48000, channels: [new Float32Array(10), new Float32Array(9)] })).rejects.toThrow(TypeError);
  const bad = new Float32Array(40000);
  bad[39000] = Number.POSITIVE_INFINITY;
  await expect(detectKey({ sampleRate: 48000, channels: [bad] })).rejects.toThrow('finite');
});
