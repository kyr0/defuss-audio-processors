/** Unit conversions between the modules' parameters and the envelope views' (defuss-shadcn): MIDI notes and Hz, a
 * quality factor and the browser's lowpass and highpass resonance in dB, Vital's EQ resonance (0 to 1) and its Q.
 * VERIFIED: tests/site/units.test.ts checks each pair round trip. */

/** MIDI note to Hz, A4 = 69 = 440 Hz. */
export const noteHz = (n: number) => 440 * 2 ** ((n - 69) / 12);
/** Hz to a MIDI note. */
export const hzNote = (f: number) => 69 + 12 * Math.log2(f / 440);
/** A magnitude in dB: the browser's lowpass and highpass Q is a resonance in dB, 20 log10 of the quality factor. */
export const db = (v: number) => 20 * Math.log10(Math.max(1e-6, Math.abs(v)));
/** The browser's resonance in dB back to a quality factor. */
export const undb = (d: number) => 10 ** (d / 20);
/** Vital's EQ resonance (0 to 1) as the Q of its bands: 0.5 + 15.5 r^3 (c/effects/equalizer.h:8). */
export const eqQ = (r: number) => 0.5 + 15.5 * r ** 3;
/** A Q back to Vital's EQ resonance, 0 below Q 0.5. */
export const eqResonance = (q: number) => Math.cbrt(Math.max(0, q - 0.5) / 15.5);
/** Vital's filter resonance (0 to 1) as the height of a view's cut handle, -3 to +24 dB: a place to drag, not the
 * filter's peak, which the measured response under the handle shows. */
export const resonanceDb = (r: number) => -3 + 27 * r;
/** A cut handle's height back to Vital's filter resonance. */
export const dbResonance = (d: number) => Math.min(1, Math.max(0, (d + 3) / 27));
