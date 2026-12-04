/* Test-only module for tests/effects/delay_simd.test.ts, compiled by tests/cc.ts. Two builds:
   - with -msimd128: the vector delay-line reads of c/effects/delay.h (a past per lane) and c/filters/comb_filter.h
     (one past for every lane) next to memory.h's scalar dap_lib_memory_get, on four lines whose contents and shared
     write offset the test sets, and the vector helpers dap_delay4_saturate_large and dap_plate4_hermite next to their
     scalar twins. Each export writes the vector results to vo[] and the scalar ones to so[], as raw bits.
   - with -DSIMD_MODULE='"<path>"': that processor module, which without -msimd128 takes its scalar path, so the test
     can compare it with the shipped SIMD build. */
#ifdef SIMD_MODULE
#include SIMD_MODULE
#else
#include "../../c/effects/delay.h"
#include "../../c/effects/plate.h"
#include "../../c/filters/comb_filter.h"

#define EXPORT(name) __attribute__((export_name(#name)))
#define N 4096
#define SIZE 64
static float a[N], b[5 * N], lines[4][2 * SIZE];
static uint32_t vo[4 * N], so[4 * N];
static dap_lib_memory memory[4];
EXPORT(a_ptr) float *a_ptr(void) { return a; }
EXPORT(b_ptr) float *b_ptr(void) { return b; }
EXPORT(lines_ptr) float *lines_ptr(void) { return lines[0]; }
EXPORT(vo_ptr) uint32_t *vo_ptr(void) { return vo; }
EXPORT(so_ptr) uint32_t *so_ptr(void) { return so; }
EXPORT(size) uint32_t size(void) { return SIZE; }

/* The four lines with write offset `offset`; their contents are what the test wrote into lines[]. */
static void setup(uint32_t offset) {
  for (int l = 0; l < 4; ++l) memory[l] = (dap_lib_memory){ .buffer = lines[l], .size = SIZE, .bitmask = SIZE - 1u,
                                                            .offset = offset & (SIZE - 1u) };
}

#define SCALAR_LOOP(n) _Pragma("clang loop vectorize(disable) interleave(disable)") for (int i = 0; i < (n); i++)
#define BITS(x) dap_lib_float_to_int_bits(x)

/* Lane l of read i: line l at past a[i] (i = 4 k + l). */
EXPORT(delay_get) void t_delay_get(int n, uint32_t offset) {
  setup(offset);
  const float *buffers[4] = { lines[0], lines[1], lines[2], lines[3] };
  for (int i = 0; i < n; i += 4)
    wasm_v128_store(vo + i, DAP_V(dap_delay4_memory_get(buffers, memory[0].offset, memory[0].bitmask,
                                                        dap_lib4_load(a + i))));
  SCALAR_LOOP(n) so[i] = BITS(dap_lib_memory_get(&memory[i % 4], a[i]));
}

/* Read i, lane l at 4 i + l: line l at past a[i]. */
EXPORT(comb_get) void t_comb_get(int n, uint32_t offset) {
  setup(offset);
  dap_comb_filter4 v = { .s = { .memory = memory[0] }, .line = { lines[0], lines[1], lines[2], lines[3] }, .lanes = 4 };
  for (int i = 0; i < n; i++) wasm_v128_store(vo + 4 * i, DAP_V(dap_comb_filter4_get(&v, a[i])));
  SCALAR_LOOP(n) for (int l = 0; l < 4; l++) so[4 * i + l] = BITS(dap_lib_memory_get(&memory[l], a[i]));
}

EXPORT(saturate_large) void t_saturate_large(int n) {
  for (int i = 0; i < n; i += 4) wasm_v128_store(vo + i, DAP_V(dap_delay4_saturate_large(dap_lib4_load(a + i))));
  SCALAR_LOOP(n) so[i] = BITS(dap_delay_saturate_large(a[i]));
}

/* Sample i interpolates xm1, x0, x1, x2 = b[i], b[N + i], b[2 N + i], b[3 N + i] at t = b[4 N + i]. */
EXPORT(hermite) void t_hermite(int n) {
  for (int i = 0; i < n; i += 4)
    wasm_v128_store(vo + i, DAP_V(dap_plate4_hermite(dap_lib4_load(b + i), dap_lib4_load(b + N + i),
                                                     dap_lib4_load(b + 2 * N + i), dap_lib4_load(b + 3 * N + i),
                                                     dap_lib4_load(b + 4 * N + i))));
  SCALAR_LOOP(n) so[i] = BITS(dap_hermite(b[i], b[N + i], b[2 * N + i], b[3 * N + i], b[4 * N + i]));
}
#endif
