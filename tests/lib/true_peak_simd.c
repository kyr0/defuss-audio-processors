/* Test-only module for tests/lib/true_peak_simd.test.ts, compiled by tests/cc.ts. Two builds:
   - with -msimd128: dap_true_peak4_tick of c/lib/true_peak.h next to the scalar dap_true_peak_tick, two detectors fed
     the same samples a[] at one sample rate, their readings in vo[] and so[] as raw bits.
   - with -DSIMD_MODULE='"<path>"': that processor module, which without -msimd128 takes its scalar path, so the test
     can compare it with the shipped SIMD build. */
#ifdef SIMD_MODULE
#include SIMD_MODULE
#else
#include "../../c/lib/true_peak.h"
#include "../../c/lib/utils.h"

#define EXPORT(name) __attribute__((export_name(#name)))
#define N 8192
static float a[N];
static uint32_t vo[N], so[N];
EXPORT(a_ptr) float *a_ptr(void) { return a; }
EXPORT(vo_ptr) uint32_t *vo_ptr(void) { return vo; }
EXPORT(so_ptr) uint32_t *so_ptr(void) { return so; }

EXPORT(ticks) void ticks(int n, float sample_rate) {
  dap_true_peak v, s;
  dap_true_peak_init(&v, sample_rate);
  dap_true_peak_init(&s, sample_rate);
  for (int i = 0; i < n; i++) {
    vo[i] = dap_lib_float_to_int_bits(dap_true_peak4_tick(&v, a[i]));
    so[i] = dap_lib_float_to_int_bits(dap_true_peak_tick(&s, a[i]));
  }
}
#endif
