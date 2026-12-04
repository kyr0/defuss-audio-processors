/* VERIFIED: tests/runtime.test.ts checks this module's param count and channels against its spec. */
/* Generator module: one envelope core, no input, one output (the envelope in [0, 1]); all logic lives in
   c/modulators/envelope.h. */
#include "../../c/modulators/envelope.h"
#define DAP_PARAMS DAP_ENVELOPE_PARAMS
#define DAP_INPUTS(channels) 0u
#define DAP_OUTPUTS(channels) 1u
#include "../abi.h"

static dap_envelope st;

static int module_init(float sample_rate, uint32_t channels, float capacity) {
  (void)channels, (void)capacity;
  dap_envelope_init(&st, sample_rate);
  return DAP_OK;
}
static void module_set(uint32_t param, float value) { dap_envelope_set(&st, param, value); }
static void module_reset(void) { dap_envelope_reset(&st); }
static void module_process(uint32_t offset, uint32_t frames) { dap_envelope_process(&st, dap_out[0] + offset, frames); }
