/* SPDX-License-Identifier: GPL-3.0-or-later
   Chord ranking module: the spectral front end (c/analysis/chord_spectral.h) and the chord decoder
   (c/analysis/chord_decoder.h) behind buffers at addresses that never move, plus a growable store for the gesture at
   22,050 Hz. Ported from the defuss chord-ranking lab (MIT, Copyright (c) 2026 defuss chord-ranking contributors). It
   is a tool, not a processor, so it skips the processor ABI and shares only module.h, like the tapping module.
   src/analysis/chords.ts drives it.

   Memory: chords_init allocates the basis and the fixed buffers; chords_rate places the resampler for one input rate
   after them and the store last, so the store grows in place (memory.grow) while every other address stays. After a
   call that may grow memory (chords_push, chords_end, chords_reserve), JavaScript renews its views of the memory.
   Buffers: input (BLOCK floats at the input rate); evidence, 4 slots of 24 doubles (chroma 12, bass 12): 0 chroma,
   1 nnls, 2 fusion, 3 folded note activations; info, doubles: [0] start, [1] stop, [2] slices, [3] width,
   [4..9) starts, [9..14) RMS, [14..19) weights; scores (240 doubles); order (240 uint32); activations (5 x 88 doubles,
   MIDI 21-108) and their slice RMS (5 doubles).
   Input is checked in Wasm: chords_push refuses a block with a non-finite sample before converting any of it, and
   chords_finite and chords_store_finite find one in the input buffer or the store.
   Size: 62,977 bytes (31.6 KB gzipped) with PFFFT and libm's exp, pow, log2, sin and cos for the basis; memory
   1.3 MB after chords_init (the dictionary is 0.86 MB), plus the resampler (6,401 taps from 48 kHz) and the store.
   VERIFIED: tests/analysis/chords.test.ts drives every export, and tests/runtime.test.ts checks that the module
   imports nothing. */
#include "../../c/analysis/chord_spectral.h"
#include "../module.h"

#define BLOCK 16384u
#define NOTES 88u
#define FIRST_NOTE 21u
#define MIN_RATE 8000u
#define MAX_RATE 192000u

enum { SINGLE = 0, FIRST = 1, POOLED = 2 };

static dap_chord_spectral spectral;
static dap_chord_decoder decoder;
static dap_chord_resampler resampler;
static float *input_buf, *store;
static double *evidence_buf, *info_buf, *score_buf, *activation_buf, *activation_rms, note_bass[NOTES];
static uint32_t *order_buf, rate, length, capacity, ready;
static uintptr_t mark;

/* Builds the basis and the fixed buffers, and sets the input rate to 22,050 Hz. Returns a DAP_* status. */
DAP_EXPORT(chords_init) int chords_init(void) {
  if (ready) return DAP_E_AGAIN;
  dap_heap = (uintptr_t)&__heap_base;
  void *memory = dap_alloc(dap_chord_spectral_bytes());
  if (!memory || !(input_buf = dap_alloc(BLOCK * sizeof(float))) ||
      !(evidence_buf = dap_alloc(4u * 24u * sizeof(double))) || !(info_buf = dap_alloc(19u * sizeof(double))) ||
      !(score_buf = dap_alloc(DAP_CHORD_KEYS * sizeof(double))) ||
      !(order_buf = dap_alloc(DAP_CHORD_KEYS * sizeof(uint32_t))) ||
      !(activation_buf = dap_alloc(DAP_CHORD_SLICES * NOTES * sizeof(double))) ||
      !(activation_rms = dap_alloc(DAP_CHORD_SLICES * sizeof(double))))
    return DAP_E_MEMORY;
  if (dap_chord_spectral_init(&spectral, memory)) return DAP_E_MEMORY;
  dap_chord_decoder_init(&decoder);
  for (uint32_t i = 0; i < NOTES; i++) note_bass[i] = dap_chord_bass_weight(FIRST_NOTE + i);
  mark = dap_heap;
  ready = 1;
  return DAP_OK;
}

/* Sets up the conversion from `sample_rate` (integer Hz, 8,000-192,000) and empties the store. Returns a DAP_*
   status. */
DAP_EXPORT(chords_rate) int chords_rate(uint32_t sample_rate) {
  if (!ready) return DAP_E_AGAIN;
  if (sample_rate < MIN_RATE || sample_rate > MAX_RATE) return DAP_E_ARGS;
  dap_heap = mark;
  rate = 0;
  void *memory = dap_alloc(dap_chord_resampler_bytes(sample_rate, BLOCK));
  if (!memory) return DAP_E_MEMORY;
  dap_chord_resampler_init(&resampler, sample_rate, BLOCK, memory);
  dap_chord_resampler_reset(&resampler);
  store = (float *)((dap_heap + 15u) & ~(uintptr_t)15u);
  uintptr_t have = (uintptr_t)__builtin_wasm_memory_size(0) * 65536u;
  capacity = have > (uintptr_t)store ? (uint32_t)((have - (uintptr_t)store) / sizeof(float)) : 0;
  length = 0;
  rate = sample_rate;
  return DAP_OK;
}

