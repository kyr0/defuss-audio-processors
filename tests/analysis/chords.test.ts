import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  analyze, chordName, ChordGesture, clipBounds, fitTemperature, foldActivations, gestureSlices, internals, learnProfile,
  NAMES, order, pitchClass, profileProbabilities, QUALITIES, CHORDS, rankActivations, rankAudio, rankNotes,
  rankWithProfile, scores, simpleChord, spectral, toAnalysisRate, type AudioRanking, type ChordProfile, type Evidence, type Recording, type SpectralEngine,
} from '../../src/analysis/chords.ts';

const fixtures = new URL('../fixtures/analysis/chords/', import.meta.url);
/** The lab's outputs, recorded by scripts/chords-reference.py (provenance inside). */
const ref = JSON.parse(readFileSync(new URL('reference.json', fixtures), 'utf8'));
const fender = JSON.parse(readFileSync(new URL('fender-majmin.json', fixtures), 'utf8')) as ChordProfile;
const ENGINES: SpectralEngine[] = ['chroma', 'nnls', 'fusion'];

/** The fixture's samples: mono PCM16 at 44.1 kHz, scaled by 1/32768 as scipy's wavfile and the lab do. */
function wav(name: string): Float32Array {
  const b = readFileSync(new URL(name, fixtures));
  for (let i = 12; i < b.length;) {
    const id = b.toString('ascii', i, i + 4), size = b.readUInt32LE(i + 4);
    if (id === 'fmt ') expect([b.readUInt16LE(i + 8), b.readUInt16LE(i + 10), b.readUInt32LE(i + 12), b.readUInt16LE(i + 22)]).toEqual([1, 1, 44100, 16]);
    if (id === 'data') return Float32Array.from({ length: size / 2 }, (_, n) => b.readInt16LE(i + 8 + 2 * n) / 32768);
    i += 8 + size + (size & 1);
  }
  throw new Error('no data chunk');
}
const cMajor: Recording = { sampleRate: 44100, channels: [wav('c-major.wav')] };
const f32 = (b64: string) => new Float32Array(new Uint8Array(Buffer.from(b64, 'base64')).buffer);
const sha256 = (x: Float32Array) => createHash('sha256').update(new Uint8Array(x.buffer, x.byteOffset, x.byteLength)).digest('hex');
/** The reference script's LCG noise: 0.5 (s / 2^31 - 1), s = 1664525 s + 1013904223 mod 2^32, in float32. */
function lcg(seed: number, n: number): Float32Array {
  const x = new Float32Array(n);
  let s = seed;
  for (let i = 0; i < n; i++) x[i] = 0.5 * ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 31 - 1);
  return x;
}
const maxDiff = (a: ArrayLike<number>, b: ArrayLike<number>) => {
  expect(a.length).toBe(b.length);
  let m = 0;
  for (let i = 0; i < a.length; i++) m = Math.max(m, Math.abs(a[i]! - b[i]!));
  return m;
};
const evidenceDiff = (a: Evidence, b: Evidence) => Math.max(maxDiff(a.chroma, b.chroma), maxDiff(a.bass, b.bass));

/** A harmonic tone mix at `rate`: each MIDI note with harmonics 1-8 at 1/h, under a 5 ms attack and a 0.8 s decay,
 * after `lead` seconds of silence. */
function tones(midi: number[], rate: number, seconds = 1.5, lead = 0.2): Float32Array {
  const x = new Float32Array(Math.round((seconds + lead) * rate));
  for (let i = Math.round(lead * rate); i < x.length; i++) {
    const t = i / rate - lead, env = Math.min(1, t / 0.005) * Math.exp(-t / 0.8);
    let v = 0;
    for (const m of midi) {
      const f = 440 * 2 ** ((m - 69) / 12);
      for (let h = 1; h <= 8 && h * f < rate / 2; h++) v += Math.sin(2 * Math.PI * h * f * t) / h;
    }
    x[i] = (0.1 * env * v) / midi.length;
  }
  return x;
}

