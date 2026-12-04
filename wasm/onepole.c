/* VERIFIED: tests/runtime.test.ts checks this module's param count and channels against its spec. */
/* Processor module: one onepole core per channel behind the shared ABI (abi.h); all logic lives in c/onepole.h. */
#include "../c/onepole.h"
#define DAP_PARAMS DAP_ONEPOLE_PARAMS
#define DAP_INPUTS(channels) (channels)
#define DAP_OUTPUTS(channels) (channels)
#include "abi.h"

DAP_PER_CHANNEL(dap_onepole, dap_onepole)
