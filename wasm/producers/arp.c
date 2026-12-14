/* VERIFIED: tests/runtime.test.ts checks this module's param count and channels against its spec. */
/* Generator module: the arp module (c/producers/arp.h: the core with a key, an octave and the step marks), no input,
   two outputs (the current step's value, 1 on each step's first sample); all logic lives in c/producers/arp.h. */
#include "../../c/producers/arp.h"
#define DAP_PARAMS DAP_ARP_MODULE_PARAMS
#define DAP_INPUTS(channels) 0u
#define DAP_OUTPUTS(channels) 2u
#include "../abi.h"

static dap_arp_module st;

static int module_init(float sample_rate, uint32_t channels, float capacity) {
  (void)channels, (void)capacity;
  dap_arp_module_init(&st, sample_rate);
  return DAP_OK;
}
static void module_set(uint32_t param, float value) { dap_arp_module_set(&st, param, value); }
static void module_reset(void) { dap_arp_module_reset(&st); }
static void module_process(uint32_t offset, uint32_t frames) {
  dap_arp_module_process(&st, dap_out[0] + offset, dap_out[1] + offset, frames);
}
