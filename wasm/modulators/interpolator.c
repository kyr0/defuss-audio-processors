/* VERIFIED: tests/runtime.test.ts checks this module's param count and channels against its spec. */
/* Interpolator module: one core, one input (read only with source 1) and one output (the glided value); all logic
   lives in c/modulators/interpolator.h. */
#include "../../c/modulators/interpolator.h"
#define DAP_PARAMS DAP_INTERPOLATOR_PARAMS
#define DAP_INPUTS(channels) 1u
#define DAP_OUTPUTS(channels) 1u
#include "../abi.h"

static dap_interpolator st;

static int module_init(float sample_rate, uint32_t channels, float capacity) {
  (void)channels, (void)capacity;
  dap_interpolator_init(&st, sample_rate);
  return DAP_OK;
}
static void module_set(uint32_t param, float value) { dap_interpolator_set(&st, param, value); }
static void module_reset(void) { dap_interpolator_reset(&st); }
static void module_process(uint32_t offset, uint32_t frames) { dap_interpolator_process(&st, dap_in[0] + offset, dap_out[0] + offset, frames); }
