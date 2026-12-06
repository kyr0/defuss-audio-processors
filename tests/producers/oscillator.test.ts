// The four oscillators against the acceptance criteria of tmp/vae/research/2026-12-06_oscillators/report.md (the
// user approved that design and its 48-sample event latency on 2026-12-06): exact pitch and waveform with antialias
// off; aliasing below -100 dB (static) and -90 dB (stepped changes, resets) relative to the fundamental over 20 Hz to
// 20 kHz at 44.1 and 48 kHz; harmonics within 0.1 dB of the Fourier series below 20 kHz; sine spurs below -140 dBc;
// the mean over whole cycles equal to the wave's within 1e-6.
//
// Aliasing is measured against a reference: the same oscillator at four times the sample rate, decimated by a
// 150 dB Kaiser lowpass that keeps 0 to 20 kHz and stops everything that would fold below 20 kHz. Below 20 kHz both
// renders are the same band-limited wave, so their difference there is what folded into the 1x render (the 4x
// render's own aliases come from above 2.2 fs and lie 136 dB down). This needs no exact FFT bins, so it works at any
// frequency and through parameter changes.
import { describe, expect, test } from 'bun:test';
import type { ParamEvent, Processor, ResetEvent } from '../../src/index.ts';
import { createEngine } from '../../src/offline.ts';
import { RESET } from '../../src/spec.ts';

type Event = ParamEvent | ResetEvent;
import { saw } from '../../src/producers/saw.ts';
import { sine } from '../../src/producers/sine.ts';
import { square } from '../../src/producers/square.ts';
import { triangle } from '../../src/producers/triangle.ts';

const LATENCY = 48;
const note = (hz: number) => 69 + 12 * Math.log2(hz / 440);
const frac = (x: number) => x - Math.floor(x);

async function run(p: Processor, rate: number, frames: number, params: Record<string, number>, events: Event[] = []): Promise<Float32Array> {
  return (await p.render({ sampleRate: rate, frames, params, events }))[0]!;
}

/** The waves at phase q in [0, 1), as c/producers/oscillator.h defines them, written independently. */
const WAVES = {
  sine: (q: number) => Math.sin(2 * Math.PI * q),
  saw: (q: number, falling = 0) => (falling ? -1 : 1) * (q < 0.5 ? 2 * q : 2 * q - 2),
  square: (q: number, w = 0.5) => (q < w ? 1 : -1),
  triangle: (q: number, s = 0.5) => (q < s / 2 ? (2 * q) / s : q < 1 - s / 2 ? 1 - (2 * (q - s / 2)) / (1 - s) : -1 + (2 * (q - 1 + s / 2)) / s),
};
/** Fourier amplitude of harmonic m of each wave (peak, unit level). */
const AMPLITUDE = {
  saw: (m: number) => 2 / (Math.PI * m),
  square: (m: number, w: number) => (4 / (Math.PI * m)) * Math.abs(Math.sin(Math.PI * m * w)),
  triangle: (m: number, s: number) => (2 / (Math.PI ** 2 * m * m * s * (1 - s))) * Math.abs(Math.sin(Math.PI * m * s)),
};

function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) [re[i], re[j], im[i], im[j]] = [re[j]!, re[i]!, im[j]!, im[i]!];
  }
  for (let len = 2; len <= n; len <<= 1) {
    const a = (-2 * Math.PI) / len;
    for (let i = 0; i < n; i += len)
      for (let k = 0; k < len / 2; k++) {
        const c = Math.cos(a * k), s = Math.sin(a * k), u = i + k, v = u + len / 2;
        const xr = re[v]! * c - im[v]! * s, xi = re[v]! * s + im[v]! * c;
        re[v] = re[u]! - xr;
        im[v] = im[u]! - xi;
        re[u] = re[u]! + xr;
        im[u] = im[u]! + xi;
      }
  }
}

