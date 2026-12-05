/* VERIFIED: tests/runtime.test.ts checks this module's param count and channels against its spec. */
/* Processor module: one plate (mono in, stereo out) behind the shared ABI; its lines come from one allocation.
   Params in the core's enum order: predelay, decay, damping, bandwidth, modDepth, modRate, mix. */
#include "../../c/effects/plate.h"
#define DAP_PARAMS DAP_PLATE_PARAMS
#define DAP_INPUTS(channels) 1u
#define DAP_OUTPUTS(channels) 2u
#include "../abi.h"

/* Mono in, stereo out whatever `channels` says; capacity = longest predelay in seconds. */
static dap_plate st;

static int module_init(float sample_rate, uint32_t channels, float capacity) {
  (void)channels;
  float *mem = dap_alloc(dap_plate_floats(sample_rate, capacity) * sizeof(float));
  if (!mem) return DAP_E_MEMORY;
  dap_plate_init(&st, sample_rate, mem, capacity);
  return DAP_OK;
}
static void module_set(uint32_t param, float value) { dap_plate_set(&st, param, value); }
static void module_reset(void) { dap_plate_reset(&st); }
static void module_process(uint32_t offset, uint32_t frames) {
  dap_plate_process(&st, dap_in[0] + offset, dap_out[0] + offset, dap_out[1] + offset, frames);
}
