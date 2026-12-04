/* VERIFIED: tests/runtime.test.ts checks this module's param count and channels against its spec. */
/* Processor module: one equalizer core per channel, all reading one SVF coefficient table; all logic lives in
   c/effects/equalizer.h. DAP_TEST_TABLE (test builds only) exports the table so a test can write Vital's recorded one
   over it. */
#include "../../c/effects/equalizer.h"
#define DAP_PARAMS DAP_EQUALIZER_PARAMS
#define DAP_INPUTS(channels) (channels)
#define DAP_OUTPUTS(channels) (channels)
#include "../abi.h"

static float table[DAP_LIB_COEFFICIENT_RESOLUTION + 4u];
static dap_equalizer *st;
static uint32_t ch;

#ifdef DAP_TEST_TABLE
DAP_EXPORT(dap_test_table) float *dap_test_table(void) { return table; }
#endif

static int module_init(float sample_rate, uint32_t channels, float capacity) {
  (void)capacity;
  if (!(st = dap_alloc(channels * sizeof(dap_equalizer)))) return DAP_E_MEMORY;
  ch = channels;
  dap_lib_lookup lookup;
  dap_svf_filter_lookup_init(&lookup, table);
  for (uint32_t c = 0; c < channels; c++) dap_equalizer_init(&st[c], sample_rate, &lookup);
  return DAP_OK;
}
static void module_set(uint32_t param, float value) {
  for (uint32_t c = 0; c < ch; c++) dap_equalizer_set(&st[c], param, value);
}
static void module_reset(void) {
  for (uint32_t c = 0; c < ch; c++) dap_equalizer_reset(&st[c]);
}
static void module_process(uint32_t offset, uint32_t frames) {
  for (uint32_t c = 0; c < ch; c++) dap_equalizer_process(&st[c], dap_in[c] + offset, dap_out[c] + offset, frames);
}
