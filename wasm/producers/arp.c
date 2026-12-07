/* VERIFIED: tests/runtime.test.ts checks this module's param count and channels against its spec. */
/* Generator module: one arp core, no input, one output (the current step's value); all logic lives in
   c/producers/arp.h. */
#include "../../c/producers/arp.h"
#define DAP_PARAMS DAP_ARP_PARAMS
#define DAP_INPUTS(channels) 0u
#define DAP_OUTPUTS(channels) 1u
#include "../abi.h"

static dap_arp st;

static int module_init(float sample_rate, uint32_t channels, float capacity) {
  (void)channels, (void)capacity;
  dap_arp_init(&st, sample_rate);
  return DAP_OK;
}
static void module_set(uint32_t param, float value) { dap_arp_set(&st, param, value); }
static void module_reset(void) { dap_arp_reset(&st); }
static void module_process(uint32_t offset, uint32_t frames) { dap_arp_process(&st, dap_out[0] + offset, frames); }
