/* VERIFIED: tests/runtime.test.ts checks this module's param count and channels against its spec. */
/* Generator module: one random_lfo core, no input, two outputs (left, right); all logic lives in
   c/modulators/random_lfo.h. */
#include "../../c/modulators/random_lfo.h"
#define DAP_PARAMS DAP_RANDOM_LFO_PARAMS
#define DAP_INPUTS(channels) 0u
#define DAP_OUTPUTS(channels) 2u
#include "../abi.h"

static dap_random_lfo st;

static int module_init(float sample_rate, uint32_t channels, float capacity) {
  (void)channels, (void)capacity;
  dap_random_lfo_init(&st, sample_rate);
  return DAP_OK;
}
static void module_set(uint32_t param, float value) { dap_random_lfo_set(&st, param, value); }
static void module_reset(void) { dap_random_lfo_reset(&st); }
static void module_process(uint32_t offset, uint32_t frames) {
  dap_random_lfo_process(&st, dap_out[0] + offset, dap_out[1] + offset, frames);
}
