/* VERIFIED: tests/runtime.test.ts checks this module's param count and channels against its spec. */
/* Processor module multiband_compressor: one compressor core per channel behind the shared ABI (Vital's lanes are independent); all logic
   lives in c/effects/compressor.h. With SIMD128 each core runs its three bands in vector lanes inside
   dap_compressor_process, so the module itself has no SIMD branch. */
#include "../../c/effects/compressor.h"
#define DAP_PARAMS DAP_COMPRESSOR_PARAMS
#define DAP_INPUTS(channels) (channels)
#define DAP_OUTPUTS(channels) (channels)
#include "../abi.h"

DAP_PER_CHANNEL(dap_compressor, dap_compressor)
