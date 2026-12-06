/* Harmonic exciter, one output per input channel: y = x + amount * LP(HP(S(HP(x)))). The input's top band, above
   `frequency`, is saturated and the new harmonics, highpassed again, are added to the dry signal. The band enters the
   saturator at a set level whatever its own: divided by its RMS level, measured over 10 ms, and multiplied by it after.

   Chain, per channel: HP is a second-order Butterworth highpass at `frequency` (prewarped bilinear TPT SVF, Q 1/sqrt 2,
   A. Simper's Cytomic form, c/lib/matched_biquad.h). S is a saturator whose small-signal gain is 1, so `drive` sets how
   hard the band is pushed into the curve, not the wet level: with h the highpassed input, L its RMS level (a one-pole
   mean square of h^2 with a 10 ms time constant, its root, at least 1e-4: -80 dBFS) and k = g / 4, g the drive gain,
     u = k h / L,  S = s(u) L / k,  s(u) = (1 - e) tanh(u) + (e / c_b) (tanh(u + b) - tanh(b)),  b = 1/2, c_b = 1 - tanh^2(b),
   a blend by `even` (e) of the odd curve tanh u and the biased curve tanh(u + b) - tanh(b), whose asymmetry adds even
   harmonics (and DC, which the second highpass removes). s'(0) = 1 for every e. The saturator is antialiased by
   first-order antiderivative antialiasing (J. D. Parker, V. Zavalishin, E. Le Bivic, DAFx 2016): the output is
   (F(u) - F(u1)) / (u - u1) with F(u) = (1 - e) log cosh u + (e / c_b)(log cosh(u + b) - log cosh b - tanh(b) u), in
   double, and s((u + u1)/2) when |u - u1| <= 1e-6, as c/effects/adaa_saturate.h does. log cosh x is computed as
   |x| + log1p(exp(-2|x|)) - log 2, which never overflows, with this header's own exp and log1p on two double lanes
   (Wasm f64x2): libm's took about 90% of the module's time (four calls per channel and sample; a probe without them
   ran 39.3 -> 3.7 ns per sample, 2026-12-05). exp(-2|u + b|) comes from exp(-2|u|): times e^-1 for u >= 0, times e
   for u <= -b, e^-1 over it in between. VERIFIED (native build against libm, 2026-12-05, 4 million points with |u|
   up to 35): F within 4.4e-16, 8.9e-16 and 1.8e-15 of the libm version at even 0, 0.3 and 1, a few units in the last
   place, so the quotient moves by at most 4e-9 at the 1e-6 threshold. The second HP at the same frequency keeps the
   added signal above it: intermodulation products and the biased curve's DC that fall below the band are cut at 12 dB
   per octave once more.

   Why the level follower (requested 2026-12-06): with a fixed drive the curve bent only once the band reached about
   -24 dBFS at the most drive, and the band above 3 kHz of the docs' recordings sits far below that (keys -60.9 and
   voice -55.6 dBFS RMS, measured 2026-12-06), so the exciter added a quiet copy of the band and next to no harmonics:
   a -60 dBFS 4 kHz tone got its 3rd harmonic at -111.5 dB re the added fundamental, a -20 dBFS one at -31.8 dB.
   Divided by its level, every band meets the curve at drive 12 dB with an RMS of 1 and at 24 dB with 4, so drive is
   the amount of saturation and a quiet hi-hat gets the harmonics a loud one gets (both tones: 3rd harmonic -13.5 dB at
   drive 18 with the curve at 1x, -12.7 dB at 2x, where the high rate's average dulls 12 kHz less). The floor keeps silence and a recording's hiss below -80 dBFS out of the curve. The output stays scaled
   by the band's level: the exciter adds at most what the band holds, so a source with little top end gets little;
   a lower `frequency` reaches more of it. The level is a mean square over 10 ms, so it ripples by about 0.3% at
   twice a 3 kHz band and leads the curve by little more than an attack. It costs 15% (11.0 -> 12.7 ns per sample,
   scripts/ab.mjs, stereo, Node 26.13.1, 12 rounds, 2026-12-06).

   Why this design: an exciter (a sidechain highpass, a harmonics generator, mixed back in) adds brightness that an EQ
   boost cannot, because it creates partials above the ones present. Saturating only the highpassed band keeps the bass
   and mids out of the nonlinearity, so a loud kick drum does not modulate the hi-hat's harmonics. ADAA costs one
   antiderivative per sample and adds half a sample of delay to the wet path only; at 1x it also low-passes the wet path
   by its average of consecutive samples, (1 + z^-1)/2, so the added signal falls by cos(pi f / fs) (-1.25 dB at 8 kHz,
   -6 dB at 16 kHz at 48 kHz). The dry path is untouched.

   Oversampling (plan P2d, 2026-12-06): with `oversampling` at 2x, the default, only the curve runs at twice the rate:
   u = k h / L goes up through the polyphase IIR halfbands of c/lib/halfband.h (packed, both paths in one vector, for
   one or two channels), the ADAA quotient of s runs on both oversampled samples, and the result comes down before it is
   multiplied by L / k; the follower, both highpasses, the tone lowpass and the dry path stay at the base rate. At 1x
   the module runs the code of 5c848f2 (bit for bit, below). Below the bend the wet path is the halfbands around the
   high rate's average: cos(pi f / (2 fs)) (-0.30 dB at 8 kHz, -1.25 dB at 16 kHz at 48 kHz) and a DC group delay of
   3.364 samples instead of 0.5. That lag moves where the added band and the dry add and where they partly cancel; the
   two highpasses already turn the added band's phase, so 1x has such a cut too. Measured on the docs' voice (both
   channels, frequency 1.5 kHz, even 0.5, amount 1; output over input energy, 2^19-point spectra; 1x -> 2x): drive 24
   (the docs preset) -0.45 -> +0.08 dB from 1.5 to 4 kHz and 2.05 -> 1.87 dB from 4 to 8 kHz; drive 12 -1.36 -> +0.50
   and 3.08 -> 2.72 dB; drive 0, where the added band is closest to a copy of the band, -1.89 -> +0.99 and 4.61 -> 3.40
   dB. Through two cascaded RBJ 8 kHz highpasses (Q 1/sqrt 2), which reproduces 49b07fc's "+5.8 dB above 8 kHz" for the
   preset, 5.82 -> 6.20 dB. The measured differences stay within 3 dB; at high drive the follower bounds the added band
   (|s| L / k with |s| <= 1.43 at even 0.5: at drive 24, k = 3.96, its peaks stay under 0.36 of the band's RMS), so
   its phase moves the sum less. Why not delay the dry to match: the dry path would no longer be the input, and amount
   0 no longer the input bit for bit.
   VERIFIED (2026-12-06, the plan's figure: bin-exact 5000.2 / 999.8 Hz sines at 0.5, 48 kHz, 65,536-point
   Blackman-Harris after 16,384 frames, power outside 8 bins around each harmonic over the fundamental's), 1x -> 2x:
   the docs preset -35.1 / -98.1 -> -69.8 / -141.6 dB; the defaults -59.9 / -148.3 -> -103.3 / -148.5 dB.
   VERIFIED (scripts/ab.mjs against 5c848f2's build, 2026-12-06, 10 rounds of 1 s after 20 s of warm-up, median ns per
   sample, stereo, Node 26.13.1 / Bun 1.4.3, load average about 9): the defaults, now 2x, 12.26 -> 30.09 / 13.64 ->
   28.78 (x2.45 / x2.11): the antiderivative, which dominates, runs twice per sample; oversampling 1x 12.60 -> 12.36 /
   13.55 -> 13.56 with identical output; tone 5 kHz at 2x 13.30 -> 31.63 / 14.00 -> 30.50; 1x with tone 5 kHz and
   listen 12.51 -> 14.50 / 13.51 -> 15.67 (x1.16 / x1.16).

   Listen and tone (plan section 3, 2026-12-06): `tone` lowpasses the added signal, after the second highpass, with a
   12 dB per octave Butterworth TPT SVF at `tone` Hz (clamped to 0.49 fs); at 20,000 Hz, its default and top, there is
   no lowpass, so the default is unchanged. `listen` on outputs amount x the added signal alone, what the exciter adds,
   so the band and drive can be set by ear. All three glide (c/lib/smooth.h, 10 ms one-poles): the cutoff in octaves
   (its coefficients per sample while it moves), the lowpass's share from 0 to 1 when tone leaves 20 kHz and back when
   it returns (the lowpass starts from silence, at a share near 0), and the dry signal's gain from 1 to 0 for listen.
   Why a share rather than a lowpass at 20 kHz: at 48 kHz that lowpass is -3 dB at 20 kHz, so switching it off at the
   top would step the added treble; the share fades it out while the cutoff rises. While none of them glides and the
   curve runs at 1x, the module runs the loop of 5c848f2.

   Parameters: frequency (Hz, 1000 to 16000, clamped to 0.49 fs, default 3000), drive (dB, 0 to 24, default 12: the
   band's RMS at the curve is drive - 12 dB),
   even (0 to 1, default 0.3), amount (0 to 1, linear, default 0.25: the added signal's gain), listen (0 off, 1 on,
   default 0), tone (Hz, 1000 to 20000, default 20000: open), oversampling (0 1x, 1 2x, default 1). Even and amount
   apply from the next sample; frequency and drive glide (below), listen and tone as above; an oversampling change
   clears the halfbands. An even change re-evaluates F at the stored input, so the next quotient stays valid; a drive
   change needs none, since the stored input is the curve's input u, already scaled. The
   wet chain runs at every setting, so raising amount from 0 starts from a running chain without a click; amount 0
   outputs the input itself, bit for bit. No latency on the dry path. Channels run in f32x4 lanes for the filters and
   in pairs of f64x2 lanes for the saturator; only the rare fallback near u = u1 calls libm's tanh, per lane.
   VERIFIED (scripts/ab.mjs against the build with libm's log cosh, 2026-12-05, Apple M5 Max, load average 8 to 14,
   12 rounds of 1 s after 20 s of warm-up, median ns per sample, stereo, defaults, Node 26.13.1 / Bun 1.4.3): 25.9 ->
   11.3 / 27.4 -> 12.7 (x0.44 / x0.46). Horner's scheme instead of Estrin's gave x0.69 / x0.74 (latency-bound), a
   second exp instead of the shared one x0.47 / x0.52.
   VERIFIED (2026-12-06): at oversampling 1x, listen off and tone 20,000 Hz this build renders bit for bit what 5c848f2
   renders (Object.is per sample, through both builds' render()): the defaults; the docs preset; frequency 12 kHz, drive
   0, even 0, amount 0.7; amount 0; listen and tone set to their defaults; each at 44.1, 48 and 96 kHz with 1, 2, 3 and
   6 channels of noise and sines with -0, a subnormal and a sample at +12 dBFS (60 renders). The default, 2x, renders
   differently, by design.
   VERIFIED: per tests/effects/nonfinite.test.ts, one NaN and one infinite input sample leave the output finite again
   from the next process block on, at the clean render's level (fix of the 2026-12-05 review).
   VERIFIED: tests/effects/exciter.test.ts checks amount 0 bit for bit; a -140 dBFS sine (under the floor: the
   saturator's linear regime) adding exactly amount x HP^2 x the curve's average of itself within 1e-3 dB, (1 + z^-1)/2
   at 1x and the halfbands around the high rate's average at 2x; the module against a double-precision model of this
   header within 1e-5 of full scale on noise and sines, at 1x and 2x, with listen and tone; a -60 dBFS tone getting the
   2nd and 3rd harmonics of a -20 dBFS one within 0.1 dB; at +24 dB drive, even 0.5, amount 1, the added energy below
   frequency / 2 at least 30 dB under the added energy above frequency, for noise (frequency 1, 3 and 8 kHz: 42.5, 37.8
   and 31.4 dB at 1x, 42.9, 35.7 and 34.6 dB at 2x, measured 2026-12-06) and for 5 kHz and 11 kHz sines (42.4 to 50.6
   dB at 1x, 37.0 to 64.9 dB at 2x); that 2x cuts the 5 kHz figure by at least 25 dB for the docs preset and the
   defaults; that listen outputs the render minus its input (within 3.0e-8 measured) and silence at amount 0; that tone
   at 4 kHz lowers the added energy above 8 kHz by more than 20 dB (22.3 dB measured); and that listen toggles and tone
   jumps to 25% and 75% of its range score clicks below 3 (tests/click.ts: 0.15 to 1.00).

   Clicks (plans/2026-12-06_22-30_clicks-everywhere.md). Drive and frequency glide along the two-stage glide of
   c/lib/smooth.h (dap_smooth2, 10 ms): drive in dB, the curve's scale and its inverse per sample while it moves;
   frequency in octaves, both highpasses' coefficients per sample while it moves, and at the glide's end the
   coefficients set for the target, so a settled glide computes what a jump computes, bit for bit. Each group of four
   channels runs the glides from the same state, so every channel sees the same values. VERIFIED (2026-12-07,
   jumpScores of tests/click.ts, as in c/effects/adaa_saturate.h; jump / slow turn, below 3 is smooth): applied from
   their event's sample, drive scored 8.30 / 1.05 and frequency 3.52 / 1.03 at the defaults, and with the band at 1 kHz
   and amount 1 drive up to 164 (1x) and 117 (2x) and frequency up to 9.3: a drive step changes how far the band is
   pushed into the curve, so the added signal's level steps, and a frequency step moves both highpasses at once. With
   the glides every case scores 1.00 to 1.08, also on 1 and 2.5 kHz test tones. Even and amount stay unglided:
   measured on 220 Hz and 5 kHz tones at the defaults and on 1, 1.5 and 2.5 kHz tones with the band at 1 kHz and drive
   24 dB, they score at most 1.45 (even) and 1.43 (amount) (tmp/wt-archive/c-sat/probe-hz.ts, jumpScores with another
   test tone). Why drive in dB and frequency in octaves: a sweep then moves
   evenly in level and in pitch, as the library's other glides.
   VERIFIED (2026-12-07): with no event this build renders bit for bit what 3d87fea renders (tmp/wt-archive/c-sat/bits.ts:
   Object.is per sample through both builds' render()): the defaults (2x); 1x; frequency 12 kHz, drive 0, even 0,
   amount 0.7; amount 0; drive 24, even 0.5, amount 1, frequency 1.5 kHz; 1x with drive 3 and frequency 8 kHz; tone
   5 kHz with listen; 1x with tone 4 kHz; each at 44.1, 48 and 96 kHz with 1, 2, 3 and 6 channels of noise and sines
   with -0, a subnormal and a sample at +12 dBFS (96 renders).
   VERIFIED (scripts/ab.mjs against 3d87fea's build, 2026-12-07, 10 rounds of 1 s after 20 s of warm-up, median ns per
   sample, stereo, Node 26.13.1 / Bun 1.4.3, load average about 13): the defaults 30.39 -> 30.72 / 30.33 -> 30.15
   (x1.01 / x0.99); 1x 12.85 -> 12.76 / 15.23 -> 13.72 (x0.99 / x0.90); identical output. With an event every 4,800
   samples, so that a glide runs most of the time: drive between 12 and 18 dB 29.83 -> 31.41 / 31.92 -> 33.68 (x1.05),
   frequency between 3 and 5 kHz 29.82 -> 40.18 / 30.08 -> 38.77 (x1.35 / x1.29): a tan in double per sample.
   VERIFIED: tests/effects/exciter.test.ts checks that drive and frequency jumps and slow turns score below 3 at 1x and
   2x, with the band at 1 kHz and amount 1 (jumpScores; this test fails against 3d87fea's build). */
