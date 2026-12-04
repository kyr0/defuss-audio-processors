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
