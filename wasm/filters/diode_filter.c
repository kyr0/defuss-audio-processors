/* VERIFIED: tests/runtime.test.ts checks this module's param count and channels against its spec. */
/* Processor module: the channels' diode_filter cores, all reading one copy of SynthFilter's coefficient table; all
   logic lives in c/filters/diode_filter.h. With SIMD128 the channels run in groups of up to four lanes
   (dap_diode_filter4), but a group of one lane runs its scalar core (timings of both in c/filters/diode_filter.h);
   without SIMD128, one scalar core per channel. DAP_TEST_TABLE (test builds only) exports the table so a test can write
   Vital's recorded one over it. */
#include "../../c/filters/diode_filter.h"
#define DAP_PARAMS DAP_DIODE_FILTER_PARAMS
#define DAP_INPUTS(channels) (channels)
#define DAP_OUTPUTS(channels) (channels)
#include "../abi.h"

static float table[DAP_LIB_COEFFICIENT_RESOLUTION + 4u];
static uint32_t ch;

#ifdef DAP_TEST_TABLE
DAP_EXPORT(dap_test_table) float *dap_test_table(void) { return table; }
#endif

#ifdef __wasm_simd128__
static dap_diode_filter4 *groups;
static uint32_t group_count;

static int module_init(float sample_rate, uint32_t channels, float capacity) {
  (void)capacity;
  group_count = (channels + 3u) / 4u;
  if (!(groups = dap_alloc(group_count * sizeof(dap_diode_filter4)))) return DAP_E_MEMORY;
  ch = channels;
  dap_lib_lookup lookup;
  dap_lib_coefficient_lookup_init(&lookup, table);
  for (uint32_t g = 0; g < group_count; g++) dap_diode_filter4_init(&groups[g], sample_rate, &lookup);
  return DAP_OK;
}
static void module_set(uint32_t param, float value) {
  for (uint32_t g = 0; g < group_count; g++) dap_diode_filter_set(&groups[g].s, param, value);
}
static void module_reset(void) {
  for (uint32_t g = 0; g < group_count; g++) dap_diode_filter4_reset(&groups[g]);
}
/* The vector groups in a function of their own, so module_process, which runs a mono group on the scalar core inline,
   holds no vector code: under JavaScriptCore that mono loop ran x1.11 slower beside the inlined vector loops (see
   c/filters/diode_filter.h). */
__attribute__((noinline)) static void process_lanes(dap_diode_filter4 *v, const float *const *in, float *const *out,
                                                    uint32_t lanes, uint32_t frames) {
  switch (lanes) {
    case 2: dap_diode_filter4_process(v, in, out, 2, frames); break;
    case 3: dap_diode_filter4_process(v, in, out, 3, frames); break;
    default: dap_diode_filter4_process(v, in, out, 4, frames); break;
  }
}
static void module_process(uint32_t offset, uint32_t frames) {
  for (uint32_t g = 0; g < group_count; g++) {
    const float *in[4];
    float *out[4];
    uint32_t lanes = ch - 4u * g < 4u ? ch - 4u * g : 4u;
    for (uint32_t c = 0; c < lanes; c++) {
      in[c] = dap_in[4u * g + c] + offset;
      out[c] = dap_out[4u * g + c] + offset;
    }
    switch (lanes) {
      case 1: dap_diode_filter_process(&groups[g].s, in[0], out[0], frames); break; /* the scalar core */
      default: process_lanes(&groups[g], in, out, lanes, frames); break;
    }
  }
}
#else
static dap_diode_filter *st;

static int module_init(float sample_rate, uint32_t channels, float capacity) {
  (void)capacity;
  if (!(st = dap_alloc(channels * sizeof(dap_diode_filter)))) return DAP_E_MEMORY;
  ch = channels;
  dap_lib_lookup lookup;
  dap_lib_coefficient_lookup_init(&lookup, table);
  for (uint32_t c = 0; c < channels; c++) dap_diode_filter_init(&st[c], sample_rate, &lookup);
  return DAP_OK;
}
static void module_set(uint32_t param, float value) {
  for (uint32_t c = 0; c < ch; c++) dap_diode_filter_set(&st[c], param, value);
}
static void module_reset(void) {
  for (uint32_t c = 0; c < ch; c++) dap_diode_filter_reset(&st[c]);
}
static void module_process(uint32_t offset, uint32_t frames) {
  for (uint32_t c = 0; c < ch; c++) dap_diode_filter_process(&st[c], dap_in[c] + offset, dap_out[c] + offset, frames);
}
#endif
