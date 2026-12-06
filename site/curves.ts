/** Static curves the cards draw from a module's own formula, where a level view's curve (defuss-shadcn's `dynamics`
 * kind: one threshold and ratio) cannot show the module. VERIFIED: tests/effects/multiband_compressor.test.ts holds steady
 * levels through the compressor and finds them on compressorCurve within 0.002 dB. */

/** One compressor band's settings: upper threshold (dB) and ratio (0 to 1, 1 limits), lower threshold (dB) and ratio
 * (below 0 expands downward, above 0 lifts quiet signals), and the band's gain (dB). */
export interface BandCurve { up: number; rUp: number; low: number; rLow: number; gain: number }

/** The compressor's output level (dB) for a steady input level L (dB) in a band (c/effects/compressor.h): above the
 * upper threshold the level rises by 1 - rUp per dB, below the lower one by 1 - rLow, the upward gain capped at 32. */
export function compressorCurve(L: number, s: BandCurve): number {
  let out = L;
  if (L > s.up) out = s.up + (1 - s.rUp) * (L - s.up);
  else if (L < s.low) out = Math.min(s.low + (1 - s.rLow) * (L - s.low), L + 20 * Math.log10(32));
  return out + s.gain;
}