const i0 = (x: number) => { let s = 1, t = 1; for (let k = 1; k < 80; k++) { t *= (x / (2 * k)) ** 2; s += t; } return s; };
const kaiser = (n: number, beta: number) => Float64Array.from({ length: n }, (_, i) => i0(beta * Math.sqrt(1 - ((2 * i) / (n - 1) - 1) ** 2)) / i0(beta));

/** Power per bin of x (Kaiser beta 20, sidelobes far below what is measured), scaled so a sine of amplitude A sums
 * to A^2 / 2 over its lobe. */
function spectrum(x: ArrayLike<number>): Float64Array {
  const n = x.length, w = kaiser(n, 20), re = new Float64Array(n), im = new Float64Array(n);
  let energy = 0;
  for (let i = 0; i < n; i++) {
    re[i] = x[i]! * w[i]!;
    energy += w[i]! * w[i]!;
  }
  fft(re, im);
  return Float64Array.from({ length: n / 2 }, (_, k) => (2 * (re[k]! ** 2 + im[k]! ** 2)) / (n * energy));
}

/** The 4x render decimated to the 1x rate: a 433-tap Kaiser lowpass (beta 15.6, 150 dB) at 4 fs, flat to 20 kHz and
 * stopping from fs - 20 kHz; its delay, 216 samples, is 54 at fs. */
function decimate(x4: Float32Array, rate: number, frames: number): Float64Array {
  const taps = 433, mid = 216, w = kaiser(taps, 15.6), fc = 0.125;
  const h = Float64Array.from({ length: taps }, (_, j) => { const t = j - mid; return (t ? Math.sin(2 * Math.PI * fc * t) / (Math.PI * t) : 2 * fc) * w[j]!; });
  const gain = h.reduce((a, b) => a + b, 0);
  void rate;
  return Float64Array.from({ length: frames }, (_, n) => {
    let s = 0;
    for (let j = 0; j < taps; j++) s += h[j]! * (x4[4 * n + mid - j] ?? 0);
    return s / gain;
  });
}

/** Power below 20 kHz of what the 1x render adds to the decimated 4x one, in dB relative to `fundamental` (power).
 * Frames from `from` on: both renders are steady there. */
async function alias(p: Processor, rate: number, params: Record<string, number>, fundamental: number, events: (scale: number, shift: number) => Event[] = () => []): Promise<number> {
  const n = 1 << 14, from = 512, frames = from + n + 64;
  const y1 = await run(p, rate, frames, params, events(1, 0));
  // an event at frame F at 1x takes effect at F + 48; at 4x it must take effect at 4 (F + 48), so it goes at 4F + 144
  const y4 = await run(p, 4 * rate, 4 * frames + 433, params, events(4, 3 * LATENCY));
  const ref = decimate(y4, rate, frames), err = new Float64Array(n);
  for (let i = 0; i < n; i++) err[i] = y1[from + i]! - ref[from + i]!;
  const s = spectrum(err), top = Math.floor((20000 / rate) * n), bottom = Math.ceil((20 / rate) * n);
  let sum = 0;
  for (let k = bottom; k <= top; k++) sum += s[k]!;
  return 10 * Math.log10(sum / fundamental);
}

const LEVEL = -12, GAIN = 10 ** (LEVEL / 20);
const CASES = [
  { name: 'saw', p: saw, params: {}, amp: (m: number) => AMPLITUDE.saw(m) },
  { name: 'square 0.5', p: square, params: { width: 0.5 }, amp: (m: number) => AMPLITUDE.square(m, 0.5) },
  { name: 'square 0.1', p: square, params: { width: 0.1 }, amp: (m: number) => AMPLITUDE.square(m, 0.1) },
  { name: 'triangle 0.5', p: triangle, params: { symmetry: 0.5 }, amp: (m: number) => AMPLITUDE.triangle(m, 0.5) },
  { name: 'triangle 0.1', p: triangle, params: { symmetry: 0.1 }, amp: (m: number) => AMPLITUDE.triangle(m, 0.1) },
] as const;

