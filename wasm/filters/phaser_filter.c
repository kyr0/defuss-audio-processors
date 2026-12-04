/* VERIFIED: tests/runtime.test.ts checks this module's param count and channels against its spec. */
/* Processor module: the channels' phaser_filter cores, all reading one coefficient table; all logic lives in
   c/filters/phaser_filter.h. With SIMD128 the channels run in groups of four lanes (dap_phaser_filter4), else one
   scalar core per channel. */
#include "../../c/filters/phaser_filter.h"
#define DAP_PARAMS DAP_PHASER_FILTER_PARAMS
#define DAP_INPUTS(channels) (channels)
#define DAP_OUTPUTS(channels) (channels)
#include "../abi.h"

static uint32_t chs;

#ifdef __wasm_simd128__
static dap_phaser_filter4 *groups;
static uint32_t group_count;

static int module_init(float sample_rate, uint32_t channels, float capacity) {
  (void)capacity;
  group_count = (channels + 3u) / 4u;
  float *table = dap_alloc(DAP_PHASER_FILTER_TABLE_FLOATS * sizeof(float));
  if (!table || !(groups = dap_alloc(group_count * sizeof *groups))) return DAP_E_MEMORY;
  dap_vital_lookup lookup = dap_phaser_filter_table(table);
  for (uint32_t g = 0; g < group_count; g++) dap_phaser_filter4_init(&groups[g], sample_rate, lookup);
  chs = channels;
  return DAP_OK;
}
static void module_set(uint32_t param, float value) {
  for (uint32_t g = 0; g < group_count; g++) dap_phaser_filter_set(&groups[g].s, param, value);
}
static void module_reset(void) {
  for (uint32_t g = 0; g < group_count; g++) dap_phaser_filter4_reset(&groups[g]);
}
/* The lanes of the last group that have no channel. */
static float silence[DAP_BLOCK], scratch[DAP_BLOCK];
static void module_process(uint32_t offset, uint32_t frames) {
  for (uint32_t g = 0; g < group_count; g++) {
    const float *in[4];
    float *out[4];
    for (uint32_t l = 0, c = 4u * g; l < 4u; l++, c++) {
      in[l] = c < chs ? dap_in[c] + offset : silence;
      out[l] = c < chs ? dap_out[c] + offset : scratch;
    }
    dap_phaser_filter4_process(&groups[g], in, out, frames);
  }
}
#else
static dap_phaser_filter *st;

static int module_init(float sample_rate, uint32_t channels, float capacity) {
  (void)capacity;
  float *table = dap_alloc(DAP_PHASER_FILTER_TABLE_FLOATS * sizeof(float));
  if (!table || !(st = dap_alloc(channels * sizeof *st))) return DAP_E_MEMORY;
  dap_vital_lookup lookup = dap_phaser_filter_table(table);
  for (uint32_t c = 0; c < channels; c++) dap_phaser_filter_init(&st[c], sample_rate, lookup);
  chs = channels;
  return DAP_OK;
}
static void module_set(uint32_t param, float value) {
  for (uint32_t c = 0; c < chs; c++) dap_phaser_filter_set(&st[c], param, value);
}
static void module_reset(void) {
  for (uint32_t c = 0; c < chs; c++) dap_phaser_filter_reset(&st[c]);
}
static void module_process(uint32_t offset, uint32_t frames) {
  for (uint32_t c = 0; c < chs; c++) dap_phaser_filter_process(&st[c], dap_in[c] + offset, dap_out[c] + offset, frames);
}
#endif
