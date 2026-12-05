/* SPDX-License-Identifier: GPL-3.0-or-later
   Tempo detection module: the onset-envelope front end of c/analysis/tempo_detect.h at one input rate, a growable
   envelope store and the estimate over it. A tool, not a processor (it turns audio into a tempo), so it skips the
   processor ABI and shares only module.h, like the chords and tapping modules. src/analysis/tempo_detect.ts drives it.

   Memory: tempo_init allocates the front end, the input buffer and the result buffer, and puts the store last, so it
   grows in place (memory.grow) while every other address stays. tempo_estimate places its scratch after the store's
   end. After a call that may grow memory (tempo_push, tempo_end, tempo_estimate), JavaScript renews its views.
   Result buffer, doubles: [0] BPM, [1] confidence, [2] beat offset in seconds, [3] candidate count, then BPM and score
   of each candidate, best first. Compiled with c/pffft/pffft.c.
   VERIFIED: tests/analysis/tempo_detect.test.ts drives every export, and tests/runtime.test.ts checks that the module
   imports nothing. */
#include "../../c/analysis/tempo_detect.h"
#include "../module.h"

#define BLOCK 16384u

static dap_tempo tempo;
static float *input_buf, *store;
static double *result_buf;
static uint32_t length, capacity, rate;

/* sample_rate: integer Hz, 8,000-192,000. Returns a DAP_* status. */
DAP_EXPORT(tempo_init) int tempo_init(uint32_t sample_rate) {
  if (rate) return DAP_E_AGAIN;
  size_t bytes = dap_tempo_bytes(sample_rate, BLOCK);
  if (!bytes) return DAP_E_ARGS;
  dap_heap = (uintptr_t)&__heap_base;
  void *memory = dap_alloc(bytes);
  if (!memory || !(input_buf = dap_alloc(BLOCK * sizeof(float))) ||
      !(result_buf = dap_alloc((5u + 2u * DAP_TEMPO_CANDIDATES) * sizeof(double))))
    return DAP_E_MEMORY;
  if (dap_tempo_init(&tempo, sample_rate, BLOCK, memory)) return DAP_E_ARGS;
  store = (float *)((dap_heap + 15u) & ~(uintptr_t)15u);
  uintptr_t have = (uintptr_t)__builtin_wasm_memory_size(0) * 65536u;
  capacity = have > (uintptr_t)store ? (uint32_t)((have - (uintptr_t)store) / sizeof(float)) : 0;
  length = 0;
  rate = sample_rate;
  return DAP_OK;
}

/* Makes room for n floats in the store; 0 when memory cannot grow. */
static int reserve(uint64_t n) {
  if (n <= capacity) return 1;
  if (n > (UINT32_MAX - 65536u - (uintptr_t)store) / sizeof(float)) return 0;
  uintptr_t end = (uintptr_t)store + (uintptr_t)n * sizeof(float);
  uintptr_t have = (uintptr_t)__builtin_wasm_memory_size(0) * 65536u;
  if (end > have && __builtin_wasm_memory_grow(0, (end - have + 65535u) / 65536u) == (size_t)-1) return 0;
  have = (uintptr_t)__builtin_wasm_memory_size(0) * 65536u;
  capacity = (uint32_t)((have - (uintptr_t)store) / sizeof(float));
  return 1;
}

DAP_EXPORT(tempo_input) float *tempo_input(void) { return input_buf; }
DAP_EXPORT(tempo_block) uint32_t tempo_block(void) { return BLOCK; }
DAP_EXPORT(tempo_store) float *tempo_store(void) { return store; }
DAP_EXPORT(tempo_length) uint32_t tempo_length(void) { return length; } /* frames: two floats each */
DAP_EXPORT(tempo_result) double *tempo_result(void) { return result_buf; }
DAP_EXPORT(tempo_fps) double tempo_fps(void) { return rate ? tempo.fps : 0.0; }
DAP_EXPORT(tempo_size) uint32_t tempo_size(void) { return rate ? tempo.n : 0; }
DAP_EXPORT(tempo_hop) uint32_t tempo_hop(void) { return rate ? tempo.hop : 0; }
DAP_EXPORT(tempo_bands) uint32_t tempo_bands(void) { return rate ? tempo.bands : 0; }

