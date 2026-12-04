/* Scalar versions of Vital's exact utilities, ported from Vital (vendor/vital/src/synthesis/framework/utils.h,
   poly_utils.h, poly_values.h and matrix.h, Copyright 2013-2019 Matt Tytel, GPL-3.0-or-later). Every Vital port
   includes this file, so one definition fixes the arithmetic that the ports share. Vital computes on 4-lane poly_float; a lane
   here is one float, with the operations in Vital's order and rounded the same way.

   Naming: utils::fooBar becomes dap_vital_foo_bar; the fast approximations of futils:: live in futils.h.

   Lane semantics follow Vital's NEON build, which is what the oracle (tools/vital-oracle, arm64) records:
   - min and max are NEON's vminq/vmaxq: NaN propagates and -0 < +0. Wasm's f32.min/f32.max behave the same.
   - to_int truncates toward zero and saturates (vcvtq_s32_f32); Wasm's i32.trunc_sat_f32_s does the same. Vital's SSE2
     build rounds there instead (_mm_cvtps_epi32 under the default MXCSR rounding), which changes trunc() and the
     interpolation offsets of memory.h and lookup_table.h. HYPOTHESIS: x86 recordings of those differ from arm64 ones;
     falsifier: run make oracle on x86 and diff tests/fixtures/vital.
   - mul_add(a, b, c) is a + b * c with two roundings (vaddq(vmulq) / vmlaq_f32 without contraction; the oracle builds
     with -ffp-contract=off). Never write it as an FMA.
   - mask_load(zero, one, mask) is Vital's (zero & ~mask) + (one & mask): a select whose sum turns -0 into +0.
   VERIFIED: tests/vital/helpers.test.ts compares every function here with Vital's own on recorded grids
   (tests/fixtures/vital); the arithmetic ones match bit for bit, the libm ones within the ULP bounds stated there. */
#ifndef DAP_VITAL_UTILS_H
#define DAP_VITAL_UTILS_H

#include "../dap.h"

#define DAP_VITAL_PI 3.1415926535897932384626433832795f
#define DAP_VITAL_MIDI_0_FREQUENCY 8.1757989156f
#define DAP_VITAL_INV_LOG_OF_2 1.44269504089f
#define DAP_VITAL_NOTES_PER_OCTAVE 12.0f
#define DAP_VITAL_CENTS_PER_NOTE 100.0f
#define DAP_VITAL_CENTS_PER_OCTAVE 1200.0f
/* Vital's VoiceEvent codes, carried by its trigger outputs. */
enum { DAP_VITAL_INVALID, DAP_VITAL_VOICE_IDLE, DAP_VITAL_VOICE_ON, DAP_VITAL_VOICE_HOLD, DAP_VITAL_VOICE_DECAY,
       DAP_VITAL_VOICE_OFF, DAP_VITAL_VOICE_KILL };

DAP_INLINE float dap_vital_min(float a, float b) {
#ifdef __wasm__
  return __builtin_wasm_min_f32(a, b);
#else
  return fminf(a, b); /* differs from vminq_f32 only for NaN */
#endif
}

DAP_INLINE float dap_vital_max(float a, float b) {
#ifdef __wasm__
  return __builtin_wasm_max_f32(a, b);
#else
  return fmaxf(a, b);
#endif
}

/* utils::clamp(poly_float, min, max) = max(min(value, hi), lo). */
DAP_INLINE float dap_vital_clamp(float value, float lo, float hi) {
  return dap_vital_max(dap_vital_min(value, hi), lo);
}

DAP_INLINE float dap_vital_mul_add(float a, float b, float c) { return a + b * c; }
DAP_INLINE float dap_vital_mul_sub(float a, float b, float c) { return a - b * c; }

/* utils::interpolate(from, to, t) = mulAdd(from, to - from, t). */
DAP_INLINE float dap_vital_interpolate(float from, float to, float t) { return dap_vital_mul_add(from, to - from, t); }

DAP_INLINE float dap_vital_mask_load(float zero_value, float one_value, int mask) {
  return (mask ? 0.0f : zero_value) + (mask ? one_value : 0.0f);
}

DAP_INLINE int32_t dap_vital_to_int(float value) {
#ifdef __wasm__
  return __builtin_wasm_trunc_saturate_s_i32_f32(value);
#else
  if (value != value) return 0;
  if (value >= 2147483648.0f) return INT32_MAX;
  if (value <= -2147483648.0f) return INT32_MIN;
  return (int32_t)value;
#endif
}

DAP_INLINE float dap_vital_to_float(int32_t value) { return (float)value; }

DAP_INLINE float dap_vital_trunc(float value) { return dap_vital_to_float(dap_vital_to_int(value)); }

/* utils::floor: the truncation, minus 1 where it lies above the value. Exact for |value| < 2^31. */
DAP_INLINE float dap_vital_floor(float value) {
  float truncated = dap_vital_trunc(value);
  return truncated + (truncated > value ? -1.0f : 0.0f);
}

DAP_INLINE float dap_vital_ceil(float value) {
  float truncated = dap_vital_trunc(value);
  return truncated + (truncated < value ? 1.0f : 0.0f);
}

