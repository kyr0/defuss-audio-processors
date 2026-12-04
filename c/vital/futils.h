/* Scalar versions of Vital's fast approximations, ported from Vital (vendor/vital/src/synthesis/framework/futils.h,
   Copyright 2013-2019 Matt Tytel, GPL-3.0-or-later). The ported modules call these where Vital does, so a port computes
   Vital's curve, not the libm one: exp2 and log2 are 5th-order polynomials on the mantissa, tanh a rational fit.

   Naming: futils::fooBar becomes dap_vital_f_foo_bar. Where futils has a mono_float and a poly_float overload that
   compute differently (tanh, dbToMagnitude, powerScale), this file ports the poly_float one, which is what the
   modules call. Order of operations and float constants follow Vital, so no libm call is involved and the results
   are exact. VERIFIED: tests/vital/helpers.test.ts matches every function here bit for bit against Vital's on
   recorded grids (tests/fixtures/vital). */
#ifndef DAP_VITAL_FUTILS_H
#define DAP_VITAL_FUTILS_H

#include "utils.h"

#define DAP_VITAL_DB_GAIN_CONVERSION_MULT 6.02059991329f
#define DAP_VITAL_DB_MAGNITUDE_CONVERSION_MULT (1.0f / DAP_VITAL_DB_GAIN_CONVERSION_MULT)
#define DAP_VITAL_EXP_CONVERSION_MULT 1.44269504089f

/* 2^exponent: 2^round(exponent) from the exponent bits times a polynomial in the remainder t in [-0.5, 0.5].
   Valid for exponent in about [-126, 127]; beyond that the exponent field wraps as in Vital. */
DAP_INLINE float dap_vital_f_exp2(float exponent) {
  const float k0 = 1.0f, k1 = (float)(16970.0 / 24483.0), k2 = (float)(1960.0 / 8161.0);
  const float k3 = (float)(1360.0 / 24483.0), k4 = (float)(80.0 / 8161.0), k5 = (float)(32.0 / 24483.0);
  int32_t integer = dap_vital_round_to_int(exponent);
  float t = exponent - dap_vital_to_float(integer);
  float int_pow = dap_vital_pow2_to_float(integer);
  float cubic = t * (t * (t * k5 + k4) + k3) + k2;
  float interpolate = t * (t * cubic + k1) + k0;
  return int_pow * interpolate;
}

/* log2(value) for positive normal floats: the exponent bits plus a polynomial in the mantissa m in [1, 2). */
DAP_INLINE float dap_vital_f_log2(float value) {
  const float k0 = (float)(-1819.0 / 651.0), k1 = 5.0f, k2 = (float)(-10.0 / 3.0);
  const float k3 = (float)(10.0 / 7.0), k4 = (float)(-1.0 / 3.0), k5 = (float)(1.0 / 31.0);
  uint32_t bits = dap_vital_float_to_int_bits(value);
  int32_t floored_log2 = (int32_t)((bits >> 23) - 0x7fu);
  float t = dap_vital_int_bits_to_float((bits & 0x7fffffu) | (0x7fu << 23));
  float cubic = t * (t * (t * k5 + k4) + k3) + k2;
  float interpolate = t * (t * cubic + k1) + k0;
  return dap_vital_to_float(floored_log2) + interpolate;
}

DAP_INLINE float dap_vital_f_exp(float exponent) { return dap_vital_f_exp2(exponent * DAP_VITAL_EXP_CONVERSION_MULT); }
DAP_INLINE float dap_vital_f_exp_half(float exponent) { return dap_vital_f_exp2(-exponent); }

DAP_INLINE float dap_vital_f_pow(float base, float exponent) {
  return dap_vital_f_exp2(dap_vital_f_log2(base) * exponent);
}

/* 2^(note_offset / 12): the frequency ratio of a pitch offset in semitones. */
DAP_INLINE float dap_vital_f_midi_offset_to_ratio(float note_offset) {
  return dap_vital_f_exp2(note_offset * (1.0f / DAP_VITAL_NOTES_PER_OCTAVE));
}

/* The poly_float overload: 2^(dB / 6.02). (The mono_float one computes e^(dB / 6.02); no ported module calls it.) */
DAP_INLINE float dap_vital_f_db_to_magnitude(float decibels) {
  return dap_vital_f_exp2(decibels * DAP_VITAL_DB_MAGNITUDE_CONVERSION_MULT);
}