describe('chords: the lab example (tests/fixtures/analysis/chords/reference.json)', () => {
  test('the fixture is the lab example the reference was recorded on', () => {
    const bytes = readFileSync(new URL('c-major.wav', fixtures));
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(ref.provenance.lab_sha256['examples/c-major.wav']);
  });

  /** Measured 2026-12-05 against the lab's scipy 1.17.0 on macOS arm64, whose upfirdn fuses some multiply-adds:
   * the port equals the plain float32 replay bit for bit and scipy within one float32 ulp (1.2e-7 at most). */
  test('resample_poly: bit for bit the plain float32 replay of scipy, and scipy within one ulp', async () => {
    const signal = await toAnalysisRate(cMajor);
    expect(signal.length).toBe(ref.signal.length);
    expect(sha256(signal)).toBe(ref.signal.plain_sha256);
    const at = ref.signal.excerpt_start;
    expect(maxDiff(signal.subarray(at, at + 4096), f32(ref.signal.excerpt))).toBeLessThanOrEqual(6e-8);
    for (const c of ref.conversions) {
      const y = await toAnalysisRate({ sampleRate: c.rate, channels: [lcg(c.seed, c.length)] });
      expect({ rate: c.rate, sha: sha256(y) }).toEqual({ rate: c.rate, sha: sha256(f32(c.plain)) });
      expect(maxDiff(y, f32(c.output))).toBeLessThanOrEqual(c.max_abs_difference);
    }
    expect(await internals.taps(48000)).toBe(2 * 10 * 320 + 1);
    expect(await internals.taps(22050)).toBe(1);
  });

  test('a signal at 22,050 Hz passes unchanged', async () => {
    const x = lcg(9, 5000);
    expect(sha256(await toAnalysisRate({ sampleRate: 22050, channels: [x] }))).toBe(sha256(x));
  });

  test('float32 stages: bounds, slices, RMS and weights equal numpy bit for bit', async () => {
    const st = ref.float32_stages, noise = lcg(st.seed, st.length), x = new Float32Array(st.length);
    for (const [from, to, gain] of st.gains) for (let i = from; i < to; i++) x[i] = noise[i]! * Math.fround(gain);
    const [start, stop] = await clipBounds(x);
    expect([start, stop]).toEqual(st.bounds);
    for (const timing of ['first', 'pooled'] as const) {
      const slices = await gestureSlices(x.subarray(start, stop), { pooled: timing === 'pooled' });
      expect({
        width: slices[0]!.length, starts: slices.map((s) => s.start), rms: slices.map((s) => s.rms), weights: slices.map((s) => s.weight),
      }).toEqual(st[timing]);
    }
    for (const [n, rms] of Object.entries(st.rms as Record<string, number>)) {
      const [slice] = await gestureSlices(noise.subarray(0, Number(n)), { pooled: false });
      expect({ n, rms: slice!.rms }).toEqual({ n, rms });
    }
  });

  test('the basis: the Lipschitz constant equals eigvalsh within 1e-14 relative', async () => {
    expect(Math.abs((await internals.lipschitz()) / ref.lipschitz - 1)).toBeLessThan(1e-14); // measured 2.4e-15
  });

  /** Tolerances from one measured cause, the float32 FFT (the lab's is float64): over every slice and both timings,
   * evidence differs by at most 1.5e-8 and scores by 1.0e-8 (2026-12-05). */
  test('evidence of every slice and of both timings, scores and full orders of every engine', async () => {
    const signal = await toAnalysisRate(cMajor);
    const [start, stop] = await clipBounds(signal);
    expect([start, stop]).toEqual(ref.bounds);
    const gesture = signal.subarray(start, stop);
    for (const timing of ['first', 'pooled'] as const) {
      const r = ref.timings[timing];
      const slices = await gestureSlices(gesture, { pooled: timing === 'pooled' });
      expect({ starts: slices.map((s) => s.start), width: slices[0]!.length, rms: slices.map((s) => s.rms), weights: slices.map((s) => s.weight) })
        .toEqual({ starts: r.starts, width: r.width, rms: r.rms, weights: r.weights });
      for (const [i, s] of slices.entries()) {
        const ev = await spectral(gesture.slice(s.start, s.start + s.length));
        for (const e of ENGINES) expect(evidenceDiff(ev[e], r.slices[i][e])).toBeLessThan(5e-8);
      }
      const pooled = await analyze(gesture, { pooled: timing === 'pooled' });
      for (const e of ENGINES) {
        const want = r.engines[e];
        expect(evidenceDiff(pooled[e], want.evidence)).toBeLessThan(5e-8);
        expect(maxDiff(await scores(pooled[e]), want.scores)).toBeLessThan(5e-8);
        expect({ timing, e, order: await order(pooled[e], 240) }).toEqual({ timing, e, order: want.order240 });
        expect({ timing, e, order: await order(pooled[e], 24) }).toEqual({ timing, e, order: want.order24 });
      }
    }
  });

  test("rankAudio equals rank.py audio for every spectral engine, timing and palette", async () => {
    const rows = ref.rank.filter((r: { engine: string }) => r.engine !== 'basic-pitch' && r.engine !== 'profile');
    expect(rows.length).toBe(18);
    for (const r of rows) {
      const got = (await rankAudio(cMajor, { engine: r.engine, palette: r.palette ?? undefined, first: r.first })) as AudioRanking & { choices: { chord: string; score: number }[] };
      const want = r.output;
      expect({ ...r, got: { palette: 'palette' in got && got.palette, bass: 'bass_hint' in got && got.bass_hint, chords: got.choices.map((c) => c.chord) } })
        .toEqual({ ...r, got: { palette: want.palette, bass: want.bass_hint, chords: want.choices.map((c: { chord: string }) => c.chord) } });
      expect(maxDiff(got.choices.map((c) => c.score), want.choices.map((c: { score: number }) => c.score))).toBeLessThan(5e-8);
    }
  });

  /** The whole engine: this module's slices through analysis/basic_pitch, whose activations differ from onnxruntime's by
   * at most 3.3e-5 on these slices (tests/analysis/basic_pitch.test.ts), then the lab's fold. */
  test('rankAudio with Basic Pitch equals rank.py --engine basic-pitch for both timings and palettes, and is the default', async () => {
    const rows = ref.rank.filter((r: { engine: string }) => r.engine === 'basic-pitch');
    expect(rows.length).toBe(6);
    for (const r of rows) {
      const got = (await rankAudio(cMajor, { engine: 'basic-pitch', palette: r.palette ?? undefined, first: r.first })) as AudioRanking & { choices: { chord: string; score: number }[] };
      const want = r.output;
      expect({ ...r, got: { palette: 'palette' in got && got.palette, bass: 'bass_hint' in got && got.bass_hint, chords: got.choices.map((c) => c.chord) } })
        .toEqual({ ...r, got: { palette: want.palette, bass: want.bass_hint, chords: want.choices.map((c: { chord: string }) => c.chord) } });
      expect(maxDiff(got.choices.map((c) => c.score), want.choices.map((c: { score: number }) => c.score))).toBeLessThan(1e-4);
    }
    expect(await rankAudio(cMajor)).toEqual(await rankAudio(cMajor, { engine: 'basic-pitch' }));
  });

  /** The hook adds no float32 stage: fold, weights and decoding are the lab's double arithmetic on its own inputs, so
   * only an ulp in pow and the norms remains (measured 2.2e-16). */
  test('Basic Pitch hook: the lab\'s note activations rank as rank.py --engine basic-pitch', async () => {
    for (const timing of ['first', 'pooled'] as const) {
      const r = ref.timings[timing], want = r.engines['basic-pitch'];
      const slices = r.activations.map((activation: number[], i: number) => ({ activation, rms: r.rms[i] }));
      const folded = await foldActivations(slices);
      expect(evidenceDiff(folded, want.evidence)).toBeLessThan(1e-14);
      expect(maxDiff(await scores(folded), want.scores)).toBeLessThan(1e-14);
      expect({ timing, order: await order(folded, 240) }).toEqual({ timing, order: want.order240 });
      expect({ timing, order: await order(folded, 24) }).toEqual({ timing, order: want.order24 });
      for (const palette of [24, 240] as const) {
        const got = await rankActivations(slices, { palette });
        const rank = ref.rank.find((x: { engine: string; first: boolean; palette: number | null }) =>
          x.engine === 'basic-pitch' && x.first === (timing === 'first') && (x.palette ?? 240) === palette).output;
        expect({ timing, palette, got: { ...got, choices: got.choices.map((c) => c.chord) } })
          .toEqual({ timing, palette, got: { ...rank, choices: rank.choices.map((c: { chord: string }) => c.chord) } });
        expect(maxDiff(got.choices.map((c) => c.score), rank.choices.map((c: { score: number }) => c.score))).toBeLessThan(1e-14);
      }
    }
    // The lab's test_pinned_input_and_real_example: Basic Pitch ranks C, Cmaj7, C6, Cadd9, C7 on the whole gesture.
    const r = ref.timings.pooled;
    const got = await rankActivations(r.activations.map((activation: number[], i: number) => ({ activation, rms: r.rms[i] })));
    expect(got.choices.map((c) => c.chord)).toEqual(['C:maj', 'C:maj7', 'C:maj6', 'C:add9', 'C:7']);
  });

  /** Profile values: probabilities within 1.6e-9 of the lab's (measured), from the float32 FFT's evidence. */
  test('profile: features and probabilities on the lab\'s Fender profile, and rank.py --engine profile', async () => {
    const p = await profileProbabilities(fender, cMajor);
    expect(maxDiff(p, ref.profile.probabilities)).toBeLessThan(1e-8);
    const want = ref.rank.find((x: { engine: string }) => x.engine === 'profile').output;
    // The lab's profile is of an acoustic guitar; rank.py's assumption text names it.
    const got = await rankWithProfile({ ...fender, instrument: 'acoustic guitar' }, cMajor);
    if (!('palette' in got)) throw new Error('expected a ranking');
    expect(((await rankWithProfile(fender, cMajor)) as { assumption: string }).assumption).toBe('One of the 24 major/minor labels on the profiled instrument');
    expect({ ...got, choices: got.choices.map((c) => c.chord), remaining_probability: 0 })
      .toEqual({ ...want, choices: want.choices.map((c: { chord: string }) => c.chord), remaining_probability: 0 });
    expect(maxDiff(got.choices.map((c) => c.conditional_probability), want.choices.map((c: { conditional_probability: number }) => c.conditional_probability))).toBeLessThan(1e-8);
    expect(Math.abs(got.remaining_probability - want.remaining_probability)).toBeLessThan(1e-9);
  });

  /** minimize_scalar(bounded) ported: on the lab's own 72 validation logits the temperature equals scipy's bit for bit
   * (measured; JavaScript's exp, log and log1p happened to agree with numpy's on every evaluation). The assertion
   * allows 1e-12 relative, since an ulp in exp may differ between engines. */
  test('fitTemperature: the lab\'s bounded minimum on its validation logits', () => {
    const fit = ref.temperature_fit;
    expect(fit.logits.length).toBe(72);
    expect(Math.abs(fitTemperature(fit.logits, fit.labels) / fit.temperature - 1)).toBeLessThan(1e-12);
  });
});

