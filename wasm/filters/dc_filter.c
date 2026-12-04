/* VERIFIED: tests/runtime.test.ts checks this module's param count and channels against its spec. */
/* Processor module: one dc_filter core per channel behind the shared ABI; all logic lives in c/filters/dc_filter.h. */
#include "../../c/filters/dc_filter.h"
#define DAP_PARAMS DAP_DC_FILTER_PARAMS
#define DAP_INPUTS(channels) (channels)
#define DAP_OUTPUTS(channels) (channels)
#include "../abi.h"

DAP_PER_CHANNEL(dap_dc_filter, dap_dc_filter)
