/* VERIFIED: tests/runtime.test.ts checks this module's param count and channels against its spec. */
/* Processor module: one peak_meter core per channel of a stereo input; all logic lives in c/utilities/peak_meter.h.
   Outputs: peak left, peak right, RMS left, RMS right, remembered peak left, remembered peak right (Vital's kLevel
   lanes, then its kMemoryPeak lanes). */
#include "../../c/utilities/peak_meter.h"
#define DAP_PARAMS DAP_PEAK_METER_PARAMS
#define DAP_INPUTS(channels) 2u
#define DAP_OUTPUTS(channels) 6u
#include "../abi.h"

static dap_peak_meter meters[2];

static int module_init(float sample_rate, uint32_t channels, float capacity) {
  (void)channels, (void)capacity;
  for (uint32_t c = 0; c < 2; c++) dap_peak_meter_init(&meters[c], sample_rate);
  return DAP_OK;
}
static void module_set(uint32_t param, float value) {
  for (uint32_t c = 0; c < 2; c++) dap_peak_meter_set(&meters[c], param, value);
}
static void module_reset(void) {
  for (uint32_t c = 0; c < 2; c++) dap_peak_meter_reset(&meters[c]);
}
static void module_process(uint32_t offset, uint32_t frames) {
  for (uint32_t c = 0; c < 2; c++)
    dap_peak_meter_process(&meters[c], dap_in[c] + offset, dap_out[c] + offset, dap_out[2 + c] + offset,
                           dap_out[4 + c] + offset, frames);
}