/* Makes room for n samples in the store; 0 when memory cannot grow. */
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

DAP_EXPORT(chords_input) float *chords_input(void) { return input_buf; }
DAP_EXPORT(chords_block) uint32_t chords_block(void) { return BLOCK; }
DAP_EXPORT(chords_store) float *chords_store(void) { return store; }
DAP_EXPORT(chords_length) uint32_t chords_length(void) { return length; }
DAP_EXPORT(chords_evidence) double *chords_evidence(void) { return evidence_buf; }
DAP_EXPORT(chords_info) double *chords_info(void) { return info_buf; }
DAP_EXPORT(chords_scores) double *chords_scores(void) { return score_buf; }
DAP_EXPORT(chords_order) uint32_t *chords_order(void) { return order_buf; }
DAP_EXPORT(chords_activations) double *chords_activations(void) { return activation_buf; }
DAP_EXPORT(chords_activation_rms) double *chords_activation_rms(void) { return activation_rms; }
DAP_EXPORT(chords_lipschitz) double chords_lipschitz(void) { return spectral.lipschitz; }
DAP_EXPORT(chords_mask) uint32_t chords_mask(uint32_t key) { return key < DAP_CHORD_KEYS ? decoder.mask[key] : 0; }
DAP_EXPORT(chords_taps) uint32_t chords_taps(void) { return rate ? resampler.length : 0; }

/* The index of the first sample of x[0..n) that is not finite, or n. The first pass ORs an integer test over all
   samples, which the compiler vectorizes; only a span with a bad sample is searched. */
static uint32_t finite(const float *x, uint32_t n) {
  const uint32_t *bits = (const uint32_t *)x;
  uint32_t bad = 0;
  for (uint32_t i = 0; i < n; i++) bad |= (bits[i] & 0x7f800000u) == 0x7f800000u;
  if (bad)
    for (uint32_t i = 0; i < n; i++)
      if ((bits[i] & 0x7f800000u) == 0x7f800000u) return i;
  return n;
}

/* finite() over input[0..n) and over the store. */
DAP_EXPORT(chords_finite) uint32_t chords_finite(uint32_t n) { return finite(input_buf, n > BLOCK ? BLOCK : n); }
DAP_EXPORT(chords_store_finite) uint32_t chords_store_finite(void) { return finite(store, length); }

/* Starts a stream at the current rate: an empty store and a fresh resampler. */
DAP_EXPORT(chords_begin) void chords_begin(void) {
  if (!rate) return;
  dap_chord_resampler_reset(&resampler);
  length = 0;
}

/* Converts input[0..n) and appends what it completes to the store. Returns DAP_OK, DAP_E_ARGS for a non-finite
   sample (nothing is fed) or DAP_E_MEMORY. */
DAP_EXPORT(chords_push) int chords_push(uint32_t n) {
  if (!rate) return DAP_E_AGAIN;
  if (n > BLOCK) n = BLOCK;
  if (finite(input_buf, n) != n) return DAP_E_ARGS;
  if (!reserve(length + dap_chord_resampler_room(&resampler, n))) return DAP_E_MEMORY;
  length += dap_chord_resampler_push(&resampler, input_buf, n, store + length);
  return DAP_OK;
}

/* Ends the stream: appends the resampler's last outputs. Returns the store's length, or -1 without memory. */
DAP_EXPORT(chords_end) int chords_end(void) {
  if (!rate) return -1;
  if (!reserve(length + dap_chord_resampler_room(&resampler, 0))) return -1;
  length += dap_chord_resampler_finish(&resampler, store + length);
  return (int)length;
}

/* Sets the store to n samples at 22,050 Hz for the caller to write. Returns the store, or 0 without memory. */
DAP_EXPORT(chords_reserve) float *chords_reserve(uint32_t n) {
  if (!rate || !reserve(n)) return 0;
  length = n;
  return store;
}

static int span(uint32_t offset, uint32_t n) { return offset <= length && n <= length - offset; }

/* rank.py's silence test on store[offset..offset+n): empty, or max |x| < 1e-7 (compared in float32). */
DAP_EXPORT(chords_silent) int chords_silent(uint32_t offset, uint32_t n) {
  if (!span(offset, n) || !n) return 1;
  float top = 0.0f;
  for (uint32_t i = 0; i < n; i++) {
    float a = fabsf(store[offset + i]);
    top = a > top ? a : top;
  }
  return top < 1e-7f;
}

/* chords.py clip_bounds on store[offset..offset+n): writes info[0] start and info[1] stop, relative to offset. */
DAP_EXPORT(chords_bounds) int chords_bounds(uint32_t offset, uint32_t n) {
  if (!span(offset, n)) return DAP_E_ARGS;
  uint32_t start, stop;
  dap_chord_clip_bounds(store + offset, n, &start, &stop);
  info_buf[0] = start, info_buf[1] = stop;
  return DAP_OK;
}

/* chords.py analyze's slices of store[offset..offset+n), n >= 1, without their spectra: info [2..19). mode FIRST or
   POOLED. Returns a DAP_* status. */
