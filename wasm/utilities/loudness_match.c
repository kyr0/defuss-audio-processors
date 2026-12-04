/* VERIFIED: tests/runtime.test.ts checks this module's param count and channels against its spec. */
/* Processor module: one loudness match (c/utilities/loudness_match.h) behind the shared ABI. Inputs: reference left,
   reference right, signal left, signal right; outputs: the signal's left and right at the reference's loudness. */
#include "../../c/utilities/loudness_match.h"
#define DAP_PARAMS DAP_LOUDNESS_MATCH_PARAMS
#define DAP_INPUTS(channels) 4u
#define DAP_OUTPUTS(channels) 2u
#include "../abi.h"

static dap_loudness_match match;

static int module_init(float sample_rate, uint32_t channels, float capacity) {
  (void)channels, (void)capacity;
  dap_loudness_match_init(&match, sample_rate);
  return DAP_OK;
}
static void module_set(uint32_t param, float value) { dap_loudness_match_set(&match, param, value); }
static void module_reset(void) { dap_loudness_match_reset(&match); }
static void module_process(uint32_t offset, uint32_t frames) {
  dap_loudness_match_process(&match, dap_in[0] + offset, dap_in[1] + offset, dap_in[2] + offset, dap_in[3] + offset,
                             dap_out[0] + offset, dap_out[1] + offset, frames);
}
