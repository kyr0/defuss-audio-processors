import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { combine, SUNG_DEFAULTS, SungNotes, sungNotes, type SungOptions, type SungResult } from '../../src/analysis/sung_notes.ts';

/** A sung-like phrase: a phase-continuous glottal-ish harmonic series (every harmonic below 0.45 of the rate, at most
 * 30, amplitude 1/h: the glottal source's -12 dB per octave plus the lips' +6 dB per octave radiation; no formants)
 * with vibrato, glides, amplitude envelopes, and breath noise between notes. */
type Part =
  | { note: number; seconds: number; vibrato?: [hz: number, cents: number]; cents?: number; gain?: number }
  | { glide: [from: number, to: number]; seconds: number; linear?: boolean }
  | { breath: number; gain?: number }
  | { silence: number }
  | { slip: number; seconds: number; semitones: number };

interface Held { midi: number; start: number; end: number }

/** Deterministic noise in [-1, 1) (32-bit LCG). */
function lcg(seed: number) {
  let s = seed >>> 0;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0), s / 2 ** 31 - 1);
}

function sing(parts: Part[], rate: number, seed = 1): { audio: Float32Array; held: Held[] } {
  const seconds = parts.reduce((s, p) => s + ('seconds' in p ? p.seconds : 'breath' in p ? p.breath : p.silence), 0);
  const audio = new Float32Array(Math.round(seconds * rate)), held: Held[] = [], noise = lcg(seed);
  let i = 0, phase = 0, pitch = 60, lowpass = 0;
  const voice = (midi: number, gain: number) => {
    const f = 440 * 2 ** ((midi - 69) / 12);
    phase = (phase + (2 * Math.PI * f) / rate) % (2 * Math.PI);
    let s = 0;
    for (let h = 1; h <= 30 && h * f < 0.45 * rate; h++) s += Math.sin(h * phase) / h;
    return 0.25 * gain * s + 0.004 * noise(); // aspiration 40 dB down
  };
  for (const p of parts) {
    const n = Math.round(('seconds' in p ? p.seconds : 'breath' in p ? p.breath : p.silence) * rate), t0 = i / rate;
    if ('note' in p) {
      // A raised-cosine attack of 50 ms and release of 60 ms, unless a glide or slip joins on (legato).
      const next = parts[parts.indexOf(p) + 1], prev = parts[parts.indexOf(p) - 1];
      const legatoIn = prev && ('glide' in prev || 'slip' in prev), legatoOut = next && ('glide' in next || 'slip' in next);
      for (let j = 0; j < n; j++, i++) {
        const t = j / rate, a = legatoIn ? 1 : Math.min(1, t / 0.05), r = legatoOut ? 1 : Math.min(1, (n - j) / rate / 0.06);
        const env = (0.5 - 0.5 * Math.cos(Math.PI * a)) * (0.5 - 0.5 * Math.cos(Math.PI * r));
        const v = p.vibrato ? (p.vibrato[1] / 100) * Math.sin(2 * Math.PI * p.vibrato[0] * t) : 0;
        audio[i] = env * voice(p.note + (p.cents ?? 0) / 100 + v, p.gain ?? 1);
      }
      held.push({ midi: p.note, start: t0, end: i / rate });
      pitch = p.note;
    } else if ('glide' in p) {
      const [a, b] = p.glide;
      for (let j = 0; j < n; j++, i++) {
        const x = j / n, w = p.linear ? x : 0.5 - 0.5 * Math.cos(Math.PI * x);
        audio[i] = voice(a + (b - a) * w, 1);
      }
      pitch = b;
    } else if ('slip' in p) {
      for (let j = 0; j < n; j++, i++) audio[i] = voice(p.slip + p.semitones, 1);
      pitch = p.slip;
    } else if ('breath' in p) {
      // Breath: white noise through a one-pole lowpass at about 2 kHz, with a raised-cosine envelope.
      const g = p.gain ?? 0.05, k = Math.exp((-2 * Math.PI * 2000) / rate);
      for (let j = 0; j < n; j++, i++) {
        lowpass = k * lowpass + (1 - k) * noise();
        audio[i] = g * 4 * lowpass * Math.sin((Math.PI * j) / n);
      }
    } else i += n;
  }
  void pitch;
  return { audio, held };
}