static void write_slices(uint32_t count, uint32_t width, const uint32_t *starts, const float *rms, const double *weight);
DAP_EXPORT(chords_slices) int chords_slices(uint32_t offset, uint32_t n, int mode) {
  if (!ready || !span(offset, n) || (mode != FIRST && mode != POOLED) || !n) return DAP_E_ARGS;
  uint32_t width, starts[DAP_CHORD_SLICES];
  float rms[DAP_CHORD_SLICES];
  double weight[DAP_CHORD_SLICES];
  uint32_t count = dap_chord_slices(n, mode == POOLED, &width, starts);
  for (uint32_t i = 0; i < count; i++) rms[i] = dap_chord_rms(store + offset + starts[i], width);
  dap_chord_slice_weights(rms, count, weight);
  write_slices(count, width, starts, rms, weight);
  return DAP_OK;
}

static void write_slices(uint32_t count, uint32_t width, const uint32_t *starts, const float *rms, const double *weight) {
  info_buf[2] = count, info_buf[3] = width;
  for (uint32_t i = 0; i < DAP_CHORD_SLICES; i++) {
    info_buf[4 + i] = i < count ? starts[i] : 0;
    info_buf[9 + i] = i < count ? rms[i] : 0;
    info_buf[14 + i] = i < count ? weight[i] : 0;
  }
}

/* The evidences of store[offset..offset+n) in slots 0-2: mode SINGLE is chords.py spectral() on the whole span (any
   n, zero-padded below 4,096); FIRST and POOLED are analyze() with one or up to five slices (n >= 1). Returns a DAP_*
   status. */
DAP_EXPORT(chords_analyze) int chords_analyze(uint32_t offset, uint32_t n, int mode) {
  if (!ready || !span(offset, n) || mode < SINGLE || mode > POOLED || (mode != SINGLE && !n)) return DAP_E_ARGS;
  dap_chord_evidence out[DAP_CHORD_ENGINES];
  if (mode == SINGLE) {
    dap_chord_spectral_run(&spectral, store + offset, n, out);
    uint32_t zero = 0;
    float none = 0.0f;
    double one = 1.0;
    write_slices(1, n, &zero, &none, &one);
  } else {
    uint32_t width, starts[DAP_CHORD_SLICES];
    float rms[DAP_CHORD_SLICES];
    double weight[DAP_CHORD_SLICES];
    uint32_t count = dap_chord_analyze(&spectral, store + offset, n, mode == POOLED, out, &width, starts, rms, weight);
    write_slices(count, width, starts, rms, weight);
  }
  for (int e = 0; e < DAP_CHORD_ENGINES; e++)
    for (int p = 0; p < 12; p++) {
      evidence_buf[24 * e + p] = out[e].chroma[p];
      evidence_buf[24 * e + 12 + p] = out[e].bass[p];
    }
  return DAP_OK;
}

/* The Basic Pitch hook: folds `count` (1-5) slices of 88 note activations (MIDI 21-108, floored and frame-averaged as
   chords.py neural does) with their RMS (rounded to float32) into evidence slot 3, pooled like analyze(). Returns a
   DAP_* status. */
DAP_EXPORT(chords_fold) int chords_fold(uint32_t count) {
  if (!ready || count < 1 || count > DAP_CHORD_SLICES) return DAP_E_ARGS;
  dap_chord_evidence per[DAP_CHORD_SLICES], out;
  float rms[DAP_CHORD_SLICES];
  double weight[DAP_CHORD_SLICES];
  for (uint32_t i = 0; i < count; i++) {
    dap_chord_fold(activation_buf + i * NOTES, note_bass, FIRST_NOTE, NOTES, &per[i]);
    rms[i] = (float)activation_rms[i];
  }
  dap_chord_slice_weights(rms, count, weight);
  dap_chord_blend(per, weight, count, &out);
  uint32_t starts[DAP_CHORD_SLICES] = {0};
  write_slices(count, 0, starts, rms, weight);
  for (int p = 0; p < 12; p++) evidence_buf[72 + p] = out.chroma[p], evidence_buf[84 + p] = out.bass[p];
  return DAP_OK;
}

/* Decodes evidence slot `slot` (0-3): all 240 scores and the order of the first `palette` keys (24 or 240). Returns
   1 when the chroma holds pitch evidence (a nonzero bin), 0 when it is all zero, or DAP_E_ARGS. */
DAP_EXPORT(chords_decode) int chords_decode(uint32_t slot, uint32_t palette) {
  if (!ready || slot > 3 || (palette != DAP_CHORD_PALETTE_TRIADS && palette != DAP_CHORD_KEYS)) return DAP_E_ARGS;
  dap_chord_evidence e;
  int any = 0;
  for (int p = 0; p < 12; p++) {
    e.chroma[p] = evidence_buf[24 * slot + p], e.bass[p] = evidence_buf[24 * slot + 12 + p];
    any |= e.chroma[p] != 0.0;
  }
  dap_chord_scores(&decoder, &e, score_buf);
  dap_chord_order(score_buf, palette, order_buf);
  return any;
}
