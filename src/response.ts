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
