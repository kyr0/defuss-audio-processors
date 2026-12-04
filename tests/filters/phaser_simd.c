/* Test-only module for tests/filters/phaser_simd.test.ts, compiled by tests/cc.ts. Two builds:
   - with -msimd128: the vector helpers of c/filters/phaser_filter.h next to their scalar twins. Each export runs the
     vector helper on a[], b[], c[] in groups of four lanes into vo[] and the scalar helper element by element into
     so[], both as raw bits, so the test compares them lane by lane.
   - with -DSIMD_MODULE='"<path>"': that processor module, which without -msimd128 takes its scalar path, so the test
     can compare it with the shipped SIMD build. */
#ifdef SIMD_MODULE
#include SIMD_MODULE
#else
#include "../../c/filters/phaser_filter.h"

#define EXPORT(name) __attribute__((export_name(#name)))
#define N 4096
static float a[N], b[N], c[N];
static uint32_t vo[4 * N], so[4 * N];
static float table[DAP_PHASER_FILTER_TABLE_FLOATS];
static dap_vital_lookup lookup;
EXPORT(a_ptr) float *a_ptr(void) { return a; }
EXPORT(b_ptr) float *b_ptr(void) { return b; }
EXPORT(c_ptr) float *c_ptr(void) { return c; }
EXPORT(vo_ptr) uint32_t *vo_ptr(void) { return vo; }
EXPORT(so_ptr) uint32_t *so_ptr(void) { return so; }
/* The coefficient table every lookup below reads, filled as the modules fill it. */
EXPORT(init) void init(void) { lookup = dap_phaser_filter_table(table); }

/* The scalar loops stay scalar: the loop vectorizer would otherwise turn them into vector code as well. */
#define SCALAR_LOOP(n) _Pragma("clang loop vectorize(disable) interleave(disable)") for (int i = 0; i < (n); i++)
#define BITS(x) dap_vital_float_to_int_bits(x)

/* Catmull-Rom weights of t = a: weight k at [k n, k n + n). */
EXPORT(catmull_weights) void t_catmull_weights(int n) {
  for (int i = 0; i < n; i += 4) {
    dap_f32x4 w[4];
    dap_phaser_filter4_catmull_weights(dap_vital4_load(a + i), w);
    for (int k = 0; k < 4; k++) wasm_v128_store(vo + k * n + i, DAP_V(w[k]));
  }
  SCALAR_LOOP(n) {
    float w[4];
    dap_vital_catmull_weights(a[i], w);
    for (int k = 0; k < 4; k++) so[k * n + i] = BITS(w[k]);
  }
}

/* The coefficient table read at frequency ratio a. */
EXPORT(lookup_cubic) void t_lookup_cubic(int n) {
  for (int i = 0; i < n; i += 4)
    wasm_v128_store(vo + i, DAP_V(dap_phaser_filter4_lookup_cubic(&lookup, dap_vital4_load(a + i))));
  SCALAR_LOOP(n) so[i] = BITS(dap_vital_lookup_cubic(&lookup, a[i]));
}

/* The stage coefficient of cutoff a (MIDI note) against base cutoff b (note) and c (frequency ratio). */
EXPORT(coefficient) void t_coefficient(int n) {
  for (int i = 0; i < n; i += 4) {
    dap_f32x4 cutoff = dap_vital4_load(a + i), base_midi = dap_vital4_load(b + i);
    dap_f32x4 base_frequency = dap_vital4_load(c + i);
    wasm_v128_store(vo + i, DAP_V(dap_phaser_filter4_coefficient(&lookup, base_midi, base_frequency, cutoff)));
  }
  SCALAR_LOOP(n) {
    dap_phaser_filter f = { .lookup = lookup, .base_midi = b[i], .base_frequency = c[i] };
    so[i] = BITS(dap_phaser_filter_coefficient(&f, a[i]));
  }
}
#endif
