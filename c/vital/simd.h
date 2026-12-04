/* Four-lane versions of the c/vital helpers on Wasm SIMD128, for cores that compute up to four channels or lines at
   once, as Vital's poly_float does over SSE2 or NEON (vendor/vital/src/synthesis/framework/poly_values.h). Lane l of
   every function here computes exactly what the scalar helper of utils.h, futils.h, one_pole.h or dap.h computes for
   that lane: the same operations in the same order, rounded the same way, so a core that switches to them keeps its
   output bit for bit. A core includes this file only under #ifdef __wasm_simd128__ and keeps its scalar path for
   other builds (glue code without -msimd128, native builds).

   dap_f32x4 is clang's generic float vector, so + - * / compile to f32x4.add, sub, mul and div, a scalar operand is
   splatted, and the code reads like the scalar helper it mirrors. Lane semantics, as in utils.h:
   - mul_add(a, b, c) is a + b * c with two roundings. Wasm SIMD128 has no fused multiply-add; relaxed SIMD's madd may
     fuse, so it is not used and must not be.
   - min and max are f32x4.min and f32x4.max: NaN propagates and -0 < +0, as the scalar f32.min and f32.max and NEON's
     vminq and vmaxq do. f32x4.pmin and pmax differ there and are not used.
   - to_int is i32x4.trunc_sat_f32x4_s, like the scalar i32.trunc_sat_f32_s.
   - Table lookups and libm calls have no SIMD form: dap_vital4_map extracts each lane, calls the scalar function and
     replaces the lane, so sin, cos, tan and pow cost four scalar calls. Cores keep them out of the per-sample path.
   Naming: dap_vital_foo becomes dap_vital4_foo, dap_vital_f_foo becomes dap_vital4_f_foo, dap_flush dap_vital4_flush.
   VERIFIED: tests/vital/simd.test.ts runs every function here and its scalar helper on the same lanes, the arithmetic
   over grids with 0, -0, subnormals, NaN, +-inf and large values and the one-pole ticks on noise through the flush
   threshold: equal bits in every lane wherever the scalar result is a number, NaN wherever it is NaN. Wasm leaves a
   NaN result's sign and payload to the engine: JavaScriptCore gave equal bits there too, V8 26 a -NaN for one vector
   clamp where the scalar chain gave +NaN (2026-12-04). */
#ifndef DAP_VITAL_SIMD_H
#define DAP_VITAL_SIMD_H

#ifndef __wasm_simd128__
#error "c/vital/simd.h needs Wasm SIMD128 (-msimd128)"
#endif

#include <wasm_simd128.h>
#include "futils.h"
#include "one_pole.h"
#include "lookup_table.h"

typedef float dap_f32x4 __attribute__((__vector_size__(16), __aligned__(16)));

#define DAP_V(x) ((v128_t)(x))
#define DAP_F(x) ((dap_f32x4)(x))

DAP_INLINE dap_f32x4 dap_vital4_splat(float value) { return DAP_F(wasm_f32x4_splat(value)); }
DAP_INLINE dap_f32x4 dap_vital4_make(float a, float b, float c, float d) { return DAP_F(wasm_f32x4_make(a, b, c, d)); }
/* Unaligned 4-float load and store (Wasm memory needs no alignment). */
DAP_INLINE dap_f32x4 dap_vital4_load(const float *p) { return DAP_F(wasm_v128_load(p)); }
DAP_INLINE void dap_vital4_store(float *p, dap_f32x4 value) { wasm_v128_store(p, DAP_V(value)); }
#define dap_vital4_lane(v, l) wasm_f32x4_extract_lane(DAP_V(v), l)
/* Lane l of v in all four lanes. */
#define dap_vital4_broadcast(v, l) __builtin_shufflevector(v, v, l, l, l, l)

DAP_INLINE dap_f32x4 dap_vital4_min(dap_f32x4 a, dap_f32x4 b) { return DAP_F(wasm_f32x4_min(DAP_V(a), DAP_V(b))); }
DAP_INLINE dap_f32x4 dap_vital4_max(dap_f32x4 a, dap_f32x4 b) { return DAP_F(wasm_f32x4_max(DAP_V(a), DAP_V(b))); }
DAP_INLINE dap_f32x4 dap_vital4_abs(dap_f32x4 value) { return DAP_F(wasm_f32x4_abs(DAP_V(value))); }