/* The index of the first sample of input[0..n) that is not finite, or n. */
DAP_EXPORT(tempo_finite) uint32_t tempo_finite(uint32_t n) {
  const uint32_t *bits = (const uint32_t *)input_buf;
  uint32_t bad = 0;
  if (n > BLOCK) n = BLOCK;
  for (uint32_t i = 0; i < n; i++) bad |= (bits[i] & 0x7f800000u) == 0x7f800000u;
  if (bad)
    for (uint32_t i = 0; i < n; i++)
      if ((bits[i] & 0x7f800000u) == 0x7f800000u) return i;
  return n;
}

/* Starts a stream: an empty store and a fresh front end. */
DAP_EXPORT(tempo_begin) void tempo_begin(void) {
  if (!rate) return;
  dap_tempo_reset(&tempo);
  length = 0;
}

/* Analyzes input[0..n) and appends the onset strengths it completes. Returns DAP_OK, DAP_E_ARGS for a non-finite
   sample (nothing is fed) or DAP_E_MEMORY. */
DAP_EXPORT(tempo_push) int tempo_push(uint32_t n) {
  if (!rate) return DAP_E_AGAIN;
  if (n > BLOCK) n = BLOCK;
  if (tempo_finite(n) != n) return DAP_E_ARGS;
  if (!reserve(2u * ((uint64_t)length + dap_tempo_room(&tempo, n)))) return DAP_E_MEMORY;
  length += dap_tempo_push(&tempo, input_buf, n, store + 2u * length);
  return DAP_OK;
}

/* Ends the stream: appends the frames centered on the last samples. Returns the store's length, or -1. */
DAP_EXPORT(tempo_end) int tempo_end(void) {
  if (!rate) return -1;
  if (!reserve(2u * ((uint64_t)length + dap_tempo_room(&tempo, tempo.n)))) return -1;
  length += dap_tempo_finish(&tempo, store + 2u * length);
  return (int)length;
}

/* Estimates the tempo of the envelope so far (c/analysis/tempo_detect.h) into the result buffer. Returns the number
   of candidates (0 for no tempo) or DAP_E_MEMORY. */
DAP_EXPORT(tempo_estimate) int tempo_estimate(double min_bpm, double max_bpm, double prior_bpm) {
  if (!rate) return DAP_E_AGAIN;
  for (uint32_t i = 0; i < 5u + 2u * DAP_TEMPO_CANDIDATES; i++) result_buf[i] = 0.0;
  double low = min_bpm >= DAP_TEMPO_MIN_BPM ? min_bpm : DAP_TEMPO_MIN_BPM;
  size_t doubles = dap_tempo_scratch(length, tempo.fps, low);
  uint64_t at = (2u * (uint64_t)length + 3u) & ~(uint64_t)3u; /* after the store, 16-byte aligned, in floats */
  if (!reserve(at + 2u * (uint64_t)doubles)) return DAP_E_MEMORY;
  dap_tempo_result out;
  dap_tempo_candidate cand[DAP_TEMPO_CANDIDATES];
  uint32_t count = dap_tempo_estimate(store, length, tempo.fps, min_bpm, max_bpm, prior_bpm, (double *)(store + at), &out, cand);
  result_buf[0] = out.bpm, result_buf[1] = out.confidence, result_buf[2] = out.offset, result_buf[3] = count;
  result_buf[4] = out.kick;
  for (uint32_t i = 0; i < count; i++) result_buf[5u + 2u * i] = cand[i].bpm, result_buf[6u + 2u * i] = cand[i].score;
  return (int)count;
}