describe('oscillators', () => {
  test('antialias off is the exact wave at its phase: note 69 is 440 Hz, cents detune, level, phase and polarity', async () => {
    const rate = 48000, frames = 4000;
    for (const [p, wave, shape] of [[sine, WAVES.sine, {}], [saw, WAVES.saw, { direction: 1 }], [square, WAVES.square, { width: 0.2 }], [triangle, WAVES.triangle, { symmetry: 0.3 }]] as const) {
      for (const [n, cents, phase, polarity] of [[69, 0, 0, 0], [60, 37, 0.25, 1]] as const) {
        const level = -6, g = 10 ** (level / 20), hz = 440 * 2 ** ((n + cents / 100 - 69) / 12);
        const y = await run(p, rate, frames, { note: n, cents, level, phase, polarity, antialias: 0, ...shape });
        const s = Math.fround(Object.values(shape)[0] ?? 0); // parameters reach the module as float32
        // the phase accumulates in double as the module's does: at 440 Hz and 48 kHz sample 600 lands on the saw's
        // jump, where i * inc and a running sum fall on opposite sides of it
        let worst = 0, q = 0;
        for (let i = 0; i < frames; i++, q = frac(q + hz / rate)) {
          const v = (wave as (q: number, s: number) => number)(frac(q + phase), s || (p === saw ? 0 : 0.5));
          worst = Math.max(worst, Math.abs(y[i]! - (polarity ? (g * (v + 1)) / 2 : g * v)));
        }
        expect(`${p.spec.name} ${n} ${cents}: ${worst < 1e-6}`).toBe(`${p.spec.name} ${n} ${cents}: true`);
      }
    }
  });

  test('a change and a reset take effect 48 samples after their frame; the phase stays continuous through a note change', async () => {
    const rate = 48000, frames = 3000, g = 10 ** (LEVEL / 20), at = 1000, inc1 = 440 / rate, inc2 = 220 * 2 ** (5 / 12) / rate;
    const changed = await run(sine, rate, frames, { antialias: 0 }, [{ frame: at, param: 'note', value: 62 }]);
    const reset = await run(sine, rate, frames, { antialias: 0, phase: 0.25 }, [{ frame: at, reset: true }]);
    let worst = 0;
    for (let i = 0; i < frames; i++) {
      const q = i < at + LATENCY ? i * inc1 : (at + LATENCY) * inc1 + (i - at - LATENCY) * inc2;
      worst = Math.max(worst, Math.abs(changed[i]! - g * Math.sin(2 * Math.PI * frac(q))));
      const r = i < at + LATENCY ? 0.25 + i * inc1 : 0.25 + (i - at - LATENCY) * inc1;
      worst = Math.max(worst, Math.abs(reset[i]! - g * Math.sin(2 * Math.PI * frac(r))));
    }
    expect(worst).toBeLessThan(1e-6);
  });

  for (const rate of [44100, 48000]) {
    test(`aliasing below -100 dB from 100 Hz to 5 kHz at ${rate} Hz: saw, square 0.5 and 0.1, triangle 0.5 and 0.1`, async () => {
      for (const c of CASES)
        for (const hz of [100, 1000, 3000, 5000]) {
          const db = await alias(c.p, rate, { note: note(hz), level: LEVEL, ...c.params }, (GAIN * c.amp(1)) ** 2 / 2);
          expect(`${c.name} ${hz} Hz: ${db.toFixed(1)} dB ${db < -100}`).toEndWith('true');
        }
    }, 60_000);
  }

  test('harmonics within 0.1 dB of the Fourier series below 20 kHz', async () => {
    for (const rate of [44100, 48000])
      for (const c of CASES)
        for (const hz of [100, 1000]) {
          const n = 1 << 15, f0 = 440 * 2 ** ((Math.fround(note(hz)) - 69) / 12);
          const s = spectrum((await run(c.p, rate, 512 + n, { note: note(hz), level: LEVEL, ...c.params })).subarray(512));
          let worst = 0;
          for (let m = 1; m * f0 < 20000; m++) {
            const ideal = GAIN * c.amp(m);
            if (ideal < 1e-3 * GAIN * c.amp(1)) continue;
            const k = Math.round((m * f0 * n) / rate);
            let power = 0;
            for (let b = k - 12; b <= k + 12; b++) power += s[b]!;
            worst = Math.max(worst, Math.abs(10 * Math.log10(power / (ideal * ideal / 2))));
          }
          expect(`${c.name} ${hz} Hz at ${rate}: ${worst.toFixed(3)} dB ${worst < 0.1}`).toEndWith('true');
        }
  }, 60_000);

  test('a sine has its spurs below -140 dBc', async () => {
    for (const hz of [100, 997, 5000]) {
      const n = 1 << 15, rate = 48000, f0 = 440 * 2 ** ((Math.fround(note(hz)) - 69) / 12);
      const s = spectrum((await run(sine, rate, n, { note: note(hz), level: 0 })));
      const k = Math.round((f0 * n) / rate);
      let tone = 0, rest = 0;
      for (let b = 13; b < n / 2; b++) {
        if (Math.abs(b - k) <= 12) tone += s[b]!;
        else rest += s[b]!;
      }
      const dbc = 10 * Math.log10(rest / tone);
      expect(`${hz} Hz: ${dbc.toFixed(1)} dBc ${dbc < -140}`).toEndWith('true');
    }
  });

  test('stepped notes, widths and symmetries (a change every 64 samples) and hard syncs alias below -90 dB', async () => {
    const steps = (param: string, values: (k: number) => number) => (scale: number, shift: number) =>
      Array.from({ length: 280 }, (_, k): Event => ({ frame: scale * 64 * (k + 1) + shift, param, value: values(k) }));
    const sweeps: [Processor, Record<string, number>, (scale: number, shift: number) => Event[], number][] = [
      [saw, { note: 60 }, steps('note', (k) => 60 + 24 * Math.sin(k / 9)), AMPLITUDE.saw(1)],
      [square, { note: 64, width: 0.5 }, steps('width', (k) => 0.5 + 0.4 * Math.sin(k / 7)), AMPLITUDE.square(1, 0.5)],
      [triangle, { note: 64, symmetry: 0.5 }, steps('symmetry', (k) => 0.5 + 0.4 * Math.sin(k / 7)), AMPLITUDE.triangle(1, 0.5)],
      // hard sync: a reset every 300 samples, the phase restarting mid-cycle
      [saw, { note: 57 }, (scale, shift) => Array.from({ length: 60 }, (_, k): Event => ({ frame: scale * 300 * (k + 1) + shift, reset: true })), AMPLITUDE.saw(1)],
    ];
    for (const [p, params, events, a1] of sweeps) {
      const db = await alias(p, 48000, { level: LEVEL, ...params }, (GAIN * a1) ** 2 / 2, events);
      expect(`${p.spec.name} ${JSON.stringify(params)}: ${db.toFixed(1)} dB ${db < -90}`).toEndWith('true');
    }
  }, 60_000);

  test('the mean over whole cycles is the wave mean within 1e-6', async () => {
    // 440 Hz at 48 kHz: 11 cycles every 1200 samples
    const mean = async (p: Processor, params: Record<string, number>) => (await run(p, 48000, 12000, { level: LEVEL, ...params })).reduce((a, b) => a + b, 0) / 12000;
    for (const [p, params, expected] of [
      [saw, {}, 0], [square, { width: 0.1 }, GAIN * (2 * 0.1 - 1)], [triangle, { symmetry: 0.1 }, 0],
      [sine, { polarity: 1 }, GAIN / 2], [square, { width: 0.3, polarity: 1 }, GAIN * 0.3],
    ] as const) expect(Math.abs((await mean(p, params)) - expected)).toBeLessThan(1e-6);
  });
});