#ifndef DAP_EXCITER_H
#define DAP_EXCITER_H

#include "../lib/halfband.h"
#include "../lib/matched_biquad.h"
#include "../lib/smooth.h"
#include "adaa_saturate.h"

enum {
  DAP_EXCITER_FREQUENCY,
  DAP_EXCITER_DRIVE,
  DAP_EXCITER_EVEN,
  DAP_EXCITER_AMOUNT,
  DAP_EXCITER_LISTEN,
  DAP_EXCITER_TONE,
  DAP_EXCITER_OVERSAMPLING,
  DAP_EXCITER_PARAMS
};
#define DAP_EXCITER_BIAS 0.5
/* The level follower: its mean-square time constant, the floor it holds (-80 dBFS RMS), and the RMS the saturator sees
   at 0 dB drive (-12 dB): drive 12 dB puts the band's RMS at 1, where tanh bends clearly, drive 24 dB at 4. */
#define DAP_EXCITER_FOLLOW_S 0.010
#define DAP_EXCITER_FLOOR 1e-4
#define DAP_EXCITER_REFERENCE 0.25
#define DAP_EXCITER_OPEN 20000.0f /* tone at its top: no lowpass */

/* Two double lanes (Wasm f64x2) for the antiderivative, and their bit patterns. */
typedef double dap_exciter_d2 __attribute__((__vector_size__(16), __aligned__(16)));
typedef int64_t dap_exciter_l2 __attribute__((__vector_size__(16), __aligned__(16)));
typedef float dap_exciter_f2 __attribute__((__vector_size__(8), __aligned__(8)));

