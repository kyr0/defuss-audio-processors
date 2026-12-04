/* VERIFIED: tests/runtime.test.ts checks this module's param count and channels against its spec. */
/* Generator module: one portamento_slope core, no input, one output (a pitch in MIDI notes); all logic lives in
   c/utilities/portamento_slope.h. */
#include "../../c/utilities/portamento_slope.h"
#define DAP_PARAMS DAP_PORTAMENTO_SLOPE_PARAMS
#define DAP_INPUTS(channels) 0u
#define DAP_OUTPUTS(channels) 1u
#include "../abi.h"

static dap_portamento_slope st;

static int module_init(float sample_rate, uint32_t channels, float capacity) {
  (void)channels, (void)capacity;
  dap_portamento_slope_init(&st, sample_rate);
  return DAP_OK;
}
static void module_set(uint32_t param, float value) { dap_portamento_slope_set(&st, param, value); }
static void module_reset(void) { dap_portamento_slope_reset(&st); }
static void module_process(uint32_t offset, uint32_t frames) {
  dap_portamento_slope_process(&st, dap_out[0] + offset, frames);
}
