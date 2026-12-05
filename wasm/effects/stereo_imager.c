/* VERIFIED: tests/runtime.test.ts checks this module's param count and channels against its spec. */
/* Processor module: one stereo imager core, inputs left and right, outputs left and right; all logic lives in
   c/effects/stereo_imager.h. */
#include "../../c/effects/stereo_imager.h"
#define DAP_PARAMS DAP_STEREO_IMAGER_PARAMS
#define DAP_INPUTS(channels) 2u
#define DAP_OUTPUTS(channels) 2u
#include "../abi.h"

static dap_stereo_imager st;

static int module_init(float sample_rate, uint32_t channels, float capacity) {
  (void)channels, (void)capacity;
  dap_stereo_imager_init(&st, sample_rate);
  return DAP_OK;
}
static void module_set(uint32_t param, float value) { dap_stereo_imager_set(&st, param, value); }
static void module_reset(void) { dap_stereo_imager_reset(&st); }
static void module_process(uint32_t offset, uint32_t frames) {
  dap_stereo_imager_process(&st, dap_in[0] + offset, dap_in[1] + offset, dap_out[0] + offset, dap_out[1] + offset,
                            frames);
}
