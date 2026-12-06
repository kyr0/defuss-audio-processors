/* VERIFIED: tests/runtime.test.ts checks this module's param count and channels against its spec. */
/* Processor module: one svf core per channel behind the shared ABI (abi.h) and one glide of cutoff, Q and gain for all
   of them; all logic lives in c/filters/trapezoidal_svf.h. While anything glides, the coefficients of a call are
   computed once and every channel reads them. */
#include "../../c/filters/trapezoidal_svf.h"
#define DAP_PARAMS DAP_TRAPEZOIDAL_SVF_PARAMS
#define DAP_INPUTS(channels) (channels)
#define DAP_OUTPUTS(channels) (channels)
#include "../abi.h"

static dap_trapezoidal_svf *st;
static uint32_t ch;
static dap_trapezoidal_svf_glide glide;
static float coefficients[6u * DAP_BLOCK];

static int module_init(float sample_rate, uint32_t channels, float capacity) {
  (void)capacity;
  if (!(st = dap_alloc(channels * sizeof *st))) return DAP_E_MEMORY;
  ch = channels;
  for (uint32_t c = 0; c < channels; c++) dap_trapezoidal_svf_init(&st[c], sample_rate);
  dap_trapezoidal_svf_glide_init(&glide, sample_rate);
  return DAP_OK;
}
static void module_set(uint32_t param, float value) {
  int now = dap_trapezoidal_svf_glide_set(&glide, param, value);
  for (uint32_t c = 0; c < ch; c++) {
    if (now) dap_trapezoidal_svf_set(&st[c], param, value);
    else dap_trapezoidal_svf_store(&st[c], param, value);
  }
}
static void module_reset(void) {
  dap_trapezoidal_svf_glide_reset(&glide); /* every parameter lands on its target */
  for (uint32_t c = 0; c < ch; c++) {
    dap_trapezoidal_svf_reset(&st[c]);
    dap_trapezoidal_svf_update(&st[c]);
  }
}
static void module_process(uint32_t offset, uint32_t frames) {
  if (!frames) return; /* no sample: the smoothers stay fresh */
  if (dap_trapezoidal_svf_glide_moving(&glide)) {
    dap_trapezoidal_svf_glide_run(&glide, coefficients, frames);
    for (uint32_t c = 0; c < ch; c++)
      dap_trapezoidal_svf_process_glide(&st[c], dap_in[c] + offset, dap_out[c] + offset, coefficients, frames);
    return;
  }
  /* settled: one step only ends the smoothers' freshness, so the next change glides */
  (void)dap_smooth_next(&glide.cutoff), (void)dap_smooth_next(&glide.q), (void)dap_smooth_next(&glide.gain);
  for (uint32_t c = 0; c < ch; c++)
    dap_trapezoidal_svf_process(&st[c], dap_in[c] + offset, dap_out[c] + offset, frames);
}
