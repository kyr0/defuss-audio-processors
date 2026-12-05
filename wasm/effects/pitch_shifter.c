/* VERIFIED: tests/runtime.test.ts checks this module's param count and channels against its spec. */
/* Processor module: one pitch shifter for all channels, one output per input channel. Its FFT, frame buffers and
   per-channel state come from one allocation sized by the sample rate and the channel count. All logic lives in
   c/effects/pitch_shifter.h; the Makefile links c/pffft/pffft.c for the transforms. */
#include "../../c/effects/pitch_shifter.h"
#define DAP_PARAMS DAP_PITCH_SHIFTER_PARAMS
#define DAP_INPUTS(channels) (channels)
#define DAP_OUTPUTS(channels) (channels)
#include "../abi.h"

static dap_pitch_shifter st;

static int module_init(float sample_rate, uint32_t channels, float capacity) {
  (void)capacity;
  void *memory = dap_alloc(dap_pitch_shifter_bytes(sample_rate, channels));
  if (!memory) return DAP_E_MEMORY;
  return dap_pitch_shifter_init(&st, sample_rate, channels, memory) ? DAP_E_ARGS : DAP_OK;
}
static void module_set(uint32_t param, float value) { dap_pitch_shifter_set(&st, param, value); }
static void module_reset(void) { dap_pitch_shifter_reset(&st); }
static void module_process(uint32_t offset, uint32_t frames) {
  const float *in[DAP_MAX_CHANNELS];
  float *out[DAP_MAX_CHANNELS];
  for (uint32_t c = 0; c < st.channels; c++) in[c] = dap_in[c] + offset, out[c] = dap_out[c] + offset;
  dap_pitch_shifter_process(&st, in, out, frames);
}