DAP_INLINE dap_f32x4 dap_vital4_clamp(dap_f32x4 value, dap_f32x4 lo, dap_f32x4 hi) {
  return dap_vital4_max(dap_vital4_min(value, hi), lo);
}

DAP_INLINE dap_f32x4 dap_vital4_mul_add(dap_f32x4 a, dap_f32x4 b, dap_f32x4 c) { return a + b * c; }
DAP_INLINE dap_f32x4 dap_vital4_mul_sub(dap_f32x4 a, dap_f32x4 b, dap_f32x4 c) { return a - b * c; }

DAP_INLINE dap_f32x4 dap_vital4_interpolate(dap_f32x4 from, dap_f32x4 to, dap_f32x4 t) {
  return dap_vital4_mul_add(from, to - from, t);
}

/* mask: all bits set in the lanes where the scalar mask is nonzero. (zero & ~mask) + (one & mask), as in utils.h. */
DAP_INLINE dap_f32x4 dap_vital4_mask_load(dap_f32x4 zero_value, dap_f32x4 one_value, v128_t mask) {
  return DAP_F(wasm_v128_andnot(DAP_V(zero_value), mask)) + DAP_F(wasm_v128_and(DAP_V(one_value), mask));
}

DAP_INLINE v128_t dap_vital4_to_int(dap_f32x4 value) { return wasm_i32x4_trunc_sat_f32x4(DAP_V(value)); }
DAP_INLINE dap_f32x4 dap_vital4_to_float(v128_t value) { return DAP_F(wasm_f32x4_convert_i32x4(value)); }
DAP_INLINE dap_f32x4 dap_vital4_trunc(dap_f32x4 value) { return dap_vital4_to_float(dap_vital4_to_int(value)); }

/* The truncation plus -1 (floor) or +1 (ceil) where the scalar's comparison holds, else plus +0. */
DAP_INLINE dap_f32x4 dap_vital4_floor(dap_f32x4 value) {
  dap_f32x4 truncated = dap_vital4_trunc(value);
  return truncated + DAP_F(wasm_v128_and(wasm_f32x4_gt(DAP_V(truncated), DAP_V(value)), wasm_f32x4_splat(-1.0f)));
}

DAP_INLINE dap_f32x4 dap_vital4_ceil(dap_f32x4 value) {
  dap_f32x4 truncated = dap_vital4_trunc(value);
  return truncated + DAP_F(wasm_v128_and(wasm_f32x4_lt(DAP_V(truncated), DAP_V(value)), wasm_f32x4_splat(1.0f)));
}

DAP_INLINE v128_t dap_vital4_floor_to_int(dap_f32x4 value) { return dap_vital4_to_int(dap_vital4_floor(value)); }
DAP_INLINE v128_t dap_vital4_round_to_int(dap_f32x4 value) { return dap_vital4_floor_to_int(value + 0.5f); }
DAP_INLINE dap_f32x4 dap_vital4_round(dap_f32x4 value) { return dap_vital4_floor(value + 0.5f); }
DAP_INLINE dap_f32x4 dap_vital4_mod(dap_f32x4 value) { return value - dap_vital4_floor(value); }

DAP_INLINE dap_f32x4 dap_vital4_pow2_to_float(v128_t value) {
  return DAP_F(wasm_i32x4_shl(wasm_i32x4_add(value, wasm_i32x4_splat(127)), 23));
}

/* dap_flush of c/dap.h: magnitudes below 1e-20 become +0. */
DAP_INLINE dap_f32x4 dap_vital4_flush(dap_f32x4 value) {
  return DAP_F(wasm_v128_andnot(DAP_V(value), wasm_f32x4_lt(wasm_f32x4_abs(DAP_V(value)), wasm_f32x4_splat(1e-20f))));
}

/* f32x4.sqrt is correctly rounded, like the scalar sqrtf. */
DAP_INLINE dap_f32x4 dap_vital4_sqrt(dap_f32x4 value) { return DAP_F(wasm_f32x4_sqrt(DAP_V(value))); }

