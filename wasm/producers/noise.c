/* VERIFIED: tests/runtime.test.ts checks this module's param count and channels against its spec. */
/* Generator module: two noise cores, no input, two outputs (left, right) on streams 0 and 1, independent at correlation
   0; all logic lives in c/producers/noise.h (dap_noise_pair). */
#include "../../c/producers/noise.h"
#define DAP_PARAMS DAP_NOISE_PARAMS
#define DAP_INPUTS(channels) 0u
#define DAP_OUTPUTS(channels) 2u
#include "../abi.h"

static dap_noise_pair st;

static int module_init(float sample_rate, uint32_t channels, float capacity) {
  (void)channels, (void)capacity;
  dap_noise_pair_init(&st, sample_rate);
  return DAP_OK;
}
static void module_set(uint32_t param, float value) {
  dap_noise_pair_set(&st, param, value);
}
static void module_reset(void) {
  dap_noise_pair_reset(&st);
}
static void module_process(uint32_t offset, uint32_t frames) {
  dap_noise_pair_process(&st, dap_out[0] + offset, dap_out[1] + offset, frames);
}
