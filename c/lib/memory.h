/* Vital's interpolating delay memory, ported from Vital (vendor/vital/src/synthesis/lookups/memory.h, MemoryTemplate,
   Memory and StereoMemory, Copyright 2013-2019 Matt Tytel, GPL-3.0-or-later). The delay, reverb and comb filter
   ports read their past samples through it.

   One struct is one channel: Vital's Memory (4 lanes) and StereoMemory (2 lanes) run the same arithmetic per lane on a
   shared write offset, so a port keeps one per channel and pushes them together. The buffer is caller-owned, 2 * size
   floats with size a power of two (dap_lib_memory_size): every sample is written twice, size apart, so the four
   values a read needs are always contiguous. get(past) is Catmull-Rom interpolation `past` samples before the newest
   sample, for past in [2, size - 3]; the interpolation offset follows the NEON build (utils.h): the integer part
   truncates. VERIFIED: tests/lib/helpers.test.ts matches get() against Vital's Memory on recorded noise across the
   whole range of past, and read and clear (with get() next to the cleared range), bit for bit. */
#ifndef DAP_LIB_MEMORY_H
#define DAP_LIB_MEMORY_H

#include "utils.h"

#define DAP_LIB_MEMORY_MIN_PERIOD 2.0f
#define DAP_LIB_MEMORY_EXTRA_VALUES 3u

typedef struct {
  float *buffer; /* 2 * size floats */
  uint32_t size, bitmask, offset;
} dap_lib_memory;

/* The power of two Vital allocates for a request of `size` samples (computed in float, like Vital). VERIFIED
   (tests/lib/helpers.test.ts, sizes 2^k - 1, 2^k, 2^k + 1 for k <= 24 and 1,000 sizes up to 300,000): at least
   `size`, except 2^k + 1 for k = 21 to 23, which gets only 2^k. */
DAP_INLINE uint32_t dap_lib_memory_size(int32_t size) { return (uint32_t)dap_lib_next_power_of_two((float)size); }

/* Floats the caller provides for a memory of dap_lib_memory_size(size). */
DAP_INLINE uint32_t dap_lib_memory_floats(int32_t size) { return 2u * dap_lib_memory_size(size); }

DAP_INLINE void dap_lib_memory_clear_all(dap_lib_memory *m) {
  for (uint32_t i = 0; i < 2u * m->size; ++i) m->buffer[i] = 0.0f;
}

/* buffer holds dap_lib_memory_floats(size) floats. */
DAP_INLINE void dap_lib_memory_init(dap_lib_memory *m, float *buffer, int32_t size) {
  m->buffer = buffer;
  m->size = dap_lib_memory_size(size);
  m->bitmask = m->size - 1u;
  m->offset = 0;
  dap_lib_memory_clear_all(m);
}

DAP_INLINE void dap_lib_memory_push(dap_lib_memory *m, float sample) {
  m->offset = (m->offset + 1u) & m->bitmask;
  m->buffer[m->offset] = sample;
  m->buffer[m->offset + m->size] = sample;
}

/* Vital's clearMemory: zeroes the num + 3 samples before the write position through 3 after it, and the first 3
   values of the mirror half (not the mirror of the cleared range). */
DAP_INLINE void dap_lib_memory_clear(dap_lib_memory *m, int32_t num) {
  uint32_t start = (m->offset - (uint32_t)(num + (int32_t)DAP_LIB_MEMORY_EXTRA_VALUES)) & m->bitmask;
  uint32_t end = (m->offset + DAP_LIB_MEMORY_EXTRA_VALUES) & m->bitmask;
  for (uint32_t i = start; i != end; i = (i + 1u) & m->bitmask) m->buffer[i] = 0.0f;
  m->buffer[end] = 0.0f;
  for (uint32_t i = 0; i < DAP_LIB_MEMORY_EXTRA_VALUES; ++i) m->buffer[m->size + i] = 0.0f;
}

/* Vital's readSamples: the num samples from newest - offset - num to newest - offset - 1, oldest first (the newest
   sample itself is never part of the read). */
DAP_INLINE void dap_lib_memory_read(const dap_lib_memory *m, float *output, int32_t num, int32_t offset) {
  uint32_t start = (m->offset - (uint32_t)num - (uint32_t)offset) & m->bitmask;
  for (int32_t i = 0; i < num; ++i) output[i] = m->buffer[((uint32_t)i + start) & m->bitmask];
}

DAP_INLINE uint32_t dap_lib_memory_max_period(const dap_lib_memory *m) {
  return m->size - DAP_LIB_MEMORY_EXTRA_VALUES;
}

/* The signal `past` samples before the newest one (an integer past reads that sample exactly), for past in
   [2, size - 3]. */
DAP_INLINE float dap_lib_memory_get(const dap_lib_memory *m, float past) {
  int32_t past_index = dap_lib_to_int(past);
  float t = dap_lib_to_float(past_index) - past + 1.0f;
  float w[4];
  dap_lib_catmull_weights(t, w);
  uint32_t index = (m->offset - (uint32_t)past_index - 2u) & m->bitmask;
  return dap_lib_weighted_sum(w, m->buffer + index);
}

#endif
