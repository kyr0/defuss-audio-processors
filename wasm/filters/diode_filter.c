/* VERIFIED: tests/runtime.test.ts checks this module's param count and channels against its spec. */
/* Processor module: the channels' diode_filter cores, all reading one copy of SynthFilter's coefficient table; all
   logic lives in c/filters/diode_filter.h and c/lib/vital_filter.h. With SIMD128 the channels run in groups of up to
   four lanes (dap_diode_filter4), but a group of one lane runs its scalar core (timings of both in
   c/filters/diode_filter.h); without SIMD128, one scalar core per channel. At 2x and 4x (`oversampling` 1 and 2) each
   group of four channels passes the halfbands of its oversampler around the cores, which run at the oversampled rate
   (dap_vital_filter_os_process); an oversampling change applies at the next 64-sample boundary. DAP_TEST_TABLE (test
   builds only) exports the table so a test can write Vital's recorded one over it. */
#include "../../c/filters/diode_filter.h"
#define DAP_PARAMS DAP_DIODE_FILTER_PARAMS
#define DAP_INPUTS(channels) (channels)
#define DAP_OUTPUTS(channels) (channels)
#include "../abi.h"

static float table[DAP_LIB_COEFFICIENT_RESOLUTION + 4u];
static float base_rate;
static dap_vital_filter_os os;
static float buffer[4][DAP_BLOCK << DAP_VITAL_FILTER_MAX_STAGES];
static float *const up[4] = { buffer[0], buffer[1], buffer[2], buffer[3] };

#ifdef DAP_TEST_TABLE
DAP_EXPORT(dap_test_table) float *dap_test_table(void) { return table; }
#endif

#ifdef __wasm_simd128__
static dap_diode_filter4 *groups;
#define CORE0 (&groups[0].s)

static int init_cores(float sample_rate, uint32_t channels, const dap_lib_lookup *lookup) {
  uint32_t count = (channels + 3u) / 4u;
  dap_vital_controls *controls = dap_alloc(count * sizeof *controls);
  if (!controls || !(groups = dap_alloc(count * sizeof(dap_diode_filter4)))) return DAP_E_MEMORY;
  for (uint32_t g = 0; g < count; g++) dap_diode_filter4_init(&groups[g], sample_rate, lookup, &controls[g]);
  return DAP_OK;
}
static void rate_group(uint32_t g, uint32_t s) { dap_diode_filter_rate(&groups[g].s, base_rate, s); }
static void set_group(uint32_t g, uint32_t param, float value) { dap_diode_filter_set(&groups[g].s, param, value); }
static void reset_group(uint32_t g) { dap_diode_filter4_reset(&groups[g]); }
/* The vector groups in a function of their own, so the function that runs a mono group on the scalar core inline holds
   no vector code: under JavaScriptCore that mono loop ran x1.11 slower beside the inlined vector loops (see
   c/filters/diode_filter.h). */
__attribute__((noinline)) static void process_lanes(dap_diode_filter4 *v, const float *const *in, float *const *out,
                                                    uint32_t lanes, uint32_t frames) {
  switch (lanes) {
    case 2: dap_diode_filter4_process(v, in, out, 2, frames); break;
    case 3: dap_diode_filter4_process(v, in, out, 3, frames); break;
    default: dap_diode_filter4_process(v, in, out, 4, frames); break;
  }
}
static void run(uint32_t g, const float *const *in, float *const *out, uint32_t lanes, uint32_t frames) {
  if (lanes == 1) dap_diode_filter_process(&groups[g].s, in[0], out[0], frames); /* the scalar core */
  else process_lanes(&groups[g], in, out, lanes, frames);
}
#else
static dap_diode_filter *st;
#define CORE0 (&st[0])

static int init_cores(float sample_rate, uint32_t channels, const dap_lib_lookup *lookup) {
  dap_vital_controls *controls = dap_alloc(channels * sizeof *controls);
  if (!controls || !(st = dap_alloc(channels * sizeof(dap_diode_filter)))) return DAP_E_MEMORY;
  for (uint32_t c = 0; c < channels; c++) dap_diode_filter_init(&st[c], sample_rate, lookup, &controls[c]);
  return DAP_OK;
}
static void rate_group(uint32_t g, uint32_t s) {
  for (uint32_t c = 0; c < dap_vital_filter_os_lanes(&os, g); c++) dap_diode_filter_rate(&st[4u * g + c], base_rate, s);
}
static void set_group(uint32_t g, uint32_t param, float value) {
  for (uint32_t c = 0; c < dap_vital_filter_os_lanes(&os, g); c++) dap_diode_filter_set(&st[4u * g + c], param, value);
}
static void reset_group(uint32_t g) {
  for (uint32_t c = 0; c < dap_vital_filter_os_lanes(&os, g); c++) dap_diode_filter_reset(&st[4u * g + c]);
}
static void run(uint32_t g, const float *const *in, float *const *out, uint32_t lanes, uint32_t frames) {
  for (uint32_t c = 0; c < lanes; c++) dap_diode_filter_process(&st[4u * g + c], in[c], out[c], frames);
}
#endif

static int module_init(float sample_rate, uint32_t channels, float capacity) {
  (void)capacity;
  base_rate = sample_rate;
  uint32_t groups = (channels + 3u) / 4u;
  dap_oversampler *halfbands = dap_alloc(groups * sizeof(dap_oversampler));
  dap_lib_lookup lookup;
  dap_lib_coefficient_lookup_init(&lookup, table);
  if (!halfbands || init_cores(sample_rate, channels, &lookup) != DAP_OK) return DAP_E_MEMORY;
  dap_vital_filter_os_init(&os, channels, halfbands, up, 1, rate_group); /* 2x, Vital's default */
  return DAP_OK;
}
static void module_set(uint32_t param, float value) {
  if (param == DAP_DIODE_FILTER_OVERSAMPLING) os.next_stages = dap_vital_filter_stages(value);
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
