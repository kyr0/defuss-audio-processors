/* VERIFIED: tests/runtime.test.ts checks this module's param count and channels against its spec. */
/* Processor module: one iir_halfband_decimator core per channel behind the shared ABI (abi.h); all logic lives in c/filters/iir_halfband_decimator.h. */
#include "../../c/filters/iir_halfband_decimator.h"
#define DAP_PARAMS DAP_IIR_HALFBAND_DECIMATOR_PARAMS
#define DAP_INPUTS(channels) (channels)
#define DAP_OUTPUTS(channels) (channels)
#include "../abi.h"

DAP_PER_CHANNEL(dap_iir_halfband_decimator, dap_iir_halfband_decimator)
