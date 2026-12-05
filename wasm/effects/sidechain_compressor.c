/* VERIFIED: tests/runtime.test.ts checks this module's param count and channels against its spec. */
/* Processor module: one sidechain compressor (c/effects/sidechain_compressor.h) behind the shared ABI. Inputs: audio
   left, audio right, key left, key right; outputs: the audio's left and right. */
#include "../../c/effects/sidechain_compressor.h"
#define DAP_PARAMS DAP_SIDECHAIN_PARAMS
#define DAP_INPUTS(channels) 4u
#define DAP_OUTPUTS(channels) 2u
#include "../abi.h"

static dap_sidechain_compressor comp;

static int module_init(float sample_rate, uint32_t channels, float capacity) {
  (void)channels, (void)capacity;
  dap_sidechain_compressor_init(&comp, sample_rate);
  return DAP_OK;
}
static void module_set(uint32_t param, float value) { dap_sidechain_compressor_set(&comp, param, value); }
static void module_reset(void) { dap_sidechain_compressor_reset(&comp); }
static void module_process(uint32_t offset, uint32_t frames) {
  dap_sidechain_compressor_process(&comp, dap_in[0] + offset, dap_in[1] + offset, dap_in[2] + offset,
                                   dap_in[3] + offset, dap_out[0] + offset, dap_out[1] + offset, frames);
}
