/* VERIFIED: tests/runtime.test.ts checks this module's param count and channels against its spec. */
/* Processor module: one stereo correlation meter (c/analysis/correlation_meter.h) behind the shared ABI. Outputs:
   correlation, balance (dB), side over mid (dB), on every sample. The Makefile links PFFFT into every analysis module;
   this one calls none of it, and --gc-sections drops it. */
#include "../../c/analysis/correlation_meter.h"
#define DAP_PARAMS DAP_CORRELATION_METER_PARAMS
#define DAP_INPUTS(channels) 2u
#define DAP_OUTPUTS(channels) DAP_CM_READINGS
#include "../abi.h"

static dap_correlation_meter meter;

static int module_init(float sample_rate, uint32_t channels, float capacity) {
  (void)channels, (void)capacity;
  dap_correlation_meter_init(&meter, sample_rate);
  return DAP_OK;
}
static void module_set(uint32_t param, float value) { dap_correlation_meter_set(&meter, param, value); }
static void module_reset(void) { dap_correlation_meter_reset(&meter); }
static void module_process(uint32_t offset, uint32_t frames) {
  float *out[DAP_CM_READINGS];
  for (uint32_t r = 0; r < DAP_CM_READINGS; r++) out[r] = dap_out[r] + offset;
  dap_correlation_meter_process(&meter, dap_in[0] + offset, dap_in[1] + offset, out, frames);
}
