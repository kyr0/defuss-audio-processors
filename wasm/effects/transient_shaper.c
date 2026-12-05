/* VERIFIED: tests/runtime.test.ts checks this module's param count and channels against its spec. */
/* Processor module: one transient shaper core (c/effects/transient_shaper.h) for all channels, one output per input
   channel, the detection linked across every channel. The core's 20 ms window lives in memory allocated here. */
#include "../../c/effects/transient_shaper.h"
#define DAP_PARAMS DAP_TRANSIENT_SHAPER_PARAMS
#define DAP_INPUTS(channels) (channels)
#define DAP_OUTPUTS(channels) (channels)
#include "../abi.h"

static dap_transient_shaper st;
static uint32_t chs;

static int module_init(float sample_rate, uint32_t channels, float capacity) {
  (void)capacity;
  void *memory = dap_alloc(dap_transient_shaper_bytes(sample_rate));
  if (!memory) return DAP_E_MEMORY;
  chs = channels;
  dap_transient_shaper_init(&st, sample_rate, memory);
  return DAP_OK;
}
static void module_set(uint32_t param, float value) { dap_transient_shaper_set(&st, param, value); }
static void module_reset(void) { dap_transient_shaper_reset(&st); }
static void module_process(uint32_t offset, uint32_t frames) {
  const float *in[DAP_MAX_CHANNELS];
  float *out[DAP_MAX_CHANNELS];
  for (uint32_t c = 0; c < chs; c++) in[c] = dap_in[c] + offset, out[c] = dap_out[c] + offset;
  dap_transient_shaper_process(&st, in, out, chs, frames);
}
