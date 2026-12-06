/* Building blocks of the feed-forward dynamics processors (effects/sidechain_compressor, effects/transient_shaper,
   effects/dynamic_eq, modulators/envelope_follower), after D. Giannoulis, M. Massberg and J. D. Reiss, "Digital
   Dynamic Range Compressor Design - A Tutorial and Analysis", J. Audio Eng. Soc. 60(6), 2012, pp. 399-408.

   - dap_dyn_db(m): a magnitude in dB, 20 log10 clamp(m, 1e-6, 1e9): -120 dB (DAP_DYN_FLOOR_DB) for 0, negative values
     and NaN, +180 dB for infinity. dap_dyn_power_db(p): a mean square in dB, 10 log10 clamp(p, 1e-12, 1e18), the same
     range. Both call libm's log2f: futils' fast log2 errs by up to 0.0029 dB, log2f by 6e-6 dB (measured on
     [1e-6, 64], 2026-12-05), and the level is what a static curve and a follower's output are judged by.
   - dap_dyn_gain(db): 10^(db / 20) through futils' fast exp2 (Vital's polynomial; relative error below 6.3e-6, so
     5.5e-5 dB, measured on [-40, 8] octaves, 2026-12-05), with db clamped to [-240, 240] so the exponent stays where
     the polynomial is valid. 0 dB and -0 dB give exactly 1, so a neutral setting multiplies by 1 and passes bit for
     bit.
   - dap_dyn_curve, dap_dyn_curve_set(curve, T, R, W) and dap_dyn_reduction(curve, level): the paper's gain computer
     with threshold T, ratio R and a quadratic soft knee of width W (all dB), the static curve
       y_G = x_G                                   where 2 (x_G - T) < -W
       y_G = x_G + (1/R - 1) (x_G - T + W/2)^2 / (2W)  where 2 |x_G - T| <= W
       y_G = T + (x_G - T) / R                     where 2 (x_G - T) > W.
     dap_dyn_reduction returns the gain reduction x_G - y_G >= 0 without branches: with s = 1 - 1/R, d = clamp(x_G - T
     + W/2, 0, W) and e = max(x_G - T - W/2, 0) it is s (d^2 / (2W) + e), so W = 0 is a hard knee where the level T
     itself gets no reduction, and ratio 1 gives exactly 0 at every level. The caller clamps R >= 1 and W >= 0.
   - dap_dyn_coefficient(t, fs): a = exp(-1 / (t fs)), 0 for t <= 0, the paper's one-pole coefficient for a time
     constant t: a step covers 1 - 1/e of its way in t seconds.
   - dap_dyn_follower and dap_dyn_follow(follower, input, attack, release): the paper's smooth branching peak
     detector, y' = a y + (1 - a) input with a = attack while input > y and release otherwise. The follower stores
     the last input and the distance d = y - input and updates d' = a ((last input - input) + d), returning input +
     d'. Stored as y itself, y' = input + a (y - input) stops short of a constant input once (1 - a) |y - input| is
     below half a float step: 3.6e-6 short of 0.5 with a 5 ms attack at 48 kHz (measured, 2026-12-05), and by the
     same arithmetic about 29 ppm of the level for a 20 ms time constant. The distance shrinks by a on every sample of
     a constant input until dap_flush zeroes it, so the follower reaches the input exactly; a = 0 returns the input.
   - DAP_DYN_CEILING: callers clamp a linear level to 1e9 (+180 dB) before following it, so an infinite sample cannot
     leave a follower at inf - inf = NaN for good.
   - dap_dyn_glide_init(glide, coefficient, fs): a follower's coefficient as c/lib/smooth.h's two-stage glide
     (dap_smooth2 over DAP_SMOOTH_SECONDS) on a itself, which takes its target within DAP_DYN_SNAP_COEFFICIENT (1e-7).
     A module sets each new attack or release coefficient into its glide and reads the glide per sample while it moves;
     at rest the glide returns the target, the coefficient dap_dyn_coefficient computed, so a constant time renders as
     before. Why: a time constant that steps changes the follower's speed at once, and a time of 0 ("follow at once")
     snaps the follower onto its input on the sample of the change. VERIFIED (2026-12-06, tests/click.ts' jumpScores, a
     220 Hz sine at 0.5 changed at its crest): attack from its maximum to 0 scored 65.19 (sidechain_compressor), 89.85
     (envelope_follower) and 8.42 against an 86.85 slow turn (gate), sidechain_eq's release from 0.08 s to 0 47.15 and
     its attack turned to 0 93.59, other releases turned to 0 3.38 to 4.10, each the snap of the step to 0; with the
     glide, 1.00 to 1.12. As a(n)
     leaves a smoothly, the follower's distance to its input, multiplied by a(n) on every sample, shrinks faster
     smoothly. Why a itself rather than the time: a time of 0 has a = 0 and no logarithm, and every a in [0, 1) is a
     valid follower on the way. Why two stages: a one-pole glide of a would start the speed-up with a corner. A glide of
     a from 1 to 0 takes its target after 4,589 samples at 48 kHz (95.6 ms), once both stages are within 1e-7; near
     a = 1 the float steps (6e-8) stall it sooner, which also ends it (dap_smooth2_next).
   - dap_dyn_svf, dap_dyn_svf_set(f, hz, q, fs) and dap_dyn_svf_tick(f, ic, x, &low): a linear trapezoidal
     state-variable filter (A. Simper, "Linear Trapezoidal Integrated SVF", Cytomic 2013; the topology of
     c/filters/trapezoidal_svf.h) for detector filters, without the libm pow that trapezoidal_svf.h's gain needs. The
     tick advances one channel's state ic[0..1] and returns the band state v1, with the lowpass v2 in low: highpass =
     x - k v1 - v2, bandpass with 0 dB peak gain = k v1. The caller flushes ic at the end of a block.

   Where the smoothing sits: the modules that compute a gain (sidechain_compressor, dynamic_eq) follow the gain
   reduction in dB after the gain computer, the placement the paper recommends, so attack and release act on the
   gain itself. The followers of a level (transient_shaper, envelope_follower) follow the linear level, so a release
   toward silence falls at a constant rate in dB, as an analog rectifier with an RC does.

   VERIFIED: tests/lib/dynamics.test.ts runs these functions compiled to Wasm (tests/lib/dynamics.c): the reduction
   equals the paper's curve computed in double within 1e-4 dB from -120 to +20 dB for (T, R, W) = (-24, 4, 6),
   (-24, 4, 0), (-30, 100, 0), (-20, 1.5, 24), (-10, 100, 24) and (-40, 2, 6), and is exactly 0 for ratio 1;
   dap_dyn_db and dap_dyn_power_db are within 1e-4 dB of 20 log10 and 10 log10 over their ranges, -120 dB for 0, -0,
   NaN and negative values, +180 dB for infinity; dap_dyn_gain is within 1e-4 dB of 10^(db/20) from -120 to +48 dB,
   exactly 1 at +-0 dB, and clamped beyond +-240 dB; the follower's step response is L (1 - a^(n+1)) within 1e-6 of
   L, it reaches the input exactly, its release from 0.5 follows r^(k+1) within 5e-7, coefficients 0 return the input,
   and on a moving input it stays within 2e-6 of the peak of the same recursion in double; a coefficient glide set
   while fresh jumps, and from 1 to 0 leaves a^n (1 + n (1 - a)) within 1e-6 (a = exp(-1 / (0.005 fs))), its first
   step (1 - a)^2, and ends at 0 within 4,600 samples. */
