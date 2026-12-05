/* SPDX-License-Identifier: GPL-3.0-or-later */
/* Sung-note module: one accumulator (c/analysis/sung_notes.h) at one sample rate, with an input buffer, a parameter
   buffer and an output buffer at addresses that never move. A tool, not a processor (it turns audio into notes), so it
   skips the processor ABI and shares only module.h, like the tapping module. One instance serves one gesture at a
   time: sung_start begins it with the parameter buffer's values, sung_push feeds audio or sung_track feeds pitch
   frames, sung_current peeks and sung_finish ends it. src/analysis/sung_notes.ts drives it.

   Parameter buffer, doubles: [0..9] the parameters in sung_notes.h order; sung_start writes them back clamped,
   followed by [10] the window in samples, [11] the hop in samples, [12] the smoothing span in frames, [13] the minimum
   frames of a note, [14] the frame spacing in s and [15] the time of frame 0 in s. Output rows: DAP_SUNG_ROW doubles
   per note. Compiled with c/pffft/pffft.c.
   VERIFIED: tests/analysis/sung_notes.test.ts drives every export, and tests/runtime.test.ts checks that the module
   imports nothing. */
#include "../../c/analysis/sung_notes.h"
#include "../module.h"

#define BLOCK 4096u
#define PARAM_DOUBLES 16u
/* sung_track takes BLOCK / 2 frames and emits at most one row per frame; sung_finish labels at most half a span and
   emits two more. */
#define ROWS (BLOCK / 2u + DAP_SUNG_HALF_MAX + 2u)

static dap_sung_notes st;
static float *input_buf;
static double *params_buf, *output_buf;
static void *yin_memory;
static uint32_t rate;

/* sample_rate: 16,000-96,000 Hz. Allocates YIN for the lowest fmin. Returns a DAP_* status. */
DAP_EXPORT(sung_init) int sung_init(uint32_t sample_rate) {
  if (rate) return DAP_E_AGAIN;
  if (sample_rate < 16000u || sample_rate > 96000u) return DAP_E_ARGS;
  dap_heap = (uintptr_t)&__heap_base;
  if (!(yin_memory = dap_alloc(dap_yin_bytes(dap_sung_notes_size((float)sample_rate, 40.0f)))) ||
      !(input_buf = dap_alloc(BLOCK * sizeof(float))) || !(params_buf = dap_alloc(PARAM_DOUBLES * sizeof(double))) ||
      !(output_buf = dap_alloc(ROWS * DAP_SUNG_ROW * sizeof(double))))
    return DAP_E_MEMORY;
  for (int i = 0; i < DAP_SUNG_PARAMS; i++) params_buf[i] = dap_sung_defaults[i];
  rate = sample_rate;
  return DAP_OK;
}

DAP_EXPORT(sung_input) float *sung_input(void) { return input_buf; }
DAP_EXPORT(sung_params) double *sung_params(void) { return params_buf; }
DAP_EXPORT(sung_output) double *sung_output(void) { return output_buf; }
DAP_EXPORT(sung_block) uint32_t sung_block(void) { return BLOCK; }

/* The index of the first sample of input[0..n) that is not finite, or n. */
DAP_EXPORT(sung_finite) uint32_t sung_finite(uint32_t n) {
  const uint32_t *bits = (const uint32_t *)input_buf;
  uint32_t bad = 0;
  if (n > BLOCK) n = BLOCK;
  for (uint32_t i = 0; i < n; i++) bad |= (bits[i] & 0x7f800000u) == 0x7f800000u;
  if (bad)
    for (uint32_t i = 0; i < n; i++)
      if ((bits[i] & 0x7f800000u) == 0x7f800000u) return i;
  return n;
}

/* Starts a gesture with the parameter buffer's values. tracks = 0: audio through YIN (sung_push); tracks = 1: pitch
   frames from another tracker (sung_track), one per hop seconds from time 0. Writes the clamped parameters and the
   derived sizes back. Returns a DAP_* status. */
DAP_EXPORT(sung_start) int sung_start(int tracks) {
  if (!rate) return DAP_E_AGAIN;
  float p[DAP_SUNG_PARAMS];
  for (int i = 0; i < DAP_SUNG_PARAMS; i++) p[i] = (float)params_buf[i];
  if (dap_sung_notes_init(&st, (float)rate, p, yin_memory)) return DAP_E_ARGS;
  if (tracks) dap_sung_track_init(&st.track, p, 0.0, p[DAP_SUNG_HOP]);
  for (int i = 0; i < DAP_SUNG_PARAMS; i++) params_buf[i] = p[i];
  params_buf[10] = st.yin.n;
  params_buf[11] = st.yin.hop;
  params_buf[12] = 2u * st.track.half + 1u;
  params_buf[13] = st.track.min_frames;
  params_buf[14] = st.track.dt;
  params_buf[15] = st.track.t0;
  return DAP_OK;
}

/* Feeds input[0..n) as audio; returns the notes written to the output buffer. */
DAP_EXPORT(sung_push) uint32_t sung_push(uint32_t n) {
  if (!rate) return 0;
  return dap_sung_notes_push(&st, input_buf, n > BLOCK ? BLOCK : n, output_buf);
}

/* Feeds n frames from input as (frequency Hz, confidence) pairs, n <= BLOCK / 2; returns the notes written. */
DAP_EXPORT(sung_track) uint32_t sung_track(uint32_t n) {
  uint32_t rows = 0;
  if (!rate) return 0;
  if (n > BLOCK / 2u) n = BLOCK / 2u;
  for (uint32_t i = 0; i < n; i++)
    rows += dap_sung_track_frame(&st.track, input_buf[2 * i], input_buf[2 * i + 1], output_buf + DAP_SUNG_ROW * rows);
  return rows;
}

/* Writes the notes not yet emitted (the held note and an accepted open run); returns their count. */
DAP_EXPORT(sung_current) uint32_t sung_current(void) { return rate ? dap_sung_track_current(&st.track, output_buf) : 0; }

/* Ends the gesture: writes the remaining notes, returns their count, and resets for the next gesture. */
DAP_EXPORT(sung_finish) uint32_t sung_finish(void) {
  return rate ? dap_sung_notes_finish(&st, output_buf) : 0;
}