const midis = (r: SungResult) => r.notes.map((n) => n.midi);
const RATES = [22050, 44100, 48000];
/** Note times against the held segments: the start and end of a note are its first and last counted frames, each dated
 * at the center of a YIN window of 43-46 ms at these rates, so a note can start up to half a window early or late at
 * an onset, and a glide's frames near its target count for the target. */
const TIME_TOLERANCE = 0.05;

function expectNotes(r: SungResult, held: Held[], label: string): void {
  expect({ label, notes: midis(r) }).toEqual({ label, notes: held.map((h) => h.midi) });
  r.notes.forEach((n, k) => {
    expect({ label, k, start: Math.abs(n.start - held[k]!.start) <= TIME_TOLERANCE }).toEqual({ label, k, start: true });
    expect({ label, k, end: Math.abs(n.end - held[k]!.end) <= TIME_TOLERANCE }).toEqual({ label, k, end: true });
  });
  expect(r.lowest).toBe(held.length ? Math.min(...held.map((h) => h.midi)) : null);
}

/** Three voices spelling a chord: vibrato at 5-7 Hz of +-50 cents, a smooth glide and a linear one between notes, a
 * scoop of two semitones into a note, breath noise between notes and a consonant-like noise burst before one. */
const phrases: Record<string, Part[]> = {
  'bass, E major from E2': [
    { silence: 0.15 }, { note: 40, seconds: 0.6, vibrato: [5.5, 50] }, { breath: 0.25 },
    { note: 44, seconds: 0.5, vibrato: [6, 50] }, { glide: [44, 47], seconds: 0.15 }, { note: 47, seconds: 0.6, vibrato: [7, 50] },
    { silence: 0.1 },
  ],
  'tenor, C major from C3': [
    { silence: 0.15 }, { note: 48, seconds: 0.6, vibrato: [5.5, 50] }, { breath: 0.3 },
    { note: 52, seconds: 0.5, vibrato: [6, 50] }, { glide: [52, 55], seconds: 0.2, linear: true },
    { note: 55, seconds: 0.6, vibrato: [7, 50] }, { breath: 0.2 }, { glide: [58, 60], seconds: 0.1 },
    { note: 60, seconds: 0.7, vibrato: [5, 50] }, { silence: 0.1 },
  ],
  'soprano, A major from A4': [
    { silence: 0.1 }, { note: 69, seconds: 0.5, vibrato: [6, 50] }, { glide: [69, 73], seconds: 0.12 },
    { note: 73, seconds: 0.5, vibrato: [6.5, 50] }, { breath: 0.2, gain: 0.08 }, { note: 76, seconds: 0.5, vibrato: [5, 50] },
    { glide: [76, 81], seconds: 0.15 }, { note: 81, seconds: 0.6, vibrato: [6, 50] }, { silence: 0.1 },
  ],
};

describe('sung notes: synthetic sung phrases', () => {
  for (const rate of RATES)
    for (const [name, parts] of Object.entries(phrases))
      test(`${name} at ${rate} Hz: exactly the held notes and the lowest, times within ${TIME_TOLERANCE * 1000} ms`, async () => {
        const { audio, held } = sing(parts, rate);
        const r = await sungNotes(audio, { sampleRate: rate });
        expectNotes(r, held, `${name} ${rate}`);
        for (const n of r.notes) {
          expect(Math.abs(n.cents)).toBeLessThan(10);
          expect(n.confidence).toBeGreaterThan(0.9);
        }
      });
});

/** Pitch frames for pushPitch: `hz` per frame, confidence 0.95 (0 where hz is 0). */
const track = (hz: number[]) => [hz, hz.map((f) => (f > 0 ? 0.95 : 0))] as const;
async function fromTrack(hz: number[], options: Partial<SungOptions> = {}): Promise<SungResult> {
  const s = await SungNotes.open({ sampleRate: 48000, ...options });
  s.pushPitch(...track(hz));
  return s.finish();
}
const hzOf = (midi: number) => 440 * 2 ** ((midi - 69) / 12);
const repeat = <T>(n: number, x: T): T[] => Array.from({ length: n }, () => x);

