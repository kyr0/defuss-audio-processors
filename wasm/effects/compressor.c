/* VERIFIED: tests/runtime.test.ts checks this module's param count and channels against its spec. */
/* Processor module: one compressor core per channel behind the shared ABI (Vital's lanes are independent); all logic
   lives in c/effects/compressor.h. */
#include "../../c/effects/compressor.h"
#define DAP_PARAMS DAP_COMPRESSOR_PARAMS
#define DAP_INPUTS(channels) (channels)
#define DAP_OUTPUTS(channels) (channels)
#include "../abi.h"

DAP_PER_CHANNEL(dap_compressor, dap_compressor)
