/* VERIFIED: tests/runtime.test.ts checks this module's param count and channels against its spec. */
/* Processor module: one distortion core per channel (Vital's lanes are independent), the shared drive smoother and the
   oversampling halfbands in one dap_distortion_rack, whose memory comes from one allocation sized by the channel
   count; all logic lives in c/effects/distortion.h. */
#include "../../c/effects/distortion.h"
#define DAP_PARAMS DAP_DISTORTION_PARAMS
#define DAP_INPUTS(channels) (channels)
#define DAP_OUTPUTS(channels) (channels)
#include "../abi.h"

static dap_distortion_rack rack;
static uint32_t chs;

static int module_init(float sample_rate, uint32_t channels, float capacity) {
  (void)capacity;
  void *memory = dap_alloc(dap_distortion_rack_bytes(channels));
  if (!memory) return DAP_E_MEMORY;
  chs = channels;
  dap_distortion_rack_init(&rack, sample_rate, channels, memory);
  return DAP_OK;
}
static void module_set(uint32_t param, float value) { dap_distortion_rack_set(&rack, param, value); }
static void module_reset(void) { dap_distortion_rack_reset(&rack); }
static void module_process(uint32_t offset, uint32_t frames) {
  const float *in[DAP_MAX_CHANNELS];
  float *out[DAP_MAX_CHANNELS];
  for (uint32_t c = 0; c < chs; c++) in[c] = dap_in[c] + offset, out[c] = dap_out[c] + offset;
  dap_distortion_rack_process(&rack, in, out, frames);
}