DAP_INLINE float dap_vital_f_quick_tanh(float value) {
  float square = value * value;
  return value / (square / dap_vital_mul_add(3.0f, square, 0.2f) + 1.0f);
}

/* The poly_float tanh: a rational fit, odd and saturating at +-1. */
DAP_INLINE float dap_vital_f_tanh(float value) {
  float abs_value = fabsf(value);
  float square = value * value;
  float part_num1 = abs_value * 0.821226666969744f + 0.893229853513558f;
  float part_num2 = square * part_num1 + 2.45550750702956f;
  float num = value * (abs_value * 2.45550750702956f + part_num2);
  float part_den = fabsf(abs_value * 0.814642734961073f * value + value);
  float den = part_den * (square + 2.44506634652299f) + 2.44506634652299f;
  return num / den;
}

/* Linear within +-0.66, then the tanh curve compressed into the remaining headroom. */
DAP_INLINE float dap_vital_f_hard_tanh(float value) {
  const float hardness = 0.66f, inv = 1.0f - hardness, inv_rec = 1.0f / inv;
  float clamped = dap_vital_max(dap_vital_min(value, hardness), -hardness);
  return clamped + dap_vital_f_tanh((value - clamped) * inv_rec) * (1.0f - hardness);
}

DAP_INLINE float dap_vital_f_algebraic_sat(float value) {
  float square = value * value;
  return value * square * -0.9f / (square + 3.0f) + value;
}

/* Parabolic sine for phase in [-0.5, 0.5] (one period), refined once. */
DAP_INLINE float dap_vital_f_quick_sin(float phase) { return phase * dap_vital_mul_add(8.0f, fabsf(phase), -16.0f); }

DAP_INLINE float dap_vital_f_sin(float phase) {
  float approx = dap_vital_f_quick_sin(phase);
  return approx * dap_vital_mul_add(0.776f, fabsf(approx), 0.224f);
}

/* The same for phase in [0, 1]: sin1(p) approximates sin(2 pi (0.5 - p)). */
DAP_INLINE float dap_vital_f_quick_sin1(float phase) {
  float adjusted_phase = 0.5f - phase;
  return adjusted_phase * dap_vital_mul_add(8.0f, fabsf(adjusted_phase), -16.0f);
}

DAP_INLINE float dap_vital_f_sin1(float phase) {
  float approx = dap_vital_f_quick_sin1(phase);
  return approx * dap_vital_mul_add(0.776f, fabsf(approx), 0.224f);
}

/* Equal-power crossfade gains for t in [0, 1]: fade rises from 0 to 1, fade_inverse falls from 1 to 0. */
DAP_INLINE float dap_vital_f_equal_power_fade(float t) { return dap_vital_f_sin1(t * 0.25f); }
DAP_INLINE float dap_vital_f_equal_power_fade_inverse(float t) { return dap_vital_f_sin1((t + 1.0f) * 0.25f); }

/* Equal-power pan gain for pan in [-1, 1]: sqrt 2 at the center; `right` selects the right channel's gain. */
DAP_INLINE float dap_vital_f_pan_amplitude(float pan, int right) {
  const float eighth_phase = 0.125f;
  return dap_vital_f_sin1(eighth_phase - (right ? -1.0f : 1.0f) * pan * eighth_phase) * 1.41421356237f;
}

DAP_INLINE float dap_vital_f_sin_interpolate(float from, float to, float t) {
  float sin_value = dap_vital_f_sin(t * 0.5f - 0.25f);
  float sin_t = sin_value * 0.5f + 0.5f;
  return from + (to - from) * sin_t;
}

/* The poly_float powerScale: (e^(power value) - 1) / (e^power - 1), which bends [0, 1] onto itself; value itself
   when |power| < 0.005. */
DAP_INLINE float dap_vital_f_power_scale(float value, float power) {
  const float min_power_mag = 0.005f;
  int zero_mask = power < min_power_mag && -power < min_power_mag;
  float numerator = dap_vital_f_exp(power * value) - 1.0f;
  float denominator = dap_vital_f_exp(power) - 1.0f;
  return dap_vital_mask_load(numerator / denominator, value, zero_mask);
}

#endif
