/* VERIFIED: tests/runtime.test.ts checks this module's param count and channels against its spec. */
/* Processor module: one dynamic EQ core (c/effects/dynamic_eq.h) for all channels, one output per input channel, the
   detection linked across every channel. */
#include "../../c/effects/dynamic_eq.h"
#define DAP_PARAMS DAP_DYNAMIC_EQ_PARAMS
#define DAP_INPUTS(channels) (channels)
#define DAP_OUTPUTS(channels) (channels)
#include "../abi.h"

static dap_dynamic_eq eq;
static uint32_t chs;

static int module_init(float sample_rate, uint32_t channels, float capacity) {
  (void)capacity;
  chs = channels;
  dap_dynamic_eq_init(&eq, sample_rate);
  return DAP_OK;
}
static void module_set(uint32_t param, float value) { dap_dynamic_eq_set(&eq, param, value); }
static void module_reset(void) { dap_dynamic_eq_reset(&eq); }
static void module_process(uint32_t offset, uint32_t frames) {
  const float *in[DAP_MAX_CHANNELS];
  float *out[DAP_MAX_CHANNELS];
  for (uint32_t c = 0; c < chs; c++) in[c] = dap_in[c] + offset, out[c] = dap_out[c] + offset;
  dap_dynamic_eq_process(&eq, in, out, chs, frames);
}
