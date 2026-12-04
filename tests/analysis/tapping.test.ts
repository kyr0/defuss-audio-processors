import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import * as tapping from '../../src/analysis/tapping.ts';
import {
  checkProfile, detectTaps, groupTaps, learnDistractors, learnTaps, measureRoom, quantizeKicks, refineCountIn, TapDetector,
  TapSpectrum, type RoomProfile, type Tap, type TapProfile,
} from '../../src/analysis/tapping.ts';
import { evaluate, tapRow, type Evaluation, type TapRow } from './tapping/evaluate.mjs';
import { calibration, cut, grain, marks, match, rate, rng, scaleRms, scene, wav } from './tapping/scenes.mjs';

const fixtures = new URL('../fixtures/analysis/tapping/', import.meta.url);
/** The original's taps and profiles on every case, recorded by scripts/tapping-reference.mjs (provenance inside). */
const reference = JSON.parse(readFileSync(new URL('reference.json', fixtures), 'utf8')) as {
  results: Evaluation['results'];
  errors: Record<string, string>;
  profiles: Record<string, Record<string, unknown>>;
  cases: Record<string, { profile: string; taps: TapRow[] }>;
};
const port = { ...tapping, spectrum: (r: number) => TapSpectrum.open(r) };
let evaluation: ReturnType<typeof evaluate> | undefined;
const run = () => (evaluation ??= evaluate(port));

/** Tolerances on the reported numbers, from one measured cause: the band powers come from PFFFT, the original's from
 * its own radix-2 float FFT, so they differ in float rounding (relative 1e-7 of a band's strongest bin). Measured
 * maxima over all 1,817 taps (2026-12-05): 2.5e-6 dB SNR, 2.3e-8 similarity, 3.6e-6 dB low/high ratio. Frames,
 * reported frames and velocities have no tolerance. */
const TOL = { db: 1e-5, similarity: 1e-7 };
/** Profiles: dB fields within 1e-4 dB (measured 6e-7 relative of spreads near 3 dB), template components within 1e-5
 * (measured 1.2e-6); counts, the fast floor (a time-domain quantity, bit for bit) and the roll model exact. */
const PROFILE_TOL: Record<string, number> = {
  floorDb: 1e-4, spreadDb: 1e-4, bandSnrDb: 1e-4, minSnrDb: 1e-4, softDb: 1e-4, firmDb: 1e-4,
  similarityFloor: 1e-5, templates: 1e-5, distractors: 1e-5,
};

function expectTaps(name: string, mine: TapRow[], original: TapRow[]): void {
  expect({ name, taps: mine.map((t) => t.slice(0, 3)) }).toEqual({ name, taps: original.map((t) => t.slice(0, 3)) });
  original.forEach((t, i) => {
    const m = mine[i]!;
    expect(Math.abs(m[3] - t[3])).toBeLessThanOrEqual(TOL.db);
    if (t[4] === null) expect(m[4]).toBeNull();
    else expect(Math.abs(m[4]! - t[4])).toBeLessThanOrEqual(TOL.similarity);
    expect(Math.abs(m[5] - t[5])).toBeLessThanOrEqual(TOL.db);
  });
}

function expectProfile(name: string, mine: object, original: Record<string, unknown>): void {
  const plain = JSON.parse(JSON.stringify(mine)) as Record<string, unknown>;
  expect({ name, keys: Object.keys(plain).sort() }).toEqual({ name, keys: Object.keys(original).sort() });
  for (const [key, value] of Object.entries(original)) {
    const tol = PROFILE_TOL[key];
    if (tol === undefined) expect({ name, key, value: plain[key] }).toEqual({ name, key, value });
    else {
      const a = [plain[key]].flat(2) as number[], b = [value].flat(2) as number[];
      expect(a.length).toBe(b.length);
      a.forEach((x, i) => expect(Math.abs(x - b[i]!)).toBeLessThanOrEqual(tol));
    }
  }
}