/* Per four channels: the two highpasses, the band's mean square and the ADAA memory (last scaled input and F of it),
   lanes 0-1 and 2-3, the curve's oversampler and the tone lowpass. */
typedef struct {
  dap_svf4 hp1, hp2, lp;
  dap_exciter_d2 power[2], x1[2], f1[2];
  dap_oversampler os;
} dap_exciter_group;

typedef struct {
  float sample_rate, frequency, drive_db, even, amount, tone;
  dap_svf_coefs hp, hp_to, lp; /* the highpasses in use and at the frequency's target; lp: the tone at its target */
  dap_smooth dry_s, tone_s, lp_s; /* the dry signal's gain (listen), the tone in octaves, the lowpass's share */
  dap_smooth2 drive_s, freq_s;    /* the drive in dB and the frequency in octaves */
  uint32_t listen, stages, lp_on;
  double scale, inv_scale, follow, odd, biased, tanh_b, logcosh_b; /* scale = drive gain x reference; odd = 1 - e, biased = e / c_b */
  double scale_to, inv_scale_to; /* scale and 1 / scale at the drive's target; scale and inv_scale glide toward them */
  uint32_t groups;
  dap_exciter_group *group;
} dap_exciter;

DAP_INLINE size_t dap_exciter_bytes(uint32_t channels) {
  return (size_t)((channels + 3u) / 4u) * sizeof(dap_exciter_group);
}

