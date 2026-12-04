/* VERIFIED: tests/runtime.test.ts checks this module's param count and channels against its spec. */
/* Processor module: one phaser (stereo in, stereo out) and its filters' coefficient table; all logic lives in
   c/effects/phaser.h. */
#include "../../c/effects/phaser.h"
#define DAP_PARAMS DAP_PHASER_PARAMS
#define DAP_INPUTS(channels) 2u
#define DAP_OUTPUTS(channels) 2u
#include "../abi.h"

/* Stereo whatever `channels` says. */
static dap_phaser st;

static int module_init(float sample_rate, uint32_t channels, float capacity) {
  (void)channels, (void)capacity;
  float *table = dap_alloc(DAP_PHASER_FILTER_TABLE_FLOATS * sizeof(float));
  if (!table) return DAP_E_MEMORY;
  dap_phaser_init(&st, sample_rate, dap_phaser_filter_table(table));
  return DAP_OK;
}
static void module_set(uint32_t param, float value) { dap_phaser_set(&st, param, value); }
static void module_reset(void) { dap_phaser_reset(&st); }
static void module_process(uint32_t offset, uint32_t frames) {
  dap_phaser_process(&st, dap_in[0] + offset, dap_in[1] + offset, dap_out[0] + offset, dap_out[1] + offset, frames);
}