describe('tapping: equivalence with the original (tests/fixtures/analysis/tapping/reference.json)', () => {
  const groups = [
    ['563819-original', 'composite takes, held-out takes and background of Churrumaki\'s desk strikes'],
    ['563819-highpass', 'the same strikes high-passed at 880 Hz'],
    ['180623-original', 'composite takes, held-out takes and background of pjboyd\'s strikes'],
    ['180623-highpass', 'the same strikes high-passed at 880 Hz'],
    ['563819-suffix', 'the untouched natural suffix of 563819'],
    ['440172', 'a second performer\'s natural suffix'],
    ['678902', 'natural finger rolls'],
    ['split', 'the original\'s block-size scene and its cut tail'],
    ['quiet', 'fan noise only'],
    ['rates', 'synthetic taps at 16, 24, 44.1, 48 and 96 kHz'],
  ] as const;
  for (const [group, what] of groups)
    test(`${group} (${what}): the same taps, frame for frame`, async () => {
      const { cases } = await run();
      const names = Object.keys(reference.cases).filter((n) => n.split('/')[0] === group);
      expect(names.length).toBeGreaterThan(0);
      for (const name of names) {
        expect(cases[name]?.profile).toBe(reference.cases[name]!.profile);
        expectTaps(name, cases[name]!.taps, reference.cases[name]!.taps);
      }
    });

  test('every profile the calibration learns equals the original\'s within the FFT tolerance', async () => {
    const { profiles } = await run();
    const names = Object.keys(reference.profiles).filter((n) => n !== 'example');
    expect(Object.keys(profiles).sort()).toEqual(names.sort());
    for (const name of names) expectProfile(name, profiles[name]!, reference.profiles[name]!);
  });

  test('the evaluation tables are the original\'s: totals, groups, tempo, kick steps, natural takes, background', async () => {
    const { results, errors } = await run();
    expect(results).toEqual(reference.results);
    expect(errors).toEqual(reference.errors);
    expect(results.totals.calibrated).toMatchObject({ tp: 397, fp: 3, fn: 3 });
  });

  test('a profile the original saved loads, and its example take gives the original\'s taps and kick steps', async () => {
    const profile = JSON.parse(readFileSync(new URL('../../input/tap-example-profile.json', import.meta.url), 'utf8')) as TapProfile;
    const bytes = readFileSync(new URL('../../input/tap-example.wav', import.meta.url));
    const pcm = Float32Array.from({ length: bytes.readUInt32LE(40) / 2 }, (_, i) => bytes.readInt16LE(44 + 2 * i) / 32768);
    expectProfile('example', profile, reference.profiles.example!);
    const taps = await detectTaps(pcm, profile);
    expectTaps('example', taps.map(tapRow), reference.cases.example!.taps);
    // The original's test: the count-in and six kicks at sixteenth steps 0, 3, 6, 8, 11 and 14.
    const clock = refineCountIn(taps.slice(0, 4).map((t) => t.time), taps.slice(4))!;
    expect(quantizeKicks(taps.slice(4), clock).map((k) => k.step)).toEqual([0, 3, 6, 8, 11, 14]);
  });
});

// The scene of the original's unit tests.
const ambient = scaleRms(wav('709869'), 0.0026), raw = wav('563819');
const waves = marks['563819']!.map((t) => grain(raw, t));
const room = await measureRoom(cut(ambient, 0, 2.4), rate);
const trained = await learnTaps(room, calibration(ambient, waves.slice(0, 3)));

