/* VERIFIED: tests/runtime.test.ts checks this module's param count and channels against its spec. */
/* Processor module: one mixer (c/utilities/mixer.h) behind the shared ABI. Inputs: eight slots of two channels, slot k
   on channels 2k - 2 and 2k - 1 (a mono slot reads the first); outputs: left and right (a mono result on both). */
#include "../../c/utilities/mixer.h"
#define DAP_PARAMS DAP_MIXER_PARAMS
#define DAP_INPUTS(channels) 16u
#define DAP_OUTPUTS(channels) 2u
#include "../abi.h"

static dap_mixer mixer;

static int module_init(float sample_rate, uint32_t channels, float capacity) {
  (void)channels, (void)capacity;
  dap_mixer_init(&mixer, sample_rate);
  return DAP_OK;
}
static void module_set(uint32_t param, float value) { dap_mixer_set(&mixer, param, value); }
static void module_reset(void) { dap_mixer_reset(&mixer); }
static void module_process(uint32_t offset, uint32_t frames) {
  const float *in[16];
  for (uint32_t c = 0; c < 16; c++) in[c] = dap_in[c] + offset;
  dap_mixer_process(&mixer, in, dap_out[0] + offset, dap_out[1] + offset, frames);
}
