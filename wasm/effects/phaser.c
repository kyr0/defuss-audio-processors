/* VERIFIED: tests/runtime.test.ts checks this module's param count and channels against its spec. */
/* Processor module: one phaser (stereo in, stereo out) and its filters' coefficient table; all logic lives in
   c/effects/phaser.h. With SIMD128 the two channels run in two lanes (dap_phaser4), else in the scalar core. */
#include "../../c/effects/phaser.h"
#define DAP_PARAMS DAP_PHASER_PARAMS
#define DAP_INPUTS(channels) 2u
#define DAP_OUTPUTS(channels) 2u
#include "../abi.h"

#ifdef __wasm_simd128__
typedef dap_phaser4 phaser;
#define phaser_init dap_phaser4_init
#define phaser_reset dap_phaser4_reset
#define phaser_process dap_phaser4_process
#define phaser_core(s) (&(s)->p)
#else
typedef dap_phaser phaser;
#define phaser_init dap_phaser_init
#define phaser_reset dap_phaser_reset
#define phaser_process dap_phaser_process
#define phaser_core(s) (s)
#endif

/* Stereo whatever `channels` says. */
static phaser st;

static int module_init(float sample_rate, uint32_t channels, float capacity) {
  (void)channels, (void)capacity;
  float *table = dap_alloc(DAP_PHASER_FILTER_TABLE_FLOATS * sizeof(float));
  if (!table) return DAP_E_MEMORY;
  phaser_init(&st, sample_rate, dap_phaser_filter_table(table));
  return DAP_OK;
}
static void module_set(uint32_t param, float value) { dap_phaser_set(phaser_core(&st), param, value); }
static void module_reset(void) { phaser_reset(&st); }
static void module_process(uint32_t offset, uint32_t frames) {
  phaser_process(&st, dap_in[0] + offset, dap_in[1] + offset, dap_out[0] + offset, dap_out[1] + offset, frames);
}
