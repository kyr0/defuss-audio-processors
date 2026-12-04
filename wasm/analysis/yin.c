/* VERIFIED: tests/runtime.test.ts checks this module's param count and channels against its spec. */
/* Processor module: one YIN detector (mono in; frequency and confidence out) behind the shared ABI; its window, FFT
   setup and work buffers come from one allocation. Compiled with c/pffft/pffft.c. */
#include "../../c/analysis/yin.h"
#define DAP_PARAMS DAP_YIN_PARAMS
#define DAP_INPUTS(channels) 1u
#define DAP_OUTPUTS(channels) 2u
#include "../abi.h"

/* capacity = analysis window in seconds, rounded up to a power of two of samples (dap_yin_size). */
static dap_yin st;

static int module_init(float sample_rate, uint32_t channels, float capacity) {
  (void)channels;
  uint32_t n = dap_yin_size(sample_rate, capacity);
  void *mem = dap_alloc(dap_yin_bytes(n));
  if (!mem) return DAP_E_MEMORY;
  return dap_yin_init(&st, sample_rate, n, mem) ? DAP_E_ARGS : DAP_OK;
}
static void module_set(uint32_t param, float value) { dap_yin_set(&st, param, value); }
static void module_reset(void) { dap_yin_reset(&st); }
static void module_process(uint32_t offset, uint32_t frames) {
  dap_yin_process(&st, dap_in[0] + offset, dap_out[0] + offset, dap_out[1] + offset, frames);
}
