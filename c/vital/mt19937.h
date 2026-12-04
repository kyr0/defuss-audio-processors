/* Vital's random numbers, ported from Vital (vendor/vital/src/synthesis/framework/utils.h, utils::RandomGenerator,
   Copyright 2013-2019 Matt Tytel, GPL-3.0-or-later). RandomGenerator draws from std::mt19937 through
   std::uniform_real_distribution<float>; this file computes the same numbers as the libc++ build that the oracle
   records (Apple clang, tools/vital-oracle):
   - the 32-bit Mersenne Twister MT19937 (Matsumoto and Nishimura, 1998) with the standard seeding;
   - generate_canonical<float, 24>: one 32-bit draw u, converted to float (rounded to nearest) and divided by 2^32, so
     values from 2^32 - 128 up round to 1.0f, as in libc++;
   - uniform_real_distribution: (max - min) * canonical + min, in float.
   Vital seeds each generator from a process-wide counter (RandomGenerator::next_seed_); a port picks its seed and the
   oracle sets the counter to match. A port that needs another generator of Vital's (polyNext, polyVoiceNext) calls
   next() in Vital's lane order.
   VERIFIED: tests/producers/sample_source.test.ts matches the random start positions Vital draws with seed 0, sample
   for sample (case random_start). */
#ifndef DAP_VITAL_MT19937_H
#define DAP_VITAL_MT19937_H

#include "utils.h"

#define DAP_VITAL_MT19937_N 624u
#define DAP_VITAL_MT19937_M 397u

typedef struct {
  uint32_t mt[DAP_VITAL_MT19937_N];
  uint32_t index;
  float min, max;
} dap_vital_random_generator;

DAP_INLINE void dap_vital_random_seed(dap_vital_random_generator *g, uint32_t seed) {
  g->mt[0] = seed;
  for (uint32_t i = 1; i < DAP_VITAL_MT19937_N; i++) g->mt[i] = 1812433253u * (g->mt[i - 1] ^ (g->mt[i - 1] >> 30)) + i;
  g->index = DAP_VITAL_MT19937_N;
}

/* RandomGenerator(min, max) with engine_(seed). */
DAP_INLINE void dap_vital_random_init(dap_vital_random_generator *g, float min, float max, uint32_t seed) {
  g->min = min;
  g->max = max;
  dap_vital_random_seed(g, seed);
}

DAP_INLINE uint32_t dap_vital_mt19937_next(dap_vital_random_generator *g) {
  if (g->index >= DAP_VITAL_MT19937_N) {
    for (uint32_t i = 0; i < DAP_VITAL_MT19937_N; i++) {
      uint32_t y = (g->mt[i] & 0x80000000u) | (g->mt[(i + 1) % DAP_VITAL_MT19937_N] & 0x7fffffffu);
      g->mt[i] = g->mt[(i + DAP_VITAL_MT19937_M) % DAP_VITAL_MT19937_N] ^ (y >> 1) ^ ((y & 1u) ? 0x9908b0dfu : 0u);
    }
    g->index = 0;
  }
  uint32_t y = g->mt[g->index++];
  y ^= y >> 11;
  y ^= (y << 7) & 0x9d2c5680u;
  y ^= (y << 15) & 0xefc60000u;
  return y ^ (y >> 18);
}

/* RandomGenerator::next(): uniform in [min, max] (max itself is reachable, see above). */
DAP_INLINE float dap_vital_random_next(dap_vital_random_generator *g) {
  float canonical = (float)dap_vital_mt19937_next(g) / 4294967296.0f;
  return (g->max - g->min) * canonical + g->min;
}

#endif