/* libm per lane: no SIMD form, so each lane is extracted, passed to the scalar function and replaced. */
DAP_INLINE dap_f32x4 dap_vital4_map(dap_f32x4 v, float (*f)(float)) {
  return dap_vital4_make(f(dap_vital4_lane(v, 0)), f(dap_vital4_lane(v, 1)), f(dap_vital4_lane(v, 2)),
                         f(dap_vital4_lane(v, 3)));
}
DAP_INLINE dap_f32x4 dap_vital4_sin(dap_f32x4 value) { return dap_vital4_map(value, dap_vital_sin); }
DAP_INLINE dap_f32x4 dap_vital4_cos(dap_f32x4 value) { return dap_vital4_map(value, dap_vital_cos); }
DAP_INLINE dap_f32x4 dap_vital4_tan(dap_f32x4 value) { return dap_vital4_map(value, dap_vital_tan); }
DAP_INLINE dap_f32x4 dap_vital4_pow(dap_f32x4 base, dap_f32x4 exponent) {
  return dap_vital4_make(dap_vital_pow(dap_vital4_lane(base, 0), dap_vital4_lane(exponent, 0)),
                         dap_vital_pow(dap_vital4_lane(base, 1), dap_vital4_lane(exponent, 1)),
                         dap_vital_pow(dap_vital4_lane(base, 2), dap_vital4_lane(exponent, 2)),
                         dap_vital_pow(dap_vital4_lane(base, 3), dap_vital4_lane(exponent, 3)));
}

/* poly_float::sum on NEON: (v0 + v1) + (v2 + v3). */
DAP_INLINE float dap_vital4_sum(dap_f32x4 v) {
  return (dap_vital4_lane(v, 0) + dap_vital4_lane(v, 1)) + (dap_vital4_lane(v, 2) + dap_vital4_lane(v, 3));
}

/* poly_float::transpose: row r, lane c becomes row c, lane r. */
DAP_INLINE void dap_vital4_transpose(dap_f32x4 *r0, dap_f32x4 *r1, dap_f32x4 *r2, dap_f32x4 *r3) {
  dap_f32x4 t0 = __builtin_shufflevector(*r0, *r1, 0, 4, 1, 5), t1 = __builtin_shufflevector(*r0, *r1, 2, 6, 3, 7);
  dap_f32x4 t2 = __builtin_shufflevector(*r2, *r3, 0, 4, 1, 5), t3 = __builtin_shufflevector(*r2, *r3, 2, 6, 3, 7);
  *r0 = __builtin_shufflevector(t0, t2, 0, 1, 4, 5);
  *r1 = __builtin_shufflevector(t0, t2, 2, 3, 6, 7);
  *r2 = __builtin_shufflevector(t1, t3, 0, 1, 4, 5);
  *r3 = __builtin_shufflevector(t1, t3, 2, 3, 6, 7);
}

/* Lagrange weights of utils.h's dap_vital_polynomial_weights, one lane per t. */
DAP_INLINE void dap_vital4_polynomial_weights(dap_f32x4 t_from, dap_f32x4 w[4]) {
  dap_f32x4 t_prev = t_from + 1.0f;
  dap_f32x4 t_to = t_from - 1.0f;
  dap_f32x4 t_next = t_from - 2.0f;
  dap_f32x4 t_prev_from = t_prev * t_from;
  dap_f32x4 t_to_next = t_to * t_next;
  w[0] = t_from * t_to_next * (-1.0f / 6.0f);
  w[1] = t_prev * t_to_next * (1.0f / 2.0f);
  w[2] = t_prev_from * t_next * (-1.0f / 2.0f);
  w[3] = t_prev_from * t_to * (1.0f / 6.0f);
}

/* dap_vital_weighted_sum with v[k] holding point k of every lane (a transposed value matrix). */
DAP_INLINE dap_f32x4 dap_vital4_weighted_sum(const dap_f32x4 w[4], const dap_f32x4 v[4]) {
  dap_f32x4 sum = dap_vital4_mul_add(w[0] * v[0], w[1], v[1]);
  sum = dap_vital4_mul_add(sum, w[2], v[2]);
  return dap_vital4_mul_add(sum, w[3], v[3]);
}

/* Catmull-Rom weights of utils.h's dap_vital_catmull_weights, one lane per t. */
DAP_INLINE void dap_vital4_catmull_weights(dap_f32x4 t, dap_f32x4 w[4]) {
  dap_f32x4 half_t = t * 0.5f;
  dap_f32x4 half_t2 = t * half_t;
  dap_f32x4 half_t3 = half_t2 * t;
  dap_f32x4 half_three_t3 = half_t3 * 3.0f;
  w[0] = half_t2 * 2.0f - half_t3 - half_t;
  w[1] = dap_vital4_mul_sub(half_three_t3, half_t2, dap_vital4_splat(5.0f)) + 1.0f;
  w[2] = dap_vital4_mul_add(half_t, half_t2, dap_vital4_splat(4.0f)) - half_three_t3;
  w[3] = half_t3 - half_t2;
}