describe('chords: names and symbolic ranking (chords.py rank_notes, rank.py notes)', () => {
  test('240 keys in the lab\'s order, the first 24 major and minor, masks equal to the C tables', async () => {
    expect(Array.from({ length: 240 }, (_, i) => chordName(i))).toEqual(ref.names);
    expect(QUALITIES.map((q) => CHORDS[q])).toEqual(QUALITIES.map((_, i) => ref.masks[12 * i].map((p: number) => p)));
    const masks = await internals.masks();
    expect(masks.map((m) => [...Array(12).keys()].filter((p) => m & (1 << p)))).toEqual(ref.masks);
    expect(new Set(ref.names.slice(0, 24).map((n: string) => n.split(':')[1]))).toEqual(new Set(['maj', 'min']));
    expect(NAMES.length).toBe(12);
    expect(() => chordName(240)).toThrow(RangeError);
  });

  test('pitch classes as pitch_class: octaves, accidentals, case', () => {
    for (const [note, pc] of Object.entries(ref.pitch_classes as Record<string, number>)) expect({ note, pc: pitchClass(note) }).toEqual({ note, pc });
    expect(pitchClass('Db4')).toBe(pitchClass('C#3'));
    expect(pitchClass('B#')).toBe(0);
    for (const bad of ['H', 'C$', '', 'C#x', '4C']) expect(() => pitchClass(bad)).toThrow(`Invalid pitch: ${bad}`);
  });

  test('rankNotes equals rank.py notes on every recorded case', () => {
    for (const { case: c, output } of ref.notes)
      expect({ c, got: rankNotes(c.notes, { bass: c.bass, root: c.root, complete: c.complete, palette: c.palette }) }).toEqual({ c, got: output });
  });

  test("the lab's test_chords.py: a single E ties six triads, C6 and Am7/C tie, an explicit root decides", () => {
    const single = rankNotes(['E'], { palette: 24 });
    const zero = [...single.choices.filter((c) => c.score === 0).map((c) => c.chord), ...single.equally_scored_at_cutoff];
    expect(new Set(zero)).toEqual(new Set(['C:maj', 'A:maj', 'E:maj', 'Db:min', 'A:min', 'E:min']));
    const equal = rankNotes(['C3', 'E', 'G', 'A'], { bass: 'C', complete: true });
    const top = equal.choices[0]!.score;
    expect(new Set(equal.choices.filter((c) => c.score === top).map((c) => c.chord))).toEqual(new Set(['C:maj6', 'A:min7/C']));
    expect(rankNotes(['C', 'E', 'G', 'A'], { bass: 'C', root: 'A', complete: true }).choices[0]!.chord).toBe('A:min7/C');
  });

  test('rankNotes takes MIDI numbers as sung_notes returns them: C4 E4 G4 over a C3 bass ranks like the names', () => {
    expect(rankNotes([60, 64, 67, 48], { bass: 48 })).toEqual(rankNotes(['C4', 'E4', 'G4', 'C3'], { bass: 'C3' }));
    expect(rankNotes([60, 64, 67], { bass: 48 }).choices[0]!.chord).toBe('C:maj');
    expect(rankNotes([64], { bass: null, palette: 24 })).toEqual(rankNotes(['E'], { palette: 24 }));
    expect(pitchClass(-1)).toBe(11);
    expect(() => rankNotes([60.5])).toThrow('Invalid pitch: 60.5');
  });

  test('rankNotes errors: no notes, a bad note, root or palette', () => {
    expect(() => rankNotes([])).toThrow('Provide at least one note');
    expect(() => rankNotes(['C', 'X'])).toThrow('Invalid pitch: X');
    expect(() => rankNotes(['C'], { root: 'Q' })).toThrow('Invalid pitch: Q');
    expect(() => rankNotes(['C'], { palette: 48 as 24 })).toThrow(RangeError);
  });
});

