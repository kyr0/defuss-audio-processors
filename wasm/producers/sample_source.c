/* VERIFIED: tests/runtime.test.ts checks this module's param count and channels against its spec. */
/* Generator module: one sample_source core, no input, two outputs (left, right); all logic lives in
   c/producers/sample_source.h. capacity = the longest recording in seconds at the processing rate, so init reserves
   two channels of copies for ceil(capacity * sample_rate) frames. Two exports beyond the shared ABI take a recording:
   JavaScript writes channel c of `frames` frames at dap_sample_buffer(c, frames), then calls dap_sample_load
   (src/engine.ts, Engine.loadSample). */
#include "../../c/producers/sample_source.h"
#define DAP_PARAMS DAP_SAMPLE_SOURCE_PARAMS
#define DAP_INPUTS(channels) 0u
#define DAP_OUTPUTS(channels) 2u
#include "../abi.h"

/* Both channels' copies stay below 3.5 GiB, inside wasm32's 4 GiB and dap_alloc's 32-bit arithmetic. */
#define DAP_SAMPLE_SOURCE_MAX_BYTES 0xE0000000ull

static dap_sample_source st;
static dap_sample_source_sample sample;
static dap_vital_random_generator random_generator;

static int module_init(float sample_rate, uint32_t channels, float capacity) {
  (void)channels;
  double frames = ceil((double)capacity * (double)sample_rate);
  if (!(frames <= (double)UINT32_MAX / 8.0)) return DAP_E_MEMORY;
  uint64_t floats = dap_sample_source_floats((uint32_t)frames);
  if (2u * floats * sizeof(float) > DAP_SAMPLE_SOURCE_MAX_BYTES) return DAP_E_MEMORY;
  float *left = dap_alloc((size_t)floats * sizeof(float)), *right = left ? dap_alloc((size_t)floats * sizeof(float)) : 0;
  if (!right) return DAP_E_MEMORY;
  dap_sample_source_sample_init(&sample, left, right, (uint32_t)frames);
  dap_sample_source_init(&st, sample_rate, &sample, &random_generator);
  return DAP_OK;
}
static void module_set(uint32_t param, float value) { dap_sample_source_set(&st, param, value); }
static void module_reset(void) { dap_sample_source_reset(&st); }
static void module_process(uint32_t offset, uint32_t frames) {
  dap_sample_source_process(&st, dap_out[0] + offset, dap_out[1] + offset, frames);
}

/* Where channel `channel` of a recording of `frames` frames goes, or 0 if it does not fit; unloads the current one. */
DAP_EXPORT(dap_sample_buffer) float *dap_sample_buffer(uint32_t channel, uint32_t frames) {
  return dap_ready ? dap_sample_source_staging(&sample, channel, frames) : 0;
}

/* Builds the band-limited copies of the `channels` channels written at dap_sample_buffer: DAP_OK, or DAP_E_ARGS for 0
   or more than 2 channels, more frames than the capacity, or a rate outside 1 to 768 kHz. */
DAP_EXPORT(dap_sample_load) int dap_sample_load(uint32_t channels, uint32_t frames, float sample_rate) {
  if (!dap_ready) return DAP_E_ARGS;
  return dap_sample_source_load(&sample, channels, frames, sample_rate) ? DAP_E_ARGS : DAP_OK;
}
