/* VERIFIED: tests/runtime.test.ts checks this module's param count and channels against its spec. */
/* Processor module: one comb_filter core per channel behind the shared ABI (abi.h), each with its own delay line
   carved at init; all logic lives in c/filters/comb_filter.h. */
#include "../../c/filters/comb_filter.h"
#define DAP_PARAMS DAP_COMB_FILTER_PARAMS
#define DAP_INPUTS(channels) (channels)
#define DAP_OUTPUTS(channels) (channels)
#include "../abi.h"

static dap_comb_filter *st;
static uint32_t ch;

static int module_init(float sample_rate, uint32_t channels, float capacity) {
  (void)capacity;
  if (!(st = dap_alloc(channels * sizeof(dap_comb_filter)))) return DAP_E_MEMORY;
  for (uint32_t c = 0; c < channels; c++) {
    float *line = dap_alloc(dap_comb_filter_floats() * sizeof(float));
    if (!line) return DAP_E_MEMORY;
    dap_comb_filter_init(&st[c], sample_rate, line);
  }
  ch = channels;
  return DAP_OK;
}
static void module_set(uint32_t param, float value) {
  for (uint32_t c = 0; c < ch; c++) dap_comb_filter_set(&st[c], param, value);
}
static void module_reset(void) {
  for (uint32_t c = 0; c < ch; c++) dap_comb_filter_reset(&st[c]);
}
static void module_process(uint32_t offset, uint32_t frames) {
  for (uint32_t c = 0; c < ch; c++) dap_comb_filter_process(&st[c], dap_in[c] + offset, dap_out[c] + offset, frames);
}