describe('chords: analytic behavior', () => {
  test('a harmonic C major triad over a C bass ranks C:maj first on every engine; A minor ranks A:min first', async () => {
    for (const rate of [44100, 48000, 22050]) {
      const c = { sampleRate: rate, channels: [tones([48, 60, 64, 67], rate)] };
      for (const engine of ENGINES) {
        const r = await rankAudio(c, { engine });
        expect({ rate, engine, top: r.choices[0]?.chord, bass: 'bass_hint' in r && r.bass_hint }).toEqual({ rate, engine, top: 'C:maj', bass: 'C' });
      }
      const a = await rankAudio({ sampleRate: rate, channels: [tones([45, 57, 60, 64], rate)] }, { palette: 24 });
      expect({ rate, top: a.choices[0]?.chord }).toEqual({ rate, top: 'A:min' });
    }
  });

  // requested 2026-12-07: "simple chords", D:7 and D:7add9 read as D:maj
  test('simpleChord: sevenths, sixths and ninths read as their triad, the diminished sevenths as dim', () => {
    expect(['D:7', 'D:9', 'D:maj7', 'D:add9', 'D:maj6', 'D:maj9'].map(simpleChord)).toEqual(Array(6).fill('D:maj'));
    expect(['B:min7', 'B:min9', 'B:minmaj7', 'B:madd9', 'B:min6'].map(simpleChord)).toEqual(Array(5).fill('B:min'));
    expect(['F:hdim7', 'F:dim7', 'F:dim'].map(simpleChord)).toEqual(Array(3).fill('F:dim'));
    expect(['G:maj', 'G:min', 'G:5', 'G:sus2', 'G:sus4', 'G:aug'].map(simpleChord)).toEqual(['G:maj', 'G:min', 'G:5', 'G:sus2', 'G:sus4', 'G:aug']);
    expect(() => simpleChord('D:13')).toThrow(RangeError);
  });

  test('simple: five distinct base forms, each with the place and score of its best chord', async () => {
    // D F# A C E: a D7add9 (D:9)
    const x = { sampleRate: 48000, channels: [tones([38, 50, 54, 57, 60, 64], 48000)] };
    for (const engine of ENGINES) {
      const full = await rankAudio(x, { engine }), simple = await rankAudio(x, { engine, simple: true });
      const names = simple.choices.map((c) => c.chord);
      expect(names.length).toBe(5);
      expect(new Set(names).size).toBe(5);
      expect(names.every((n) => simpleChord(n) === n)).toBe(true);
      expect(names[0]).toBe(simpleChord(full.choices[0]!.chord));
      expect(simple.choices[0]!.score).toBe(full.choices[0]!.score);
      // every chord of the full top five that reduces to a base form scores no higher than that form
      for (const c of full.choices) {
        const form = simple.choices.find((s) => s.chord === simpleChord(c.chord));
        if (form) expect(form.score).toBeGreaterThanOrEqual(c.score);
      }
    }
  });

  test('silence: empty, all zero and below 1e-7 peak; no pitch evidence from zero note activations', async () => {
    expect(await rankAudio({ sampleRate: 44100, channels: [new Float32Array(0)] })).toEqual({ status: 'silence', choices: [] });
    expect(await rankAudio({ sampleRate: 48000, channels: [new Float32Array(48000)] })).toEqual({ status: 'silence', choices: [] });
    const quiet = tones([60, 64, 67], 22050).map((v) => v * 1e-7);
    expect(await rankAudio({ sampleRate: 22050, channels: [quiet] })).toEqual({ status: 'silence', choices: [] });
    expect(await rankWithProfile(fender, { sampleRate: 22050, channels: [new Float32Array(100)] })).toEqual({ status: 'silence', choices: [] });
    const zero = await spectral(new Float32Array(512));
    for (const e of ENGINES) expect(zero[e]).toEqual(ref.silence_spectral[e]);
    const none = Array.from({ length: 2 }, () => ({ activation: new Float64Array(88), rms: 0.1 }));
    expect(await rankActivations(none)).toEqual({ status: 'no_pitch_evidence', choices: [] });
  });

  // Reported 2026-12-07: the live card ranked a microphone's noise floor as chords; a gesture below minLevel is silence.
  test('a gesture whose loudest 10 ms stays below minLevel (default -50 dBFS) ranks as silence', async () => {
    const c = tones([48, 60, 64, 67], 22050);
    let top = 0;
    for (let at = 0; at < c.length; at += 220) {
      let e = 0;
      for (let i = at; i < Math.min(c.length, at + 220); i++) e += c[i]! ** 2;
      top = Math.max(top, e / Math.min(220, c.length - at));
    }
    const at = (db: number) => c.map((v) => v * 10 ** ((db - 10 * Math.log10(top)) / 20));
    for (const engine of ['chroma', 'basic-pitch'] as const) {
      expect(await rankAudio({ sampleRate: 22050, channels: [at(-60)] }, { engine })).toEqual({ status: 'silence', choices: [] });
      expect({ engine, top: (await rankAudio({ sampleRate: 22050, channels: [at(-40)] }, { engine })).choices[0]?.chord }).toEqual({ engine, top: 'C:maj' });
      expect({ engine, top: (await rankAudio({ sampleRate: 22050, channels: [at(-60)] }, { engine, minLevel: -Infinity })).choices[0]?.chord }).toEqual({ engine, top: 'C:maj' });
    }
    expect(await rankAudio({ sampleRate: 22050, channels: [at(-40)] }, { engine: 'chroma', minLevel: -30 })).toEqual({ status: 'silence', choices: [] });
    await expect(rankAudio({ sampleRate: 22050, channels: [c] }, { minLevel: NaN })).rejects.toThrow(RangeError);
  });

  test('stereo averages its channels in float32 as numpy does; equal channels rank as mono', async () => {
    const left = cMajor.channels[0]!, right = left.map((v) => -0.5 * v);
    const stereo = await toAnalysisRate({ sampleRate: 44100, channels: [left, right] });
    const mixed = left.map((v, i) => Math.fround(v + right[i]!) / 2);
    expect(sha256(stereo)).toBe(sha256(await toAnalysisRate({ sampleRate: 44100, channels: [mixed] })));
    expect(await rankAudio({ sampleRate: 44100, channels: [left, left] })).toEqual(await rankAudio(cMajor));
  });
});

