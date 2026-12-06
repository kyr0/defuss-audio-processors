/* VERIFIED: tests/runtime.test.ts checks this module's param count and channels against its spec. */
/* Processor module: one clipper for all channels, one output per input channel, the channels in the lanes of f32x4
   vectors. All logic lives in c/effects/clipper.h; the oversampling filters come from one allocation sized by the
   channel count. */
#include "../../c/effects/clipper.h"
#define DAP_PARAMS DAP_CLIPPER_PARAMS
#define DAP_INPUTS(channels) (channels)
#define DAP_OUTPUTS(channels) (channels)
#include "../abi.h"

static dap_clipper clipper;
static uint32_t chs;

static int module_init(float sample_rate, uint32_t channels, float capacity) {
  (void)capacity;
  void *memory = dap_alloc(dap_clipper_bytes(channels, sample_rate));
  if (!memory) return DAP_E_MEMORY;
  chs = channels;
  dap_clipper_init(&clipper, sample_rate, channels, memory);
  return DAP_OK;
}
static void module_set(uint32_t param, float value) { dap_clipper_set(&clipper, param, value); }
static void module_reset(void) { dap_clipper_reset(&clipper); }
static void module_process(uint32_t offset, uint32_t frames) {
  const float *in[DAP_MAX_CHANNELS];
  float *out[DAP_MAX_CHANNELS];
  for (uint32_t c = 0; c < chs; c++) in[c] = dap_in[c] + offset, out[c] = dap_out[c] + offset;
  dap_clipper_process(&clipper, in, out, chs, frames);
}
