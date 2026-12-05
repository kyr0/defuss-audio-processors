/** Reference math for the DSP tests, in double precision. */

export const SR = 48000;

export function impulse(length: number, at = 0): Float32Array {
  const x = new Float32Array(length);
  x[at] = 1;
  return x;
}

/** Deterministic white noise in [-1, 1) (32-bit LCG). */
export function noise(length: number, seed = 1, gain = 1): Float32Array {
  const x = new Float32Array(length);
  let s = seed >>> 0;
  for (let i = 0; i < length; i++) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    x[i] = gain * (s / 2 ** 31 - 1);
  }
  return x;
}

export function sine(length: number, hz: number, gain = 1, sampleRate = SR): Float32Array {
  return Float32Array.from({ length }, (_, i) => gain * Math.sin((2 * Math.PI * hz * i) / sampleRate));
}

/** Complex DTFT of a finite impulse response at `hz`. */
export function response(ir: ArrayLike<number>, hz: number, sampleRate = SR): [number, number] {
  const w = (2 * Math.PI * hz) / sampleRate;
  let re = 0;
  let im = 0;
  for (let n = 0; n < ir.length; n++) {
    re += ir[n]! * Math.cos(w * n);
    im -= ir[n]! * Math.sin(w * n);
  }
  return [re, im];
}

/** Complex H(e^jw) of b0 + b1 z^-1 + b2 z^-2 over a0 + a1 z^-1 + a2 z^-2. */
export function biquadResponse(b: number[], a: number[], hz: number, sampleRate = SR): [number, number] {
  const w = (2 * Math.PI * hz) / sampleRate;
  const poly = (c: number[]): [number, number] => {
    let re = 0;
    let im = 0;
    c.forEach((k, n) => {
      re += k * Math.cos(w * n);
      im -= k * Math.sin(w * n);
    });
    return [re, im];
  };
  const [nr, ni] = poly(b);
  const [dr, di] = poly(a);
  const d = dr * dr + di * di;
  return [(nr * dr + ni * di) / d, (ni * dr - nr * di) / d];
}

/** RBJ Audio EQ Cookbook (Bristow-Johnson, W3C note 2021) coefficients [b, a], Q form for the shelves. */
export function cookbook(mode: string, f0: number, q: number, gainDb: number, sampleRate = SR): [number[], number[]] {
  const A = 10 ** (gainDb / 40);
  const w0 = (2 * Math.PI * f0) / sampleRate;
  const c = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * q);
  const s = 2 * Math.sqrt(A) * alpha;
  switch (mode) {
    case 'lowpass': return [[(1 - c) / 2, 1 - c, (1 - c) / 2], [1 + alpha, -2 * c, 1 - alpha]];
    case 'highpass': return [[(1 + c) / 2, -(1 + c), (1 + c) / 2], [1 + alpha, -2 * c, 1 - alpha]];
    case 'bandpass': return [[alpha, 0, -alpha], [1 + alpha, -2 * c, 1 - alpha]];
    case 'notch': return [[1, -2 * c, 1], [1 + alpha, -2 * c, 1 - alpha]];
    case 'allpass': return [[1 - alpha, -2 * c, 1 + alpha], [1 + alpha, -2 * c, 1 - alpha]];
    case 'bell': return [[1 + alpha * A, -2 * c, 1 - alpha * A], [1 + alpha / A, -2 * c, 1 - alpha / A]];
    case 'lowshelf': return [
      [A * (A + 1 - (A - 1) * c + s), 2 * A * (A - 1 - (A + 1) * c), A * (A + 1 - (A - 1) * c - s)],
      [A + 1 + (A - 1) * c + s, -2 * (A - 1 + (A + 1) * c), A + 1 + (A - 1) * c - s],
    ];
    case 'highshelf': return [
      [A * (A + 1 + (A - 1) * c + s), -2 * A * (A - 1 + (A + 1) * c), A * (A + 1 + (A - 1) * c - s)],
      [A + 1 - (A - 1) * c + s, 2 * (A - 1 - (A + 1) * c), A + 1 - (A - 1) * c - s],
    ];
    default: throw new Error(mode);
  }
}

export const db = (re: number, im: number) => 10 * Math.log10(re * re + im * im);

export function rms(x: ArrayLike<number>, from = 0, to = x.length): number {
  let e = 0;
  for (let i = from; i < to; i++) e += x[i]! * x[i]!;
  return Math.sqrt(e / Math.max(1, to - from));
}

/** True when a and b hold identical float32 bit patterns. */
export function same(a: Float32Array, b: Float32Array): boolean {
  if (a.length !== b.length) return false;
  const x = new Uint32Array(a.buffer, a.byteOffset, a.length);
  const y = new Uint32Array(b.buffer, b.byteOffset, b.length);
  return x.every((v, i) => v === y[i]);
}

