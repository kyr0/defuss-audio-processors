/* VERIFIED: tests/runtime.test.ts checks this module's param count and channels against its spec. */
/* Generator module: two noise cores, no input, two outputs (left, right) on streams 0 and 1, so the channels are
   independent; all logic lives in c/producers/noise.h. */
#include "../../c/producers/noise.h"
#define DAP_PARAMS DAP_NOISE_PARAMS
#define DAP_INPUTS(channels) 0u
#define DAP_OUTPUTS(channels) 2u
#include "../abi.h"

static dap_noise st[2];

static int module_init(float sample_rate, uint32_t channels, float capacity) {
  (void)channels, (void)capacity;
  for (uint32_t c = 0; c < 2; c++) dap_noise_init(&st[c], sample_rate, c);
  return DAP_OK;
}
static void module_set(uint32_t param, float value) {
  for (uint32_t c = 0; c < 2; c++) dap_noise_set(&st[c], param, value);
}
static void module_reset(void) {
  for (uint32_t c = 0; c < 2; c++) dap_noise_reset(&st[c]);
}
static void module_process(uint32_t offset, uint32_t frames) {
  for (uint32_t c = 0; c < 2; c++) dap_noise_process(&st[c], dap_out[c] + offset, frames);
}
