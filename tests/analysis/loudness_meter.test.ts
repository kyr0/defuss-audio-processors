/** analysis/loudness_meter against the minimum-requirements test signals of EBU Tech 3341 V4 (November 2023, Table 1)
 * and EBU Tech 3342 V4 (November 2023, Table 1), synthesized from their descriptions, within their tolerances; and
 * against a double-precision ITU-R BS.1770-4 reference that keeps every gating block (tests/lib/loudness_reference.ts).
 * Not synthesizable here: Tech 3341 cases 7 and 8 and Tech 3342 cases 5 and 6 are recordings ("authentic programme");
 * Tech 3341 case 6 is a 5.0 signal and this meter is stereo. */
import { describe, expect, test } from 'bun:test';
import { loudnessMeter } from '../../src/analysis/loudness_meter.ts';
import { createEngine } from '../../src/offline.ts';
import { RESET } from '../../src/spec.ts';
import { noise, same } from '../dsp.ts';
import { bs1770, db, idealPeak, tone } from '../lib/loudness_reference.ts';

const [M, S, I, LRA, TP, MAX_M, MAX_S] = [0, 1, 2, 3, 4, 5, 6];
const FLOOR = -120;

/** Readings (7 per frame) at `frames` of a meter fed `left` and `right`; `resetAt` schedules a reset. */
async function meter(left: Float32Array, right: Float32Array, frames: number[], options: {
  sampleRate?: number; params?: Record<string, number>; events?: { frame: number; value: number }[]; resetAt?: number;
} = {}): Promise<number[][]> {
  const sr = options.sampleRate ?? 48000;
  const engine = createEngine(loudnessMeter.spec, await loudnessMeter.load(), sr, 2, options.params);
  for (const e of options.events ?? []) engine.schedule(e.frame, 0, e.value);
  if (options.resetAt !== undefined) engine.schedule(options.resetAt, RESET, 0);
  const wanted = [...frames].sort((a, b) => a - b);
  const out: number[][] = [];
  let next = 0;
  for (let at = 0; at < left.length; at += engine.block) {
    const n = Math.min(engine.block, left.length - at);
    engine.inputs[0]!.set(left.subarray(at, at + n));
    engine.inputs[1]!.set(right.subarray(at, at + n));
    engine.process(n);
    for (; next < wanted.length && wanted[next]! < at + n; next++) out.push(engine.outputs.map((o) => o[wanted[next]! - at]!));
  }
  return out;
}

/** The readings at the signal's last sample. */
const last = async (x: Float32Array, sampleRate = 48000) => (await meter(x, x, [x.length - 1], { sampleRate }))[0]!;

/** Frames that end the 100 ms steps from `from` to `to` seconds. */
const steps = (from: number, to: number, sr = 48000) =>
  Array.from({ length: Math.round((to - from) * 10) + 1 }, (_, k) => Math.round((from + k / 10) * sr) - 1);

const within = (value: number, expected: number, tolerance: number) => Math.abs(value - expected) <= tolerance;

/** Concatenated tone segments, repeated `times`. */
const repeat = (segments: [number, number][], times: number) => Array.from({ length: times }, () => segments).flat();

