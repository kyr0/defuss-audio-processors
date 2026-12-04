/* Test-only module for tests/vital/simd.test.ts, compiled by tests/cc.ts. Two builds:
   - with -msimd128: every vector helper of c/vital/simd.h next to its scalar helper. Each export runs the vector
     helper on a[], b[], c[] in groups of four lanes into vo[] and the scalar helper element by element into so[], both
     as raw bits, so the test compares them lane by lane.
   - with -DSIMD_MODULE='"<path>"': that processor module (wasm/<group>/<name>.c), which without -msimd128 takes its
     scalar path, so the test can compare it with the shipped SIMD build. */
#ifdef SIMD_MODULE
#include SIMD_MODULE
#else
#include "../../c/vital/simd.h"

#define EXPORT(name) __attribute__((export_name(#name)))
#define N 4096
static float a[N], b[N], c[N];
static int32_t ia[N];
static uint32_t vo[4 * N], so[4 * N];
EXPORT(a_ptr) float *a_ptr(void) { return a; }
EXPORT(b_ptr) float *b_ptr(void) { return b; }
EXPORT(c_ptr) float *c_ptr(void) { return c; }
EXPORT(ia_ptr) int32_t *ia_ptr(void) { return ia; }
EXPORT(vo_ptr) uint32_t *vo_ptr(void) { return vo; }
EXPORT(so_ptr) uint32_t *so_ptr(void) { return so; }

/* The scalar loops stay scalar: the loop vectorizer would otherwise turn them into vector code as well. */
#define SCALAR_LOOP(n) _Pragma("clang loop vectorize(disable) interleave(disable)") for (int i = 0; i < (n); i++)
#define BITS(x) dap_vital_float_to_int_bits(x)

/* x, y, z: the lanes of a, b, c (vector) or one element (scalar); xi the same from ia. */
#define UNARY(name, vexpr, sexpr)                                                                     \
  EXPORT(name) void t_##name(int n) {                                                               \
    for (int i = 0; i < n; i += 4) {                                                                \
      dap_f32x4 x = dap_vital4_load(a + i);                                                         \
      wasm_v128_store(vo + i, DAP_V(vexpr));                                                        \
    }                                                                                               \
    SCALAR_LOOP(n) {                                                                                \
      float x = a[i];                                                                               \
      so[i] = BITS(sexpr);                                                                          \
    }                                                                                               \
  }
#define UNARY_TO_INT(name, vexpr, sexpr)                                                              \
  EXPORT(name) void t_##name(int n) {                                                               \
    for (int i = 0; i < n; i += 4) {                                                                \
      dap_f32x4 x = dap_vital4_load(a + i);                                                         \
      wasm_v128_store(vo + i, vexpr);                                                               \
    }                                                                                               \
    SCALAR_LOOP(n) {                                                                                \
      float x = a[i];                                                                               \
      so[i] = (uint32_t)(sexpr);                                                                    \
    }                                                                                               \
  }
#define UNARY_FROM_INT(name, vexpr, sexpr)                                                            \
  EXPORT(name) void t_##name(int n) {                                                               \
    for (int i = 0; i < n; i += 4) {                                                                \
      v128_t xi = wasm_v128_load(ia + i);                                                           \
      wasm_v128_store(vo + i, DAP_V(vexpr));                                                        \
    }                                                                                               \
    SCALAR_LOOP(n) {                                                                                \
      int32_t xi = ia[i];                                                                           \
      so[i] = BITS(sexpr);                                                                          \
    }                                                                                               \
  }
#define TERNARY(name, vexpr, sexpr)                                                                   \
  EXPORT(name) void t_##name(int n) {                                                               \
    for (int i = 0; i < n; i += 4) {                                                                \
      dap_f32x4 x = dap_vital4_load(a + i), y = dap_vital4_load(b + i), z = dap_vital4_load(c + i); \
      (void)y, (void)z;                                                                             \
      wasm_v128_store(vo + i, DAP_V(vexpr));                                                        \
    }                                                                                               \
    SCALAR_LOOP(n) {                                                                                \
      float x = a[i], y = b[i], z = c[i];                                                           \
      (void)y, (void)z;                                                                             \
      so[i] = BITS(sexpr);                                                                          \
    }                                                                                               \
  }