/* lookup_table.h's dap_vital_lookup_cubic, one lane per value: the index truncates and is clamped unsigned, each
   lane's four points are loaded and transposed, as in the reverb's feedback read. */
DAP_INLINE dap_f32x4 dap_vital4_lookup_cubic(const dap_vital_lookup *l, dap_f32x4 value) {
  dap_f32x4 boost = value * l->scale;
  v128_t index = wasm_u32x4_min(dap_vital4_to_int(boost), wasm_i32x4_splat((int32_t)l->resolution));
  dap_f32x4 t = boost - dap_vital4_to_float(index);
  dap_f32x4 w[4], p[4];
  dap_vital4_catmull_weights(t, w);
  p[0] = dap_vital4_load(l->table + wasm_u32x4_extract_lane(index, 0));
  p[1] = dap_vital4_load(l->table + wasm_u32x4_extract_lane(index, 1));
  p[2] = dap_vital4_load(l->table + wasm_u32x4_extract_lane(index, 2));
  p[3] = dap_vital4_load(l->table + wasm_u32x4_extract_lane(index, 3));
  dap_vital4_transpose(&p[0], &p[1], &p[2], &p[3]);
  return dap_vital4_weighted_sum(w, p);
}

/* futils.h */

DAP_INLINE dap_f32x4 dap_vital4_f_exp2(dap_f32x4 exponent) {
  const float k0 = 1.0f, k1 = (float)(16970.0 / 24483.0), k2 = (float)(1960.0 / 8161.0);
  const float k3 = (float)(1360.0 / 24483.0), k4 = (float)(80.0 / 8161.0), k5 = (float)(32.0 / 24483.0);
  v128_t integer = dap_vital4_round_to_int(exponent);
  dap_f32x4 t = exponent - dap_vital4_to_float(integer);
  dap_f32x4 int_pow = dap_vital4_pow2_to_float(integer);
  dap_f32x4 cubic = t * (t * (t * k5 + k4) + k3) + k2;
  dap_f32x4 interpolate = t * (t * cubic + k1) + k0;
  return int_pow * interpolate;
}

DAP_INLINE dap_f32x4 dap_vital4_f_log2(dap_f32x4 value) {
  const float k0 = (float)(-1819.0 / 651.0), k1 = 5.0f, k2 = (float)(-10.0 / 3.0);
  const float k3 = (float)(10.0 / 7.0), k4 = (float)(-1.0 / 3.0), k5 = (float)(1.0 / 31.0);
  v128_t bits = DAP_V(value);
  v128_t floored_log2 = wasm_i32x4_sub(wasm_u32x4_shr(bits, 23), wasm_i32x4_splat(0x7f));
  dap_f32x4 t = DAP_F(wasm_v128_or(wasm_v128_and(bits, wasm_i32x4_splat(0x7fffff)), wasm_i32x4_splat(0x7f << 23)));
  dap_f32x4 cubic = t * (t * (t * k5 + k4) + k3) + k2;
  dap_f32x4 interpolate = t * (t * cubic + k1) + k0;
  return dap_vital4_to_float(floored_log2) + interpolate;
}

DAP_INLINE dap_f32x4 dap_vital4_f_exp(dap_f32x4 exponent) {
  return dap_vital4_f_exp2(exponent * DAP_VITAL_EXP_CONVERSION_MULT);
}
DAP_INLINE dap_f32x4 dap_vital4_f_exp_half(dap_f32x4 exponent) { return dap_vital4_f_exp2(-exponent); }

DAP_INLINE dap_f32x4 dap_vital4_f_pow(dap_f32x4 base, dap_f32x4 exponent) {
  return dap_vital4_f_exp2(dap_vital4_f_log2(base) * exponent);
}

DAP_INLINE dap_f32x4 dap_vital4_f_midi_offset_to_ratio(dap_f32x4 note_offset) {
  return dap_vital4_f_exp2(note_offset * (1.0f / DAP_VITAL_NOTES_PER_OCTAVE));
}

DAP_INLINE dap_f32x4 dap_vital4_f_db_to_magnitude(dap_f32x4 decibels) {
  return dap_vital4_f_exp2(decibels * DAP_VITAL_DB_MAGNITUDE_CONVERSION_MULT);
}