describe('EBU Tech 3341, loudness (Table 1)', () => {
  test('cases 1 and 2: 20 s stereo sines at -23 and -33 dBFS read M, S, I = -23 and -33 LUFS +-0.1', async () => {
    for (const level of [-23, -33]) {
      const x = tone([[20, level]]);
      const readings = await meter(x, x, steps(3, 20));
      for (const r of readings) for (const k of [M, S, I]) expect({ level, k, ok: within(r[k]!, level, 0.1) }).toEqual({ level, k, ok: true });
    }
  });

  test('cases 3, 4, 5: tone sequences read I = -23.0 LUFS +-0.1', async () => {
    const cases: [number, number][][] = [
      [[10, -36], [60, -23], [10, -36]],
      [[10, -72], [10, -36], [60, -23], [10, -36], [10, -72]],
      [[20, -26], [20.1, -20], [20, -26]],
    ];
    for (const [i, segments] of cases.entries()) {
      const reading = (await last(tone(segments)))[I]!;
      expect({ case: i + 3, reading, ok: within(reading, -23, 0.1) }).toMatchObject({ ok: true });
    }
  });

  test('case 9: (1.34 s at -20, 1.66 s at -30 dBFS) x 5 reads S = -23.0 LUFS +-0.1, constant after 3 s', async () => {
    const x = tone(repeat([[1.34, -20], [1.66, -30]], 5));
    for (const r of await meter(x, x, steps(3, 15))) expect(within(r[S]!, -23, 0.1)).toBe(true);
  });

  test('case 12: (0.18 s at -20, 0.22 s at -30 dBFS) x 25 reads M = -23.0 LUFS +-0.1, constant after 1 s', async () => {
    const x = tone(repeat([[0.18, -20], [0.22, -30]], 25));
    for (const r of await meter(x, x, steps(1, 10))) expect(within(r[M]!, -23, 0.1)).toBe(true);
  });

  test('case 10 (file-based): i x 0.15 s silence, 3 s at -23 dBFS, 1 s silence: max S = -23.0 +-0.1 for each i', async () => {
    for (let i = 0; i < 20; i++) {
      const reading = (await last(tone([[i * 0.15, -Infinity], [3, -23], [1, -Infinity]])))[MAX_S]!;
      expect({ i, ok: within(reading, -23, 0.1) }).toEqual({ i, ok: true });
    }
  });

  test('case 13 (file-based): i x 20 ms silence, 400 ms at -23 dBFS, 1 s silence: max M = -23.0 +-0.1 for each i', async () => {
    for (let i = 0; i < 20; i++) {
      const reading = (await last(tone([[i * 0.02, -Infinity], [0.4, -23], [1, -Infinity]])))[MAX_M]!;
      expect({ i, ok: within(reading, -23, 0.1) }).toEqual({ i, ok: true });
    }
  });

  test('case 13 with a further 2.5 ms of silence, the worst offset for the 5 ms grid of the maxima, still passes', async () => {
    for (let i = 0; i < 20; i += 3) {
      const x = tone([[i * 0.02 + 0.0025, -Infinity], [0.4, -23], [1.0975, -Infinity]]);
      const reading = (await last(x))[MAX_M]!;
      expect({ i, reading, ok: within(reading, -23, 0.1) }).toMatchObject({ i, ok: true });
    }
  });

  test('case 11 (live): 20 tones of 3 s at -38 + i dBFS after i x 0.15 s: max S = -38 ... -19 LUFS +-0.1', async () => {
    const x = tone(Array.from({ length: 20 }, (_, i): [number, number][] =>
      [[i * 0.15, -Infinity], [3, -38 + i], [3 - i * 0.15, -Infinity]]).flat());
    const readings = await meter(x, x, Array.from({ length: 20 }, (_, i) => 6 * 48000 * (i + 1) - 1));
    readings.forEach((r, i) => expect({ i, ok: within(r[MAX_S]!, -38 + i, 0.1) }).toEqual({ i, ok: true }));
  });

  test('case 14 (live): 20 tones of 400 ms at -38 + i dBFS after i x 20 ms: max M = -38 ... -19 LUFS +-0.1', async () => {
    const x = tone(Array.from({ length: 20 }, (_, i): [number, number][] =>
      [[i * 0.02, -Infinity], [0.4, -38 + i], [0.4 - i * 0.02, -Infinity]]).flat());
    const readings = await meter(x, x, Array.from({ length: 20 }, (_, i) => Math.round(0.8 * 48000 * (i + 1)) - 1));
    readings.forEach((r, i) => expect({ i, ok: within(r[MAX_M]!, -38 + i, 0.1) }).toEqual({ i, ok: true }));
  });

  test('case 1 at 44.1, 88.2, 96, 176.4 and 192 kHz: the derived K-weighting reads -23.0 LUFS +-0.1 too', async () => {
    for (const sr of [44100, 88200, 96000, 176400, 192000]) {
      const r = await last(tone([[20, -23]], sr), sr);
      for (const k of [M, S, I]) expect({ sr, k, ok: within(r[k]!, -23, 0.1) }).toEqual({ sr, k, ok: true });
    }
  });
});

