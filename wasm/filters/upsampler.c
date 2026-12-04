/* VERIFIED: tests/runtime.test.ts checks this module's param count and channels against its spec. */
/* Processor module: one upsampler core per channel behind the shared ABI (abi.h); all logic lives in c/filters/upsampler.h. */
#include "../../c/filters/upsampler.h"
#define DAP_PARAMS DAP_UPSAMPLER_PARAMS
#define DAP_INPUTS(channels) (channels)
#define DAP_OUTPUTS(channels) (channels)
#include "../abi.h"

DAP_PER_CHANNEL(dap_upsampler, dap_upsampler)