UNARY(abs, dap_vital4_abs(x), fabsf(x))
UNARY(trunc, dap_vital4_trunc(x), dap_vital_trunc(x))
UNARY(floor, dap_vital4_floor(x), dap_vital_floor(x))
UNARY(ceil, dap_vital4_ceil(x), dap_vital_ceil(x))
UNARY(round, dap_vital4_round(x), dap_vital_round(x))
UNARY(mod, dap_vital4_mod(x), dap_vital_mod(x))
UNARY(sqrt, dap_vital4_sqrt(x), dap_vital_sqrt(x))
UNARY(flush, dap_vital4_flush(x), dap_flush(x))
UNARY(sin, dap_vital4_sin(x), dap_vital_sin(x))
UNARY(cos, dap_vital4_cos(x), dap_vital_cos(x))
UNARY(tan, dap_vital4_tan(x), dap_vital_tan(x))
UNARY(exp2, dap_vital4_f_exp2(x), dap_vital_f_exp2(x))
UNARY(log2, dap_vital4_f_log2(x), dap_vital_f_log2(x))
UNARY(exp, dap_vital4_f_exp(x), dap_vital_f_exp(x))
UNARY(exp_half, dap_vital4_f_exp_half(x), dap_vital_f_exp_half(x))
UNARY(midi_offset_to_ratio, dap_vital4_f_midi_offset_to_ratio(x), dap_vital_f_midi_offset_to_ratio(x))
UNARY(db_to_magnitude, dap_vital4_f_db_to_magnitude(x), dap_vital_f_db_to_magnitude(x))
UNARY(quick_tanh, dap_vital4_f_quick_tanh(x), dap_vital_f_quick_tanh(x))
UNARY(tanh, dap_vital4_f_tanh(x), dap_vital_f_tanh(x))
UNARY(hard_tanh, dap_vital4_f_hard_tanh(x), dap_vital_f_hard_tanh(x))
UNARY(algebraic_sat, dap_vital4_f_algebraic_sat(x), dap_vital_f_algebraic_sat(x))
UNARY_TO_INT(to_int, dap_vital4_to_int(x), dap_vital_to_int(x))
UNARY_TO_INT(floor_to_int, dap_vital4_floor_to_int(x), dap_vital_floor_to_int(x))
UNARY_TO_INT(round_to_int, dap_vital4_round_to_int(x), dap_vital_round_to_int(x))
UNARY_FROM_INT(to_float, dap_vital4_to_float(xi), dap_vital_to_float(xi))
UNARY_FROM_INT(pow2_to_float, dap_vital4_pow2_to_float(xi), dap_vital_pow2_to_float(xi))
TERNARY(min, dap_vital4_min(x, y), dap_vital_min(x, y))
TERNARY(max, dap_vital4_max(x, y), dap_vital_max(x, y))
TERNARY(pow, dap_vital4_pow(x, y), dap_vital_pow(x, y))
TERNARY(fast_pow, dap_vital4_f_pow(x, y), dap_vital_f_pow(x, y))
TERNARY(clamp, dap_vital4_clamp(x, y, z), dap_vital_clamp(x, y, z))
TERNARY(mul_add, dap_vital4_mul_add(x, y, z), dap_vital_mul_add(x, y, z))
TERNARY(mul_sub, dap_vital4_mul_sub(x, y, z), dap_vital_mul_sub(x, y, z))
TERNARY(interpolate, dap_vital4_interpolate(x, y, z), dap_vital_interpolate(x, y, z))
TERNARY(mask_load, dap_vital4_mask_load(x, y, wasm_f32x4_gt(DAP_V(z), wasm_f32x4_splat(0.0f))),
        dap_vital_mask_load(x, y, z > 0.0f))

/* sum: so[i / 4] = (a0 + a1) + (a2 + a3) of each group, poly_float::sum's order. */
EXPORT(sum) void t_sum(int n) {
  for (int i = 0; i < n; i += 4) vo[i / 4] = BITS(dap_vital4_sum(dap_vital4_load(a + i)));
  for (int i = 0; i < n; i += 4) so[i / 4] = BITS((a[i] + a[i + 1]) + (a[i + 2] + a[i + 3]));
}

/* transpose and broadcast: each 16 floats as a 4 x 4 matrix, rows r of a + i + 4 r. vo gets the transposed rows; the
   broadcasts of lane k of row 0 follow at n + i + 4 k. */
EXPORT(transpose) void t_transpose(int n) {
  for (int i = 0; i < n; i += 16) {
    dap_f32x4 r0 = dap_vital4_load(a + i), r1 = dap_vital4_load(a + i + 4), r2 = dap_vital4_load(a + i + 8),
              r3 = dap_vital4_load(a + i + 12);
    dap_f32x4 bc[4] = { dap_vital4_broadcast(r0, 0), dap_vital4_broadcast(r0, 1), dap_vital4_broadcast(r0, 2),
                        dap_vital4_broadcast(r0, 3) };
    dap_vital4_transpose(&r0, &r1, &r2, &r3);
    dap_f32x4 rows[4] = { r0, r1, r2, r3 };
    for (int r = 0; r < 4; r++) {
      dap_vital4_store((float *)vo + i + 4 * r, rows[r]);
      dap_vital4_store((float *)vo + n + i + 4 * r, bc[r]);
    }
  }
  SCALAR_LOOP(n) {
    int base = i & ~15, row = (i >> 2) & 3, col = i & 3;
    so[i] = BITS(a[base + 4 * col + row]);
    so[n + i] = BITS(a[base + row]);
  }
}

