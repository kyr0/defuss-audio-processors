/* VERIFIED: tests/runtime.test.ts checks this module's param count and channels against its spec. */
/* Processor module: one stereo delay behind the shared ABI, its memory from one allocation; all logic lives in
   c/effects/delay.h. */
#include "../../c/effects/delay.h"
#define DAP_PARAMS DAP_DELAY_PARAMS
#define DAP_INPUTS(channels) 2u
#define DAP_OUTPUTS(channels) 2u
#include "../abi.h"

/* Stereo whatever `channels` says; capacity = longest delay in seconds (rounded up to a power of two of samples). */
static dap_delay st;

static int module_init(float sample_rate, uint32_t channels, float capacity) {
  (void)channels;
  float *mem = dap_alloc(dap_delay_floats(sample_rate, capacity) * sizeof(float));
  if (!mem) return DAP_E_MEMORY;
  dap_delay_init(&st, sample_rate, mem, capacity);
  return DAP_OK;
}
static void module_set(uint32_t param, float value) { dap_delay_set(&st, param, value); }
static void module_reset(void) { dap_delay_reset(&st); }
static void module_process(uint32_t offset, uint32_t frames) {
  dap_delay_process(&st, dap_in[0] + offset, dap_in[1] + offset, dap_out[0] + offset, dap_out[1] + offset, frames);
}