describe('chords: ChordGesture', () => {
  /** Block sizes from 1 sample to past the input buffer (16,384), drawn from an LCG. */
  function splits(n: number, seed: number): number[] {
    const sizes: number[] = [];
    let s = seed;
    for (let at = 0; at < n;) {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      const size = Math.min(n - at, [1, 7, 128, 441, 4096, 16384, 20000][s % 7]!);
      sizes.push(size);
      at += size;
    }
    return sizes;
  }

  test('any block split ranks as rankAudio on the concatenation, at 44.1, 48 and 22.05 kHz', async () => {
    const takes: Recording[] = [cMajor, { sampleRate: 48000, channels: [tones([43, 59, 62, 67], 48000)] }, { sampleRate: 22050, channels: [tones([50, 62, 65, 69], 22050)] }];
    for (const take of takes) {
      const pcm = take.channels[0]!;
      for (const options of [{}, { first: true, engine: 'nnls' as const, palette: 24 as const }]) {
        const whole = await rankAudio(take, options);
        for (const seed of [1, 2, 3]) {
          const g = await ChordGesture.open({ sampleRate: take.sampleRate, ...options });
          let at = 0;
          for (const size of splits(pcm.length, seed)) g.push(pcm.subarray(at, (at += size)));
          expect({ rate: take.sampleRate, seed, ranking: g.finish() }).toEqual({ rate: take.sampleRate, seed, ranking: whole });
        }
      }
    }
  });

  test('a block with a non-finite sample is refused whole, and the gesture goes on', async () => {
    const pcm = cMajor.channels[0]!;
    const g = await ChordGesture.open({ sampleRate: 44100 });
    g.push(pcm.subarray(0, 50000));
    const long = pcm.slice(50000, 90000), short = pcm.slice(50000, 50100);
    long[39000] = NaN;
    short[5] = Infinity;
    expect(() => g.push(long)).toThrow('PCM must be finite');
    expect(() => g.push(short)).toThrow('PCM must be finite');
    g.push(pcm.subarray(50000));
    expect(g.finish()).toEqual(await rankAudio(cMajor));
  });

  test('channel blocks, concurrent gestures, and finished gestures refuse more audio', async () => {
    const pcm = cMajor.channels[0]!;
    const a = await ChordGesture.open({ sampleRate: 44100, channels: 2 }), b = await ChordGesture.open({ sampleRate: 44100 });
    for (let at = 0; at < pcm.length; at += 10000) {
      const block = pcm.subarray(at, at + 10000);
      a.push([block, block]);
      b.push(block);
    }
    const want = await rankAudio(cMajor);
    expect(a.finish()).toEqual(want);
    expect(b.finish()).toEqual(want);
    expect(() => a.push(pcm)).toThrow('already finished');
    expect(() => a.finish()).toThrow('already finished');
    const c = await ChordGesture.open({ sampleRate: 44100, channels: 2 });
    expect(() => c.push(pcm)).toThrow('Expected 2 channels');
    expect(c.finish()).toEqual({ status: 'silence', choices: [] });
  });
});

