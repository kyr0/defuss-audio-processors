/* VERIFIED: tests/runtime.test.ts checks this module's param count and channels against its spec. */
/* Processor module: one onepole core per channel behind the shared ABI (abi.h) and one cutoff glide for all of them;
   all logic lives in c/filters/onepole_filter.h. While the cutoff glides, the coefficients of a call are computed once
   and every channel reads them. */
#include "../../c/filters/onepole_filter.h"
#define DAP_PARAMS DAP_ONEPOLE_FILTER_PARAMS
#define DAP_INPUTS(channels) (channels)
#define DAP_OUTPUTS(channels) (channels)
#include "../abi.h"

static dap_onepole_filter *st;
static uint32_t ch;
static dap_onepole_filter_glide glide;
static float coefficients[DAP_BLOCK];

static int module_init(float sample_rate, uint32_t channels, float capacity) {
  (void)capacity;
  if (!(st = dap_alloc(channels * sizeof *st))) return DAP_E_MEMORY;
  ch = channels;
  for (uint32_t c = 0; c < channels; c++) dap_onepole_filter_init(&st[c], sample_rate);
  dap_onepole_filter_glide_init(&glide, sample_rate);
  return DAP_OK;
}
static void module_set(uint32_t param, float value) {
  if (param == DAP_ONEPOLE_FILTER_CUTOFF && dap_onepole_filter_glide_set(&glide, value)) return;
  for (uint32_t c = 0; c < ch; c++) dap_onepole_filter_set(&st[c], param, value);
}
static void module_reset(void) {
  dap_smooth_reset(&glide.octaves); /* the cutoff lands on its target */
  for (uint32_t c = 0; c < ch; c++) {
    dap_onepole_filter_reset(&st[c]);
    dap_onepole_filter_cutoff(&st[c], glide.hz);
  }
}
static void module_process(uint32_t offset, uint32_t frames) {
  if (!frames) return; /* no sample: the smoothers stay fresh */
  if (dap_smooth_moving(&glide.octaves)) {
    dap_onepole_filter_glide_run(&glide, coefficients, frames);
    for (uint32_t c = 0; c < ch; c++)
      dap_onepole_filter_process_glide(&st[c], dap_in[c] + offset, dap_out[c] + offset, coefficients, frames);
    return;
  }
  (void)dap_smooth_next(&glide.octaves); /* settled: only ends the freshness, so the next change glides */
  for (uint32_t c = 0; c < ch; c++) dap_onepole_filter_process(&st[c], dap_in[c] + offset, dap_out[c] + offset, frames);
}
