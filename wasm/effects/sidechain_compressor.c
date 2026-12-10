/* VERIFIED: tests/runtime.test.ts checks this module's param count and channels against its spec. */
/* Processor module: one sidechain compressor (c/effects/sidechain_compressor.h) behind the shared ABI. Inputs: audio
   left, audio right, key left, key right; outputs: the audio's left and right. The lookahead's audio ring (10 ms and
   more, 4 KiB at 48 kHz) lives in memory allocated here. */
#include "../../c/effects/sidechain_compressor.h"
#define DAP_PARAMS DAP_SIDECHAIN_PARAMS
#define DAP_INPUTS(channels) 4u
#define DAP_OUTPUTS(channels) 2u
#define DAP_TELEMETRY 1u /* gainReduction (dB): the detector's, before makeup and mix */
#include "../abi.h"

static dap_sidechain_compressor comp;

static int module_init(float sample_rate, uint32_t channels, float capacity) {
  (void)channels, (void)capacity;
  void *memory = dap_alloc(dap_sidechain_compressor_bytes(sample_rate));
  if (!memory) return DAP_E_MEMORY;
  dap_sidechain_compressor_init(&comp, sample_rate, memory);
  return DAP_OK;
}
static void module_set(uint32_t param, float value) { dap_sidechain_compressor_set(&comp, param, value); }
static void module_reset(void) { dap_sidechain_compressor_reset(&comp); }
static void module_process(uint32_t offset, uint32_t frames) {
  dap_sidechain_compressor_process(&comp, dap_in[0] + offset, dap_in[1] + offset, dap_in[2] + offset,
                                   dap_in[3] + offset, dap_out[0] + offset, dap_out[1] + offset, frames);
  dap_tele[0] = fmaxf(dap_tele[0], comp.most);
}
