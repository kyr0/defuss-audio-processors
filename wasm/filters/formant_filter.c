/* VERIFIED: tests/runtime.test.ts checks this module's param count and channels against its spec. */
/* Processor module: one formant_filter core (four SVFs) per channel, all reading one SVF coefficient table; all logic
   lives in c/filters/formant_filter.h. With SIMD128 each channel's four formants run in the lanes of one vector core
   (dap_formant_filter4), else in the scalar core. DAP_TEST_TABLE (test builds only) exports the table so a test can
   write Vital's recorded one over it. */
#include "../../c/filters/formant_filter.h"
#define DAP_PARAMS DAP_FORMANT_FILTER_PARAMS
#define DAP_INPUTS(channels) (channels)
#define DAP_OUTPUTS(channels) (channels)
#include "../abi.h"

#ifdef __wasm_simd128__
typedef dap_formant_filter4 core;
#define CORE_PARAMS(c) (&st[c].s)
#define core_init dap_formant_filter4_init
#define core_reset dap_formant_filter4_reset
#define core_process dap_formant_filter4_process
#else
typedef dap_formant_filter core;
#define CORE_PARAMS(c) (&st[c])
#define core_init dap_formant_filter_init
#define core_reset dap_formant_filter_reset
#define core_process dap_formant_filter_process
#endif

static float table[DAP_LIB_COEFFICIENT_RESOLUTION + 4u];
static core *st;
static uint32_t ch;

#ifdef DAP_TEST_TABLE
DAP_EXPORT(dap_test_table) float *dap_test_table(void) { return table; }
#endif

static int module_init(float sample_rate, uint32_t channels, float capacity) {
  (void)capacity;
  dap_formant_filter_glides *glides = dap_alloc(channels * sizeof *glides);
  if (!glides || !(st = dap_alloc(channels * sizeof(core)))) return DAP_E_MEMORY;
  ch = channels;
  dap_lib_lookup lookup;
  dap_svf_filter_lookup_init(&lookup, table);
  for (uint32_t c = 0; c < channels; c++) core_init(&st[c], sample_rate, &lookup, &glides[c]);
  return DAP_OK;
}
static void module_set(uint32_t param, float value) {
  for (uint32_t c = 0; c < ch; c++) dap_formant_filter_set(CORE_PARAMS(c), param, value);
}
static void module_reset(void) {
  for (uint32_t c = 0; c < ch; c++) core_reset(&st[c]);
}
static void module_process(uint32_t offset, uint32_t frames) {
  for (uint32_t c = 0; c < ch; c++) core_process(&st[c], dap_in[c] + offset, dap_out[c] + offset, frames);
}