describe('sung notes: each rule and its reason', () => {
  const rate = 44100;

  test('smoothing: vibrato of +-50 cents at 5, 6 and 7 Hz on a note sung 20 cents sharp gives that one note with its cents', async () => {
    for (const hz of [5, 6, 7]) {
      const { audio, held } = sing([{ silence: 0.1 }, { note: 57, seconds: 1.2, vibrato: [hz, 50], cents: 20 }, { silence: 0.1 }], rate);
      const r = await sungNotes(audio, { sampleRate: rate });
      expect({ hz, notes: midis(r) }).toEqual({ hz, notes: [57] });
      expect(Math.abs(r.notes[0]!.cents - 20)).toBeLessThan(5);
      // The start waits until the span's mean covers a vibrato cycle: up to half a span (85 ms) later than in tune.
      expect(Math.abs(r.notes[0]!.start - held[0]!.start)).toBeLessThanOrEqual(TIME_TOLERANCE + 0.085);
      expect(Math.abs(r.notes[0]!.end - held[0]!.end)).toBeLessThanOrEqual(TIME_TOLERANCE);
    }
  });

  test('smoothing: an operatic vibrato of +-100 cents gives one note; per-frame rounding (smoothing 0) cuts it into neighbors', async () => {
    for (const hz of [5, 5.5, 6, 7]) {
      const { audio } = sing([{ silence: 0.1 }, { note: 64, seconds: 1.5, vibrato: [hz, 100] }, { silence: 0.1 }], rate);
      const r = await sungNotes(audio, { sampleRate: rate });
      expect({ hz, notes: midis(r) }).toEqual({ hz, notes: [64] });
      expect(Math.abs(r.notes[0]!.cents)).toBeLessThan(5);
      // Per frame, every swing past +-60 cents counts for a neighbor and cuts the note into stretches under 120 ms.
      expect({ hz, plain: midis(await sungNotes(audio, { sampleRate: rate, smoothing: 0 })) }).toEqual({ hz, plain: [] });
    }
  });

  test('band: a linear glide over two semitones at 8 semitones per second adds no note in the 40-cent band, but one in a 50-cent band', async () => {
    const { audio, held } = sing([{ silence: 0.1 }, { note: 50, seconds: 0.5 }, { glide: [50, 52], seconds: 0.25, linear: true },
      { note: 52, seconds: 0.5 }, { silence: 0.1 }], rate);
    expectNotes(await sungNotes(audio, { sampleRate: rate }), held, 'band 40');
    expect(midis(await sungNotes(audio, { sampleRate: rate, band: 50 }))).toEqual([50, 51, 52]);
  });

  test('duration: a 70 ms note between glides (100 ms of frames in its band) is not reported at minDuration 0.12 s, and is at 0.06 s', async () => {
    const parts: Part[] = [{ silence: 0.1 }, { note: 60, seconds: 0.5 }, { glide: [60, 62], seconds: 0.05 }, { note: 62, seconds: 0.07 },
      { glide: [62, 64], seconds: 0.05 }, { note: 64, seconds: 0.5 }, { silence: 0.1 }];
    const { audio } = sing(parts, rate);
    expect(midis(await sungNotes(audio, { sampleRate: rate }))).toEqual([60, 64]);
    expect(midis(await sungNotes(audio, { sampleRate: rate, minDuration: 0.06 }))).toEqual([60, 62, 64]);
  });

  test('breaths: a note, 0.6 s of breath noise and the same note again are one note spanning both; another note after the breath is a second note', async () => {
    const same = sing([{ silence: 0.1 }, { note: 55, seconds: 0.4 }, { breath: 0.6 }, { note: 55, seconds: 0.4 }, { silence: 0.1 }], rate);
    const r = await sungNotes(same.audio, { sampleRate: rate });
    expect(midis(r)).toEqual([55]);
    expect(Math.abs(r.notes[0]!.start - same.held[0]!.start)).toBeLessThanOrEqual(TIME_TOLERANCE);
    expect(Math.abs(r.notes[0]!.end - same.held[1]!.end)).toBeLessThanOrEqual(TIME_TOLERANCE);
    expect(r.notes[0]!.voiced).toBeLessThan(0.85);
    const other = sing([{ silence: 0.1 }, { note: 55, seconds: 0.4 }, { breath: 0.6 }, { note: 59, seconds: 0.4 }, { silence: 0.1 }], rate);
    expectNotes(await sungNotes(other.audio, { sampleRate: rate }), other.held, 'other');
  });

  test('repeated notes: C E C gives three notes; C, an 80 ms D too short to count, C gives one C spanning all', async () => {
    const ece = sing([{ silence: 0.1 }, { note: 60, seconds: 0.4 }, { note: 64, seconds: 0.4 }, { note: 60, seconds: 0.4 }, { silence: 0.1 }], rate);
    expectNotes(await sungNotes(ece.audio, { sampleRate: rate }), ece.held, 'C E C');
    const cdc = sing([{ silence: 0.1 }, { note: 60, seconds: 0.4 }, { glide: [60, 62], seconds: 0.03 }, { note: 62, seconds: 0.08 },
      { glide: [62, 60], seconds: 0.03 }, { note: 60, seconds: 0.4 }, { silence: 0.1 }], rate);
    const r = await sungNotes(cdc.audio, { sampleRate: rate });
    expect(midis(r)).toEqual([60]);
    expect(Math.abs(r.notes[0]!.end - cdc.held[2]!.end)).toBeLessThanOrEqual(TIME_TOLERANCE);
    expect(midis(await sungNotes(cdc.audio, { sampleRate: rate, minDuration: 0.06 }))).toEqual([60, 62, 60]);
  });

  test('octave slips in audio: 40 ms an octave up, an octave down and a twelfth up inside a held note add no note', async () => {
    const { audio, held } = sing([{ silence: 0.1 }, { note: 57, seconds: 0.4 }, { slip: 57, seconds: 0.04, semitones: 12 },
      { note: 57, seconds: 0.3 }, { slip: 57, seconds: 0.04, semitones: -12 }, { note: 57, seconds: 0.3 },
      { slip: 57, seconds: 0.04, semitones: 19 }, { note: 57, seconds: 0.4 }, { silence: 0.1 }], rate);
    const r = await sungNotes(audio, { sampleRate: rate });
    expect(midis(r)).toEqual([57]);
    expect(Math.abs(r.notes[0]!.start - held[0]!.start)).toBeLessThanOrEqual(TIME_TOLERANCE);
    expect(Math.abs(r.notes[0]!.end - held.at(-1)!.end)).toBeLessThanOrEqual(TIME_TOLERANCE);
  });

  test('octave slips in a pitch track: runs of 1 to 11 frames at 2f, f/2 or 3f add no note, split nothing and leave cents alone', async () => {
    for (const [ratio, length] of [[2, 1], [0.5, 1], [3, 1], [2, 3], [0.5, 5], [2, 8], [2, 11], [0.5, 11]] as const) {
      const f = hzOf(52) * 2 ** (10 / 1200), hz = repeat(100, f);
      for (const at of [20, 50, 75]) for (let k = 0; k < length; k++) hz[at + k] = f * ratio;
      const r = await fromTrack([0, 0, ...hz, 0, 0]);
      expect({ ratio, length, notes: midis(r) }).toEqual({ ratio, length, notes: [52] });
      expect(Math.abs(r.notes[0]!.cents - 10)).toBeLessThan(0.01);
    }
  });

  test('inlier majority: one stray voiced frame inside a breath does not cut two 100 ms pieces of a note apart', async () => {
    const piece = repeat(10, hzOf(60)), breath = [...repeat(10, 0), hzOf(67), ...repeat(10, 0)];
    expect(midis(await fromTrack([...piece, ...breath, ...piece]))).toEqual([60]);
  });

  test('voicing: a 150 Hz harmonic tone in white noise at 0, -5 and -10 dB SNR (YIN confidence about 0.54, 0.30, 0.15) gives no note; without the gate, YIN\'s fallback to the lowest d\' gives wrong notes', async () => {
    let wrong = 0;
    for (const seed of [1, 2, 3, 7])
      for (const snr of [0, -5, -10]) {
        const white = lcg(seed), gain = 0.3 * 1.212 * 10 ** (-snr / 20);
        const x = Float32Array.from({ length: 2 * rate }, (_, i) => {
          let v = 0;
          for (let h = 1; h <= 10; h++) v += Math.sin((2 * Math.PI * 150 * h * i) / rate) / h;
          return 0.25 * v + gain * white();
        });
        expect({ seed, snr, notes: midis(await sungNotes(x, { sampleRate: rate })) }).toEqual({ seed, snr, notes: [] });
        if (midis(await sungNotes(x, { sampleRate: rate, voicing: 0 })).some((m) => m !== 50)) wrong++;
      }
    expect(wrong).toBeGreaterThanOrEqual(10); // measured 11 of 12, mostly the octave below (38)
  });

  test('voicing and floor: silence, white noise, breath noise and a hum below the floor give no notes', async () => {
    const n = rate * 2, white = lcg(3), quiet = 10 ** (-70 / 20) * Math.SQRT2;
    const signals: Record<string, Float32Array> = {
      silence: new Float32Array(n),
      'white noise': Float32Array.from({ length: n }, () => 0.3 * white()),
      'breath noise': sing([{ breath: 1 }, { breath: 1, gain: 0.2 }], rate).audio,
      'hum at -70 dBFS RMS': Float32Array.from({ length: n }, (_, i) => quiet * Math.sin((2 * Math.PI * 110 * i) / rate)),
    };
    for (const [name, x] of Object.entries(signals)) expect({ name, ...(await sungNotes(x, { sampleRate: rate })) }).toEqual({ name, notes: [], lowest: null });
    expect(midis(await sungNotes(signals['hum at -70 dBFS RMS']!, { sampleRate: rate, floor: -80 }))).toEqual([45]);
  });
});

