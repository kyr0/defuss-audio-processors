/* VERIFIED: tests/runtime.test.ts checks this module's param count and channels against its spec. */
/* Processor module: one decimator core per channel behind the shared ABI (abi.h); all logic lives in c/filters/decimator.h. */
#include "../../c/filters/decimator.h"
#define DAP_PARAMS DAP_DECIMATOR_PARAMS
#define DAP_INPUTS(channels) (channels)
#define DAP_OUTPUTS(channels) (channels)
#include "../abi.h"

DAP_PER_CHANNEL(dap_decimator, dap_decimator)
