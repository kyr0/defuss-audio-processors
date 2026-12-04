/* VERIFIED: tests/runtime.test.ts checks this module's param count and channels against its spec. */
/* Processor module: one sallen_key_filter core per channel, all reading one copy of SynthFilter's coefficient table; all
   logic lives in c/filters/sallen_key_filter.h. DAP_TEST_TABLE (test builds only) exports the table so a test can write
   Vital's recorded one over it. */
#include "../../c/filters/sallen_key_filter.h"
#define DAP_PARAMS DAP_SALLEN_KEY_FILTER_PARAMS
#define DAP_INPUTS(channels) (channels)
#define DAP_OUTPUTS(channels) (channels)
#include "../abi.h"

static float table[DAP_VITAL_COEFFICIENT_RESOLUTION + 4u];
static dap_sallen_key_filter *st;
static uint32_t ch;

#ifdef DAP_TEST_TABLE
DAP_EXPORT(dap_test_table) float *dap_test_table(void) { return table; }
#endif

static int module_init(float sample_rate, uint32_t channels, float capacity) {
  (void)capacity;
  if (!(st = dap_alloc(channels * sizeof(dap_sallen_key_filter)))) return DAP_E_MEMORY;
  ch = channels;
  dap_vital_lookup lookup;
  dap_vital_coefficient_lookup_init(&lookup, table);
  for (uint32_t c = 0; c < channels; c++) dap_sallen_key_filter_init(&st[c], sample_rate, &lookup);
  return DAP_OK;
}
static void module_set(uint32_t param, float value) {
  for (uint32_t c = 0; c < ch; c++) dap_sallen_key_filter_set(&st[c], param, value);
}
static void module_reset(void) {
  for (uint32_t c = 0; c < ch; c++) dap_sallen_key_filter_reset(&st[c]);
}
static void module_process(uint32_t offset, uint32_t frames) {
  for (uint32_t c = 0; c < ch; c++) dap_sallen_key_filter_process(&st[c], dap_in[c] + offset, dap_out[c] + offset, frames);
}