/* exp(t) for t in [-700, 0], two lanes: 2^k exp(r) with k = round(t / ln 2), r = t - k ln 2 (Cody-Waite, fdlibm's
   split of ln 2) and exp(r) by its Taylor series to r^13 (|r| <= ln 2 / 2: remainder below 1e-17). */
DAP_INLINE dap_exciter_d2 dap_exciter_exp(dap_exciter_d2 t) {
  const dap_exciter_d2 shift = { 6755399441055744.0, 6755399441055744.0 }; /* 1.5 * 2^52: adding it rounds to integer */
  dap_exciter_d2 kd = t * 1.4426950408889634074 + shift;
  dap_exciter_l2 k = (dap_exciter_l2)kd - (dap_exciter_l2)shift;
  kd -= shift;
  dap_exciter_d2 r = (t - kd * 6.93147180369123816490e-01) - kd * 1.90821492927058770002e-10;
  dap_exciter_d2 r2 = r * r, r4 = r2 * r2, r8 = r4 * r4; /* Estrin's scheme: a short dependency chain */
  dap_exciter_d2 a0 = 1.0 + r, a1 = 0.5 + r * (1.0 / 6.0), a2 = 1.0 / 24.0 + r * (1.0 / 120.0);
  dap_exciter_d2 a3 = 1.0 / 720.0 + r * (1.0 / 5040.0), a4 = 1.0 / 40320.0 + r * (1.0 / 362880.0);
  dap_exciter_d2 a5 = 1.0 / 3628800.0 + r * (1.0 / 39916800.0), a6 = 1.0 / 479001600.0 + r * (1.0 / 6227020800.0);
  dap_exciter_d2 b0 = a0 + a1 * r2, b1 = a2 + a3 * r2, b2 = a4 + a5 * r2;
  dap_exciter_d2 p = (b0 + b1 * r4) + (b2 + a6 * r4) * r8;
  return p * (dap_exciter_d2)((k + 1023) << 52); /* 2^k from its exponent bits */
}

/* log1p(e) for e in [0, 1], two lanes: 2 atanh(s) with s = e / (2 + e) <= 1/3, its series to s^33 (remainder below
   2e-18 relative). */
DAP_INLINE dap_exciter_d2 dap_exciter_log1p(dap_exciter_d2 e) {
  dap_exciter_d2 s = e / (2.0 + e), z = s * s, z2 = z * z, z4 = z2 * z2, z8 = z4 * z4; /* Estrin's scheme */
  dap_exciter_d2 a0 = 1.0 + z * (1.0 / 3.0), a1 = 1.0 / 5.0 + z * (1.0 / 7.0), a2 = 1.0 / 9.0 + z * (1.0 / 11.0);
  dap_exciter_d2 a3 = 1.0 / 13.0 + z * (1.0 / 15.0), a4 = 1.0 / 17.0 + z * (1.0 / 19.0);
  dap_exciter_d2 a5 = 1.0 / 21.0 + z * (1.0 / 23.0), a6 = 1.0 / 25.0 + z * (1.0 / 27.0);
  dap_exciter_d2 a7 = 1.0 / 29.0 + z * (1.0 / 31.0);
  dap_exciter_d2 b0 = a0 + a1 * z2, b1 = a2 + a3 * z2, b2 = a4 + a5 * z2, b3 = a6 + a7 * z2;
  dap_exciter_d2 q = ((b0 + b1 * z4) + (b2 + b3 * z4) * z8) + (z8 * z8) * (1.0 / 33.0);
  return (s + s) * q;
}

DAP_INLINE dap_exciter_d2 dap_exciter_select(dap_exciter_l2 mask, dap_exciter_d2 yes, dap_exciter_d2 no) {
  return (dap_exciter_d2)(((dap_exciter_l2)yes & mask) | ((dap_exciter_l2)no & ~mask));
}
DAP_INLINE dap_exciter_d2 dap_exciter_abs(dap_exciter_d2 x) {
  return (dap_exciter_d2)((dap_exciter_l2)x & 0x7fffffffffffffffLL);
}
/* exp(-2a) for a >= 0, the exponent clamped at -700, where exp is below 1e-304. */
DAP_INLINE dap_exciter_d2 dap_exciter_decay(dap_exciter_d2 a) {
  dap_exciter_d2 t = -2.0 * a;
  return dap_exciter_exp(dap_exciter_select(t > -700.0, t, (dap_exciter_d2){ -700.0, -700.0 }));
}
/* log cosh x = |x| + log1p(exp(-2|x|)) - log 2 on two lanes. */
DAP_INLINE dap_exciter_d2 dap_exciter_logcosh(dap_exciter_d2 x) {
  dap_exciter_d2 a = dap_exciter_abs(x);
  return a + dap_exciter_log1p(dap_exciter_decay(a)) - 0.69314718055994530942;
}

DAP_INLINE double dap_exciter_s(const dap_exciter *x, double u) {
  return x->odd * tanh(u) + x->biased * (tanh(u + DAP_EXCITER_BIAS) - x->tanh_b);
}
/* F on two lanes, one exp for both curves: exp(-2|u + b|) is exp(-2|u|) e^-1 for u >= 0, exp(-2|u|) e for u <= -b
   and e^-1 / exp(-2|u|) in between (b = 1/2). */
