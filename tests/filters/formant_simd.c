/* Test-only module for tests/filters/formant_simd.test.ts, compiled by tests/cc.ts. Two builds:
   - with -msimd128: the vector helpers of c/filters/formant_filter.h next to their scalar twins of c/vital/. Each
     export runs the vector helper on a[] in groups of four lanes into vo[] and the scalar one element by element into
     so[], both as raw bits, so the test compares them lane by lane.
   - with -DSIMD_MODULE='"<path>"': that processor module (wasm/filters/<name>.c), which without -msimd128 takes its
     scalar path, so the test can compare it with the shipped SIMD build. */
#ifdef SIMD_MODULE
#include SIMD_MODULE
#else
#include "../../c/filters/formant_filter.h"

#define EXPORT(name) __attribute__((export_name(#name)))
#define N 4096
static float a[N];
static uint32_t vo[4 * N], so[4 * N];
static float table[DAP_VITAL_COEFFICIENT_RESOLUTION + 4u];
EXPORT(a_ptr) float *a_ptr(void) { return a; }
EXPORT(vo_ptr) uint32_t *vo_ptr(void) { return vo; }
EXPORT(so_ptr) uint32_t *so_ptr(void) { return so; }

/* The scalar loops stay scalar: the loop vectorizer would otherwise turn them into vector code as well. */
#define SCALAR_LOOP(n) _Pragma("clang loop vectorize(disable) interleave(disable)") for (int i = 0; i < (n); i++)
#define BITS(x) dap_vital_float_to_int_bits(x)

/* Weight k of t = a[i] at [k N + i]. */
EXPORT(catmull_weights) void t_catmull_weights(int n) {
  for (int i = 0; i < n; i += 4) {
    dap_f32x4 w[4];
    dap_vital4_catmull_weights(dap_vital4_load(a + i), w);
    for (int k = 0; k < 4; k++) wasm_v128_store(vo + k * N + i, DAP_V(w[k]));
  }
  SCALAR_LOOP(n) {
    float w[4];
    dap_vital_catmull_weights(a[i], w);
    for (int k = 0; k < 4; k++) so[k * N + i] = BITS(w[k]);
  }
}

/* The SVF coefficient table, as the modules fill it, read at the frequency ratio a[i]. */
EXPORT(lookup_cubic) void t_lookup_cubic(int n) {
  dap_vital_lookup l;
  dap_svf_filter_lookup_init(&l, table);
  for (int i = 0; i < n; i += 4) wasm_v128_store(vo + i, DAP_V(dap_vital4_lookup_cubic(&l, dap_vital4_load(a + i))));
  SCALAR_LOOP(n) so[i] = BITS(dap_vital_lookup_cubic(&l, a[i]));
}
#endif
