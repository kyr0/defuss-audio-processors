/* VERIFIED: tests/runtime.test.ts checks this module's param count and channels against its spec. */
/* Generator module: one parameter_producer core (which embeds an arp core), no input, one output (the value); all
   logic lives in c/producers/parameter_producer.h. */
#include "../../c/producers/parameter_producer.h"
#define DAP_PARAMS DAP_PARAMETER_PRODUCER_PARAMS
#define DAP_INPUTS(channels) 0u
#define DAP_OUTPUTS(channels) 1u
#include "../abi.h"

static dap_parameter_producer st;

static int module_init(float sample_rate, uint32_t channels, float capacity) {
  (void)channels, (void)capacity;
  dap_parameter_producer_init(&st, sample_rate);
  return DAP_OK;
}
static void module_set(uint32_t param, float value) { dap_parameter_producer_set(&st, param, value); }
static void module_reset(void) { dap_parameter_producer_reset(&st); }
static void module_process(uint32_t offset, uint32_t frames) { dap_parameter_producer_process(&st, dap_out[0] + offset, frames); }