describe('EBU Tech 3341, true peak (Table 1, cases 15 to 23)', () => {
  const SR = 48000;
  /** A Hann fade over the first and last 10 ms (the document asks for a 10 ms taper without naming its shape). */
  const taper = (x: Float32Array, sr = SR) => {
    const n = Math.round(0.01 * sr);
    for (let i = 0; i < n; i++) {
      const g = 0.5 - 0.5 * Math.cos((Math.PI * i) / n);
      x[i]! *= g;
      x[x.length - 1 - i]! *= g;
    }
    return x;
  };
  const sine = (divisor: number, amplitude: number, degrees: number) => taper(Float32Array.from({ length: SR },
    (_, i) => amplitude * Math.sin((2 * Math.PI * i) / divisor + (degrees * Math.PI) / 180)));

  test('cases 15 to 19: sines at fs/4, fs/6, fs/8 read their expected true peak +0.2/-0.4 dBTP', async () => {
    const cases: [number, number, number, number][] = [
      [4, 0.5, 0, -6], [4, 0.5, 45, -6], [6, 0.5, 60, -6], [8, 0.5, 67.5, -6], [4, 1.41, 45, 3],
    ];
    for (const [k, [divisor, amplitude, degrees, expected]] of cases.entries()) {
      const reading = (await last(sine(divisor, amplitude, degrees)))[TP]!;
      expect({ case: 15 + k, reading, ok: reading - expected <= 0.2 && reading - expected >= -0.4 }).toMatchObject({ ok: true });
    }
  });

  test('cases 20 to 23: one period of fs/4 at 1.0 inside an fs/6 sine at 0.5, made at 4 fs and decimated, reads 0.0 +0.2/-0.4 dBTP', async () => {
    // At 4 fs: the fs/6 sine (24 samples a period) runs to a cycle start, one fs/4 period (16 samples, amplitude 1)
    // follows from phase 0, then the fs/6 sine again from phase 0. The document leaves the anti-aliasing filter open;
    // this one is a Kaiser-windowed sinc (beta 10, 1025 taps at 4 fs) with its cutoff at fs/2.
    const n4 = 4 * SR, at = 24 * Math.floor(n4 / 48);
    const hi = taper(Float32Array.from({ length: n4 }, (_, i) =>
      i < at ? 0.5 * Math.sin((2 * Math.PI * i) / 24)
        : i < at + 16 ? Math.sin((2 * Math.PI * (i - at)) / 16)
          : 0.5 * Math.sin((2 * Math.PI * (i - at - 16)) / 24)), 4 * SR);
    const half = 512, cutoff = 0.125;
    const i0 = (x: number) => { let s = 1, t = 1; for (let k = 1; k < 60; k++) { t *= (x / (2 * k)) ** 2; s += t; } return s; };
    const h = Array.from({ length: 2 * half + 1 }, (_, j) => {
      const t = j - half, w = i0(10 * Math.sqrt(1 - (t / half) ** 2)) / i0(10);
      return (t === 0 ? 2 * cutoff : Math.sin(2 * Math.PI * cutoff * t) / (Math.PI * t)) * w;
    });
    for (let offset = 0; offset < 4; offset++) {
      const x = Float32Array.from({ length: SR }, (_, n) => {
        let v = 0;
        for (let j = 0; j < h.length; j++) {
          const m = 4 * n + offset - (j - half);
          if (m >= 0 && m < n4) v += h[j]! * hi[m]!;
        }
        return v;
      });
      const reading = (await last(x))[TP]!;
      const ideal = db(idealPeak(x, at / 4 - 100, at / 4 + 100));
      expect({ case: 20 + offset, reading, ideal, ok: reading <= 0.2 && reading >= -0.4 }).toMatchObject({ ok: true });
    }
  });
});

