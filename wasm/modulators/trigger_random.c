/* VERIFIED: tests/runtime.test.ts checks this module's param count and channels against its spec. */
/* Generator module: one trigger_random core, no input, one output (the value drawn at the last note-on); all logic
   lives in c/modulators/trigger_random.h. */
#include "../../c/modulators/trigger_random.h"
#define DAP_PARAMS DAP_TRIGGER_RANDOM_PARAMS
#define DAP_INPUTS(channels) 0u
#define DAP_OUTPUTS(channels) 1u
#include "../abi.h"

static dap_trigger_random st;

static int module_init(float sample_rate, uint32_t channels, float capacity) {
  (void)channels, (void)capacity;
  dap_trigger_random_init(&st, sample_rate);
  return DAP_OK;
}
static void module_set(uint32_t param, float value) { dap_trigger_random_set(&st, param, value); }
static void module_reset(void) { dap_trigger_random_reset(&st); }
static void module_process(uint32_t offset, uint32_t frames) {
  dap_trigger_random_process(&st, dap_out[0] + offset, frames);
}