describe('tapping: band powers', () => {
  /** Steady-state power gain of the 18 Hz DC blocker y = x - d, d += a (x - d), at `hz`. */
  const blocker = (hz: number, r: number) => {
    const a = Math.fround((2 * Math.PI * 18) / r), w = (2 * Math.PI * hz) / r, c = 1 - a;
    // |(1 - a)(1 - e^-jw)|^2 / |1 - c e^-jw|^2
    return (c * c * (2 - 2 * Math.cos(w))) / (1 + c * c - 2 * c * Math.cos(w));
  };
  /** The features of the last hop of one second of `x`. */
  const last = async (x: Float32Array, r: number) => {
    const s = await TapSpectrum.open(r);
    let f = new Float32Array(0);
    s.push(x, (_, features) => (f = features.slice()));
    return { f, s };
  };
  const tone = (r: number, hz: number, amplitude: number) => Float32Array.from({ length: r }, (_, i) => amplitude * Math.sin((2 * Math.PI * hz * i) / r));

  test('window and hop follow the original\'s formulas at the size changes and common rates', async () => {
    // 2^round(log2(0.042667 rate)) changes between 16,970 and 16,971 Hz, 33,940 and 33,941 Hz, 67,881 and 67,882 Hz.
    for (const r of [16000, 16969, 16970, 16971, 22050, 24000, 33940, 33941, 33942, 44100, 48000, 67881, 67882, 67883, 88200, 96000]) {
      const s = await TapSpectrum.open(r);
      expect([r, s.size, s.hop]).toEqual([r, 2 ** Math.round(Math.log2(r * 0.042667)), Math.round(r / 250)]);
    }
    await expect(TapSpectrum.open(15999)).rejects.toThrow(/16000–96000/);
    await expect(TapSpectrum.open(48000.5)).rejects.toThrow(/16000–96000/);
  });

  test('a sine on a bin centre reads A^2 / 2 in its band at every supported window size, and nothing elsewhere', async () => {
    for (const [r, n] of [[16000, 512], [24000, 1024], [44100, 2048], [48000, 2048], [96000, 4096]] as const) {
      const bin = Math.round(700 / (r / n)), hz = (bin * r) / n, amplitude = 0.5;
      const { f, s } = await last(tone(r, hz, amplitude), r);
      expect(s.size).toBe(n);
      expect(s.hop).toBe(Math.round(r / 250));
      const expected = (amplitude ** 2 / 2) * blocker(hz, r);
      expect(Math.abs(f[4]! / expected - 1)).toBeLessThan(1e-5);
      for (const b of [0, 1, 2, 3, 5, 6]) expect(f[b]! / expected).toBeLessThan(1e-9);
    }
  });

  test('an edge bin splits its power between the two bands by the overlapping fraction', async () => {
    // At 24 kHz bins are 23.4375 Hz wide; bin 19 (445.3 Hz) spans 433.6-457.0 Hz, 0.7 of it below the 450 Hz edge.
    // A periodic-Hann sine on bin 19 puts 2/3 of its power there and 1/6 in each neighbor, both inside one band.
    const hz = 19 * 23.4375, { f } = await last(tone(24000, hz, 0.25), 24000), power = (0.25 ** 2 / 2) * blocker(hz, 24000);
    expect(Math.abs(f[3]! / (power * (1 / 6 + (2 / 3) * 0.7)) - 1)).toBeLessThan(1e-5);
    expect(Math.abs(f[4]! / (power * ((2 / 3) * 0.3 + 1 / 6)) - 1)).toBeLessThan(1e-5);
  });

  test('the top band ends at the Nyquist frequency below 20 kHz rates: a 7 kHz tone at 16 kHz reads in it', async () => {
    const hz = 224 * 31.25, { f } = await last(tone(16000, hz, 0.5), 16000);
    expect(Math.abs(f[6]! / ((0.5 ** 2 / 2) * blocker(hz, 16000)) - 1)).toBeLessThan(1e-5);
  });

  test('quarter energies, clip count and peak equal a float32 replay of the original\'s per-sample loop, bit for bit', async () => {
    const r = 44100, hop = Math.round(r / 250), x = scaleRms(cut(raw, 1.5, 3.5), 0.02);
    x[1000] = 0.99; // a clipped sample
    x[1001] = -1;
    const rows: number[][] = [];
    (await TapSpectrum.open(r)).push(x, (_, f) => rows.push(Array.from(f.subarray(7))));
    const a = Math.fround((2 * Math.PI * 18) / r), limit = Math.fround(0.985);
    let dc = 0;
    rows.forEach((row, h) => {
      const q = [0, 0, 0, 0], counts = [0, 0, 0, 0];
      let clips = 0, peak = 0;
      for (let i = 0; i < hop; i++) {
        const v = x[h * hop + i]!;
        if (v > limit || v < -limit) clips++;
        dc = Math.fround(dc + Math.fround(a * Math.fround(v - dc)));
        const y = Math.fround(v - dc), k = Math.floor((4 * i) / hop);
        q[k] = Math.fround(q[k]! + Math.fround(y * y));
        counts[k]!++;
        peak = Math.max(peak, Math.abs(y));
      }
      expect(row).toEqual([...q.map((e, k) => Math.fround(e / counts[k]!)), clips, peak]);
    });
    expect(rows.length).toBe(Math.floor(x.length / hop));
    expect(rows.reduce((n, row) => n + row[4]!, 0)).toBe(2);
  });
});

