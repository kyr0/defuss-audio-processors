/* VERIFIED: tests/runtime.test.ts checks this module's param count and channels against its spec. */
/* Processor module: the channels' phaser_filter cores, all reading one coefficient table; all logic lives in
   c/filters/phaser_filter.h and c/lib/vital_filter.h. With SIMD128 the channels run in groups of four lanes
   (dap_phaser_filter4), else one scalar core per channel. At 2x and 4x (`oversampling` 1 and 2) each group of four
   channels passes the halfbands of its oversampler around the cores, which run at the oversampled rate
   (dap_vital_filter_os_process); an oversampling change applies at the next 64-sample boundary. */
#include "../../c/filters/phaser_filter.h"
#define DAP_PARAMS DAP_PHASER_FILTER_PARAMS
#define DAP_INPUTS(channels) (channels)
#define DAP_OUTPUTS(channels) (channels)
#include "../abi.h"

static float base_rate;
static dap_vital_filter_os os;
static float buffer[4][DAP_BLOCK << DAP_VITAL_FILTER_MAX_STAGES];
static float *const up[4] = { buffer[0], buffer[1], buffer[2], buffer[3] };

#ifdef __wasm_simd128__
static dap_phaser_filter4 *groups;
#define CORE0 (&groups[0].s)

static int init_cores(float sample_rate, uint32_t channels, dap_lib_lookup lookup) {
  uint32_t count = (channels + 3u) / 4u;
  if (!(groups = dap_alloc(count * sizeof *groups))) return DAP_E_MEMORY;
  for (uint32_t g = 0; g < count; g++) dap_phaser_filter4_init(&groups[g], sample_rate, lookup);
  return DAP_OK;
}
static void rate_group(uint32_t g, uint32_t s) { dap_phaser_filter_rate(&groups[g].s, &groups[g].k, base_rate, s); }
static void set_group(uint32_t g, uint32_t param, float value) {
  dap_phaser_filter_module_set(&groups[g].s, &groups[g].k, param, value);
}
static void reset_group(uint32_t g) { dap_phaser_filter4_reset(&groups[g]); }
/* The lanes of the last group that have no channel. */
static float silence[DAP_BLOCK << DAP_VITAL_FILTER_MAX_STAGES], scratch[DAP_BLOCK << DAP_VITAL_FILTER_MAX_STAGES];
static void run(uint32_t g, const float *const *in, float *const *out, uint32_t lanes, uint32_t frames) {
  const float *lane_in[4];
  float *lane_out[4];
  for (uint32_t l = 0; l < 4u; l++) {
    lane_in[l] = l < lanes ? in[l] : silence;
    lane_out[l] = l < lanes ? out[l] : scratch;
  }
  dap_phaser_filter4_process(&groups[g], lane_in, lane_out, frames);
}
#else
typedef struct {
  dap_phaser_filter s;
  dap_phaser_filter_control k;
} core;
static core *st;
#define CORE0 (&st[0].s)

static int init_cores(float sample_rate, uint32_t channels, dap_lib_lookup lookup) {
  if (!(st = dap_alloc(channels * sizeof *st))) return DAP_E_MEMORY;
  for (uint32_t c = 0; c < channels; c++) {
    dap_phaser_filter_init(&st[c].s, sample_rate, lookup);
    dap_phaser_filter_control_init(&st[c].k, sample_rate);
  }
  return DAP_OK;
}
static void rate_group(uint32_t g, uint32_t s) {
  for (uint32_t c = 4u * g; c < 4u * g + dap_vital_filter_os_lanes(&os, g); c++)
    dap_phaser_filter_rate(&st[c].s, &st[c].k, base_rate, s);
}
static void set_group(uint32_t g, uint32_t param, float value) {
  for (uint32_t c = 4u * g; c < 4u * g + dap_vital_filter_os_lanes(&os, g); c++)
    dap_phaser_filter_module_set(&st[c].s, &st[c].k, param, value);
}
static void reset_group(uint32_t g) {
  for (uint32_t c = 4u * g; c < 4u * g + dap_vital_filter_os_lanes(&os, g); c++)
    dap_phaser_filter_module_reset(&st[c].s, &st[c].k);
}
static void run(uint32_t g, const float *const *in, float *const *out, uint32_t lanes, uint32_t frames) {
  for (uint32_t c = 0; c < lanes; c++)
    dap_phaser_filter_process(&st[4u * g + c].s, &st[4u * g + c].k, in[c], out[c], frames);
}
#endif

static int module_init(float sample_rate, uint32_t channels, float capacity) {
  (void)capacity;
  base_rate = sample_rate;
  uint32_t groups_count = (channels + 3u) / 4u;
  float *table = dap_alloc(DAP_PHASER_FILTER_TABLE_FLOATS * sizeof(float));
  dap_oversampler *halfbands = dap_alloc(groups_count * sizeof(dap_oversampler));
  if (!table || !halfbands || init_cores(sample_rate, channels, dap_phaser_filter_table(table)) != DAP_OK)
    return DAP_E_MEMORY;
  dap_vital_filter_os_init(&os, channels, halfbands, up, 1, rate_group); /* 2x, Vital's default */
  return DAP_OK;
}
static void module_set(uint32_t param, float value) {
  if (param == DAP_PHASER_FILTER_OVERSAMPLING) os.next_stages = dap_vital_filter_stages(value);
  else
    for (uint32_t g = 0; g < os.groups; g++) set_group(g, param, value);
}
static void module_reset(void) {
  for (uint32_t g = 0; g < os.groups; g++) reset_group(g);
  dap_vital_filter_os_reset(&os);
}
static void module_process(uint32_t offset, uint32_t frames) {
  dap_vital_filter_os_process(&os, dap_in, dap_out, offset, frames, &CORE0->phase, rate_group, run);
}