describe('sung notes: streaming', () => {
  const rate = 48000, { audio, held } = sing(phrases['tenor, C major from C3']!, rate);

  test('any split into blocks gives the notes of one call, number for number', async () => {
    const whole = await sungNotes(audio, { sampleRate: rate });
    expectNotes(whole, held, 'whole');
    const next = lcg(11);
    for (const largest of [1, 37, 480, 5000, 20000]) {
      const s = await SungNotes.open({ sampleRate: rate });
      for (let at = 0; at < audio.length; ) {
        const n = Math.max(1, Math.round((0.5 + 0.5 * next()) * largest));
        s.push(audio.subarray(at, at + n));
        at += n;
      }
      expect({ largest, r: s.finish() }).toEqual({ largest, r: whole });
    }
  });

  test('current() lists the accepted notes while the slot is held; finish() returns them all and readies the next gesture', async () => {
    const s = await SungNotes.open({ sampleRate: rate });
    expect(s.current()).toEqual({ notes: [], lowest: null });
    // Up to the end of the second note's breath: the first note, closed, and nothing of the second yet.
    const second = Math.round((held[1]!.start - 0.15) * rate);
    s.push(audio.subarray(0, second));
    expect(midis(s.current())).toEqual([48]);
    // Into the third note: its run is shown once it holds minDuration of judged frames.
    const third = Math.round((held[2]!.start + 0.4) * rate);
    s.push(audio.subarray(second, third));
    const now = s.current();
    expect(midis(now)).toEqual([48, 52, 55]);
    expect(now.lowest).toBe(48);
    s.push(audio.subarray(third));
    const done = s.finish();
    expect(done).toEqual(await sungNotes(audio, { sampleRate: rate }));
    expect(s.current()).toEqual({ notes: [], lowest: null });
    s.push(audio);
    expect(s.finish()).toEqual(done);
  });

  test('a gesture takes audio or pitch frames, not both; a block with a non-finite sample is refused', async () => {
    const s = await SungNotes.open({ sampleRate: rate });
    s.push(audio.subarray(0, 1000));
    expect(() => s.pushPitch([440], [1])).toThrow('either audio or pitch frames');
    s.finish();
    s.pushPitch([440], [1]);
    expect(() => s.push(audio.subarray(0, 10))).toThrow('either audio or pitch frames');
    s.finish();
    expect(() => s.pushPitch([1, 2], [1])).toThrow(RangeError);
    s.finish();
    // A refused call feeds nothing, even when its bad sample sits in a later block of the input buffer.
    const bad = audio.slice(0, 9000);
    for (const at of [100, 8500]) {
      bad[at] = NaN;
      expect(() => s.push(bad)).toThrow(RangeError);
      bad[at] = Infinity;
      expect(() => s.push(bad)).toThrow(RangeError);
      bad[at] = audio[at]!;
    }
    s.push(audio);
    expect(s.finish()).toEqual(await sungNotes(audio, { sampleRate: rate }));
  });
});

