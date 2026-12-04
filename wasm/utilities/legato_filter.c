/* VERIFIED: tests/runtime.test.ts checks this module's param count and channels against its spec. */
/* Generator module: one legato_filter core, no input, one output (the codes of the triggers that pass); all logic
   lives in c/utilities/legato_filter.h. */
#include "../../c/utilities/legato_filter.h"
#define DAP_PARAMS DAP_LEGATO_FILTER_PARAMS
#define DAP_INPUTS(channels) 0u
#define DAP_OUTPUTS(channels) 1u
#include "../abi.h"

static dap_legato_filter st;

static int module_init(float sample_rate, uint32_t channels, float capacity) {
  (void)channels, (void)capacity;
  dap_legato_filter_init(&st, sample_rate);
  return DAP_OK;
}
static void module_set(uint32_t param, float value) { dap_legato_filter_set(&st, param, value); }
static void module_reset(void) { dap_legato_filter_reset(&st); }
static void module_process(uint32_t offset, uint32_t frames) {
  dap_legato_filter_process(&st, dap_out[0] + offset, frames);
}
