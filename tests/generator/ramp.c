/* Test-only generator: no input, one output that rises by `step` per sample from 0; reset returns it to 0.
   tests/runtime.test.ts renders it through the offline engine. */
#define DAP_PARAMS 1
#define DAP_INPUTS(channels) 0u
#define DAP_OUTPUTS(channels) 1u
#include "../../wasm/abi.h"

static float value, step;

static int module_init(float sample_rate, uint32_t channels, float capacity) {
  (void)sample_rate, (void)channels, (void)capacity;
  step = 1.0f;
  return DAP_OK;
}
static void module_set(uint32_t param, float value_) { (void)param, step = dap_clamp(value_, 0.0f, 10.0f); }
static void module_reset(void) { value = 0.0f; }
static void module_process(uint32_t offset, uint32_t frames) {
  for (uint32_t i = 0; i < frames; i++) dap_out[0][offset + i] = value, value += step;
}