describe('tapping: profiles and calibration errors', () => {
  test('the original\'s profile checks reject each malformed field', async () => {
    const bad: [string, object, RegExp][] = [
      ['version', { ...room, version: 2 }, /room calibration/],
      ['rate', { ...room, sampleRate: 8000 }, /room calibration/],
      ['floor', { ...room, floorDb: room.floorDb.slice(1) }, /room calibration/],
      ['spread', { ...room, spreadDb: room.spreadDb.map(() => 0.1) }, /room calibration/],
      ['fast floor', { ...room, fastFloor: -1 }, /room calibration/],
      ['room seconds', { ...room, roomSeconds: 0.5 }, /room calibration/],
      ['roll', { ...trained, roll: { gapSeconds: 0.3, spanSeconds: 0.1, examples: 3 } }, /gesture/],
      ['distractors', { ...trained, distractors: [[1, 1, 1, 1, 1, 1, 1]] }, /distractor/],
      ['templates', { ...trained, templates: [[]] }, /tap calibration/],
      ['two templates', { ...trained, templates: trained.templates.slice(0, 2) }, /tap calibration/],
      ['levels', { ...trained, firmDb: trained.softDb }, /tap calibration/],
    ];
    for (const [, profile, message] of bad) {
      expect(() => checkProfile(profile as TapProfile)).toThrow(message);
      await expect(TapDetector.open(profile as TapProfile)).rejects.toThrow(/Invalid/);
    }
    expect(() => checkProfile(JSON.parse(JSON.stringify(trained)))).not.toThrow();
  });

  test('a profile survives JSON, and a detector keeps its own copy', async () => {
    expect(trained.floorDb.length).toBe(7);
    expect(trained.bandSnrDb.length).toBe(7);
    expect(trained.templates.length).toBeGreaterThanOrEqual(3);
    const copy = JSON.parse(JSON.stringify(trained)) as TapProfile;
    const d = await TapDetector.open(copy);
    copy.minSnrDb = 80;
    expect(d.frame).toBe(0);
    expect(d.sampleRate).toBe(rate);
    const take = scene(ambient, waves.slice(3), 113, 903, [0, 3, 6, 9, 12, 15], 2).pcm;
    expect([...d.push(take), ...d.finish()]).toEqual(await detectTaps(take, trained));
  });

  test('room calibration rejects short, silent and clipped recordings and unsupported rates', async () => {
    await expect(measureRoom(new Float32Array(rate / 2), rate)).rejects.toThrow(/one second/);
    await expect(measureRoom(new Float32Array(rate * 2), rate)).rejects.toThrow(/silent/);
    await expect(measureRoom(new Float32Array(rate * 2).fill(1), rate)).rejects.toThrow(/clipped|silent/);
    const loud = scaleRms(cut(ambient, 0, 2), 0.3);
    for (let i = 0; i < loud.length; i += 500) loud[i] = 1; // 0.2% of the samples clip
    await expect(measureRoom(loud, rate)).rejects.toThrow(/clipped/);
    await expect(measureRoom(new Float32Array(16000), 12000)).rejects.toThrow(/16000–96000/);
    await expect(measureRoom(new Float32Array(200000), 100000)).rejects.toThrow(/16000–96000/);
  });

  test('tap calibration rejects too few, silent, inconsistent and clipped examples', async () => {
    await expect(learnTaps(room, [cut(raw, 0, 0.2)])).rejects.toThrow(/3–32/);
    await expect(learnTaps(room, Array(33).fill(cut(raw, 0, 0.2)))).rejects.toThrow(/3–32/);
    await expect(learnTaps(room, Array(8).fill(new Float32Array(rate / 2)))).rejects.toThrow(/three/);
    // Clear taps of four unrelated colors: each is an observation, none resembles another.
    const color = (hz: number) => {
      const clip = cut(ambient, 2, 2.5);
      for (let i = 0; i < 2400; i++) clip[4320 + i]! += 0.3 * Math.sin((2 * Math.PI * hz * i) / rate) * Math.exp(-i / 400);
      return clip;
    };
    await expect(learnTaps(room, [40, 300, 2000, 6000].map(color))).rejects.toThrow(/inconsistent/);
    const clipped = calibration(ambient, waves.slice(0, 3)).map((c) => c.map((v) => Math.max(-1, Math.min(1, 40 * v))));
    await expect(learnTaps(room, clipped)).rejects.toThrow(/three/);
    // A clip shorter than 80 ms is skipped, not an error, when the others suffice.
    const enough = await learnTaps(room, [...calibration(ambient, waves.slice(0, 3)), new Float32Array(100)]);
    expect(enough.acceptedTaps).toBe(8);
  });

  test('distractors need a tap profile and three clear examples, and are refused when they overlap the taps', async () => {
    const keys = scaleRms(wav('215744'), 0.019), examples = Array.from({ length: 8 }, (_, i) => cut(keys, i * 0.5, (i + 1) * 0.5));
    await expect(learnDistractors(room as TapProfile, examples)).rejects.toThrow(/Learn your taps/);
    await expect(learnDistractors(trained, Array(4).fill(cut(ambient, 2, 2.5)))).rejects.toThrow(/three clear examples/);
    await expect(learnDistractors(trained, calibration(ambient, waves.slice(0, 3)))).rejects.toThrow(/overlap/);
    const p = await learnDistractors(trained, examples);
    expect(p.distractors!.length).toBeGreaterThanOrEqual(3);
    expect(trained.distractors).toBeUndefined();
    expect((await TapDetector.open(p)).sampleRate).toBe(rate);
  });
});

