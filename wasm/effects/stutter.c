/* VERIFIED: tests/runtime.test.ts checks this module's param count and channels against its spec. */
/* Processor module: one stutter for all channels (linked), one output per input channel, each channel with its own
   slice buffer of dap_stutter_capacity floats from the ABI's allocator. All logic lives in c/effects/stutter.h. */
#include "../../c/effects/stutter.h"
#define DAP_PARAMS DAP_STUTTER_PARAMS
#define DAP_INPUTS(channels) (channels)
#define DAP_OUTPUTS(channels) (channels)
#include "../abi.h"

static dap_stutter st;

static int module_init(float sample_rate, uint32_t channels, float capacity) {
  (void)capacity;
  float *buf = dap_alloc((size_t)channels * dap_stutter_capacity(sample_rate) * sizeof(float));
  if (!buf) return DAP_E_MEMORY;
  dap_stutter_init(&st, sample_rate, buf, channels);
  return DAP_OK;
}
static void module_set(uint32_t param, float value) { dap_stutter_set(&st, param, value); }
static void module_reset(void) { dap_stutter_reset(&st); }
static void module_process(uint32_t offset, uint32_t frames) {
  const float *in[DAP_MAX_CHANNELS];
  float *out[DAP_MAX_CHANNELS];
  for (uint32_t c = 0; c < st.channels; c++) in[c] = dap_in[c] + offset, out[c] = dap_out[c] + offset;
  dap_stutter_process(&st, in, out, frames);
}