// Requested 2026-12-06 (plans/2026-12-06_22-30_clicks-everywhere.md: fix every click): a level or phase change glides
// instead of jumping, two stages over 10 ms (c/lib/smooth.h, dap_smooth2), and the glides keep the output band-limited.
// The click scores of sine and triangle are in tests/clicks.test.ts; the saw's and square's own jumps hide a click from
// that score, so these tests check the glide itself, on all four waves.
describe('oscillator glides', () => {
  /** One step of dap_smooth2 in double: two one-poles in series, each with half of the 10 ms. */
  const step2 = (s: { v: number; m: number; t: number }, a: number) => {
    s.m = s.t + a * (s.m - s.t);
    s.v = s.m + a * (s.v - s.m);
  };
  const wrap = (d: number) => (d > 0.5 ? d - 1 : d <= -0.5 ? d + 1 : d);
  // each wave, its shape parameter, the shape as the module gets it (float32) and the positions of its jumps
  const waves = [[sine, WAVES.sine, {}, 0, []], [saw, WAVES.saw, {}, 0, [0.5]], [square, WAVES.square, { width: 0.3 }, Math.fround(0.3), [0, 0.3]],
    [triangle, WAVES.triangle, { symmetry: 0.3 }, Math.fround(0.3), []]] as const;

  test('a level change glides in dB and a phase change glides the shorter way round, from 48 samples after its frame', async () => {
    const rate = 48000, frames = 6000, a = Math.exp(-1 / (0.005 * rate)), hz = 440 * 2 ** ((57 - 69) / 12);
    // level -6 to -34 dB; phase 0.1 to 0.8 (back 0.3 cycles), then to 0.05 (on 0.25, through 1 = 0)
    const events = [{ frame: 1000, param: 'level', value: -34 }, { frame: 2500, param: 'phase', value: 0.8 }, { frame: 4000, param: 'phase', value: 0.05 }];
    for (const [p, wave, shape, s, edges] of waves) {
      const y = await run(p, rate, frames, { note: 57, level: -6, phase: 0.1, antialias: 0, ...shape }, events);
      const db = { v: -6, m: -6, t: -6 }, u = { v: 0.1, m: 0.1, t: 0.1 };
      let worst = 0, q = 0;
      for (let n = 0; n < frames; n++, q = frac(q + hz / rate)) {
        for (const e of events)
          if (n === e.frame + LATENCY) {
            if (e.param === 'level') db.t = e.value;
            else u.t = u.v + wrap(e.value - frac(u.v));
          }
        if (n >= 1000 + LATENCY) step2(db, a);
        if (n >= 2500 + LATENCY) step2(u, a);
        const at = frac(q + frac(u.v));
        if (edges.some((x) => Math.abs(wrap(at - x)) < 1e-5)) continue; // float and double may put it either side
        worst = Math.max(worst, Math.abs(y[n]! - 10 ** (db.v / 20) * (wave as (q: number, s: number) => number)(at, s)));
      }
      // The module's glides run in float, this model in double: 1.3e-6 to 1.5e-6 apart (measured 2026-12-06).
      expect(`${p.spec.name}: ${worst.toExponential(2)} ${worst < 1e-5}`).toEndWith('true');
    }
  });

  test('a reset ends the glides: 48 samples after it the level and the phase offset are their targets', async () => {
    const rate = 48000, frames = 3000, hz = 440, g = 10 ** (-30 / 20);
    for (const [p, wave, shape, s] of waves) {
      const y = await run(p, rate, frames, { level: -6, phase: 0.1, antialias: 0, ...shape }, [
        { frame: 1000, param: 'level', value: -30 }, { frame: 1000, param: 'phase', value: 0.6 }, { frame: 1100, reset: true },
      ]);
      // the phase restarts at 0 and accumulates in double, as the module's does
      let worst = 0, q = 0;
      for (let n = 1100 + LATENCY; n < frames; n++, q = frac(q + hz / rate))
        worst = Math.max(worst, Math.abs(y[n]! - g * (wave as (q: number, s: number) => number)(frac(q + Math.fround(0.6)), s)));
      expect(`${p.spec.name}: ${worst < 1e-6}`).toEndWith('true');
    }
  });

  // Regression (2026-12-06, found while writing the glides): the loop that runs while a glide moves kept computing
  // edge times from positions after the glide ended, until the end of its process call, so a saw's samples after a
  // phase glide depended on where the host split its process calls.
  test('any split into process calls gives the same samples through level and phase glides and resets', async () => {
    const events = [{ frame: 777, param: 'level', value: -40 }, { frame: 1500, param: 'phase', value: 0.7 }, { frame: 1600, reset: true as const },
      { frame: 3001, param: 'level', value: -3 }, { frame: 9000, param: 'phase', value: 0.2 }];
    for (const p of [saw, square, triangle]) {
      const whole = await run(p, 48000, 20000, {}, events);
      const engine = createEngine(p.spec, await p.load(), 48000, 1);
      for (const e of events) engine.schedule(e.frame, 'reset' in e ? RESET : p.spec.params.findIndex((q) => q.name === e.param), e.value ?? 0);
      const split = new Float32Array(20000);
      for (let at = 0, seed = 7; at < 20000;) {
        seed = (seed * 1103515245 + 12345) % 2 ** 31;
        const n = Math.min(20000 - at, 1 + (seed % engine.block));
        engine.process(n);
        split.set(engine.outputs[0]!.subarray(0, n), at);
        at += n;
      }
      expect({ wave: p.spec.name, differsAt: split.findIndex((v, n) => !Object.is(v, whole[n])) }).toEqual({ wave: p.spec.name, differsAt: -1 });
    }
  });

  test('a level glide is the band-limited wave times its gain, as a VCA after the oscillator: within -140 dB below 20 kHz', async () => {
    const rate = 48000, n = 1 << 14, from = 1024, g0 = 10 ** (-12 / 20);
    for (const c of [CASES[0], CASES[1], CASES[3]])
      for (const hz of [100, 1234.5, 4321.7]) {
        const params = { note: note(hz), level: LEVEL, ...c.params };
        const events = Array.from({ length: 8 }, (_, k) => ({ frame: from + 2000 * k, param: 'level', value: k % 2 ? -12 : -40 }));
        const [glide, still, gain] = await Promise.all([run(c.p, rate, from + n, params, events), run(c.p, rate, from + n, params),
          run(square, rate, from + n, { note: note(hz), level: LEVEL, antialias: 0 }, events)]); // |square| = the gain
        const err = Float64Array.from({ length: n }, (_, i) => glide[from + i]! - (still[from + i]! * Math.abs(gain[from + i]!)) / g0);
        const s = spectrum(err);
        let sum = 0;
        for (let k = Math.ceil((20 / rate) * n); k <= Math.floor((20000 / rate) * n); k++) sum += s[k]!;
        const db = 10 * Math.log10(sum / ((g0 * c.amp(1)) ** 2 / 2)); // measured -151.6 to -154.0 dB on 2026-12-06
        expect(`${c.name} ${hz} Hz: ${db.toFixed(1)} dB ${db < -140}`).toEndWith('true');
      }
  }, 60_000);

  test('during phase glides every jump the wave passes, forward or backward, gets its band-limited step at its time', async () => {
    // The residual of a band-limited step, r = H - step, H the integral of the 96-tap Kaiser (beta 14) sinc, computed
    // here by Simpson's rule on a grid of 1/4096 sample. The edges and their times come from the positions of the
    // same render with antialias off (a saw's value gives its position), so on - off must be the sum of the residuals.
    const K = 96, half = 48, steps = 4096, grid = new Float64Array(K * steps + 1), i0beta = i0(14);
    const kernel = (t: number) => { const u = t / half, w = 1 - u * u; return w <= 0 ? 0 : (t === 0 ? 1 : Math.sin(Math.PI * t) / (Math.PI * t)) * i0(14 * Math.sqrt(w)) / i0beta; };
    for (let j = 0, dt = 1 / steps; j < K * steps; j++) { const t = -half + j * dt; grid[j + 1] = grid[j]! + (dt / 6) * (kernel(t) + 4 * kernel(t + dt / 2) + kernel(t + dt)); }
    const area = grid[K * steps]!;
    const r = (t: number) => { const x = (t + half) * steps, j = Math.floor(x), u = x - j; return (grid[j]! * (1 - u) + grid[j + 1]! * u) / area - (t >= 0 ? 1 : 0); };
    const g = 10 ** (LEVEL / 20), frames = 12000;
    let backward = 0;
    // 1234.5 Hz runs forward through every glide; at 10 Hz a glide 0.4 cycles back runs the wave backward (phase 0.965:
    // its position is 0.6 when the first glide starts, so it passes the saw's jump at 0.5 backward)
    for (const [hz, phase, values] of [[1234.5, 0, [0.3, 0.9, 0.45]], [10, 0.965, [0.565, 0.965, 0.6]]] as const) {
      const events = values.map((value, k) => ({ frame: 3000 * (k + 1), param: 'phase', value }));
      const params = { note: note(hz), level: LEVEL, phase };
      const position = Float64Array.from(await run(saw, 48000, frames, { ...params, antialias: 0 }, events), (y) => (y >= 0 ? y / (2 * g) : (y / g + 2) / 2));
      for (const [p, shape, jumps] of [[saw, {}, [[0.5, -2]]], [square, { width: 0.3 }, [[0, 2], [0.3, -2]]]] as const) {
        const [on, off] = await Promise.all([run(p, 48000, frames, { ...params, ...shape }, events), run(p, 48000, frames, { ...params, ...shape, antialias: 0 }, events)]);
        const expected = new Float64Array(frames), tolerance = new Float64Array(frames).fill(1e-6);
        for (let n = 1; n < frames; n++) {
          const p0 = position[n - 1]!, step = wrap(position[n]! - p0);
          for (const [at, jump] of jumps) {
            const ahead = frac(at - p0), behind = frac(p0 - at);
            let t0 = NaN, J = 0;
            if (step > 0 && ahead > 0 && ahead <= step) {
              t0 = n - 1 + ahead / step;
              J = jump * g;
            }
            if (step < 0 && behind < -step) {
              t0 = n - 1 + behind / -step;
              J = -jump * g;
              backward++;
            }
            if (Number.isNaN(t0)) continue;
            // the positions read back from float samples are good to 1.2e-7 cycles: so is the edge's time, over |step|
            for (let m = Math.max(0, Math.ceil(t0 - half)); m <= Math.min(frames - 1, Math.floor(t0 + half)); m++) {
              expected[m]! += J * r(m - t0);
              tolerance[m]! += (2 * g * 1.2e-7) / Math.abs(step);
            }
          }
        }
        let worst = 0;
        for (let m = 100; m < frames - 100; m++) worst = Math.max(worst, Math.abs(on![m]! - off![m]! - expected[m]!) / tolerance[m]!);
        // measured at most 0.21 of the tolerance on 2026-12-06; a missed or mis-signed step is off by the jump, 0.5
        expect(`${p.spec.name} ${hz} Hz: ${worst.toFixed(3)} ${worst < 1}`).toEndWith('true');
      }
    }
    expect(backward).toBeGreaterThan(0);
  }, 60_000);
});
