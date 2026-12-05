/* VERIFIED: tests/runtime.test.ts checks this module's param count and channels against its spec. */
/* Processor module: one saturate core per channel behind the shared ABI (abi.h); all logic lives in c/effects/adaa_saturate.h.
   Params in the core's enum order: shape, drive, output, mix. */
#include "../../c/effects/adaa_saturate.h"
#define DAP_PARAMS DAP_ADAA_SATURATE_PARAMS
#define DAP_INPUTS(channels) (channels)
#define DAP_OUTPUTS(channels) (channels)
#include "../abi.h"

DAP_PER_CHANNEL(dap_adaa_saturate, dap_adaa_saturate)
