/* True-peak detection after ITU-R BS.1770-4 (10/2015), Annex 2: oversample, low-pass interpolate, take the absolute
   value. The interpolator is the Annex's own "order 48, 4-phase, FIR interpolating" filter, whose coefficients are
   multiples of 2^-16 and therefore exact in float32. Its 48 taps are symmetric, so the four phases estimate the signal
   at 1/8, 3/8, 5/8 and 7/8 of a sample past x[n-6]; the Annex's 12.04 dB attenuation is not needed in floating point.

   Oversampling factor by input rate, as the Annex states it: 4x for 48 kHz (to "at least 192 kHz"), 2x for 96 kHz
   ("a 2x over-sampling would be sufficient"), and by the same reasoning none from 176.4 kHz on. The 44.1 kHz family
   follows its 48 kHz counterpart: 4x below 88.2 kHz, 2x from 88.2 kHz, 1x (the sample itself) from 176.4 kHz. The 2x
   mode evaluates phases 0 and 2 (1/8 and 5/8), i.e. the even taps of the same prototype, a 24-tap 2x interpolator.

   One addition to the Annex: each tick also takes |x[n-6]|, the sample itself, so a reading is never below the sample
   peak. The Annex allows "a method that gives similar or superior results"; a sample is an exact point of the
   waveform, so this can only move a reading toward the true value. A tick therefore covers the interval
   [n-6, n-5) of the input: DAP_TRUE_PEAK_DELAY samples late, from the DAP_TRUE_PEAK_SPAN samples x[n-11 .. n].

   Accuracy, from the filter itself (tests/lib/true_peak.test.ts): each phase's passband gain ripples by +0.22/-0.24
   dB below 0.4 fs, and the worst-case under-read of 4x sampling is 0.55 dB at 0.45 fs and 0.69 dB at 0.5 fs
   (Annex 2, Appendix 1). EBU Tech 3341 (V4, November 2023) tolerates +0.2/-0.4 dB for its true-peak test signals.

   Why this design: the Annex's filter is the reference most meters reproduce, so readings compare across meters; a
   longer interpolator would under-read less but read differently from them. Float32 is enough: its rounding over 12
   taps (about 1e-6 relative) is negligible next to the filter's own ripple (3%).
   VERIFIED: tests/lib/true_peak.test.ts: the coefficients equal the Annex's table exactly; steady tones up to 0.4 fs
   read 0 to +0.22 dB above their amplitude at 44.1, 48 and 96 kHz; a 15 kHz burst at 40 sub-sample offsets reads
   0.03 to 0.17 dB below its band-limited peak; a reading never falls below its sample. tests/analysis/
   loudness_meter.test.ts: EBU Tech 3341 cases 15 to 19 read -6.02, -5.98, -6.32, -6.03 and +3.03 dBTP (expected -6,
   -6, -6, -6, +3, tolerance +0.2/-0.4), cases 20 to 23 read -0.13, -0.08, -0.20, -0.08 dBTP (expected 0). */
#ifndef DAP_TRUE_PEAK_H
#define DAP_TRUE_PEAK_H

#include "../dap.h"

#define DAP_TRUE_PEAK_TAPS 12u
#define DAP_TRUE_PEAK_DELAY 6u /* a tick covers [n - 6, n - 5) */
#define DAP_TRUE_PEAK_SPAN 12u /* and reads x[n - 11 .. n] */

/* BS.1770-4 Annex 2, phase p, tap m (the Annex's table row m, column p), times 2^16. */
static const int32_t dap_true_peak_annex[DAP_TRUE_PEAK_TAPS][4] = {
    {112, -1912, -1240, -544},        {720, 1920, 2168, 976},          {-1288, -3392, -3816, -1744},
    {2176, 5840, 6656, 3120},         {-3896, -10912, -13128, -6704},  {9000, 30480, 51104, 63712},
    {63712, 51104, 30480, 9000},      {-6704, -13128, -10912, -3896},  {3120, 6656, 5840, 2176},
    {-1744, -3816, -3392, -1288},     {976, 2168, 1920, 720},          {-544, -1240, -1912, 112},
};

typedef struct {
  float x[2 * DAP_TRUE_PEAK_TAPS]; /* the last 12 samples, stored twice so a window is contiguous */
  float c[4][DAP_TRUE_PEAK_TAPS];  /* phase coefficients, oldest sample first */
  float ct[DAP_TRUE_PEAK_TAPS][4]; /* c transposed for dap_true_peak4_tick: ct[k][p] = c[p][k] */
  uint32_t pos, phases, step;      /* phases evaluated: 4 (4x), 2 (2x, every second phase) or 0 (1x) */
} dap_true_peak;

/* Oversampling factor for a sample rate: 4, 2 or 1. */
DAP_INLINE uint32_t dap_true_peak_factor(float sample_rate) {
  return sample_rate >= 176400.0f ? 1u : sample_rate >= 88200.0f ? 2u : 4u;
}

DAP_INLINE void dap_true_peak_reset(dap_true_peak *t) {
  for (uint32_t i = 0; i < 2 * DAP_TRUE_PEAK_TAPS; i++) t->x[i] = 0.0f;
  t->pos = 0;
}

