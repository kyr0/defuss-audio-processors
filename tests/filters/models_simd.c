/* Test-only module for tests/filters/models_simd.test.ts, compiled by tests/cc.ts. Two builds:
   - with -msimd128: the vector helpers that the diode filter defines for itself next to their scalar twins. Each
     export runs the vector helper on a[] in groups of four lanes into vo[] and the scalar one element by element into
     so[], both as raw bits, so the test compares them lane by lane.
   - with -DSIMD_MODULE='"<path>"': that processor module (wasm/filters/<name>.c), which without -msimd128 takes its
     scalar path, so the test can compare it with the shipped SIMD build. */
#ifdef SIMD_MODULE
#include SIMD_MODULE
#else
#include "../../c/filters/diode_filter.h"

#define EXPORT(name) __attribute__((export_name(#name)))
#define N 4096
static float a[N];
static uint32_t vo[N], so[N];
EXPORT(a_ptr) float *a_ptr(void) { return a; }
EXPORT(vo_ptr) uint32_t *vo_ptr(void) { return vo; }
EXPORT(so_ptr) uint32_t *so_ptr(void) { return so; }

/* The scalar loops stay scalar: the loop vectorizer would otherwise turn them into vector code as well. */
#define UNARY(name, vexpr, sexpr)                                                                         \
  EXPORT(name) void t_##name(int n) {                                                                   \
    for (int i = 0; i < n; i += 4) {                                                                    \
      dap_f32x4 x = dap_vital4_load(a + i);                                                             \
      wasm_v128_store(vo + i, DAP_V(vexpr));                                                            \
    }                                                                                                   \
    _Pragma("clang loop vectorize(disable) interleave(disable)") for (int i = 0; i < n; i++) {          \
      float x = a[i];                                                                                   \
      so[i] = dap_vital_float_to_int_bits(sexpr);                                                       \
    }                                                                                                   \
  }

UNARY(pass, dap_diode_filter4_pass(x), dap_vital_pass(x))
UNARY(clip, dap_diode_filter4_clip(x), dap_diode_filter_clip(x))
#endif