describe('EBU Tech 3342, loudness range (Table 1)', () => {
  test('cases 1 to 4: two and five tone segments of 20 s read LRA = 10, 5, 20, 15 LU +-1', async () => {
    const cases: [number[], number][] = [[[-20, -30], 10], [[-20, -15], 5], [[-40, -20], 20], [[-50, -35, -20, -35, -50], 15]];
    for (const [levels, expected] of cases) {
      const reading = (await last(tone(levels.map((l): [number, number] => [20, l]))))[LRA]!;
      expect({ levels, reading, ok: within(reading, expected, 1) }).toMatchObject({ ok: true });
    }
  });
});

describe('agreement with a double-precision BS.1770-4 reference that keeps every block', () => {
  test('noise in level steps and silence: M and S per step within 0.001 LU, I within 0.01 LU, LRA within 0.02 LU', async () => {
    const levels = [-20, -35, -Infinity, -10, -25, -45, -28, -18];
    const n = 5 * 48000;
    const shape = (seed: number) => {
      const x = noise(levels.length * n, seed, 1);
      levels.forEach((l, k) => { for (let i = k * n; i < (k + 1) * n; i++) x[i]! *= l === -Infinity ? 0 : 10 ** (l / 20); });
      return x;
    };
    const [left, right] = [shape(11), shape(12)];
    const ref = bs1770(left, right);
    const frames = ref.momentary.map((_, k) => 4800 * (k + 1) - 1);
    const readings = await meter(left, right, frames);
    readings.forEach((r, k) => {
      for (const [ch, value] of [[M, ref.momentary[k]!], [S, ref.shortTerm[k]!]] as const)
        if (value > FLOOR) expect({ k, ch, ok: within(r[ch]!, value, 0.001) }).toEqual({ k, ch, ok: true });
        else expect(r[ch]).toBe(FLOOR);
    });
    const end = readings.at(-1)!;
    expect(Math.abs(end[I]! - ref.integrated)).toBeLessThan(0.01);
    expect(Math.abs(end[LRA]! - ref.range)).toBeLessThan(0.02);
  });
});

describe('meter behavior', () => {
  test('readings change on the last sample of each 100 ms step and hold until the next', async () => {
    const x = tone([[1, -23]]);
    const r = await meter(x, x, [4798, 4799, 9598, 9599]);
    expect(r[0]![M]).toBe(FLOOR);
    expect(r[1]![M]).toBeGreaterThan(FLOOR);
    expect(r[2]![M]).toBe(r[1]![M]!);
    expect(r[3]![M]).toBeGreaterThan(r[2]![M]!); // the 400 ms window fills: -29, then -26 LUFS
  });

  test('silence reads -120 everywhere but the loudness range, which reads 0', async () => {
    const x = new Float32Array(4 * 48000);
    expect(await last(x)).toEqual([FLOOR, FLOOR, FLOOR, 0, FLOOR, FLOOR, FLOOR]);
  });

  test('a reset starts a new measurement at its sample: the readings equal a fresh meter\'s on the rest', async () => {
    const x = tone([[3, -20], [6, -30]]), cut = 2 * 48000 + 1234;
    const frames = steps(1, 6).map((f) => f + cut);
    const after = await meter(x, x, frames, { resetAt: cut });
    const fresh = await meter(x.subarray(cut), x.subarray(cut), frames.map((f) => f - cut));
    expect(same(Float32Array.from(after.flat()), Float32Array.from(fresh.flat()))).toBe(true);
  });

  test('stand-by (running 0) freezes I and LRA while M, S and the maxima go on', async () => {
    const x = tone([[10, -23], [10, -13]]);
    const [r] = await meter(x, x, [x.length - 1], { events: [{ frame: 10 * 48000, value: 0 }] });
    expect(within(r![I]!, -23, 0.01)).toBe(true);
    expect(within(r![M]!, -13, 0.01)).toBe(true);
    expect(within(r![MAX_S]!, -13, 0.01)).toBe(true);
  });
});