DAP_INLINE void dap_true_peak_init(dap_true_peak *t, float sample_rate) {
  uint32_t factor = dap_true_peak_factor(sample_rate);
  t->phases = factor == 1 ? 0u : factor;
  t->step = factor == 2 ? 2u : 1u;
  /* y_p[n] = sum_m A[m][p] x[n - m]; the window holds x[n - 11 + k] at k, so c[p][k] = A[11 - k][p]. */
  for (uint32_t p = 0; p < 4; p++)
    for (uint32_t k = 0; k < DAP_TRUE_PEAK_TAPS; k++)
      t->ct[k][p] = t->c[p][k] = (float)dap_true_peak_annex[DAP_TRUE_PEAK_TAPS - 1 - k][p] * (1.0f / 65536.0f);
  dap_true_peak_reset(t);
}

/* Takes x[n]; returns the largest magnitude of the interval [n - 6, n - 5): |x[n - 6]| and the interpolated values. At
   1x it returns |x[n]| (no delay). */
DAP_INLINE float dap_true_peak_tick(dap_true_peak *t, float x) {
  if (!t->phases) return fabsf(x);
  uint32_t p = t->pos = t->pos == DAP_TRUE_PEAK_TAPS - 1 ? 0u : t->pos + 1;
  t->x[p] = t->x[p + DAP_TRUE_PEAK_TAPS] = x;
  const float *w = t->x + p + 1; /* w[k] = x[n - 11 + k] */
  float peak = fabsf(w[DAP_TRUE_PEAK_TAPS - 1 - DAP_TRUE_PEAK_DELAY]);
  for (uint32_t q = 0; q < 4; q += t->step) {
    float acc = 0.0f;
    for (uint32_t k = 0; k < DAP_TRUE_PEAK_TAPS; k++) acc += t->c[q][k] * w[k];
    peak = fmaxf(peak, fabsf(acc));
  }
  return peak;
}

#ifdef __wasm_simd128__
#include <wasm_simd128.h>

/* dap_true_peak_tick with the four phases in the four lanes of one f32x4: lane p sums c[p][k] w[k] over k in the
   scalar order, so each phase's value has the scalar's bits. The scalar tick folds the phases into the peak with
   fmaxf, one after another; every operand is an absolute value (sign bit clear), so that chain returns the largest
   operand that is not NaN, or a NaN when all are NaN, whatever the order. Here NaN lanes (and the odd phases at 2x)
   become -inf, a lane-wise max and two shuffles give the largest phase, and the sample's own magnitude joins last.
   VERIFIED: tests/lib/true_peak_simd.test.ts feeds both ticks noise at three levels, zeros of both signs, subnormals,
   float32's extremes, +-inf and NaN at 44.1, 48, 88.2, 96 and 192 kHz: equal bits wherever the scalar reading is a
   number, NaN wherever it is NaN. Speed: effects/limiter.h and analysis/loudness_meter.h. */
DAP_INLINE float dap_true_peak4_tick(dap_true_peak *t, float x) {
  if (!t->phases) return fabsf(x);
  uint32_t p = t->pos = t->pos == DAP_TRUE_PEAK_TAPS - 1 ? 0u : t->pos + 1;
  t->x[p] = t->x[p + DAP_TRUE_PEAK_TAPS] = x;
  const float *w = t->x + p + 1; /* w[k] = x[n - 11 + k] */
  float peak = fabsf(w[DAP_TRUE_PEAK_TAPS - 1 - DAP_TRUE_PEAK_DELAY]);
  v128_t acc = wasm_f32x4_splat(0.0f);
  for (uint32_t k = 0; k < DAP_TRUE_PEAK_TAPS; k++)
    acc = wasm_f32x4_add(acc, wasm_f32x4_mul(wasm_v128_load(t->ct[k]), wasm_v128_load32_splat(w + k)));
  v128_t a = wasm_f32x4_abs(acc), none = wasm_f32x4_splat(-INFINITY);
  v128_t m = wasm_v128_bitselect(a, none, wasm_f32x4_eq(a, a));
  if (t->step == 2u) m = wasm_v128_bitselect(none, m, wasm_i32x4_make(0, -1, 0, -1));
  m = wasm_f32x4_max(m, wasm_i32x4_shuffle(m, m, 2, 3, 0, 1));
  m = wasm_f32x4_max(m, wasm_i32x4_shuffle(m, m, 1, 0, 3, 2));
  float most = wasm_f32x4_extract_lane(m, 0);
  if (peak != peak) return most == -INFINITY ? peak : most;
  return most > peak ? most : peak;
}
#endif

/* Samples a tick lags its input (0 at 1x), and how many input samples one reading depends on (1 at 1x). */
DAP_INLINE uint32_t dap_true_peak_delay(const dap_true_peak *t) { return t->phases ? DAP_TRUE_PEAK_DELAY : 0u; }
DAP_INLINE uint32_t dap_true_peak_span(const dap_true_peak *t) { return t->phases ? DAP_TRUE_PEAK_SPAN : 1u; }

#endif
