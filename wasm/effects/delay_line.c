/* VERIFIED: tests/runtime.test.ts checks this module's param count and channels against its spec. */
/* Processor module: one delay line per channel, each with its own power-of-two buffer from the ABI's allocator. */
#include "../../c/effects/delay_line.h"
#define DAP_PARAMS DAP_DELAY_LINE_PARAMS
#define DAP_INPUTS(channels) (channels)
#define DAP_OUTPUTS(channels) (channels)
#include "../abi.h"

/* capacity = longest delay time in seconds; each channel gets its own power-of-two buffer. */
static dap_delay_line *st;
static uint32_t chs;

static int module_init(float sample_rate, uint32_t channels, float capacity) {
  uint32_t length = dap_delay_line_length(sample_rate, capacity);
  if (!(st = dap_alloc(channels * sizeof *st))) return DAP_E_MEMORY;
  for (uint32_t c = 0; c < channels; c++) {
    float *buf = dap_alloc(length * sizeof(float));
    if (!buf) return DAP_E_MEMORY;
    dap_delay_line_init(&st[c], sample_rate, buf, length);
  }
  chs = channels;
  return DAP_OK;
}
static void module_set(uint32_t param, float value) {
  for (uint32_t c = 0; c < chs; c++) dap_delay_line_set(&st[c], param, value);
}
static void module_reset(void) {
  for (uint32_t c = 0; c < chs; c++) dap_delay_line_reset(&st[c]);
}
static void module_process(uint32_t offset, uint32_t frames) {
  for (uint32_t c = 0; c < chs; c++) dap_delay_line_process(&st[c], dap_in[c] + offset, dap_out[c] + offset, frames);
}
