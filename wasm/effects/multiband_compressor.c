/* VERIFIED: tests/runtime.test.ts checks this module's param count and channels against its spec. */
/* Processor module multiband_compressor: one compressor core per channel behind the shared ABI (Vital's lanes are independent); all logic
   lives in c/effects/compressor.h. With SIMD128 each core runs its three bands in vector lanes inside
   dap_compressor_process, so the module itself has no SIMD branch. */
#include "../../c/effects/compressor.h"
#define DAP_PARAMS DAP_COMPRESSOR_PARAMS
#define DAP_INPUTS(channels) (channels)
#define DAP_OUTPUTS(channels) (channels)
/* Telemetry: each band's largest reduction (low, band, high), then its largest lift, in dB of the detector gain. */
#define DAP_TELEMETRY 6u
#include "../abi.h"

static dap_compressor *dap_st;
static uint32_t dap_ch;
static int module_init(float sample_rate, uint32_t channels, float capacity) {
  (void)capacity;
  if (!(dap_st = dap_alloc(channels * sizeof(dap_compressor)))) return DAP_E_MEMORY;
  dap_ch = channels;
  for (uint32_t c = 0; c < channels; c++) dap_compressor_init(&dap_st[c], sample_rate);
  return DAP_OK;
}
static void module_set(uint32_t param, float value) {
  for (uint32_t c = 0; c < dap_ch; c++) dap_compressor_set(&dap_st[c], param, value);
}
static void module_reset(void) {
  for (uint32_t c = 0; c < dap_ch; c++) dap_compressor_reset(&dap_st[c]);
}
/* DAP_PER_CHANNEL's process, then every channel's band gains into the readings. */
static void module_process(uint32_t offset, uint32_t frames) {
  for (uint32_t c = 0; c < dap_ch; c++)
    dap_compressor_process(&dap_st[c], dap_in[c] + offset, dap_out[c] + offset, frames);
  for (uint32_t k = 0; k < 3; k++) {
    float least = 1.0f, most = 1.0f;
    for (uint32_t c = 0; c < dap_ch; c++) {
      least = fminf(least, dap_st[c].bands[k].least);
      most = fmaxf(most, dap_st[c].bands[k].most);
    }
    dap_tele[k] = fmaxf(dap_tele[k], dap_reduction_db(least));
    dap_tele[3 + k] = fmaxf(dap_tele[3 + k], dap_reduction_db(1.0f / most));
  }
}
