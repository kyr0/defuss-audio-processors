/** Double-precision references for the loudness tests: ITU-R BS.1770-4 (10/2015) at 48 kHz straight from its tables,
 * with every gating block kept, EBU Tech 3342's MATLAB loudness range, a band-limited true peak, and the tone
 * sequences of EBU Tech 3341 and 3342. Independent of the C code: nothing here derives coefficients for other rates. */

/** BS.1770-4 Annex 1, Tables 1 and 2 (48 kHz). */
export const KW48 = {
  s1: { b: [1.53512485958697, -2.69169618940638, 1.19839281085285], a: [1, -1.69065929318241, 0.73248077421585] },
  s2: { b: [1, -2, 1], a: [1, -1.99004745483398, 0.99007225036621] },
};

/** A biquad in double precision (direct form I). */
export function biquad(b: number[], a: number[], x: ArrayLike<number>): Float64Array {
  const y = new Float64Array(x.length);
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < x.length; i++) {
    const v = b[0]! * x[i]! + b[1]! * x1 + b[2]! * x2 - a[1]! * y1 - a[2]! * y2;
    x2 = x1;
    x1 = x[i]!;
    y2 = y1;
    y1 = v;
    y[i] = v;
  }
  return y;
}

export const kWeight48 = (x: ArrayLike<number>) => biquad(KW48.s2.b, KW48.s2.a, biquad(KW48.s1.b, KW48.s1.a, x));

export const lufs = (power: number) => -0.691 + 10 * Math.log10(power);

/** Tech 3342's MATLAB LoudnessRange on a list of short-term loudness values. */
export function loudnessRange(st: number[]): number {
  const abs = st.filter((v) => v >= -70);
  if (abs.length === 0) return 0;
  const integrated = 10 * Math.log10(abs.reduce((s, v) => s + 10 ** (v / 10), 0) / abs.length);
  const rel = abs.filter((v) => v >= integrated - 20).sort((p, q) => p - q);
  const n = rel.length;
  return rel[Math.round((n - 1) * 0.95 + 1) - 1]! - rel[Math.round((n - 1) * 0.1 + 1) - 1]!;
}

/** BS.1770-4 at 48 kHz on a stereo pair, per 100 ms step (step k ends at sample 4800 k): momentary and short-term
 * loudness with zeros before the start, the integrated loudness over all complete gating blocks (equations 4 to 7),
 * and the loudness range of the complete 3 s windows. */
export function bs1770(left: ArrayLike<number>, right: ArrayLike<number>) {
  const yl = kWeight48(left), yr = kWeight48(right);
  const step = 4800, steps = Math.floor(left.length / step);
  const energy: number[] = []; // per step
  for (let k = 0; k < steps; k++) {
    let e = 0;
    for (let i = k * step; i < (k + 1) * step; i++) e += yl[i]! ** 2 + yr[i]! ** 2;
    energy.push(e);
  }
  const window = (k: number, n: number) => energy.slice(Math.max(0, k + 1 - n), k + 1).reduce((s, e) => s + e, 0) / (n * step);
  const momentary = energy.map((_, k) => lufs(window(k, 4)));
  const shortTerm = energy.map((_, k) => lufs(window(k, 30)));
  const blocks = energy.map((_, k) => window(k, 4)).slice(3).filter((p) => lufs(p) > -70);
  const mean = (ps: number[]) => ps.reduce((s, p) => s + p, 0) / ps.length;
  const gate = blocks.length ? lufs(mean(blocks)) - 10 : Infinity;
  const gated = blocks.filter((p) => lufs(p) > gate);
  return {
    momentary, shortTerm,
    integrated: gated.length ? lufs(mean(gated)) : -Infinity,
    range: loudnessRange(shortTerm.slice(29)),
  };
}

/** A 1 kHz (or `hz`) sine whose level steps through `segments` of [seconds, dBFS peak] (-Infinity: silence), with
 * continuous phase; segment boundaries round to the nearest sample. */
export function tone(segments: [number, number][], sampleRate = 48000, hz = 1000): Float32Array {
  let t = 0;
  const bounds = segments.map(([s, db]) => [Math.round((t += s) * sampleRate), db === -Infinity ? 0 : 10 ** (db / 20)] as const);
  const x = new Float32Array(bounds.at(-1)![0]);
  let seg = 0;
  for (let i = 0; i < x.length; i++) {
    while (i >= bounds[seg]![0]) seg++;
    x[i] = bounds[seg]![1] * Math.sin((2 * Math.PI * hz * (i % sampleRate)) / sampleRate);
  }
  return x;
}

function besselI0(x: number): number {
  let sum = 1, term = 1;
  for (let k = 1; k < 50; k++) {
    term *= (x / (2 * k)) ** 2;
    sum += term;
  }
  return sum;
}

const HALF = 48, GRID = 16;
/** kernel[p][j]: windowed sinc (Kaiser, beta 9, 96 taps) weight of x[n - HALF + 1 + j] for the point n + p / GRID. */
const kernel = Array.from({ length: GRID }, (_, p) => Array.from({ length: 2 * HALF }, (_, j) => {
  const t = p / GRID - (j - HALF + 1);
  const w = Math.abs(t) >= HALF ? 0 : besselI0(9 * Math.sqrt(1 - (t / HALF) ** 2)) / besselI0(9);
  return (t === 0 ? 1 : Math.sin(Math.PI * t) / (Math.PI * t)) * w;
}));

/** Largest magnitude of the band-limited signal through x (zeros outside) between samples `from` and `to`, linear: a
 * 16x windowed-sinc reconstruction whose local extrema are refined by a parabola. A signal cut off abruptly overshoots
 * near its ends (Gibbs), as a converter would play it; fade it, or keep `from` and `to` away from the ends. */
export function idealPeak(x: ArrayLike<number>, from = 0, to = x.length): number {
  const n = x.length;
  const y = new Float64Array(n * GRID);
  for (let i = Math.max(0, from - 1); i < Math.min(n, to + 1); i++)
    for (let p = 0; p < GRID; p++) {
      let v = 0;
      const k = kernel[p]!;
      for (let j = 0; j < 2 * HALF; j++) {
        const m = i - HALF + 1 + j;
        if (m >= 0 && m < n) v += k[j]! * x[m]!;
      }
      y[i * GRID + p] = v;
    }
  let peak = 0;
  for (let i = Math.max(1, from * GRID); i < Math.min(y.length - 1, to * GRID); i++) {
    const [a, b, c] = [y[i - 1]!, y[i]!, y[i + 1]!];
    const s = Math.sign(b);
    if (s * b < s * a || s * b < s * c) continue; // not a local extremum of |y| on its side of zero
    const d = a - 2 * b + c;
    peak = Math.max(peak, Math.abs(d === 0 ? b : b - ((a - c) ** 2) / (8 * d)));
  }
  for (let i = from; i < to; i++) peak = Math.max(peak, Math.abs(x[i]!));
  return peak;
}

export const db = (linear: number) => 20 * Math.log10(linear);
