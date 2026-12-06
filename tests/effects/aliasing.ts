/** The aliasing figure of plans/2026-12-06_17-57_sound-controls-speed.md for the waveshaper tests (clipper, exciter,
 * adaa_saturate): a bin-exact sine at 0.5 (bin 6827 or 1365 of 65,536 at 48 kHz: 5000.2 or 999.8 Hz) through the
 * processor, a 65,536-point Blackman-Harris spectrum of the output after 16,384 frames of lead, and the power outside
 * the harmonics (8 bins around each, DC included) over the fundamental's power (its 8 bins around), in dB.
 * VERIFIED (2026-12-06): with these settings the figure reproduces the plan's table for the 5c848f2 builds of the
 * clipper (drive 18, 4x: -70.5 / -91.3; with safety on -22.7 / -44.8), the exciter's docs preset (-35.1 / -98.1) and
 * adaa_saturate (drive 18, tanh: -23.4 / -89.8). */
import type { Processor } from '../../src/processor.ts';

export const N = 65_536;
export const BINS = { k5: 6827, k1: 1365 } as const;

/** In-place radix-2 FFT. */
function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j]!, re[i]!];
      [im[i], im[j]] = [im[j]!, im[i]!];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const w = (-2 * Math.PI) / len, wr = Math.cos(w), wi = Math.sin(w);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let j = 0; j < len / 2; j++) {
        const a = i + j, b = a + len / 2, tr = re[b]! * cr - im[b]! * ci, ti = re[b]! * ci + im[b]! * cr;
        re[b] = re[a]! - tr;
        im[b] = im[a]! - ti;
        re[a] = re[a]! + tr;
        im[a] = im[a]! + ti;
        [cr, ci] = [cr * wr - ci * wi, cr * wi + ci * wr];
      }
    }
  }
}

/** The figure for N samples of `y` from `start`, the fundamental at FFT bin `bin`. */
export function aliasingOf(y: ArrayLike<number>, bin: number, start: number): number {
  const re = new Float64Array(N), im = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    const t = (2 * Math.PI * i) / (N - 1);
    re[i] = y[start + i]! * (0.35875 - 0.48829 * Math.cos(t) + 0.14128 * Math.cos(2 * t) - 0.01168 * Math.cos(3 * t));
  }
  fft(re, im);
  const harmonic = new Uint8Array(N / 2 + 1);
  for (let h = 0; h * bin <= N / 2 + 8; h++)
    for (let k = Math.max(0, h * bin - 8); k <= Math.min(N / 2, h * bin + 8); k++) harmonic[k] = 1;
  let fundamental = 0, rest = 0;
  for (let k = 0; k <= N / 2; k++) {
    const p = re[k]! ** 2 + im[k]! ** 2;
    if (Math.abs(k - bin) <= 8) fundamental += p;
    if (!harmonic[k]) rest += p;
  }
  return 10 * Math.log10(rest / fundamental);
}

/** The figure of `processor` at `params` (48 kHz, mono), the fundamental at `bin`. */
export async function aliasing(processor: Processor, params: Record<string, number>, bin: number, lead = 16_384): Promise<number> {
  const hz = (bin * 48_000) / N;
  const x = Float32Array.from({ length: lead + N }, (_, i) => 0.5 * Math.sin((2 * Math.PI * hz * i) / 48_000));
  const [y] = await processor.render({ sampleRate: 48_000, input: [x], params, tail: 0.01 });
  return aliasingOf(y!, bin, lead);
}
