/* VERIFIED: tests/runtime.test.ts checks this module's param count and channels against its spec. */
/* Processor module: one stereo vocoder behind the shared ABI. Inputs: carrier left, carrier right, modulator left,
   modulator right; outputs: left and right. All logic lives in c/effects/vocoder.h. */
#include "../../c/effects/vocoder.h"
#define DAP_PARAMS DAP_VOCODER_PARAMS
#define DAP_INPUTS(channels) 4u
#define DAP_OUTPUTS(channels) 2u
#include "../abi.h"

static dap_vocoder st;

static int module_init(float sample_rate, uint32_t channels, float capacity) {
  (void)channels, (void)capacity;
  dap_vocoder_init(&st, sample_rate);
  return DAP_OK;
}
static void module_set(uint32_t param, float value) { dap_vocoder_set(&st, param, value); }
static void module_reset(void) { dap_vocoder_reset(&st); }
static void module_process(uint32_t offset, uint32_t frames) {
  dap_vocoder_process(&st, dap_in[0] + offset, dap_in[1] + offset, dap_in[2] + offset, dap_in[3] + offset,
                      dap_out[0] + offset, dap_out[1] + offset, frames);
}