DAP_INLINE dap_exciter_d2 dap_exciter_F2(const dap_exciter *x, dap_exciter_d2 u) {
  dap_exciter_d2 v = u + DAP_EXCITER_BIAS, a = dap_exciter_abs(u), e = dap_exciter_decay(a);
  dap_exciter_d2 ev = dap_exciter_select(u >= 0.0, e * 0.36787944117144233,
                                         dap_exciter_select(v <= 0.0, e * 2.7182818284590452, 0.36787944117144233 / e));
  dap_exciter_d2 lu = a + dap_exciter_log1p(e) - 0.69314718055994530942;
  dap_exciter_d2 lv = dap_exciter_abs(v) + dap_exciter_log1p(ev) - 0.69314718055994530942;
  return x->odd * lu + x->biased * (lv - x->logcosh_b - x->tanh_b * u);
}

/* The saturator's input scale at `db` of drive: the drive gain times the reference. */
DAP_INLINE double dap_exciter_scale(float db) {
  return exp((double)db * (2.302585092994045684 / 20.0)) * DAP_EXCITER_REFERENCE;
}

/* One sample of the drive and frequency glides (copies `drive` and `band`, the highpasses' coefficients `hp`). Where a
   glide has ended the values are those dap_exciter_set computed for the target, bit for bit. */
DAP_INLINE void dap_exciter_shape(dap_exciter *x, dap_smooth2 *drive, dap_smooth2 *band, dap_svf_coefs *hp) {
  if (dap_smooth2_moving(drive)) {
    float db = dap_smooth2_next(drive);
    int done = db == x->drive_db;
    x->scale = done ? x->scale_to : dap_exciter_scale(db);
    x->inv_scale = done ? x->inv_scale_to : 1.0 / x->scale;
  }
  if (dap_smooth2_moving(band)) {
    float octave = dap_smooth2_next(band);
    if (octave == band->target) *hp = x->hp_to;
    else dap_svf_highpass(hp, tan(DAP_PI * exp2((double)octave) / (double)x->sample_rate), 1.41421356237309504880);
  }
}

/* A new curve: F at every stored input again. */
DAP_INLINE void dap_exciter_refresh(dap_exciter *x) {
  for (uint32_t g = 0; g < x->groups; g++)
    for (uint32_t half = 0; half < 2; half++) x->group[g].f1[half] = dap_exciter_F2(x, x->group[g].x1[half]);
}

DAP_INLINE void dap_exciter_set(dap_exciter *x, uint32_t param, float value) {
  switch (param) {
    case DAP_EXCITER_FREQUENCY: /* while fresh at once, else the process loops glide hp toward hp_to */
      x->frequency = dap_hz(value, 1000.0f, 16000.0f, x->sample_rate);
      dap_svf_highpass(&x->hp_to, tan(DAP_PI * (double)x->frequency / (double)x->sample_rate), 1.41421356237309504880);
      dap_smooth2_set(&x->freq_s, log2f(x->frequency));
      if (!dap_smooth2_moving(&x->freq_s)) x->hp = x->hp_to;
      return;
    case DAP_EXCITER_DRIVE:
      x->drive_db = dap_clamp(value, 0.0f, 24.0f);
      x->scale_to = dap_exciter_scale(x->drive_db);
      x->inv_scale_to = 1.0 / x->scale_to;
      dap_smooth2_set(&x->drive_s, x->drive_db);
      if (!dap_smooth2_moving(&x->drive_s)) x->scale = x->scale_to, x->inv_scale = x->inv_scale_to;
      return; /* the stored input is already scaled: F of it is unchanged */
    case DAP_EXCITER_EVEN:
      x->even = dap_clamp(value, 0.0f, 1.0f);
      x->odd = 1.0 - (double)x->even;
      x->biased = (double)x->even / (1.0 - x->tanh_b * x->tanh_b);
      dap_exciter_refresh(x);
      return;
    case DAP_EXCITER_AMOUNT: x->amount = dap_clamp(value, 0.0f, 1.0f); return;
    case DAP_EXCITER_LISTEN:
      x->listen = dap_clamp(value, 0.0f, 1.0f) >= 0.5f;
      dap_smooth_set(&x->dry_s, x->listen ? 0.0f : 1.0f);
      return;
    case DAP_EXCITER_TONE: {
      x->tone = dap_clamp(value, 1000.0f, DAP_EXCITER_OPEN);
      float hz = dap_hz(x->tone, 1000.0f, DAP_EXCITER_OPEN, x->sample_rate);
      dap_svf_lowpass(&x->lp, tan(DAP_PI * (double)hz / (double)x->sample_rate), 1.41421356237309504880);
      dap_smooth_set(&x->tone_s, log2f(hz));
      dap_smooth_set(&x->lp_s, x->tone < DAP_EXCITER_OPEN ? 1.0f : 0.0f);
      return;
    }
    case DAP_EXCITER_OVERSAMPLING: {
      uint32_t stages = (uint32_t)dap_clamp(value + 0.5f, 0.0f, 1.0f);
      if (stages != x->stages) { /* the filters of the old rate mean nothing at the new one */
        x->stages = stages;
        for (uint32_t g = 0; g < x->groups; g++) dap_oversampler_reset(&x->group[g].os);
      }
      return;
    }
    default: return;
  }
}

DAP_INLINE void dap_exciter_reset(dap_exciter *x) {
  for (uint32_t g = 0; g < x->groups; g++) {
    dap_exciter_group *p = &x->group[g];
    p->hp1 = p->hp2 = p->lp = (dap_svf4){ 0 };
    dap_oversampler_reset(&p->os);
    for (uint32_t half = 0; half < 2; half++) {
      p->power[half] = p->x1[half] = (dap_exciter_d2){ 0.0, 0.0 };
      p->f1[half] = dap_exciter_F2(x, p->x1[half]); /* 0 but for rounding in log cosh */
    }
  }
  dap_smooth_reset(&x->dry_s);
  dap_smooth_reset(&x->tone_s);
  dap_smooth_reset(&x->lp_s);
  dap_smooth2_reset(&x->drive_s);
  dap_smooth2_reset(&x->freq_s);
  x->scale = x->scale_to;
  x->inv_scale = x->inv_scale_to;
  x->hp = x->hp_to;
  x->lp_on = 0;
}

