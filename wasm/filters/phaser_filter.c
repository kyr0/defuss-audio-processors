/* VERIFIED: tests/runtime.test.ts checks this module's param count and channels against its spec. */
/* Processor module: one phaser_filter core per channel, all reading one coefficient table; all logic lives in
   c/filters/phaser_filter.h. */
#include "../../c/filters/phaser_filter.h"
#define DAP_PARAMS DAP_PHASER_FILTER_PARAMS
#define DAP_INPUTS(channels) (channels)
#define DAP_OUTPUTS(channels) (channels)
#include "../abi.h"

static dap_phaser_filter *st;
static uint32_t chs;

static int module_init(float sample_rate, uint32_t channels, float capacity) {
  (void)capacity;
  float *table = dap_alloc(DAP_PHASER_FILTER_TABLE_FLOATS * sizeof(float));
  if (!table || !(st = dap_alloc(channels * sizeof *st))) return DAP_E_MEMORY;
  dap_vital_lookup lookup = dap_phaser_filter_table(table);
  for (uint32_t c = 0; c < channels; c++) dap_phaser_filter_init(&st[c], sample_rate, lookup);
  chs = channels;
  return DAP_OK;
}
static void module_set(uint32_t param, float value) {
  for (uint32_t c = 0; c < chs; c++) dap_phaser_filter_set(&st[c], param, value);
}
static void module_reset(void) {
  for (uint32_t c = 0; c < chs; c++) dap_phaser_filter_reset(&st[c]);
}
static void module_process(uint32_t offset, uint32_t frames) {
  for (uint32_t c = 0; c < chs; c++) dap_phaser_filter_process(&st[c], dap_in[c] + offset, dap_out[c] + offset, frames);
}