describe('sung notes: parameters and contract', () => {
  test('defaults: the C core\'s, and the YIN window is the power of two at or above 40 ms and two periods of fmin', async () => {
    for (const [rate, window] of [[16000, 1024], [22050, 1024], [44100, 2048], [48000, 2048], [96000, 4096]] as const) {
      const s = await SungNotes.open({ sampleRate: rate });
      expect({ rate, window: s.window }).toEqual({ rate, window });
      expect({ ...s.parameters }).toEqual({ ...SUNG_DEFAULTS, hop: Math.fround(0.01), smoothing: Math.fround(0.17), minDuration: Math.fround(0.12), threshold: Math.fround(0.1), voicing: Math.fround(0.6) });
    }
    expect((await SungNotes.open({ sampleRate: 48000, fmin: 40 })).window).toBe(4096);
  });

  test('every parameter is clamped to its range, NaN to its lower bound, and a clamped value acts as that bound', async () => {
    const low = { fmin: 1, fmax: 1, threshold: 0, voicing: -1, floor: -500, hop: 0, smoothing: -1, band: 0, minDuration: 0, tuning: 1 };
    const high = { fmin: 1e6, fmax: 1e6, threshold: 9, voicing: 9, floor: 9, hop: 9, smoothing: 9, band: 900, minDuration: 99, tuning: 1e4 };
    const lowBounds = { fmin: 40, fmax: 200, threshold: 0.01, voicing: 0, floor: -120, hop: 0.005, smoothing: 0, band: 10, minDuration: 0.02, tuning: 400 };
    const highBounds = { fmin: 800, fmax: 4000, threshold: 0.5, voicing: 1, floor: 0, hop: 0.05, smoothing: 0.5, band: 50, minDuration: 2, tuning: 480 };
    const f = (o: Record<string, number>) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, Math.fround(v)]));
    const at = async (o: Record<string, number>): Promise<Record<string, number>> => ({ ...(await SungNotes.open({ sampleRate: 44100, ...o })).parameters });
    expect(await at(low)).toEqual(f(lowBounds));
    expect(await at(high)).toEqual(f(highBounds));
    expect(await at(Object.fromEntries(Object.keys(low).map((k) => [k, NaN])))).toEqual(f(lowBounds));
    expect((await at({ fmin: 300, fmax: 400 })).fmax).toBe(600); // fmax >= 2 fmin
    const { audio } = sing(phrases['tenor, C major from C3']!, 44100);
    const run = (o: object) => sungNotes(audio, { sampleRate: 44100, ...o });
    expect(await run({ band: 900, minDuration: 0, smoothing: 9 })).toEqual(await run({ band: 50, minDuration: 0.02, smoothing: 0.5 }));
    expect(await run({ fmin: 1, tuning: 1, voicing: -1 })).toEqual(await run({ fmin: 40, tuning: 400, voicing: 0 }));
  });

  test('tuning: A4 at 415 Hz shifts the named notes a semitone down; times stay', async () => {
    const { audio, held } = sing(phrases['tenor, C major from C3']!, 44100);
    const r = await sungNotes(audio, { sampleRate: 44100, tuning: 415.3 });
    expectNotes({ ...r, notes: r.notes.map((n) => ({ ...n, midi: n.midi - 1 })), lowest: r.lowest! - 1 }, held, 'A4 = 415.3 Hz');
  });

  test('sample rates outside 16-96 kHz are refused', async () => {
    for (const sampleRate of [8000, 15999, 96001, 192000, 44100.5]) {
      await expect(SungNotes.open({ sampleRate })).rejects.toThrow(RangeError);
      await expect(sungNotes(new Float32Array(10), { sampleRate })).rejects.toThrow(RangeError);
    }
  });

  test('combine joins overdubbed parts: every note with its part, ordered by time, and the lowest across parts', async () => {
    const rate = 44100;
    const parts = [
      sing([{ silence: 0.1 }, { note: 67, seconds: 0.6, vibrato: [6, 40] }, { silence: 0.1 }], rate),
      sing([{ silence: 0.3 }, { note: 64, seconds: 0.6 }, { silence: 0.1 }], rate),
      sing([{ silence: 0.2 }, { note: 48, seconds: 0.4 }, { breath: 0.2 }, { note: 55, seconds: 0.4 }, { silence: 0.1 }], rate),
      { audio: new Float32Array(rate), held: [] },
    ];
    const results = await Promise.all(parts.map((p) => sungNotes(p.audio, { sampleRate: rate })));
    const joined = combine(results);
    expect(joined.notes.map((n) => [n.midi, n.part])).toEqual([[67, 0], [48, 2], [64, 1], [55, 2]]);
    expect(joined.notes[1]).toEqual({ ...results[2]!.notes[0]!, part: 2 });
    expect(joined.lowest).toBe(48);
    expect(combine([results[3]!])).toEqual({ notes: [], lowest: null });
    expect(combine([])).toEqual({ notes: [], lowest: null });
  });

  test('the Wasm module imports nothing', async () => {
    const bytes = readFileSync(new URL('../../wasm/analysis/sung_notes.wasm', import.meta.url));
    expect(WebAssembly.Module.imports(new WebAssembly.Module(bytes))).toEqual([]);
  });
});