DAP_INLINE int32_t dap_vital_floor_to_int(float value) { return dap_vital_to_int(dap_vital_floor(value)); }
DAP_INLINE int32_t dap_vital_round_to_int(float value) { return dap_vital_floor_to_int(value + 0.5f); }
DAP_INLINE float dap_vital_round(float value) { return dap_vital_floor(value + 0.5f); }

/* utils::mod(poly_float): the fractional part value - floor(value), in [0, 1). */
DAP_INLINE float dap_vital_mod(float value) { return value - dap_vital_floor(value); }

/* Bit-level helpers of poly_utils.h (reinterpretToFloat, shiftLeft<23>): 2^value as a float's exponent field. */
DAP_INLINE float dap_vital_int_bits_to_float(uint32_t bits) {
  union { uint32_t i; float f; } u = { bits };
  return u.f;
}

DAP_INLINE uint32_t dap_vital_float_to_int_bits(float value) {
  union { float f; uint32_t i; } u = { value };
  return u.i;
}

DAP_INLINE float dap_vital_pow2_to_float(int32_t value) {
  return dap_vital_int_bits_to_float(((uint32_t)value + 127u) << 23);
}

/* libm per lane (utils::map), as Vital calls it. The Wasm build links musl's libm, the oracle Apple's: see the ULP
   bounds in tests/vital/helpers.test.ts. */
DAP_INLINE float dap_vital_sqrt(float value) { return sqrtf(value); }
DAP_INLINE float dap_vital_sin(float value) { return sinf(value); }
DAP_INLINE float dap_vital_cos(float value) { return cosf(value); }
DAP_INLINE float dap_vital_tan(float value) { return tanf(value); }
DAP_INLINE float dap_vital_pow(float base, float exponent) { return powf(base, exponent); }

/* utils::dbToMagnitude (the exact one; futils.h has the fast one). */
DAP_INLINE float dap_vital_db_to_magnitude(float decibels) { return powf(10.0f, decibels / 20.0f); }

DAP_INLINE float dap_vital_cents_to_ratio(float cents) { return powf(2.0f, cents / DAP_VITAL_CENTS_PER_OCTAVE); }

DAP_INLINE float dap_vital_midi_note_to_frequency(float note) {
  return DAP_VITAL_MIDI_0_FREQUENCY * dap_vital_cents_to_ratio(note * DAP_VITAL_CENTS_PER_NOTE);
}

DAP_INLINE float dap_vital_frequency_to_midi_note(float frequency) {
  return DAP_VITAL_NOTES_PER_OCTAVE * logf(frequency / DAP_VITAL_MIDI_0_FREQUENCY) * DAP_VITAL_INV_LOG_OF_2;
}

/* utils::nextPowerOfTwo, computed in float through logf and powf like Vital, because memory sizes depend on it. */
DAP_INLINE int32_t dap_vital_next_power_of_two(float value) {
  return (int32_t)roundf(powf(2.0f, ceilf(logf(value) * DAP_VITAL_INV_LOG_OF_2)));
}

/* Catmull-Rom weights of utils::getCatmullInterpolationMatrix for 4 points p0..p3 at t in [0, 1] between p1 and p2. */
DAP_INLINE void dap_vital_catmull_weights(float t, float w[4]) {
  float half_t = t * 0.5f;
  float half_t2 = t * half_t;
  float half_t3 = half_t2 * t;
  float half_three_t3 = half_t3 * 3.0f;
  w[0] = half_t2 * 2.0f - half_t3 - half_t;
  w[1] = dap_vital_mul_sub(half_three_t3, half_t2, 5.0f) + 1.0f;
  w[2] = dap_vital_mul_add(half_t, half_t2, 4.0f) - half_three_t3;
  w[3] = half_t3 - half_t2;
}

/* Lagrange weights of utils::getPolynomialInterpolationMatrix, cubic through p0..p3 at t_from between p1 and p2. */
DAP_INLINE void dap_vital_polynomial_weights(float t_from, float w[4]) {
  float t_prev = t_from + 1.0f;
  float t_to = t_from - 1.0f;
  float t_next = t_from - 2.0f;
  float t_prev_from = t_prev * t_from;
  float t_to_next = t_to * t_next;
  w[0] = t_from * t_to_next * (-1.0f / 6.0f);
  w[1] = t_prev * t_to_next * (1.0f / 2.0f);
  w[2] = t_prev_from * t_next * (-1.0f / 2.0f);
  w[3] = t_prev_from * t_to * (1.0f / 6.0f);
}

/* matrix::multiplyAndSumRows for one lane: ((w0 v0 + w1 v1) + w2 v2) + w3 v3, each step rounded. */
DAP_INLINE float dap_vital_weighted_sum(const float w[4], const float *v) {
  float sum = dap_vital_mul_add(w[0] * v[0], w[1], v[1]);
  sum = dap_vital_mul_add(sum, w[2], v[2]);
  return dap_vital_mul_add(sum, w[3], v[3]);
}

#endif
