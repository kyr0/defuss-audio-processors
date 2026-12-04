/* Resampler module: one resampler core with its kernel table for one quality, fixed at init, and input and output
   buffers at addresses that never move. It is not a processor (a conversion changes the frame count), so it skips the
   processor ABI and shares only module.h, like the FFT module. One instance converts any number of streams, at any
   ratio, one after another. VERIFIED: tests/utilities/resampler.test.ts drives every export. */
#include "../../c/utilities/resampler.h"
#include "../module.h"

#define BLOCK 4096u

static dap_resampler rs;
static float *input_buf, *output_buf;
static int ready;

/* quality: DAP_RESAMPLER_FAST or DAP_RESAMPLER_HIGH. Returns a DAP_* status. */
DAP_EXPORT(resampler_init) int resampler_init(uint32_t quality) {
  if (ready) return DAP_E_AGAIN;
  if (quality >= DAP_RESAMPLER_QUALITIES) return DAP_E_ARGS;
  dap_heap = (uintptr_t)&__heap_base;
  uint32_t capacity = dap_resampler_history_floats(quality, BLOCK);
  float *table = dap_alloc(dap_resampler_table_floats(quality) * sizeof(float));
  float *history = table ? dap_alloc(capacity * sizeof(float)) : 0;
  if (!history || !(input_buf = dap_alloc(BLOCK * sizeof(float))) || !(output_buf = dap_alloc(BLOCK * sizeof(float))))
    return DAP_E_MEMORY;
  dap_resampler_init(&rs, quality, table, history, capacity);
  ready = 1;
  return DAP_OK;
}

DAP_EXPORT(resampler_input) float *resampler_input(void) { return input_buf; }
DAP_EXPORT(resampler_output) float *resampler_output(void) { return output_buf; }
DAP_EXPORT(resampler_block) uint32_t resampler_block(void) { return BLOCK; }
/* Samples of the lower rate the kernel spans on each side of an output sample. */
DAP_EXPORT(resampler_half) uint32_t resampler_half(void) { return rs.half; }

/* Starts a stream from in_rate to out_rate (Hz, 1 kHz to 768 kHz); returns a DAP_* status. */
DAP_EXPORT(resampler_start) int resampler_start(double in_rate, double out_rate) {
  if (!ready) return DAP_E_AGAIN;
  return dap_resampler_start(&rs, in_rate, out_rate) ? DAP_E_ARGS : DAP_OK;
}

/* Takes up to `frames` (at most BLOCK) samples from the input buffer; returns how many it took. */
DAP_EXPORT(resampler_write) uint32_t resampler_write(uint32_t frames) {
  if (!ready || rs.reach == 0) return 0;
  return dap_resampler_write(&rs, input_buf, frames < BLOCK ? frames : BLOCK);
}

/* Writes up to BLOCK output samples that the input so far completes to the output buffer; returns how many. */
DAP_EXPORT(resampler_read) uint32_t resampler_read(void) {
  if (!ready || rs.reach == 0) return 0;
  return dap_resampler_read(&rs, output_buf, BLOCK);
}
