/* VERIFIED: tests/runtime.test.ts checks this module's param count and channels against its spec. */
/* Generator module: one step_gate core, no input, two outputs (left, right); all logic lives in
   c/modulators/step_gate.h. */
#include "../../c/modulators/step_gate.h"
#define DAP_PARAMS DAP_STEP_GATE_PARAMS
#define DAP_INPUTS(channels) 0u
#define DAP_OUTPUTS(channels) 2u
#include "../abi.h"

static dap_step_gate st;

static int module_init(float sample_rate, uint32_t channels, float capacity) {
  (void)channels, (void)capacity;
  dap_step_gate_init(&st, sample_rate);
  return DAP_OK;
}
static void module_set(uint32_t param, float value) { dap_step_gate_set(&st, param, value); }
static void module_reset(void) { dap_step_gate_reset(&st); }
static void module_process(uint32_t offset, uint32_t frames) {
  dap_step_gate_process(&st, dap_out[0] + offset, dap_out[1] + offset, frames);
}
