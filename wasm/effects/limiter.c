/* VERIFIED: tests/runtime.test.ts checks this module's param count and channels against its spec. */
/* Processor module: one stereo limiter (c/effects/limiter.h) behind the shared ABI. capacity = lookahead in seconds,
   the module's latency, fixed for the instance's life; the delay lines and the gain computer's rings come from one
   allocation sized by it. */
#include "../../c/effects/limiter.h"
#define DAP_PARAMS DAP_LIMITER_PARAMS
#define DAP_INPUTS(channels) 2u
#define DAP_OUTPUTS(channels) 2u
#define DAP_TELEMETRY 1u /* gainReduction (dB) */
#include "../abi.h"

static dap_limiter limiter;

static int module_init(float sample_rate, uint32_t channels, float capacity) {
  (void)channels;
  uint32_t latency = dap_limiter_latency(sample_rate, capacity);
  void *memory = dap_alloc(dap_limiter_bytes(latency));
  if (!memory) return DAP_E_MEMORY;
  dap_limiter_init(&limiter, sample_rate, latency, memory);
  return DAP_OK;
}
static void module_set(uint32_t param, float value) { dap_limiter_set(&limiter, param, value); }
static void module_reset(void) { dap_limiter_reset(&limiter); }
static void module_process(uint32_t offset, uint32_t frames) {
  dap_limiter_process(&limiter, dap_in[0] + offset, dap_in[1] + offset, dap_out[0] + offset, dap_out[1] + offset, frames);
  dap_tele[0] = fmaxf(dap_tele[0], dap_reduction_db(limiter.min_gain));
}
