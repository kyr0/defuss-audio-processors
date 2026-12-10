/* Wasm ABI shared by every processor module: one instance = one processor with fixed I/O buffers of DAP_BLOCK frames
   per channel at addresses that never move, the bump allocator of module.h used only inside dap_init, and exports
   that JavaScript drives. Each wasm/<name>.c defines DAP_PARAMS, DAP_INPUTS(ch), DAP_OUTPUTS(ch) and the four
   module_* functions, then includes this file. VERIFIED: tests/runtime.test.ts checks that every module imports
   nothing. */
#ifndef DAP_ABI_H
#define DAP_ABI_H

#include "../c/dap.h"
#include "module.h"

#define DAP_BLOCK 256u
#define DAP_MAX_CHANNELS 32u

static float *dap_in[DAP_MAX_CHANNELS], *dap_out[DAP_MAX_CHANNELS];
static uint32_t dap_inputs, dap_outputs, dap_ready;

static int module_init(float sample_rate, uint32_t channels, float capacity);
static void module_set(uint32_t param, float value);
static void module_reset(void);
static void module_process(uint32_t offset, uint32_t frames);

DAP_EXPORT(dap_init) int dap_init(float sample_rate, uint32_t channels, float capacity) {
  if (dap_ready) return DAP_E_AGAIN;
  if (!(sample_rate >= 1000.0f && sample_rate <= 768000.0f) || channels < 1 || channels > DAP_MAX_CHANNELS)
    return DAP_E_ARGS;
  if (!(capacity >= 0.0f)) capacity = 0.0f;
  dap_heap = (uintptr_t)&__heap_base;
  dap_inputs = DAP_INPUTS(channels);
  dap_outputs = DAP_OUTPUTS(channels);
  for (uint32_t c = 0; c < dap_inputs; c++)
    if (!(dap_in[c] = dap_alloc(DAP_BLOCK * sizeof(float)))) return DAP_E_MEMORY;
  for (uint32_t c = 0; c < dap_outputs; c++)
    if (!(dap_out[c] = dap_alloc(DAP_BLOCK * sizeof(float)))) return DAP_E_MEMORY;
  int r = module_init(sample_rate, channels, capacity);
  dap_ready = r == DAP_OK;
  return r;
}

DAP_EXPORT(dap_block) uint32_t dap_block(void) { return DAP_BLOCK; }
DAP_EXPORT(dap_param_count) uint32_t dap_param_count(void) { return DAP_PARAMS; }
DAP_EXPORT(dap_input_channels) uint32_t dap_input_channels(void) { return dap_inputs; }
DAP_EXPORT(dap_output_channels) uint32_t dap_output_channels(void) { return dap_outputs; }
DAP_EXPORT(dap_input) float *dap_input(uint32_t c) { return c < dap_inputs ? dap_in[c] : 0; }
DAP_EXPORT(dap_output) float *dap_output(uint32_t c) { return c < dap_outputs ? dap_out[c] : 0; }

DAP_EXPORT(dap_set) void dap_set(uint32_t param, float value) {
  if (dap_ready && param < DAP_PARAMS) module_set(param, value);
}

DAP_EXPORT(dap_reset) void dap_reset(void) {
  if (dap_ready) module_reset();
}

/* Telemetry (plans/01-existing-processors-20261210-bfd26955.md A3): a module that defines DAP_TELEMETRY (a count)
   before including this file keeps that many readings in dap_tele, each the largest since the last
   dap_telemetry_clear, updated by its module_process. Only such modules
   export dap_telemetry, so every other module's binary stays as it was. */
#ifdef DAP_TELEMETRY
#include <math.h>
static float dap_tele[DAP_TELEMETRY];
/* A gain's reduction in dB, positive for attenuation: 0 for a gain of 1 or more, 200 for one below 1e-10 (or NaN). */
static inline float dap_reduction_db(float gain) {
  return gain >= 1.0f ? 0.0f : gain > 1e-10f ? -20.0f * log10f(gain) : 200.0f;
}
DAP_EXPORT(dap_telemetry) float *dap_telemetry(void) { return dap_tele; }
DAP_EXPORT(dap_telemetry_count) uint32_t dap_telemetry_count(void) { return DAP_TELEMETRY; }
DAP_EXPORT(dap_telemetry_clear) void dap_telemetry_clear(void) {
  for (uint32_t k = 0; k < DAP_TELEMETRY; k++) dap_tele[k] = 0.0f;
}
#endif
/* Processes frames [offset, offset + frames) of the I/O buffers. */
DAP_EXPORT(dap_process) void dap_process(uint32_t offset, uint32_t frames) {
  if (dap_ready && offset <= DAP_BLOCK && frames <= DAP_BLOCK - offset) module_process(offset, frames);
}

/* A module of one mono core per channel, whose core has init(state, sample_rate), set, reset and process. */
#define DAP_PER_CHANNEL(T, P)                                                                      \
  static T *dap_st;                                                                                \
  static uint32_t dap_ch;                                                                          \
  static int module_init(float sample_rate, uint32_t channels, float capacity) {                   \
    (void)capacity;                                                                                \
    if (!(dap_st = dap_alloc(channels * sizeof(T)))) return DAP_E_MEMORY;                          \
    dap_ch = channels;                                                                             \
    for (uint32_t c = 0; c < channels; c++) P##_init(&dap_st[c], sample_rate);                     \
    return DAP_OK;                                                                                 \
  }                                                                                                \
  static void module_set(uint32_t param, float value) {                                            \
    for (uint32_t c = 0; c < dap_ch; c++) P##_set(&dap_st[c], param, value);                       \
  }                                                                                                \
  static void module_reset(void) {                                                                 \
    for (uint32_t c = 0; c < dap_ch; c++) P##_reset(&dap_st[c]);                                   \
  }                                                                                                \
  static void module_process(uint32_t offset, uint32_t frames) {                                   \
    for (uint32_t c = 0; c < dap_ch; c++) P##_process(&dap_st[c], dap_in[c] + offset, dap_out[c] + offset, frames); \
  }

#endif