DAP_INLINE dap_f32x4 dap_vital4_f_quick_tanh(dap_f32x4 value) {
  dap_f32x4 square = value * value;
  return value / (square / dap_vital4_mul_add(dap_vital4_splat(3.0f), square, dap_vital4_splat(0.2f)) + 1.0f);
}

DAP_INLINE dap_f32x4 dap_vital4_f_tanh(dap_f32x4 value) {
  dap_f32x4 abs_value = dap_vital4_abs(value);
  dap_f32x4 square = value * value;
  dap_f32x4 part_num1 = abs_value * 0.821226666969744f + 0.893229853513558f;
  dap_f32x4 part_num2 = square * part_num1 + 2.45550750702956f;
  dap_f32x4 num = value * (abs_value * 2.45550750702956f + part_num2);
  dap_f32x4 part_den = dap_vital4_abs(abs_value * 0.814642734961073f * value + value);
  dap_f32x4 den = part_den * (square + 2.44506634652299f) + 2.44506634652299f;
  return num / den;
}

DAP_INLINE dap_f32x4 dap_vital4_f_hard_tanh(dap_f32x4 value) {
  const float hardness = 0.66f, inv = 1.0f - hardness, inv_rec = 1.0f / inv;
  dap_f32x4 clamped = dap_vital4_max(dap_vital4_min(value, dap_vital4_splat(hardness)), dap_vital4_splat(-hardness));
  return clamped + dap_vital4_f_tanh((value - clamped) * inv_rec) * (1.0f - hardness);
}

DAP_INLINE dap_f32x4 dap_vital4_f_algebraic_sat(dap_f32x4 value) {
  dap_f32x4 square = value * value;
  return value * square * -0.9f / (square + 3.0f) + value;
}

/* one_pole.h */

typedef struct {
  dap_f32x4 current_state, filter_state, sat_filter_state;
} dap_vital4_one_pole;

DAP_INLINE void dap_vital4_one_pole_reset(dap_vital4_one_pole *f) {
  f->current_state = f->filter_state = f->sat_filter_state = dap_vital4_splat(0.0f);
}

DAP_INLINE void dap_vital4_one_pole_flush(dap_vital4_one_pole *f) {
  f->current_state = dap_vital4_flush(f->current_state);
  f->filter_state = dap_vital4_flush(f->filter_state);
  f->sat_filter_state = dap_vital4_flush(f->sat_filter_state);
}

DAP_INLINE dap_f32x4 dap_vital4_one_pole_tick_basic(dap_vital4_one_pole *f, dap_f32x4 audio_in, dap_f32x4 coefficient) {
  dap_f32x4 delta = coefficient * (audio_in - f->filter_state);
  f->filter_state += delta;
  f->current_state = f->filter_state;
  f->filter_state += delta;
  return f->current_state;
}

DAP_INLINE dap_f32x4 dap_vital4_one_pole_tick(dap_vital4_one_pole *f, dap_f32x4 audio_in, dap_f32x4 coefficient,
                                             dap_f32x4 (*saturate)(dap_f32x4)) {
  dap_f32x4 delta = coefficient * (audio_in - f->sat_filter_state);
  f->filter_state += delta;
  f->current_state = saturate(f->filter_state);
  f->filter_state += delta;
  f->sat_filter_state = saturate(f->filter_state);
  return f->current_state;
}

/* Lanes of four scalar one-poles, and back. */
DAP_INLINE void dap_vital4_one_pole_gather(dap_vital4_one_pole *f, const dap_vital_one_pole *a, const dap_vital_one_pole *b,
                                           const dap_vital_one_pole *c, const dap_vital_one_pole *d) {
  f->current_state = dap_vital4_make(a->current_state, b->current_state, c->current_state, d->current_state);
  f->filter_state = dap_vital4_make(a->filter_state, b->filter_state, c->filter_state, d->filter_state);
  f->sat_filter_state = dap_vital4_make(a->sat_filter_state, b->sat_filter_state, c->sat_filter_state, d->sat_filter_state);
}

DAP_INLINE void dap_vital4_one_pole_scatter(const dap_vital4_one_pole *f, dap_vital_one_pole *p, int lane) {
  float current[4], filter[4], sat[4];
  dap_vital4_store(current, f->current_state);
  dap_vital4_store(filter, f->filter_state);
  dap_vital4_store(sat, f->sat_filter_state);
  p->current_state = current[lane];
  p->filter_state = filter[lane];
  p->sat_filter_state = sat[lane];
}

#endif
