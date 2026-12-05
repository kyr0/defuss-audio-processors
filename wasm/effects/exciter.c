/* VERIFIED: tests/runtime.test.ts checks this module's param count and channels against its spec. */
/* Processor module: one exciter for all channels, one output per input channel, the channels in the lanes of f32x4
   vectors. All logic lives in c/effects/exciter.h; its filter and ADAA state come from one allocation sized by the
   channel count. */
#include "../../c/effects/exciter.h"
#define DAP_PARAMS DAP_EXCITER_PARAMS
#define DAP_INPUTS(channels) (channels)
#define DAP_OUTPUTS(channels) (channels)
#include "../abi.h"

static dap_exciter exciter;
static uint32_t chs;

static int module_init(float sample_rate, uint32_t channels, float capacity) {
  (void)capacity;
  void *memory = dap_alloc(dap_exciter_bytes(channels));
  if (!memory) return DAP_E_MEMORY;
  chs = channels;
  dap_exciter_init(&exciter, sample_rate, channels, memory);
  return DAP_OK;
}
static void module_set(uint32_t param, float value) { dap_exciter_set(&exciter, param, value); }
static void module_reset(void) { dap_exciter_reset(&exciter); }
static void module_process(uint32_t offset, uint32_t frames) {
  const float *in[DAP_MAX_CHANNELS];
  float *out[DAP_MAX_CHANNELS];
  for (uint32_t c = 0; c < chs; c++) in[c] = dap_in[c] + offset, out[c] = dap_out[c] + offset;
  dap_exciter_process(&exciter, in, out, chs, frames);
}