/** Sum of `harmonics` sines at multiples of `hz`, the k-th at gain/k. */
export function harmonic(length: number, hz: number, harmonics = 1, gain = 0.5, sampleRate = SR): Float32Array {
  return Float32Array.from({ length }, (_, i) => {
    let v = 0;
    for (let k = 1; k <= harmonics; k++) v += Math.sin((2 * Math.PI * hz * k * i) / sampleRate) / k;
    return gain * v;
  });
}

/** YIN (de Cheveigne and Kawahara 2002) over the n samples before index `end` (zeros before the signal), in double
 * precision, with the lag range, comparison window and lag choice that c/analysis/yin.h documents. Returns [Hz, confidence]. */
export function yinReference(
  x: ArrayLike<number>, end: number, n: number, fmin: number, fmax: number, threshold: number, sampleRate = SR,
): [number, number] {
  const w = Array.from({ length: n }, (_, k) => x[end - n + k] ?? 0);
  const tauMax = Math.min(n / 2, Math.max(3, Math.ceil(Math.fround(sampleRate / fmin))));
  const tauMin = Math.min(tauMax - 1, Math.max(2, Math.trunc(Math.fround(sampleRate / fmax))));
  const W = n - tauMax;
  const cm = [1];
  let sum = 0;
  for (let t = 1; t <= tauMax; t++) {
    let d = 0;
    for (let j = 0; j < W; j++) d += (w[j]! - w[j + t]!) ** 2;
    sum += d;
    cm[t] = sum > 0 ? (d * t) / sum : 1;
  }
  if (!(sum > 0)) return [0, 0];
  let pick = -1;
  for (let t = tauMin; t <= tauMax; t++)
    if (cm[t]! < threshold) {
      while (t + 1 <= tauMax && cm[t + 1]! < cm[t]!) t++;
      pick = t;
      break;
    }
  if (pick < 0) {
    pick = tauMin;
    for (let t = tauMin + 1; t <= tauMax; t++) if (cm[t]! < cm[pick]!) pick = t;
  }
  let period = pick;
  if (pick > 1 && pick < tauMax) {
    const [a, b, c] = [cm[pick - 1]!, cm[pick]!, cm[pick + 1]!];
    if (b <= a && b <= c && a + c > 2 * b) period += (0.5 * (a - c)) / (a + c - 2 * b);
  }
  return [sampleRate / period, Math.min(1, Math.max(0, 1 - cm[pick]!))];
}

/** Complex DFT of real x in double precision: [re, im] of bins 0 to n/2. */
export function dft(x: ArrayLike<number>): [number[], number[]] {
  const n = x.length;
  const re: number[] = [];
  const im: number[] = [];
  for (let k = 0; k <= n / 2; k++) {
    let r = 0;
    let i = 0;
    for (let j = 0; j < n; j++) {
      const a = (2 * Math.PI * ((k * j) % n)) / n;
      r += x[j]! * Math.cos(a);
      i -= x[j]! * Math.sin(a);
    }
    re.push(r);
    im.push(i);
  }
  return [re, im];
}

/** Power above `cut` Hz over the total power, in dB: a Hann-windowed radix-2 FFT of the last 2^15 samples of x. */
export function powerAbove(x: ArrayLike<number>, cut: number, sampleRate = SR): number {
  const m = 1 << 15, re = new Float64Array(m), im = new Float64Array(m);
  for (let i = 0; i < m; i++) re[i] = x[x.length - m + i]! * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / m));
  for (let i = 1, j = 0; i < m; i++) {
    let bit = m >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) [re[i], re[j], im[i], im[j]] = [re[j]!, re[i]!, im[j]!, im[i]!];
  }
  for (let len = 2; len <= m; len <<= 1)
    for (let i = 0; i < m; i += len)
      for (let k = 0; k < len / 2; k++) {
        const a = (-2 * Math.PI * k) / len, c = Math.cos(a), sn = Math.sin(a), u = i + k, v = u + len / 2;
        const tr = re[v]! * c - im[v]! * sn, ti = re[v]! * sn + im[v]! * c;
        [re[v], im[v], re[u], im[u]] = [re[u]! - tr, im[u]! - ti, re[u]! + tr, im[u]! + ti];
      }
  let high = 0, all = 0;
  for (let k = 1; k < m / 2; k++) {
    const p = re[k]! ** 2 + im[k]! ** 2;
    all += p;
    if ((k * sampleRate) / m > cut) high += p;
  }
  return 10 * Math.log10(high / all);
}
