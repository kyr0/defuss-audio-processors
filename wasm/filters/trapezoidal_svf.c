/* VERIFIED: tests/runtime.test.ts checks this module's param count and channels against its spec. */
/* Processor module: one svf core per channel behind the shared ABI (abi.h); all logic lives in c/filters/trapezoidal_svf.h. */
#include "../../c/filters/trapezoidal_svf.h"
#define DAP_PARAMS DAP_TRAPEZOIDAL_SVF_PARAMS
#define DAP_INPUTS(channels) (channels)
#define DAP_OUTPUTS(channels) (channels)
#include "../abi.h"

DAP_PER_CHANNEL(dap_trapezoidal_svf, dap_trapezoidal_svf)
