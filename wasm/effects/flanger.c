/* VERIFIED: tests/runtime.test.ts checks this module's param count and channels against its spec. */
/* Processor module: one stereo flanger behind the shared ABI, its delay's memory from one allocation; all logic lives
   in c/effects/flanger.h. */
#include "../../c/effects/flanger.h"
#define DAP_PARAMS DAP_FLANGER_PARAMS
#define DAP_INPUTS(channels) 2u
#define DAP_OUTPUTS(channels) 2u
#include "../abi.h"

/* Stereo whatever `channels` says; the memory is Vital's fixed size, whatever the capacity. */
static dap_flanger st;

static int module_init(float sample_rate, uint32_t channels, float capacity) {
  (void)channels, (void)capacity;
  float *mem = dap_alloc(dap_flanger_floats() * sizeof(float));
  if (!mem) return DAP_E_MEMORY;
  dap_flanger_init(&st, sample_rate, mem);
  return DAP_OK;
}
static void module_set(uint32_t param, float value) { dap_flanger_set(&st, param, value); }
static void module_reset(void) { dap_flanger_reset(&st); }
static void module_process(uint32_t offset, uint32_t frames) {
  dap_flanger_process(&st, dap_in[0] + offset, dap_in[1] + offset, dap_out[0] + offset, dap_out[1] + offset, frames);
}
