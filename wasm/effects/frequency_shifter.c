/* VERIFIED: tests/runtime.test.ts checks this module's param count and channels against its spec. */
/* Processor module: one frequency shifter core, inputs left and right, outputs left and right; all logic lives in
   c/effects/frequency_shifter.h. With SIMD128 both channels' allpass chains run in the lanes of one f32x4. */
#include "../../c/effects/frequency_shifter.h"
#define DAP_PARAMS DAP_FREQUENCY_SHIFTER_PARAMS
#define DAP_INPUTS(channels) 2u
#define DAP_OUTPUTS(channels) 2u
#include "../abi.h"

static dap_frequency_shifter st;

static int module_init(float sample_rate, uint32_t channels, float capacity) {
  (void)channels, (void)capacity;
  dap_frequency_shifter_init(&st, sample_rate);
  return DAP_OK;
}
static void module_set(uint32_t param, float value) { dap_frequency_shifter_set(&st, param, value); }
static void module_reset(void) { dap_frequency_shifter_reset(&st); }
static void module_process(uint32_t offset, uint32_t frames) {
  dap_frequency_shifter_process(&st, dap_in[0] + offset, dap_in[1] + offset, dap_out[0] + offset,
                                dap_out[1] + offset, frames);
}