/* memory: dap_exciter_bytes(channels) bytes, 16-byte aligned. */
DAP_INLINE void dap_exciter_init(dap_exciter *x, float sample_rate, uint32_t channels, void *memory) {
  x->sample_rate = sample_rate;
  x->groups = (channels + 3u) / 4u;
  x->group = (dap_exciter_group *)memory;
  x->tanh_b = tanh(DAP_EXCITER_BIAS);
  x->follow = 1.0 - exp(-1.0 / (DAP_EXCITER_FOLLOW_S * (double)sample_rate));
  x->logcosh_b = dap_exciter_logcosh((dap_exciter_d2){ DAP_EXCITER_BIAS, DAP_EXCITER_BIAS })[0];
  for (uint32_t g = 0; g < x->groups; g++) {
    x->group[g].x1[0] = x->group[g].x1[1] = (dap_exciter_d2){ 0.0, 0.0 };
    dap_oversampler_init(&x->group[g].os, 1);
  }
  float a = dap_smooth_coefficient(DAP_SMOOTH_SECONDS, sample_rate);
  dap_smooth_init(&x->dry_s, 1.0f, a, 1e-6f);
  dap_smooth_init(&x->tone_s, log2f(DAP_EXCITER_OPEN), a, 1e-4f);
  dap_smooth_init(&x->lp_s, 0.0f, a, 1e-6f);
  float a2 = dap_smooth_coefficient2(DAP_SMOOTH_SECONDS, sample_rate);
  dap_smooth2_init(&x->drive_s, 12.0f, a2, 1e-4f);
  dap_smooth2_init(&x->freq_s, log2f(3000.0f), a2, 1e-4f);
  x->listen = 0;
  x->stages = 1;
  dap_exciter_set(x, DAP_EXCITER_TONE, DAP_EXCITER_OPEN);
  dap_exciter_set(x, DAP_EXCITER_FREQUENCY, 3000.0f);
  dap_exciter_set(x, DAP_EXCITER_DRIVE, 12.0f);
  dap_exciter_set(x, DAP_EXCITER_EVEN, 0.3f);
  dap_exciter_set(x, DAP_EXCITER_AMOUNT, 0.25f);
  dap_exciter_reset(x);
}

/* The band's RMS level L for two lanes (`half` 0: lanes 0-1, 1: lanes 2-3) of h, at least the floor; updates the
   mean square. */
DAP_INLINE dap_exciter_d2 dap_exciter_level(const dap_exciter *x, dap_exciter_group *p, uint32_t half, dap_exciter_d2 hd) {
  const dap_exciter_d2 floor2 = { DAP_EXCITER_FLOOR * DAP_EXCITER_FLOOR, DAP_EXCITER_FLOOR * DAP_EXCITER_FLOOR };
  dap_exciter_d2 power = p->power[half] + x->follow * (hd * hd - p->power[half]);
  p->power[half] = power;
  return __builtin_elementwise_sqrt(dap_exciter_select(power > floor2, power, floor2));
}

/* The ADAA quotient of s from the stored input to u, two lanes; `live` masks the lanes that carry a channel, so an idle
   lane's constant input never takes the scalar fallback. */
DAP_INLINE dap_exciter_d2 dap_exciter_adaa(const dap_exciter *x, dap_exciter_group *p, uint32_t half, dap_exciter_d2 u,
                                           dap_exciter_l2 live) {
  dap_exciter_d2 x1 = p->x1[half], d = u - x1, fu = dap_exciter_F2(x, u);
  dap_exciter_d2 s = (fu - p->f1[half]) / d;
  dap_exciter_d2 ad = (dap_exciter_d2)((dap_exciter_l2)d & 0x7fffffffffffffffLL);
  dap_exciter_l2 near = ~(ad > DAP_ADAA_SATURATE_EPS) & live; /* NaN takes the fallback, as in the scalar test */
  if (near[0] | near[1])
    for (uint32_t l = 0; l < 2; l++)
      if (near[l]) s[l] = dap_exciter_s(x, 0.5 * (u[l] + x1[l]));
  p->x1[half] = u;
  p->f1[half] = fu;
  return s;
}

/* The saturated, antialiased wet signal of two lanes of h at 1x. The band enters the curve divided by its RMS level L
   (at least the floor) and leaves it multiplied by L, so the curve sees the same level whatever the band's:
   s(u) L / scale with u = scale h / L, which is h wherever s is linear. */
DAP_INLINE dap_exciter_f2 dap_exciter_wet(const dap_exciter *x, dap_exciter_group *p, uint32_t half, dap_exciter_d2 hd,
                                          dap_exciter_l2 live) {
  dap_exciter_d2 level = dap_exciter_level(x, p, half, hd);
  dap_exciter_d2 s = dap_exciter_adaa(x, p, half, x->scale * hd / level, live);
  return __builtin_convertvector(s * (level * x->inv_scale), dap_exciter_f2);
}

/* The wet signal of a whole group at 2x: u = scale h / L as at 1x, up through the halfbands, s on both oversampled
   samples through the ADAA, down, times L / scale. Only the curve runs at the high rate; the follower, the highpasses
   and the dry path stay at the base rate. `packed`: one or two channels, both halfband paths in one vector. */