#ifndef DAP_LIB_DYNAMICS_H
#define DAP_LIB_DYNAMICS_H

#include "futils.h"
#include "smooth.h"

#define DAP_DYN_FLOOR_DB (-120.0f)
#define DAP_DYN_FLOOR 1e-6f          /* 10^(-120 / 20) */
#define DAP_DYN_POWER_FLOOR 1e-12f   /* its square */
#define DAP_DYN_CEILING 1e9f         /* +180 dB */
#define DAP_DYN_DB_PER_OCTAVE 6.0205999132796239f /* 20 log10(2) */

DAP_INLINE float dap_dyn_db(float magnitude) {
  float m = magnitude > DAP_DYN_FLOOR ? magnitude : DAP_DYN_FLOOR; /* NaN fails the comparison: floor */
  m = m < DAP_DYN_CEILING ? m : DAP_DYN_CEILING;
  return DAP_DYN_DB_PER_OCTAVE * log2f(m);
}

DAP_INLINE float dap_dyn_power_db(float power) {
  float p = power > DAP_DYN_POWER_FLOOR ? power : DAP_DYN_POWER_FLOOR;
  p = p < DAP_DYN_CEILING * DAP_DYN_CEILING ? p : DAP_DYN_CEILING * DAP_DYN_CEILING;
  return 0.5f * DAP_DYN_DB_PER_OCTAVE * log2f(p);
}

