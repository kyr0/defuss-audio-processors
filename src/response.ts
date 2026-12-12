/** A processor's measured frequency response (plans/01-existing-processors-20261210-bfd26955.md A5: "expose a stable
 * evaluator for the actual cascade with current type, Q and units"): an impulse rendered through the module offline,
 * after a warm-up in silence, and transformed at the asked frequencies, so the response is that of the Wasm the host
 * plays (the parametric EQ's matched shelves, Vital's smoothed ports), not of a model of it.
 * Why measured rather than computed from coefficients: every module designs its filters in C, some per sample, and a
 * second design in TypeScript could drift from it; the impulse response is the module's own.
 * VERIFIED: tests/response.test.ts (a bell's gain and zero phase at its center, a Butterworth cut's -3.01 dB). */
import type { Processor } from './processor.ts';

/** The DFT of `x` at each frequency: real and imaginary parts, the phasor advanced by rotation and renormalized every
 * 1024 samples against drift. */
export function dftAt(x: ArrayLike<number>, rate: number, frequencies: ArrayLike<number>): { re: Float64Array; im: Float64Array } {
  const re = new Float64Array(frequencies.length), im = new Float64Array(frequencies.length);
  for (let k = 0; k < frequencies.length; k++) {
    const w = (2 * Math.PI * frequencies[k]!) / rate, c = Math.cos(w), s = Math.sin(w);
    let a = 0, b = 0, pr = 1, pi = 0;
    for (let n = 0; n < x.length; n++) {
      a += x[n]! * pr;
      b += x[n]! * pi;
      const nr = pr * c + pi * s;
      pi = pi * c - pr * s;
      pr = nr;
      if ((n & 1023) === 1023) { const m = Math.hypot(pr, pi); pr /= m; pi /= m; }
    }
    re[k] = a;
    im[k] = b;
  }
  return { re, im };
}

export interface ResponseOptions {
  sampleRate: number;
  frequencies: ArrayLike<number>;
  /** Samples of impulse response (default 16384: 0.34 s at 48 kHz). */
  length?: number;
  /** Silence before the impulse, seconds (default 0.5: smoothers glide from defaults to the set values). */
  warm?: number;
  /** The impulse's height (default 0.1, low enough for a module with drive to stay linear). */
  height?: number;
  /** Input channels the impulse goes into (default all the module takes), and the output channel read (default 0). */
  into?: readonly number[];
  output?: number;
}

/** The response of `processor` at `params`: per frequency, the gain in dB and the phase in radians (-pi to pi), the
 * impulse's own sample as time 0. */
export async function measureResponse(processor: Processor, params: Readonly<Record<string, number>>, o: ResponseOptions): Promise<{ gainDb: Float64Array; phase: Float64Array }> {
  const length = o.length ?? 16384, height = o.height ?? 0.1, at = Math.round((o.warm ?? 0.5) * o.sampleRate);
  const channels = processor.spec.inputs ?? 2, into = o.into ?? Array.from({ length: channels }, (_, c) => c);
  const input = Array.from({ length: channels }, () => new Float32Array(at + length));
  for (const c of into) input[c]![at] = height;
  const out = await processor.render({ sampleRate: o.sampleRate, input, params: { ...params } });
  const { re, im } = dftAt(out[o.output ?? 0]!.subarray(at, at + length), o.sampleRate, o.frequencies);
  return {
    gainDb: re.map((r, k) => 10 * Math.log10(Math.max(1e-24, (r * r + im[k]! * im[k]!) / (height * height)))),
    phase: re.map((r, k) => Math.atan2(im[k]!, r)),
  };
}

/** The decay time of an impulse response (plans/01 A6: "plot an impulse's Schroeder energy decay, estimate RT60 from
 * -5 to -35 dB where valid"): M. R. Schroeder's backward integration of the energy, a least-squares line through it
 * from -5 to -35 dB (T30), extrapolated to 60 dB. NaN where the decay never reaches -35 dB within the response.
 * `band` [low, high] Hz first filters the response through a second-order band-pass at their geometric mean whose
 * bandwidth spans them (an octave band: [707, 1414] around 1 kHz), forward and backward, so the filter adds no
 * decay of its own to the slope's start. */
export function decayTime(ir: ArrayLike<number>, sampleRate: number, band?: readonly [number, number]): number {
  let x = Float64Array.from(ir);
  if (band) {
    const [lo, hi] = band, f = Math.sqrt(lo * hi), q = f / (hi - lo), w = (2 * Math.PI * f) / sampleRate, alpha = Math.sin(w) / (2 * q);
    const a0 = 1 + alpha, b0 = alpha / a0, a1 = (-2 * Math.cos(w)) / a0, a2 = (1 - alpha) / a0;
    const pass = (y: Float64Array) => {
      let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
      for (let i = 0; i < y.length; i++) {
        const v = b0 * y[i]! - b0 * x2 - a1 * y1 - a2 * y2;
        x2 = x1;
        x1 = y[i]!;
        y2 = y1;
        y1 = v;
        y[i] = v;
      }
    };
    pass(x);
    x.reverse();
    pass(x);
    x = x.reverse();
  }
  const energy = new Float64Array(x.length);
  let sum = 0;
  for (let i = x.length - 1; i >= 0; i--) energy[i] = sum += x[i]! * x[i]!;
  if (!(sum > 0)) return NaN;
  const db = (i: number) => 10 * Math.log10(energy[i]! / sum);
  let start = -1, end = -1;
  for (let i = 0; i < x.length; i++) {
    if (start < 0 && db(i) <= -5) start = i;
    if (db(i) <= -35) { end = i; break; }
  }
  if (start < 0 || end <= start) return NaN;
  let sx = 0, sy = 0, sxx = 0, sxy = 0, n = 0;
  for (let i = start; i <= end; i++) {
    const t = i / sampleRate, y = db(i);
    sx += t;
    sy += y;
    sxx += t * t;
    sxy += t * y;
    n++;
  }
  const slope = (n * sxy - sx * sy) / (n * sxx - sx * sx);
  return slope < 0 ? -60 / slope : NaN;
}
