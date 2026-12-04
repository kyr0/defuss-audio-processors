/* Test-only module for tests/modulators/synth_lfo_simd.test.ts, compiled by tests/cc.ts. Two builds:
   - with -msimd128: dap_synth_lfo4_value_at of c/modulators/synth_lfo.h next to its scalar twin
     dap_synth_lfo_value_at, on the line table of one shape. Lanes 0 and 1 read phases a[2 k] and a[2 k + 1], lanes 2
     and 3 repeat them, as the vector path runs them; vo[] gets the four lanes, so[] the two scalar reads twice.
   - with -DSIMD_MODULE='"<path>"': that processor module, which without -msimd128 takes its scalar path, so the test
     can compare it with the shipped SIMD build. */
#ifdef SIMD_MODULE
#include SIMD_MODULE
#else
#include "../../c/modulators/synth_lfo.h"

#define EXPORT(name) __attribute__((export_name(#name)))
#define N 4096
static float a[N];
static uint32_t vo[2 * N], so[2 * N];
static dap_line_generator line;
EXPORT(a_ptr) float *a_ptr(void) { return a; }
EXPORT(vo_ptr) uint32_t *vo_ptr(void) { return vo; }
EXPORT(so_ptr) uint32_t *so_ptr(void) { return so; }

EXPORT(value_at) void t_value_at(int n, uint32_t shape) {
  dap_line_generator_init_shape(&line, shape);
  for (int k = 0; 2 * k < n; k++) {
    float p0 = a[2 * k], p1 = a[2 * k + 1];
    wasm_v128_store(vo + 4 * k, DAP_V(dap_synth_lfo4_value_at(line.buffer, dap_lib4_make(p0, p1, p0, p1))));
    float s0 = dap_synth_lfo_value_at(line.buffer, p0), s1 = dap_synth_lfo_value_at(line.buffer, p1);
    so[4 * k] = so[4 * k + 2] = dap_lib_float_to_int_bits(s0);
    so[4 * k + 1] = so[4 * k + 3] = dap_lib_float_to_int_bits(s1);
  }
}
#endif