DAP_INLINE dap_v4 dap_exciter_wet2(const dap_exciter *x, dap_exciter_group *p, dap_v4 h, uint32_t lanes,
                                   dap_exciter_l2 live0, dap_exciter_l2 live1, uint32_t packed) {
  dap_exciter_d2 l0 = dap_exciter_level(x, p, 0, __builtin_convertvector(__builtin_shufflevector(h, h, 0, 1), dap_exciter_d2));
  dap_exciter_d2 l1 = { 1.0, 1.0 }, u1 = { 0.0, 0.0 };
  dap_exciter_d2 u0 = x->scale * __builtin_convertvector(__builtin_shufflevector(h, h, 0, 1), dap_exciter_d2) / l0;
  if (lanes > 2) {
    dap_exciter_d2 h23 = __builtin_convertvector(__builtin_shufflevector(h, h, 2, 3), dap_exciter_d2);
    l1 = dap_exciter_level(x, p, 1, h23);
    u1 = x->scale * h23 / l1;
  }
  dap_v4 u = __builtin_shufflevector(__builtin_convertvector(u0, dap_exciter_f2), __builtin_convertvector(u1, dap_exciter_f2),
                                     0, 1, 2, 3);
  dap_v4 s;
  if (packed) { /* pairs[0] = {earlier 0, earlier 1, later 0, later 1} */
    dap_v4 pairs[1];
    dap_oversampler_up2(&p->os, u, pairs, 1);
    dap_exciter_d2 se = dap_exciter_adaa(x, p, 0, __builtin_convertvector(__builtin_shufflevector(pairs[0], pairs[0], 0, 1), dap_exciter_d2), live0);
    dap_exciter_d2 sl = dap_exciter_adaa(x, p, 0, __builtin_convertvector(__builtin_shufflevector(pairs[0], pairs[0], 2, 3), dap_exciter_d2), live0);
    pairs[0] = __builtin_shufflevector(__builtin_convertvector(se, dap_exciter_f2), __builtin_convertvector(sl, dap_exciter_f2), 0, 1, 2, 3);
    s = dap_oversampler_down2(&p->os, pairs, 1);
  } else {
    dap_v4 buf[2];
    dap_oversampler_up_n(&p->os, u, buf, 1);
    for (uint32_t j = 0; j < 2; j++) {
      dap_exciter_d2 s0 = dap_exciter_adaa(x, p, 0, __builtin_convertvector(__builtin_shufflevector(buf[j], buf[j], 0, 1), dap_exciter_d2), live0);
      dap_exciter_d2 s1 = { 0.0, 0.0 };
      if (lanes > 2)
        s1 = dap_exciter_adaa(x, p, 1, __builtin_convertvector(__builtin_shufflevector(buf[j], buf[j], 2, 3), dap_exciter_d2), live1);
      buf[j] = __builtin_shufflevector(__builtin_convertvector(s0, dap_exciter_f2), __builtin_convertvector(s1, dap_exciter_f2), 0, 1, 2, 3);
    }
    s = dap_oversampler_down_n(&p->os, buf, 1);
  }
  dap_exciter_d2 w0 = __builtin_convertvector(__builtin_shufflevector(s, s, 0, 1), dap_exciter_d2) * (l0 * x->inv_scale);
  dap_exciter_d2 w1 = __builtin_convertvector(__builtin_shufflevector(s, s, 2, 3), dap_exciter_d2) * (l1 * x->inv_scale);
  return __builtin_shufflevector(__builtin_convertvector(w0, dap_exciter_f2), __builtin_convertvector(w1, dap_exciter_f2), 0, 1, 2, 3);
}

/* A NaN or infinite input left in the ADAA state or the level would make every later output NaN: such a lane restarts
   from 0. F2 of an unchanged lane is recomputed from the same value, so its bits stay. A mean square far under the
   floor's (1e-8) is 0 to the output: it is set to 0 before silence decays it into subnormals (about 7 s at 48 kHz), as
   the filters' states are flushed. */
DAP_INLINE void dap_exciter_sanitize(dap_exciter *x, dap_exciter_group *p) {
  for (uint32_t half = 0; half < 2; half++) {
    for (uint32_t l = 0; l < 2; l++) if (p->power[half][l] < 1e-30) p->power[half][l] = 0.0;
    dap_exciter_d2 a = p->x1[half], w = p->power[half];
    if (a[0] - a[0] == 0.0 && a[1] - a[1] == 0.0 && w[0] - w[0] == 0.0 && w[1] - w[1] == 0.0) continue;
    for (uint32_t l = 0; l < 2; l++)
      if (!(a[l] - a[l] == 0.0) || !(w[l] - w[l] == 0.0)) a[l] = 0.0, w[l] = 0.0;
    p->x1[half] = a;
    p->power[half] = w;
    p->f1[half] = dap_exciter_F2(x, a);
  }
}

/* The general path: the curve at 2x, or listen or tone away from their defaults or gliding. Each group starts from the
   same glides and advances them alike. */
