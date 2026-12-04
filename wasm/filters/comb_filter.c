/* VERIFIED: tests/runtime.test.ts checks this module's param count and channels against its spec. */
/* Processor module: the channels' comb_filter cores behind the shared ABI (abi.h), each channel with its own delay line
   carved at init; all logic lives in c/filters/comb_filter.h. With SIMD128 the channels run in groups of up to four
   lanes (dap_comb_filter4), else one scalar core per channel. */
#include "../../c/filters/comb_filter.h"
#define DAP_PARAMS DAP_COMB_FILTER_PARAMS
#define DAP_INPUTS(channels) (channels)
#define DAP_OUTPUTS(channels) (channels)
#include "../abi.h"

static uint32_t ch;

#ifdef __wasm_simd128__
static dap_comb_filter4 *groups;
static uint32_t group_count;

static int module_init(float sample_rate, uint32_t channels, float capacity) {
  (void)capacity;
  group_count = (channels + 3u) / 4u;
  if (!(groups = dap_alloc(group_count * sizeof(dap_comb_filter4)))) return DAP_E_MEMORY;
  ch = channels;
  for (uint32_t g = 0; g < group_count; g++) {
    uint32_t lanes = channels - 4u * g < 4u ? channels - 4u * g : 4u;
    float *lines = dap_alloc(dap_comb_filter4_floats(lanes) * sizeof(float));
    if (!lines) return DAP_E_MEMORY;
    dap_comb_filter4_init(&groups[g], sample_rate, lines, lanes);
  }
  return DAP_OK;
}
static void module_set(uint32_t param, float value) {
  for (uint32_t g = 0; g < group_count; g++) dap_comb_filter_set(&groups[g].s, param, value);
}
static void module_reset(void) {
  for (uint32_t g = 0; g < group_count; g++) dap_comb_filter4_reset(&groups[g]);
}
static void module_process(uint32_t offset, uint32_t frames) {
  for (uint32_t g = 0; g < group_count; g++) {
    const float *in[4];
    float *out[4];
    uint32_t lanes = ch - 4u * g < 4u ? ch - 4u * g : 4u;
    for (uint32_t c = 0; c < lanes; c++) {
      in[c] = dap_in[4u * g + c] + offset;
      out[c] = dap_out[4u * g + c] + offset;
    }
    dap_comb_filter4_process(&groups[g], in, out, lanes, frames);
  }
}
#else
static dap_comb_filter *st;

static int module_init(float sample_rate, uint32_t channels, float capacity) {
  (void)capacity;
  if (!(st = dap_alloc(channels * sizeof(dap_comb_filter)))) return DAP_E_MEMORY;
  for (uint32_t c = 0; c < channels; c++) {
    float *line = dap_alloc(dap_comb_filter_floats() * sizeof(float));
    if (!line) return DAP_E_MEMORY;
    dap_comb_filter_init(&st[c], sample_rate, line);
  }
  ch = channels;
  return DAP_OK;
}
static void module_set(uint32_t param, float value) {
  for (uint32_t c = 0; c < ch; c++) dap_comb_filter_set(&st[c], param, value);
}
static void module_reset(void) {
  for (uint32_t c = 0; c < ch; c++) dap_comb_filter_reset(&st[c]);
}
static void module_process(uint32_t offset, uint32_t frames) {
  for (uint32_t c = 0; c < ch; c++) dap_comb_filter_process(&st[c], dap_in[c] + offset, dap_out[c] + offset, frames);
}
#endif
