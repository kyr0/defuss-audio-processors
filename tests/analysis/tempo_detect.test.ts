import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { detectTempo, TempoDetector } from '../../src/analysis/tempo_detect.ts';
import { noise } from '../dsp.ts';

const TAU = 2 * Math.PI;

/** A four-on-the-floor loop: a kick on every beat (a sine falling from 160 to 50 Hz), a noise hat on every off-beat
 * and a bass line of harmonic tones, on the off-beats or on every eighth; the first beat at `start` seconds. */
function loop(bpm: number, seconds: number, rate: number, start: number, bass: 'offbeat' | 'eighths'): Float32Array {
  const n = Math.round(seconds * rate), x = new Float32Array(n), beat = 60 / bpm, hiss = noise(Math.round(0.05 * rate), 3);
  const add = (t0: number, length: number, f: (t: number, i: number) => number) => {
    const a = Math.round(t0 * rate);
    for (let i = a; i < Math.min(n, a + Math.round(length * rate)); i++) x[i]! += f((i - t0 * rate) / rate, i - a);
  };
  const line = [45, 45, 48, 50, 45, 43, 45, 52];
  for (let k = 0; start + k * beat < seconds; k++) {
    const t0 = start + k * beat, hz = 440 * 2 ** ((line[k % 8]! - 69) / 12);
    add(t0, 0.35, (t) => 0.8 * Math.sin(TAU * (50 * t + 3.3 * (1 - Math.exp(-t / 0.03)))) * Math.exp(-t / 0.12) * Math.min(1, (t * rate) / 8));
    add(t0 + beat / 2, 0.05, (t, i) => 0.25 * hiss[i]! * Math.exp(-t / 0.012));
    for (const at of bass === 'eighths' ? [0, 0.5] : [0.5])
      add(t0 + at * beat, 0.45 * beat, (t) => 0.3 * Math.min(1, t / 0.004) * Math.exp(-t / 0.2) *
        (Math.sin(TAU * hz * t) + 0.4 * Math.sin(2 * TAU * hz * t) + 0.2 * Math.sin(3 * TAU * hz * t)));
  }
  return x;
}

/** Signed distance in seconds from `offset` to the nearest beat of a grid starting at `start`. */
const phaseError = (offset: number, start: number, bpm: number) => {
  const beat = 60 / bpm, d = (offset - start) % beat;
  return d > beat / 2 ? d - beat : d < -beat / 2 ? d + beat : d;
};