static inline __attribute__((noinline)) void dap_exciter_process_full(dap_exciter *x, const float *const *in,
                                                                      float *const *out, uint32_t channels,
                                                                      uint32_t frames) {
  const float amount = x->amount;
  const dap_svf_coefs hp0 = x->hp;
  const double scale0 = x->scale, inv_scale0 = x->inv_scale;
  const uint32_t stages = x->stages;
  const int shaping = dap_smooth2_moving(&x->drive_s) || dap_smooth2_moving(&x->freq_s);
  const int listening = dap_smooth_moving(&x->dry_s) || x->dry_s.value != 1.0f;
  const int toning = dap_smooth_moving(&x->lp_s) || x->lp_s.value != 0.0f;
  const int gliding = dap_smooth_moving(&x->tone_s);
  if (toning && !x->lp_on) /* the lowpass starts from silence, at the lp_s glide's first small share */
    for (uint32_t g = 0; g < x->groups; g++) x->group[g].lp = (dap_svf4){ 0 };
  x->lp_on = toning;
  dap_smooth dry = x->dry_s, tone = x->tone_s, share = x->lp_s;
  dap_smooth2 drive = x->drive_s, band = x->freq_s;
  dap_svf_coefs hp = hp0;
  for (uint32_t grp = 0; grp < x->groups; grp++) {
    dap_exciter_group *p = &x->group[grp];
    uint32_t c0 = 4 * grp, lanes = channels - c0 < 4 ? channels - c0 : 4;
    const dap_exciter_l2 live0 = { 0 < lanes ? -1 : 0, 1 < lanes ? -1 : 0 };
    const dap_exciter_l2 live1 = { 2 < lanes ? -1 : 0, 3 < lanes ? -1 : 0 };
    dap_svf4 hp1 = p->hp1, hp2 = p->hp2, lp = p->lp;
    dap_svf_coefs lc = x->lp;
    dry = x->dry_s, tone = x->tone_s, share = x->lp_s;
    drive = x->drive_s, band = x->freq_s, hp = hp0, x->scale = scale0, x->inv_scale = inv_scale0;
    for (uint32_t i = 0; i < frames; i++) {
      if (shaping) dap_exciter_shape(x, &drive, &band, &hp);
      dap_v4 v = { 0.0f, 0.0f, 0.0f, 0.0f };
      for (uint32_t l = 0; l < lanes; l++) v[l] = in[c0 + l][i];
      dap_v4 h = dap_svf4_tick(&hp1, &hp, v), w;
      if (stages) {
        w = dap_exciter_wet2(x, p, h, lanes, live0, live1, lanes <= 2);
      } else {
        dap_exciter_d2 h01 = __builtin_convertvector(__builtin_shufflevector(h, h, 0, 1), dap_exciter_d2);
        dap_exciter_f2 w0 = dap_exciter_wet(x, p, 0, h01, live0), w1 = { 0.0f, 0.0f };
        if (lanes > 2)
          w1 = dap_exciter_wet(x, p, 1, __builtin_convertvector(__builtin_shufflevector(h, h, 2, 3), dap_exciter_d2), live1);
        w = __builtin_shufflevector(w0, w1, 0, 1, 2, 3);
      }
      dap_v4 added = dap_svf4_tick(&hp2, &hp, w);
      if (toning) {
        if (gliding) { /* the cutoff glides in octaves: its coefficients per sample while it moves */
          double hz = exp2((double)dap_smooth_next(&tone));
          dap_svf_lowpass(&lc, tan(DAP_PI * hz / (double)x->sample_rate), 1.41421356237309504880);
        }
        dap_v4 low = dap_svf4_tick(&lp, &lc, added);
        added += dap_smooth_next(&share) * (low - added);
      }
      if (listening) v = dap_smooth_next(&dry) * v + amount * added;
      else if (amount != 0.0f) v += amount * added;
      for (uint32_t l = 0; l < lanes; l++) out[c0 + l][i] = v[l];
    }
    p->hp1.ic1 = dap_v4_flush(hp1.ic1);
    p->hp1.ic2 = dap_v4_flush(hp1.ic2);
    p->hp2.ic1 = dap_v4_flush(hp2.ic1);
    p->hp2.ic2 = dap_v4_flush(hp2.ic2);
    p->lp.ic1 = dap_v4_flush(lp.ic1);
    p->lp.ic2 = dap_v4_flush(lp.ic2);
    if (stages) dap_oversampler_flush(&p->os);
    dap_exciter_sanitize(x, p);
  }
  x->dry_s = dry;
  x->tone_s = tone;
  x->lp_s = share;
  x->drive_s = drive;
  x->freq_s = band;
  x->hp = hp;
}

/* in[c] and out[c] for c < channels (the count given to init); out may alias in. */
DAP_INLINE void dap_exciter_process(dap_exciter *x, const float *const *in, float *const *out, uint32_t channels,
                                    uint32_t frames) {
  if (frames) /* from the first sample on, a change glides */
    x->dry_s.fresh = x->tone_s.fresh = x->lp_s.fresh = x->drive_s.fresh = x->freq_s.fresh = 0;
  if (x->stages || dap_smooth_moving(&x->dry_s) || x->dry_s.value != 1.0f || dap_smooth_moving(&x->lp_s) ||
      x->lp_s.value != 0.0f || dap_smooth2_moving(&x->drive_s) || dap_smooth2_moving(&x->freq_s)) {
    dap_exciter_process_full(x, in, out, channels, frames);
    return;
  }
  /* 1x with listen off and the tone open: the loop of 5c848f2. */
  const float amount = x->amount;
  const dap_svf_coefs hp = x->hp;
  for (uint32_t grp = 0; grp < x->groups; grp++) {
    dap_exciter_group *p = &x->group[grp];
    uint32_t c0 = 4 * grp, lanes = channels - c0 < 4 ? channels - c0 : 4;
    const dap_exciter_l2 live0 = { 0 < lanes ? -1 : 0, 1 < lanes ? -1 : 0 };
    const dap_exciter_l2 live1 = { 2 < lanes ? -1 : 0, 3 < lanes ? -1 : 0 };
    dap_svf4 hp1 = p->hp1, hp2 = p->hp2;
    for (uint32_t i = 0; i < frames; i++) {
      dap_v4 v = { 0.0f, 0.0f, 0.0f, 0.0f };
      for (uint32_t l = 0; l < lanes; l++) v[l] = in[c0 + l][i];
      dap_v4 h = dap_svf4_tick(&hp1, &hp, v);
      dap_exciter_d2 h01 = __builtin_convertvector(__builtin_shufflevector(h, h, 0, 1), dap_exciter_d2);
      dap_exciter_f2 w0 = dap_exciter_wet(x, p, 0, h01, live0), w1 = { 0.0f, 0.0f };
      if (lanes > 2) /* the same branch for the whole call */
        w1 = dap_exciter_wet(x, p, 1, __builtin_convertvector(__builtin_shufflevector(h, h, 2, 3), dap_exciter_d2), live1);
      dap_v4 added = dap_svf4_tick(&hp2, &hp, __builtin_shufflevector(w0, w1, 0, 1, 2, 3));
      if (amount != 0.0f) v += amount * added; /* the same branch for the whole call */
      for (uint32_t l = 0; l < lanes; l++) out[c0 + l][i] = v[l];
    }
    p->hp1.ic1 = dap_v4_flush(hp1.ic1);
    p->hp1.ic2 = dap_v4_flush(hp1.ic2);
    p->hp2.ic1 = dap_v4_flush(hp2.ic1);
    p->hp2.ic2 = dap_v4_flush(hp2.ic2);
    dap_exciter_sanitize(x, p);
  }
}

#endif
