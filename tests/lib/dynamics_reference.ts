/** Reference math for c/lib/dynamics.h and the modules built on it, in double precision. */

/** The static curve y_G(x_G) of Giannoulis, Massberg and Reiss (JAES 60(6), 2012) with a quadratic soft knee of width
 * w dB around the threshold t, ratio r. */
export function staticCurve(x: number, t: number, r: number, w: number): number {
  if (w === 0) return x <= t ? x : t + (x - t) / r; // the knee case covers x = t alone, where it is 0 / 0
  if (2 * (x - t) < -w) return x;
  if (2 * Math.abs(x - t) <= w) return x + ((1 / r - 1) * (x - t + w / 2) ** 2) / (2 * w);
  return t + (x - t) / r;
}

/** The one-pole coefficient exp(-1 / (t fs)) as the modules compute it (double, rounded to float), 0 for t <= 0. */
export const coefficient = (seconds: number, sampleRate: number) =>
  seconds > 0 ? Math.fround(Math.exp(-1 / (Math.fround(seconds) * sampleRate))) : 0;

/** Largest |y - g x| over the peak of x: how far a module's gain is from the reference gain g. */
export function deviation(y: Float32Array, x: Float32Array, g: ArrayLike<number>): number {
  let e = 0, peak = 0;
  for (let i = 0; i < x.length; i++) {
    e = Math.max(e, Math.abs(y[i]! - g[i]! * x[i]!));
    peak = Math.max(peak, Math.abs(x[i]!));
  }
  return e / peak;
}

/** Largest difference in dB between a module's gain y / x and the reference gain g, over the samples where |x| is
 * above 1e-6 (y is x times the gain rounded once, so the ratio holds the gain to 6e-8 at any such level). */
export function gainError(y: Float32Array, x: Float32Array, g: ArrayLike<number>): number {
  let e = 0;
  for (let i = 0; i < x.length; i++)
    if (Math.abs(x[i]!) > 1e-6) e = Math.max(e, Math.abs(20 * Math.log10(y[i]! / x[i]! / g[i]!)));
  return e;
}
