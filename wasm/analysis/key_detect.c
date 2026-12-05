/* SPDX-License-Identifier: GPL-3.0-or-later
   Key detection module: the chord ranker's spectral front end and resampler (c/analysis/chord_spectral.h) feeding the
   segment chroma and key profiles of c/analysis/key_detect.h, behind buffers at addresses that never move. A tool,
   not a processor, so it skips the processor ABI and shares only module.h, like the chords module.
   src/analysis/key_detect.ts drives it.

   Memory: key_init builds the front end (0.86 MB of note templates) and the fixed buffers; key_rate places the
   resampler for one input rate and the pending segment after them, discarding the previous rate's. Memory never grows
   after key_rate, so JavaScript's views stay valid. Buffers: input (BLOCK floats at the input rate); chroma, doubles:
   3 x 12 (peak, NNLS, blend), then the total weight and the segment count; scores (24 doubles: major C..B, minor C..B).
   Compiled with c/pffft/pffft.c.
   VERIFIED: tests/analysis/key_detect.test.ts drives every export, and tests/runtime.test.ts checks that the module
   imports nothing. */
/* The chord front end's gesture functions (clip bounds, pooled slices) serve the chords module, not this one. */
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wunused-function"
#include "../../c/analysis/key_detect.h"
#pragma clang diagnostic pop
#include "../module.h"

#define BLOCK 16384u
#define MIN_RATE 8000u
#define MAX_RATE 192000u

static dap_chord_spectral spectral;
static dap_chord_resampler resampler;
static dap_key key;
static float *input_buf;
static double *chroma_buf, *score_buf;
static uint32_t rate, ready, most;
static uintptr_t mark;

/* Builds the front end and the fixed buffers. Returns a DAP_* status. */
DAP_EXPORT(key_init) int key_init(void) {
  if (ready) return DAP_E_AGAIN;
  dap_heap = (uintptr_t)&__heap_base;
  void *memory = dap_alloc(dap_chord_spectral_bytes());
  if (!memory || !(input_buf = dap_alloc(BLOCK * sizeof(float))) ||
      !(chroma_buf = dap_alloc((3u * 12u + 2u) * sizeof(double))) || !(score_buf = dap_alloc(24u * sizeof(double))))
    return DAP_E_MEMORY;
  if (dap_chord_spectral_init(&spectral, memory)) return DAP_E_MEMORY;
  mark = dap_heap;
  ready = 1;
  return DAP_OK;
}

/* Sets up the conversion from `sample_rate` (integer Hz, 8,000-192,000) and starts a stream. Returns a DAP_*
   status. */
DAP_EXPORT(key_rate) int key_rate(uint32_t sample_rate) {
  if (!ready) return DAP_E_AGAIN;
  if (sample_rate < MIN_RATE || sample_rate > MAX_RATE) return DAP_E_ARGS;
  dap_heap = mark;
  rate = 0;
  void *memory = dap_alloc(dap_chord_resampler_bytes(sample_rate, BLOCK));
  if (!memory) return DAP_E_MEMORY;
  dap_chord_resampler_init(&resampler, sample_rate, BLOCK, memory);
  dap_chord_resampler_reset(&resampler);
  /* The most outputs one block of input completes, the finishing outputs included. Finishing emits the outputs whose
     filter reaches past the last input: about half the filter over `down`, which is `remove` (at most about 30), not
     the filter's length (20 max(up, down) + 1 taps, millions at a rate coprime to 22,050 Hz). key_end checks it. */
  most = (uint32_t)dap_chord_resampler_room(&resampler, BLOCK) + resampler.remove + 4u;
  void *pending = dap_alloc(dap_key_pending_bytes(most));
  if (!pending) return DAP_E_MEMORY;
  dap_key_init(&key, &spectral, pending, most);
  rate = sample_rate;
  return DAP_OK;
}

DAP_EXPORT(key_input) float *key_input(void) { return input_buf; }
DAP_EXPORT(key_block) uint32_t key_block(void) { return BLOCK; }
DAP_EXPORT(key_chroma) double *key_chroma(void) { return chroma_buf; }
DAP_EXPORT(key_scores) double *key_scores(void) { return score_buf; }

/* The index of the first sample of input[0..n) that is not finite, or n. */
DAP_EXPORT(key_finite) uint32_t key_finite(uint32_t n) {
  const uint32_t *bits = (const uint32_t *)input_buf;
  uint32_t bad = 0;
  if (n > BLOCK) n = BLOCK;
  for (uint32_t i = 0; i < n; i++) bad |= (bits[i] & 0x7f800000u) == 0x7f800000u;
  if (bad)
    for (uint32_t i = 0; i < n; i++)
      if ((bits[i] & 0x7f800000u) == 0x7f800000u) return i;
  return n;
}

/* Starts a stream at the current rate. */
DAP_EXPORT(key_begin) void key_begin(void) {
  if (!rate) return;
  dap_chord_resampler_reset(&resampler);
  dap_key_reset(&key);
}

/* Converts input[0..n) to 22,050 Hz and analyzes the segments it completes. Returns DAP_OK, DAP_E_ARGS for a
   non-finite sample (nothing is fed) or DAP_E_AGAIN before key_rate. */
DAP_EXPORT(key_push) int key_push(uint32_t n) {
  if (!rate) return DAP_E_AGAIN;
  if (n > BLOCK) n = BLOCK;
  if (key_finite(n) != n) return DAP_E_ARGS;
  dap_key_commit(&key, dap_chord_resampler_push(&resampler, input_buf, n, dap_key_tail(&key)));
  return DAP_OK;
}

/* Ends the stream: the resampler's last outputs and the last partial segment. Returns DAP_OK, DAP_E_AGAIN, or
   DAP_E_MEMORY if the finishing outputs would not fit the pending buffer. */
DAP_EXPORT(key_end) int key_end(void) {
  if (!rate) return DAP_E_AGAIN;
  uint64_t left = (resampler.received * resampler.up + resampler.down - 1u) / resampler.down - resampler.produced;
  if (key.held + left > DAP_KEY_SEGMENT + most) return DAP_E_MEMORY; /* never past dap_key_pending_bytes(most) */
  dap_key_commit(&key, dap_chord_resampler_finish(&resampler, dap_key_tail(&key)));
  dap_key_finish(&key);
  return DAP_OK;
}

/* Writes the three chromas so far, the total weight and the segment count to the chroma buffer. */
DAP_EXPORT(key_read) void key_read(void) {
  for (int e = 0; e < DAP_CHORD_ENGINES; e++) dap_key_chroma(&key, e, chroma_buf + 12 * e);
  chroma_buf[36] = key.weight, chroma_buf[37] = key.segments;
}

/* Scores the 24 keys for chroma[0..12) of the chroma buffer, as written by key_read or by the caller, with `profile`
   (DAP_KEY_EDMA..DAP_KEY_TEMPERLEY). Returns 1, 0 for a constant chroma (no key), or DAP_E_ARGS. */
DAP_EXPORT(key_rank) int key_rank(uint32_t profile) {
  if (profile >= DAP_KEY_PROFILES) return DAP_E_ARGS;
  return dap_key_scores(chroma_buf, (int)profile, score_buf);
}

/* Profile value: `profile`, mode 0 major or 1 minor, degree 0-11 above the tonic; 0 outside. */
DAP_EXPORT(key_profile) double key_profile(uint32_t profile, uint32_t mode, uint32_t degree) {
  return profile < DAP_KEY_PROFILES && mode < 2 && degree < 12 ? dap_key_profiles[profile][mode][degree] : 0.0;
}
