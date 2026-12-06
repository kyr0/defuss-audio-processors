/* VERIFIED: tests/runtime.test.ts checks this module's param count and channels against its spec. */
/* Generator module: one triangle oscillator, no input, one output; all logic lives in c/producers/oscillator.h. */
#include "../../c/producers/oscillator.h"
#define DAP_PARAMS DAP_OSC_SHAPED_PARAMS
#define DAP_INPUTS(channels) 0u
#define DAP_OUTPUTS(channels) 1u
#include "../abi.h"

static dap_osc st;

static int module_init(float sample_rate, uint32_t channels, float capacity) {
  (void)channels, (void)capacity;
  dap_osc_init(&st, sample_rate, DAP_OSC_TRIANGLE);
  return DAP_OK;
}
static void module_set(uint32_t param, float value) { dap_osc_set(&st, param, value); }
static void module_reset(void) { dap_osc_reset(&st); }
static void module_process(uint32_t offset, uint32_t frames) { dap_osc_process(&st, dap_out[0] + offset, frames); }