describe('tapping: streaming', () => {
  const take = scene(ambient, waves.slice(3), 113, 903, [0, 3, 6, 9, 12, 15], 2);

  test('any block sizes give the taps of one whole call, including the last contact, and the sample clock counts them', async () => {
    const expected = await detectTaps(take.pcm, trained);
    expect(match(take.times, expected.map((t) => t.time)).tp).toBeGreaterThanOrEqual(take.times.length - 1);
    const rand = rng(77);
    // The original's 1 to 271 samples, single samples, the Wasm input buffer's 4,096 and beyond, and random sizes.
    const plans: ((i: number) => number)[] = [(i) => 1 + (i % 271), () => 1, () => 4096, () => 4097, () => 10000, () => 1 + Math.floor(rand() * 9000)];
    for (const size of plans) {
      const d = await TapDetector.open(trained), found: Tap[] = [];
      for (let i = 0; i < take.pcm.length; ) {
        const n = size(i);
        found.push(...d.push(take.pcm.subarray(i, i + n)));
        i += n;
      }
      found.push(...d.finish());
      expect(found).toEqual(expected);
      expect(d.frame).toBe(take.pcm.length);
      expect(d.finish()).toEqual([]);
      expect(() => d.push(new Float32Array(2))).toThrow(/finished/);
    }
  });

  test('a contact 18 ms before the end of the input is still reported by finish()', async () => {
    const end = Math.round((take.times.at(-1)! + 0.018) * rate);
    const tail = await detectTaps(take.pcm.subarray(0, end), trained);
    expect(Math.abs(tail.at(-1)!.time - take.times.at(-1)!)).toBeLessThan(0.025);
  });

  test('a block with a non-finite sample is refused before any of it is used, small or larger than the buffer', async () => {
    const expected = await detectTaps(take.pcm, trained);
    for (const length of [100, 20000]) {
      const d = await TapDetector.open(trained), poisoned = take.pcm.slice(0, length);
      poisoned[length - 1] = Number.NaN;
      expect(() => d.push(poisoned)).toThrow(/finite/);
      poisoned[length - 1] = Number.POSITIVE_INFINITY;
      expect(() => d.push(poisoned)).toThrow(/finite/);
      expect(d.frame).toBe(0);
      expect([...d.push(take.pcm), ...d.finish()]).toEqual(expected);
    }
    await expect(detectTaps([0, 1] as unknown as Float32Array, trained)).rejects.toThrow(TypeError);
  });

  test('a TapSpectrum reports each hop once, at its end, whatever the block sizes', async () => {
    const whole: number[] = [], split: number[] = [];
    const a = await TapSpectrum.open(rate), b = await TapSpectrum.open(rate);
    a.push(take.pcm, (end, f) => whole.push(end, ...f));
    for (let i = 0; i < take.pcm.length; i += 777) b.push(take.pcm.subarray(i, i + 777), (end, f) => split.push(end, ...f));
    expect(split).toEqual(whole);
    expect(a.frame).toBe(Math.floor(take.pcm.length / a.hop) * a.hop);
  });
});

