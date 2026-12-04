/* VERIFIED: tests/runtime.test.ts checks this module's param count and channels against its spec. */
/* Processor module: one stereo loudness meter (c/analysis/loudness_meter.h) behind the shared ABI; its two histograms
   come from one allocation. Outputs: momentary, short-term, integrated, loudness range, maximum true peak, maximum
   momentary, maximum short-term. The Makefile links PFFFT into every analysis module; this one calls none of it, and
   --gc-sections drops it. */
#include "../../c/analysis/loudness_meter.h"
#define DAP_PARAMS DAP_LOUDNESS_METER_PARAMS
#define DAP_INPUTS(channels) 2u
#define DAP_OUTPUTS(channels) DAP_LM_READINGS
#include "../abi.h"

static dap_loudness_meter meter;

static int module_init(float sample_rate, uint32_t channels, float capacity) {
  (void)channels, (void)capacity;
  void *memory = dap_alloc(dap_loudness_meter_bytes());
  if (!memory) return DAP_E_MEMORY;
  dap_loudness_meter_init(&meter, sample_rate, memory);
  return DAP_OK;
}
static void module_set(uint32_t param, float value) { dap_loudness_meter_set(&meter, param, value); }
static void module_reset(void) { dap_loudness_meter_reset(&meter); }
static void module_process(uint32_t offset, uint32_t frames) {
  float *out[DAP_LM_READINGS];
  for (uint32_t r = 0; r < DAP_LM_READINGS; r++) out[r] = dap_out[r] + offset;
  dap_loudness_meter_process(&meter, dap_in[0] + offset, dap_in[1] + offset, out, frames);
}
