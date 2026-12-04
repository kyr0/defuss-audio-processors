/* VERIFIED: tests/runtime.test.ts checks this module's param count and channels against its spec. */
/* Processor module: one fir_halfband_decimator core per channel behind the shared ABI (abi.h); all logic lives in c/filters/fir_halfband_decimator.h. */
#include "../../c/filters/fir_halfband_decimator.h"
#define DAP_PARAMS DAP_FIR_HALFBAND_DECIMATOR_PARAMS
#define DAP_INPUTS(channels) (channels)
#define DAP_OUTPUTS(channels) (channels)
#include "../abi.h"

DAP_PER_CHANNEL(dap_fir_halfband_decimator, dap_fir_halfband_decimator)