/** A PCM16 WAV file as planar float channels. */
function wav(url: URL): { sampleRate: number; channels: Float32Array[] } {
  const b = readFileSync(url);
  let channels = 0, rate = 0;
  for (let i = 12; i < b.length;) {
    const id = b.toString('ascii', i, i + 4), size = b.readUInt32LE(i + 4);
    if (id === 'fmt ') {
      expect([b.readUInt16LE(i + 8), b.readUInt16LE(i + 22)]).toEqual([1, 16]);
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

describe('detectTempo on four-on-the-floor loops (the plan proof)', () => {
  for (const rate of [44100, 48000])
    for (const bpm of [120, 128, 138, 174])
      for (const bass of ['offbeat', 'eighths'] as const)
        test(`${bpm} BPM at ${rate} Hz, bass on the ${bass}: within 0.1 BPM, no octave error, first beat within 15 ms`, async () => {
          const start = 0.123, r = await detectTempo({ sampleRate: rate, channels: [loop(bpm, 30, rate, start, bass)] });
          expect(Math.abs(r.bpm - bpm)).toBeLessThan(0.1);
          expect(r.candidates[0]!.bpm).toBe(r.bpm);
          expect(r.candidates[0]!.score).toBe(1);
          expect(Math.abs(phaseError(r.beatOffset, start, bpm))).toBeLessThan(0.015);
          expect(r.beatOffset).toBeGreaterThanOrEqual(-60 / bpm / 8);
          expect(r.beatOffset).toBeLessThan((7 / 8) * (60 / bpm));
          expect(r.confidence).toBeGreaterThan(0.8);
        });
});

test('the docs groove (docs/audio/groove.wav, drums and bass at 100 BPM from t = 0) reads 100 BPM within 0.1, the first beat within 15 ms of the start', async () => {
  const r = await detectTempo(wav(new URL('../../docs/audio/groove.wav', import.meta.url)));
  expect(Math.abs(r.bpm - 100)).toBeLessThan(0.1);
  expect(Math.abs(r.beatOffset)).toBeLessThan(0.015);
});

test('with the prior centered between a tempo and its half (bpm / sqrt 2), the pulse trains pick the tempo and score its half near 1 / sqrt 2', async () => {
  for (const bpm of [120, 138, 174]) {
    const r = await detectTempo({ sampleRate: 44100, channels: [loop(bpm, 30, 44100, 0.1, 'offbeat')] }, { prior: bpm / Math.SQRT2, min: 50 });
    expect(Math.abs(r.bpm - bpm)).toBeLessThan(0.1);
    const half = r.candidates.find((c) => Math.abs(c.bpm - bpm / 2) < 0.5)!;
    expect(half.score).toBeGreaterThan(0.6);
    expect(half.score).toBeLessThan(0.8);
  }
});

test('min and max bound the answer: a 174 BPM loop read between 60 and 100 BPM is 87', async () => {
  const r = await detectTempo({ sampleRate: 44100, channels: [loop(174, 20, 44100, 0, 'offbeat')] }, { min: 60, max: 100 });
  expect(Math.abs(r.bpm - 87)).toBeLessThan(0.1);
  for (const c of r.candidates) expect(c.bpm).toBeLessThanOrEqual(100.5);
});

test('silence, a constant signal and a recording shorter than two beats have no tempo', async () => {
  const none = { bpm: 0, confidence: 0, beatOffset: 0, candidates: [] };
  expect(await detectTempo({ sampleRate: 48000, channels: [new Float32Array(48000 * 4)] })).toEqual(none);
  expect(await detectTempo({ sampleRate: 48000, channels: [new Float32Array(48000 * 4).fill(0.5)] })).toEqual(none);
  expect(await detectTempo({ sampleRate: 48000, channels: [loop(128, 0.5, 48000, 0, 'offbeat')] })).toEqual(none);
});

test('channels are averaged: a stereo pair reads as its mono mean', async () => {
  const a = loop(128, 8, 48000, 0.05, 'offbeat'), b = noise(a.length, 9, 0.05);
  const mean = Float32Array.from(a, (v, i) => (v + b[i]!) / 2);
  expect(await detectTempo({ sampleRate: 48000, channels: [a, b] })).toEqual(await detectTempo({ sampleRate: 48000, channels: [mean] }));
});

test('TempoDetector: any split of the input gives the envelope and the tempo of the whole; result() reads without ending', async () => {
  const x = loop(138, 12, 44100, 0.07, 'eighths');
  const whole = await TempoDetector.open({ sampleRate: 44100 });
  whole.push(x);
  const envelope = whole.envelope(), expected = whole.finish();
  const split = await TempoDetector.open({ sampleRate: 44100, channels: 2 });
  let seed = 5;
  for (let at = 0; at < x.length;) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const n = 1 + (seed % 40000), part = x.subarray(at, at + n);
    split.push([part, part]);
    at += n;
  }
  expect(split.envelope()).toEqual(envelope);
  // the newest frames alone, for a screen of the last seconds (2026-12-09)
  const tail = split.envelope(100);
  expect(tail.onset).toEqual(envelope.onset.slice(-100));
  expect(tail.kick).toEqual(envelope.kick.slice(-100));
  expect(split.envelope(0).onset.length).toBe(0);
  expect(Math.abs(split.result().bpm - 138)).toBeLessThan(0.1);
  expect(split.finish()).toEqual(expected);
  expect(() => split.push(x)).toThrow('already finished');
});

test('the onset and kick envelopes follow the header equations (double-precision DFT reference)', async () => {
  // Noise bursts over a low tone at 44.1 kHz: n = 2048, hop 441, frames centered on t * hop.
  const rate = 44100, n = 2048, hop = 441, length = 9000;
  const x = Float32Array.from({ length }, (_, i) => 0.3 * Math.sin((TAU * 80 * i) / rate) * (i > 3000 ? 1 : 0.2));
  const burst = noise(length, 4, 0.2);
  for (let i = 5000; i < 5600; i++) x[i]! += burst[i]!;
  const d = await TempoDetector.open({ sampleRate: rate });
  expect(d.fps).toBe(rate / hop);
  d.push(x);
  const { onset, kick } = d.envelope();
  d.finish();
  // Reference: periodic Hann, |X| 2 / sum(w), bins 30 Hz..16 kHz in bands floor(12 log2(f / 30)), log(1 + 1000 mean),
  // positive differences summed; kick: positive differences of |X| 2 / sum(w) over the bins below 150 Hz.
  const w = Float64Array.from({ length: n }, (_, i) => 0.5 - 0.5 * Math.cos((TAU * i) / n));
  const scale = 2 / w.reduce((s, v) => s + Math.fround(v), 0), df = rate / n;
  const first = Math.ceil(30 / df), last = Math.ceil(16000 / df) - 1, low = Math.ceil(150 / df) - 1;
  const band = (j: number) => Math.floor(12 * Math.log2((j * df) / 30));
  let prevBands = new Map<number, number>(), prevLow = new Float64Array(low + 1);
  // Before finish() the frames whose window lies inside the input: t hop + n / 2 <= length.
  expect(onset.length).toBe(Math.floor((length - n / 2) / hop) + 1);
  const cos = Float64Array.from({ length: n }, (_, k) => Math.cos((TAU * k) / n)), sin = Float64Array.from({ length: n }, (_, k) => Math.sin((TAU * k) / n));
  for (let t = 0; t < onset.length; t++) {
    const frame = Float64Array.from({ length: n }, (_, i) => {
      const at = t * hop - n / 2 + i;
      return at >= 0 && at < length ? x[at]! * w[i]! : 0;
    });
    const sums = new Map<number, [number, number]>();
    let kickSum = 0;
    for (let j = first; j <= last; j++) {
      let re = 0, im = 0;
      for (let i = 0, k = 0; i < n; i++, k = (k + j) % n) {
        re += frame[i]! * cos[k]!;
        im -= frame[i]! * sin[k]!;
      }
      const m = Math.hypot(re, im) * scale, b = band(j), s = sums.get(b) ?? [0, 0];
      sums.set(b, [s[0] + m, s[1] + 1]);
      if (j <= low) {
        kickSum += Math.max(0, m - prevLow[j]!);
        prevLow[j] = m;
      }
    }
    let flux = 0;
    const next = new Map<number, number>();
    for (const [b, [sum, count]] of sums) {
      const y = Math.log(1 + 1000 * (sum / count));
      flux += Math.max(0, y - (prevBands.get(b) ?? 0));
      next.set(b, y);
    }
    prevBands = next;
    expect(Math.abs(onset[t]! - flux)).toBeLessThan(2e-3 * Math.max(1, flux));
    expect(Math.abs(kick[t]! - kickSum)).toBeLessThan(1e-4 * Math.max(1, kickSum));
  }
}, 30000);

test('inputs are checked', async () => {
  const rec = { sampleRate: 48000, channels: [new Float32Array(1000)] };
  await expect(detectTempo(rec, { min: 120, max: 100 })).rejects.toThrow(RangeError);
  await expect(detectTempo(rec, { min: 20 })).rejects.toThrow(RangeError);
  await expect(detectTempo(rec, { prior: Number.NaN })).rejects.toThrow(RangeError);
  await expect(detectTempo({ sampleRate: 7999, channels: [new Float32Array(10)] })).rejects.toThrow(RangeError);
  await expect(detectTempo({ sampleRate: 44100.5, channels: [new Float32Array(10)] })).rejects.toThrow(RangeError);
  await expect(detectTempo({ sampleRate: 48000, channels: [] })).rejects.toThrow(TypeError);
  const bad = new Float32Array(40000);
  bad[39000] = Number.NaN;
  await expect(detectTempo({ sampleRate: 48000, channels: [bad] })).rejects.toThrow('finite');
});
