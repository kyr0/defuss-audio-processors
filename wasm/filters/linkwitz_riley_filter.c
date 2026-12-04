/* VERIFIED: tests/runtime.test.ts checks this module's param count and channels against its spec. */
/* Processor module: one linkwitz_riley_filter core per channel of a stereo input; all logic lives in
   c/filters/linkwitz_riley_filter.h. Outputs: low left, low right, high left, high right (Vital's kAudioLow, then
   kAudioHigh, each with its stereo lanes). With SIMD128 both channels' crossovers run in the lanes of one f32x4
   (dap_linkwitz_riley_filter4_process), else one after the other. */
#include "../../c/filters/linkwitz_riley_filter.h"
#define DAP_PARAMS DAP_LINKWITZ_RILEY_FILTER_PARAMS
#define DAP_INPUTS(channels) 2u
#define DAP_OUTPUTS(channels) 4u
#include "../abi.h"

static dap_linkwitz_riley_filter filters[2];

static int module_init(float sample_rate, uint32_t channels, float capacity) {
  (void)channels, (void)capacity;
  for (uint32_t c = 0; c < 2; c++) dap_linkwitz_riley_filter_init(&filters[c], sample_rate, 1000.0f);
  return DAP_OK;
}
static void module_set(uint32_t param, float value) {
  for (uint32_t c = 0; c < 2; c++) dap_linkwitz_riley_filter_set(&filters[c], param, value);
}
static void module_reset(void) {
  for (uint32_t c = 0; c < 2; c++) dap_linkwitz_riley_filter_reset(&filters[c]);
}
static void module_process(uint32_t offset, uint32_t frames) {
#ifdef __wasm_simd128__
  dap_linkwitz_riley_filter4_process(&filters[0], &filters[1], dap_in[0] + offset, dap_in[1] + offset,
                                     dap_out[0] + offset, dap_out[2] + offset, dap_out[1] + offset,
                                     dap_out[3] + offset, frames);
#else
  for (uint32_t c = 0; c < 2; c++)
    dap_linkwitz_riley_filter_process(&filters[c], dap_in[c] + offset, dap_out[c] + offset, dap_out[2 + c] + offset,
                                      frames);
#endif
}