describe('chords: profile fitting', () => {
  test('learnProfile on synthetic triads: one template per take, a temperature in [e^-7, 1], the played label first', async () => {
    const take = (label: number, octave: number): { label: string; recording: Recording } => {
      const root = label % 12, third = label < 12 ? 4 : 3;
      const notes = [36 + root, 48 + 12 * octave + root, 48 + 12 * octave + root + third, 48 + 12 * octave + root + 7];
      return { label: chordName(label), recording: { sampleRate: 22050, channels: [tones(notes, 22050, 0.8, 0.05)] } };
    };
    const labels = Array.from({ length: 24 }, (_, i) => i);
    const profile = await learnProfile({ templates: labels.map((l) => take(l, 0)), validation: labels.map((l) => take(l, 1)) });
    expect(profile.templates.map((t) => t.length)).toEqual(labels.map(() => 1));
    expect(profile.templates.flat().every((v) => v.length === 36 && Math.abs(Math.hypot(...v) - 1) < 1e-12)).toBe(true);
    expect(profile.temperature).toBeGreaterThanOrEqual(Math.exp(-7));
    expect(profile.temperature).toBeLessThanOrEqual(1);
    const restored = JSON.parse(JSON.stringify(profile)) as ChordProfile;
    for (const l of [0, 7, 21]) {
      const r = await rankWithProfile(restored, take(l, 1).recording);
      expect('choices' in r && r.choices[0]?.chord).toBe(chordName(l));
    }
  });

  test('errors: missing labels, bad labels, invalid profiles, wrong slice shapes, bad rates and options', async () => {
    const rec = { sampleRate: 22050, channels: [tones([60, 64, 67], 22050, 0.6)] };
    await expect(learnProfile({ templates: [{ label: 'C:maj', recording: rec }], validation: [{ label: 'C:maj', recording: rec }] })).rejects.toThrow('No template take for Db:maj');
    await expect(learnProfile({ templates: [{ label: 'C:7', recording: rec }], validation: [{ label: 'C:maj', recording: rec }] })).rejects.toThrow('major or minor');
    await expect(learnProfile({ templates: [], validation: [] })).rejects.toThrow(RangeError);
    await expect(rankWithProfile({ templates: [], temperature: 1 }, rec)).rejects.toThrow('Invalid chord profile');
    await expect(rankWithProfile({ ...fender, temperature: 0 }, rec)).rejects.toThrow('Invalid chord profile');
    await expect(rankActivations([{ activation: new Float64Array(87), rms: 1 }])).rejects.toThrow('88 note activations');
    await expect(rankActivations([])).rejects.toThrow('1-5 slices');
    await expect(rankActivations([{ activation: new Float64Array(88).fill(NaN), rms: 1 }])).rejects.toThrow('finite');
    await expect(rankAudio({ sampleRate: 44100.5, channels: [new Float32Array(10)] })).rejects.toThrow('Sample rate');
    await expect(rankAudio({ sampleRate: 7999, channels: [new Float32Array(10)] })).rejects.toThrow('Sample rate');
    await expect(rankAudio({ sampleRate: 44100, channels: [] })).rejects.toThrow(TypeError);
    await expect(rankAudio({ sampleRate: 44100, channels: [new Float32Array(10), new Float32Array(9)] })).rejects.toThrow(TypeError);
    await expect(rankAudio(rec, { engine: 'bogus' as 'nnls' })).rejects.toThrow('Unknown engine');
    await expect(rankAudio(rec, { palette: 12 as 24 })).rejects.toThrow('palette');
    await expect(rankAudio({ sampleRate: 22050, channels: [new Float32Array([0, NaN])] })).rejects.toThrow('finite');
    await expect(analyze(new Float32Array(0))).rejects.toThrow('Empty gesture');
    await expect(spectral(new Float32Array([0, Infinity]))).rejects.toThrow('finite');
    expect((await spectral(new Float32Array(16))).fusion).toEqual(ref.silence_spectral.fusion);
    await expect(ChordGesture.open({ sampleRate: 1000 })).rejects.toThrow('Sample rate');
    expect(() => fitTemperature([[0, 1]], [])).toThrow(RangeError);
  });
});