/* Lagrange weights of t = a: weight k at [k n, k n + n). */
EXPORT(polynomial_weights) void t_polynomial_weights(int n) {
  for (int i = 0; i < n; i += 4) {
    dap_f32x4 w[4];
    dap_vital4_polynomial_weights(dap_vital4_load(a + i), w);
    for (int k = 0; k < 4; k++) wasm_v128_store(vo + k * n + i, DAP_V(w[k]));
  }
  SCALAR_LOOP(n) {
    float w[4];
    dap_vital_polynomial_weights(a[i], w);
    for (int k = 0; k < 4; k++) so[k * n + i] = BITS(w[k]);
  }
}

/* The reverb's feedback read: element i interpolates the 4 floats of b at ia[i] % (N - 4) with the Lagrange weights
   of t = a[i]; the vector loads each lane's 4 floats and transposes them (dap_reverb4_read_feedback). */
#define AT(i) ((uint32_t)ia[i] % (N - 4u))
EXPORT(lagrange) void t_lagrange(int n) {
  for (int i = 0; i < n; i += 4) {
    dap_f32x4 w[4], p[4];
    dap_vital4_polynomial_weights(dap_vital4_load(a + i), w);
    for (int l = 0; l < 4; l++) p[l] = dap_vital4_load(b + AT(i + l));
    dap_vital4_transpose(&p[0], &p[1], &p[2], &p[3]);
    wasm_v128_store(vo + i, DAP_V(dap_vital4_weighted_sum(w, p)));
  }
  SCALAR_LOOP(n) {
    float w[4];
    dap_vital_polynomial_weights(a[i], w);
    so[i] = BITS(dap_vital_weighted_sum(w, b + AT(i)));
  }
}

/* One-pole ticks: lane l is a filter with coefficient c[l], fed a[4 f + l] at frame f; flushed every 64 frames. The
   scalar filters run all n / 4 frames; the vector filter gathers their states after half of them and runs the rest.
   Outputs at [4 f + l]; then each lane's final state, scattered into a scalar filter, at [n, n + 12) (3 words per lane,
   current, filter, saturated). mode: 0 tick_basic, 1 algebraic_sat, 2 quick_tanh, 3 tanh. */
#define ONE_POLE_TICK(mode, f, x, k, VITAL)                                                                  \
  ((mode) == 0   ? VITAL##_one_pole_tick_basic(f, x, k)                                                      \
   : (mode) == 1 ? VITAL##_one_pole_tick(f, x, k, VITAL##_f_algebraic_sat)                                   \
   : (mode) == 2 ? VITAL##_one_pole_tick(f, x, k, VITAL##_f_quick_tanh)                                      \
                 : VITAL##_one_pole_tick(f, x, k, VITAL##_f_tanh))
EXPORT(one_pole) void t_one_pole(int mode, int n) {
  dap_vital_one_pole s[4];
  dap_vital4_one_pole v;
  int frames = n / 4, half = frames / 2;
  for (int l = 0; l < 4; l++) dap_vital_one_pole_reset(&s[l]);
  for (int f = 0; f < frames; f++) {
    if (f == half) dap_vital4_one_pole_gather(&v, &s[0], &s[1], &s[2], &s[3]);
    if (f % 64 == 0)
      for (int l = 0; l < 4; l++) dap_vital_one_pole_flush(&s[l]);
    if (f % 64 == 0 && f >= half) dap_vital4_one_pole_flush(&v);
    _Pragma("clang loop vectorize(disable) interleave(disable)") for (int l = 0; l < 4; l++)
      so[4 * f + l] = BITS(ONE_POLE_TICK(mode, &s[l], a[4 * f + l], c[l], dap_vital));
    if (f >= half)
      dap_vital4_store((float *)vo + 4 * f,
                       ONE_POLE_TICK(mode, &v, dap_vital4_load(a + 4 * f), dap_vital4_load(c), dap_vital4));
    else
      for (int l = 0; l < 4; l++) vo[4 * f + l] = so[4 * f + l];
  }
  for (int l = 0; l < 4; l++) {
    dap_vital_one_pole back;
    dap_vital4_one_pole_scatter(&v, &back, l);
    const float vs[3] = { back.current_state, back.filter_state, back.sat_filter_state };
    const float ss[3] = { s[l].current_state, s[l].filter_state, s[l].sat_filter_state };
    for (int k = 0; k < 3; k++) {
      vo[n + 3 * l + k] = BITS(vs[k]);
      so[n + 3 * l + k] = BITS(ss[k]);
    }
  }
}
#endif
