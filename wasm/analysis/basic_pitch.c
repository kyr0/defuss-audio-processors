/* SPDX-License-Identifier: GPL-3.0-or-later
   Basic Pitch module: Spotify Basic Pitch's note activations (c/analysis/basic_pitch.h, weights Apache-2.0 in
   c/analysis/basic_pitch/) for one batch at a time. A tool, not a processor: it shares only module.h, like the FFT
   and tapping modules. Its own module, because the weights make it large and the spectral chord engine does not need
   them. The caller writes a slice of 1 to 43,844 samples at 22,050 Hz to the input buffer and calls one export, which
   zero-pads the slice into the batch at the prototype's offset. src/analysis/basic_pitch.ts drives it.
   VERIFIED: tests/analysis/basic_pitch.test.ts drives every export, and tests/runtime.test.ts checks that the module
   imports nothing. */
#include "../../c/analysis/basic_pitch.h"
#include "../module.h"

static dap_basic_pitch bp;
static float *output_buf;

/* Returns a DAP_* status. */
DAP_EXPORT(basic_pitch_init) int basic_pitch_init(void) {
  if (output_buf) return DAP_E_AGAIN;
  dap_heap = (uintptr_t)&__heap_base;
  void *memory = dap_alloc(dap_basic_pitch_bytes());
  float *out = dap_alloc(DAP_BP_FRAMES * DAP_BP_NOTES * sizeof(float));
  if (!memory || !out) return DAP_E_MEMORY;
  dap_basic_pitch_init(&bp, memory);
  output_buf = out;
  return DAP_OK;
}

DAP_EXPORT(basic_pitch_input) float *basic_pitch_input(void) { return bp.input; }
DAP_EXPORT(basic_pitch_output) float *basic_pitch_output(void) { return output_buf; }
DAP_EXPORT(basic_pitch_samples) uint32_t basic_pitch_samples(void) { return DAP_BP_SAMPLES; }

/* The index of the first sample of input[0..n) that is not finite, or n. */
DAP_EXPORT(basic_pitch_finite) uint32_t basic_pitch_finite(uint32_t n) {
  const uint32_t *bits = (const uint32_t *)bp.input;
  uint32_t bad = 0;
  if (n > DAP_BP_SAMPLES) n = DAP_BP_SAMPLES;
  for (uint32_t i = 0; i < n; i++) bad |= (bits[i] & 0x7f800000u) == 0x7f800000u;
  if (bad)
    for (uint32_t i = 0; i < n; i++)
      if ((bits[i] & 0x7f800000u) == 0x7f800000u) return i;
  return n;
}

/* Which exact rewrites run (the DAP_BP_* bits of basic_pitch.h; all by default): for tests and A/B. */
DAP_EXPORT(basic_pitch_rewrites) void basic_pitch_rewrites(uint32_t mask) { bp.rewrites = mask & DAP_BP_REWRITES; }

/* The note activations of all 172 frames for the slice in input[0..n): output[t * 88 + note], note 0 = MIDI 21.
   Returns the slice's offset in the batch, or DAP_E_ARGS. */
DAP_EXPORT(basic_pitch_notes) int basic_pitch_notes(uint32_t n) {
  if (!output_buf || n < 1u || n > DAP_BP_SAMPLES) return DAP_E_ARGS;
  const uint32_t offset = dap_basic_pitch_place(&bp, n);
  dap_basic_pitch_run(&bp, 0, DAP_BP_FRAMES);
  memcpy(output_buf, bp.note, DAP_BP_FRAMES * DAP_BP_NOTES * sizeof(float));
  return (int)offset;
}

/* The slice activation (88 values to output[0..88)) of the slice in input[0..n): the mean over its frames of the
   activation above 0.1. Returns the number of frames averaged, or DAP_E_ARGS. */
DAP_EXPORT(basic_pitch_slice) int basic_pitch_slice(uint32_t n) {
  if (!output_buf || n < 1u || n > DAP_BP_SAMPLES) return DAP_E_ARGS;
  return (int)dap_basic_pitch_slice(&bp, n, output_buf);
}