DAP_INLINE float dap_dyn_gain(float db) {
  float d = db > -240.0f ? (db < 240.0f ? db : 240.0f) : -240.0f;
  return dap_lib_f_exp2(d * (1.0f / DAP_DYN_DB_PER_OCTAVE));
}

/* a is a float: once t fs passes about 1e6, the rounding of 1 - a shifts the time constant by several percent (a 5 s
   release acts as 5.14 s at 192 kHz and 5.46 s at 768 kHz, computed in the review of 2026-12-05); at 48 kHz the
   rounding bound, half a float step over 1 - a, keeps a 5 s time constant within 0.8%. */
DAP_INLINE float dap_dyn_coefficient(float seconds, float sample_rate) {
  return seconds > 0.0f ? (float)exp(-1.0 / ((double)seconds * (double)sample_rate)) : 0.0f;
}

#define DAP_DYN_SNAP_COEFFICIENT 1e-7f

/* A follower coefficient's glide (see the header): starts fresh at `coefficient`, so the first set jumps. */
DAP_INLINE void dap_dyn_glide_init(dap_smooth2 *glide, float coefficient, float sample_rate) {
  dap_smooth2_init(glide, coefficient, dap_smooth_coefficient2(DAP_SMOOTH_SECONDS, sample_rate),
                   DAP_DYN_SNAP_COEFFICIENT);
}

/* dap_flush that also zeroes what is not finite: the end-of-block flush of recursive state, so one NaN or infinite
   sample cannot leave a filter broken for good. Finite states keep their bits. */
DAP_INLINE float dap_dyn_flush(float x) {
  float a = fabsf(x);
  return a >= 1e-20f && a <= 3.40282347e38f ? x : 0.0f;
}

/* A detector input beyond +-DAP_DYN_CEILING or not finite counts as silence, so it cannot poison a detector filter. */
DAP_INLINE float dap_dyn_sane(float x) { return fabsf(x) <= DAP_DYN_CEILING ? x : 0.0f; }

typedef struct {
  float threshold, knee, slope, inv_two_knee; /* slope = 1 - 1/R; inv_two_knee = 1 / (2W), 0 for W = 0 */
} dap_dyn_curve;

/* ratio >= 1 and knee >= 0 are the caller's to clamp. */
DAP_INLINE void dap_dyn_curve_set(dap_dyn_curve *c, float threshold_db, float ratio, float knee_db) {
  c->threshold = threshold_db;
  c->knee = knee_db;
  c->slope = (float)(1.0 - 1.0 / (double)ratio);
  c->inv_two_knee = knee_db > 0.0f ? (float)(0.5 / (double)knee_db) : 0.0f;
}

DAP_INLINE float dap_dyn_reduction(const dap_dyn_curve *c, float level_db) {
  float over = level_db - c->threshold, half = 0.5f * c->knee;
  float d = over + half;
  d = d > 0.0f ? (d < c->knee ? d : c->knee) : 0.0f;
  float e = over - half;
  e = e > 0.0f ? e : 0.0f;
  return c->slope * (d * d * c->inv_two_knee + e);
}

typedef struct {
  float input, distance; /* the value is input + distance */
} dap_dyn_follower;

DAP_INLINE float dap_dyn_follow(dap_dyn_follower *f, float input, float attack, float release) {
  float d = (f->input - input) + f->distance; /* the last value minus the new input: negative while rising */
  d = dap_flush(d * (d < 0.0f ? attack : release));
  f->input = input;
  f->distance = d;
  return input + d;
}

typedef struct {
  float k, a1, a2, a3;
} dap_dyn_svf;

DAP_INLINE void dap_dyn_svf_set(dap_dyn_svf *f, float hz, float q, float sample_rate) {
  double g = dap_prewarp(hz, sample_rate), k = 1.0 / (double)q, a1 = 1.0 / (1.0 + g * (g + k));
  f->k = (float)k;
  f->a1 = (float)a1;
  f->a2 = (float)(g * a1);
  f->a3 = (float)(g * g * a1);
}

/* One sample through state ic[0..1]; returns v1 (band) and stores v2 (low) in *low. */
DAP_INLINE float dap_dyn_svf_tick(const dap_dyn_svf *f, float *ic, float x, float *low) {
  float v3 = x - ic[1];
  float v1 = f->a1 * ic[0] + f->a2 * v3;
  float v2 = ic[1] + f->a2 * ic[0] + f->a3 * v3;
  ic[0] = 2.0f * v1 - ic[0];
  ic[1] = 2.0f * v2 - ic[1];
  *low = v2;
  return v1;
}

#endif
