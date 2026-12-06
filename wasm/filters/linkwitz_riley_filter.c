/* VERIFIED: tests/runtime.test.ts checks this module's param count and channels against its spec. */
/* Processor module: one linkwitz_riley_filter core per channel of a stereo input and one cutoff glide for both; all
   logic lives in c/filters/linkwitz_riley_filter.h (dap_linkwitz_riley_module). Outputs: low left, low right, high
   left, high right (Vital's kAudioLow, then kAudioHigh, each with its stereo lanes). With SIMD128 both channels'
   crossovers run in the lanes of one f32x4 (dap_linkwitz_riley_filter4), else one after the other. */
#include "../../c/filters/linkwitz_riley_filter.h"
#define DAP_PARAMS DAP_LINKWITZ_RILEY_FILTER_PARAMS
#define DAP_INPUTS(channels) 2u
#define DAP_OUTPUTS(channels) 4u
#include "../abi.h"

static dap_linkwitz_riley_module module;

static int module_init(float sample_rate, uint32_t channels, float capacity) {
  (void)channels, (void)capacity;
  dap_linkwitz_riley_module_init(&module, sample_rate);
  return DAP_OK;
}
static void module_set(uint32_t param, float value) { dap_linkwitz_riley_module_set(&module, param, value); }
static void module_reset(void) { dap_linkwitz_riley_module_reset(&module); }
static void module_process(uint32_t offset, uint32_t frames) {
  const float *in[2] = { dap_in[0] + offset, dap_in[1] + offset };
  float *low[2] = { dap_out[0] + offset, dap_out[1] + offset }, *high[2] = { dap_out[2] + offset, dap_out[3] + offset };
  dap_linkwitz_riley_module_process(&module, in, low, high, frames);
}
