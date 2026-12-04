/* VERIFIED: tests/runtime.test.ts checks this module's param count and channels against its spec. */
/* Processor module: one onepole core per channel behind the shared ABI (abi.h); all logic lives in c/filters/onepole_filter.h. */
#include "../../c/filters/onepole_filter.h"
#define DAP_PARAMS DAP_ONEPOLE_FILTER_PARAMS
#define DAP_INPUTS(channels) (channels)
#define DAP_OUTPUTS(channels) (channels)
#include "../abi.h"

DAP_PER_CHANNEL(dap_onepole_filter, dap_onepole_filter)
