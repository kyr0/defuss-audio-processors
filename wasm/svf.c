/* VERIFIED: tests/runtime.test.ts checks this module's param count and channels against its spec. */
/* Processor module: one svf core per channel behind the shared ABI (abi.h); all logic lives in c/svf.h. */
#include "../c/svf.h"
#define DAP_PARAMS DAP_SVF_PARAMS
#define DAP_INPUTS(channels) (channels)
#define DAP_OUTPUTS(channels) (channels)
#include "abi.h"

DAP_PER_CHANNEL(dap_svf, dap_svf)