describe('tapping: the original\'s detector tests', () => {
  test('seven bands and backtracking date synthetic taps within 9 ms at 16, 24, 44.1, 48 and 96 kHz', async () => {
    const { cases } = await run();
    for (const fs of [16000, 24000, 44100, 48000, 96000]) {
      const taps = cases[`rates/${fs}`]!.taps;
      expect(taps.length).toBe(3);
      [0.2, 0.69, 1.08].forEach((t, i) => {
        expect(Math.abs(taps[i]![0] / fs - t)).toBeLessThan(0.009);
        expect(taps[i]![1]).toBeGreaterThan(taps[i]![0]);
      });
    }
  });

  test('an untouched tabletop performance yields its four held-out contacts; fan noise alone stays quiet', async () => {
    const floor = await measureRoom(cut(raw, 0.35, 1.56), rate);
    const p = await learnTaps(floor, marks['563819']!.slice(0, 3).map((t) => cut(raw, t - 0.2, t + 0.25)));
    const out = await detectTaps(cut(raw, 4.2, raw.length / rate), p);
    expect(match(marks['563819']!.slice(3).map((t) => t - 4.2), out.map((e) => e.time)).tp).toBe(4);
    expect(out.length).toBe(4);
    expect((await detectTaps(cut(ambient, 3, 10), trained)).length).toBe(0);
  });

  test('one learned multi-finger roll can mean one kick while every raw contact remains available', async () => {
    const x = wav('678902'), g = marks['678902_groups'];
    const quiet = [[0.65, 1.28], [1.8, 2.5], [2.92, 3.76]].flatMap(([a, b]) => Array.from(cut(x, a!, b!)));
    const floor = await measureRoom(Float32Array.from(quiet), rate);
    const calibrated = await learnTaps(floor, g.slice(0, 3).map(([a, b]) => cut(x, a - 0.08, b + 0.1)));
    expect(calibrated.roll).toBeDefined();
    expect(trained.roll).toBeUndefined();
    const hits = await detectTaps(cut(x, 4.7, x.length / rate), calibrated), grouped = groupTaps(hits, calibrated.roll!);
    expect(hits.length).toBe(14);
    expect(grouped.length).toBe(5);
    const windows = g.slice(3);
    grouped.forEach((t, i) => expect(t.time + 4.7 >= windows[i]![0] && t.time + 4.7 <= windows[i]![1]).toBe(true));
  });

  test('a room-only profile detects with fixed band weights and reports no similarity', async () => {
    const taps = await detectTaps(scene(ambient, waves.slice(3), 127, 4242).pcm, room as RoomProfile);
    expect(taps.length).toBeGreaterThan(20);
    expect(taps.every((t) => t.similarity === null && t.velocity >= 1 && t.velocity <= 127)).toBe(true);
  });
});
