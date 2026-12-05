/* VERIFIED: tests/runtime.test.ts checks this module's param count and channels against its spec. */
/* Processor module: one envelope follower (c/modulators/envelope_follower.h) behind the shared ABI. Inputs: left,
   right; output: the control signal in [0, 1]. */
#include "../../c/modulators/envelope_follower.h"
#define DAP_PARAMS DAP_ENVELOPE_FOLLOWER_PARAMS
#define DAP_INPUTS(channels) 2u
#define DAP_OUTPUTS(channels) 1u
#include "../abi.h"

static dap_envelope_follower follower;

static int module_init(float sample_rate, uint32_t channels, float capacity) {
  (void)channels, (void)capacity;
  dap_envelope_follower_init(&follower, sample_rate);
  return DAP_OK;
}
static void module_set(uint32_t param, float value) { dap_envelope_follower_set(&follower, param, value); }
static void module_reset(void) { dap_envelope_follower_reset(&follower); }
static void module_process(uint32_t offset, uint32_t frames) {
  dap_envelope_follower_process(&follower, dap_in[0] + offset, dap_in[1] + offset, dap_out[0] + offset, frames);
}
