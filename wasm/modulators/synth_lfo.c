/* VERIFIED: tests/runtime.test.ts checks this module's param count and channels against its spec. */
/* Generator module: one synth_lfo core, no input, two outputs (left, right); all logic lives in
   c/modulators/synth_lfo.h. */
#include "../../c/modulators/synth_lfo.h"
#define DAP_PARAMS DAP_SYNTH_LFO_PARAMS
#define DAP_INPUTS(channels) 0u
#define DAP_OUTPUTS(channels) 2u
#include "../abi.h"

static dap_synth_lfo st;

static int module_init(float sample_rate, uint32_t channels, float capacity) {
  (void)channels, (void)capacity;
  dap_synth_lfo_init(&st, sample_rate);
  return DAP_OK;
}
static void module_set(uint32_t param, float value) { dap_synth_lfo_set(&st, param, value); }
static void module_reset(void) { dap_synth_lfo_reset(&st); }
static void module_process(uint32_t offset, uint32_t frames) {
  dap_synth_lfo_process(&st, dap_out[0] + offset, dap_out[1] + offset, frames);
}
