/* VERIFIED: tests/runtime.test.ts checks this module's param count and channels against its spec. */
/* Processor module: one volume shaper for all channels (one gain curve), one output per input channel. All logic
   lives in c/effects/volume_shaper.h. */
#include "../../c/effects/volume_shaper.h"
#define DAP_PARAMS DAP_VOLUME_SHAPER_PARAMS
#define DAP_INPUTS(channels) (channels)
#define DAP_OUTPUTS(channels) (channels)
#include "../abi.h"

static dap_volume_shaper st;

static int module_init(float sample_rate, uint32_t channels, float capacity) {
  (void)capacity;
  dap_volume_shaper_init(&st, sample_rate, channels);
  return DAP_OK;
}
static void module_set(uint32_t param, float value) { dap_volume_shaper_set(&st, param, value); }
static void module_reset(void) { dap_volume_shaper_reset(&st); }
static void module_process(uint32_t offset, uint32_t frames) {
  const float *in[DAP_MAX_CHANNELS];
  float *out[DAP_MAX_CHANNELS];
  for (uint32_t c = 0; c < st.channels; c++) in[c] = dap_in[c] + offset, out[c] = dap_out[c] + offset;
  dap_volume_shaper_process(&st, in, out, frames);
}
