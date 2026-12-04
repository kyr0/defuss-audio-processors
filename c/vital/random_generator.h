/* Vital's random numbers, ported from Vital (vendor/vital/src/synthesis/framework/utils.h, utils::RandomGenerator,
   Copyright 2013-2019 Matt Tytel, GPL-3.0-or-later). Vital draws from std::mt19937 through
   std::uniform_real_distribution<float>(min, max). The C++ standard fixes the Mersenne Twister's sequence, but not the
   distribution: this file computes it as libc++ does (generate_canonical<float, 24> on one 32-bit draw, then
   (max - min) * canonical + min, two roundings), because the oracle (tools/vital-oracle) links libc++ and records
   that. canonical = float(u) / 2^32 rounds u to 24 bits, so it reaches 1.0 for u >= 2^32 - 128, and next() then
   returns max; libc++ does the same. UNKNOWN: whether libstdc++ or MSVC's library, which other Vital builds link,
   compute the same floats.

   Seeding: Vital seeds each generator with a process-wide counter in construction order (utils.cpp next_seed_,
   starting at 0), so a module's seed depends on how many generators Vital built before it. A port takes the seed
   as a parameter instead; seed 0 is the first generator Vital builds.

   Why a hand-written MT19937: the cores are C (no <random>), and the Wasm modules import nothing, so no host RNG.
   VERIFIED: tests/modulators/random_generator.test.ts finds the C++ standard's check value (the 10,000th draw of a
   default-seeded mt19937 is 4123659995) and next() equal to (max - min) * float(u) / 2^32 + min on 1,000 draws; the
   random_lfo and trigger_random tests match Vital's draws bit for bit, and tests/producers/sample_source.test.ts
   matches the random start positions Vital draws. */
#ifndef DAP_VITAL_RANDOM_GENERATOR_H
#define DAP_VITAL_RANDOM_GENERATOR_H

#include "utils.h"

#define DAP_VITAL_MT_N 624u
#define DAP_VITAL_MT_M 397u

typedef struct {
  uint32_t mt[DAP_VITAL_MT_N];
  uint32_t index; /* next word of mt to temper; DAP_VITAL_MT_N means the block must be regenerated */
  float min, max;
} dap_vital_random_generator;

/* mersenne_twister_engine::seed(value) for mt19937. */
DAP_INLINE void dap_vital_random_seed(dap_vital_random_generator *g, uint32_t seed) {
  g->mt[0] = seed;
  for (uint32_t i = 1; i < DAP_VITAL_MT_N; i++) g->mt[i] = 1812433253u * (g->mt[i - 1] ^ (g->mt[i - 1] >> 30)) + i;
  g->index = DAP_VITAL_MT_N;
}

DAP_INLINE void dap_vital_random_init(dap_vital_random_generator *g, float min, float max, uint32_t seed) {
  g->min = min;
  g->max = max;
  dap_vital_random_seed(g, seed);
}

/* One 32-bit mt19937 output. Regenerating all 624 words at once gives the same sequence as libc++'s word-by-word
   update, because word i reads words i + 1 and i + 397 in the same order either way. */
DAP_INLINE uint32_t dap_vital_mt19937(dap_vital_random_generator *g) {
  if (g->index >= DAP_VITAL_MT_N) {
    for (uint32_t i = 0; i < DAP_VITAL_MT_N; i++) {
      uint32_t y = (g->mt[i] & 0x80000000u) | (g->mt[(i + 1) % DAP_VITAL_MT_N] & 0x7fffffffu);
      g->mt[i] = g->mt[(i + DAP_VITAL_MT_M) % DAP_VITAL_MT_N] ^ (y >> 1) ^ ((y & 1u) ? 0x9908b0dfu : 0u);
    }
    g->index = 0;
  }
  uint32_t y = g->mt[g->index++];
  y ^= y >> 11;
  y ^= (y << 7) & 0x9d2c5680u;
  y ^= (y << 15) & 0xefc60000u;
  return y ^ (y >> 18);
}

/* RandomGenerator::next(): uniform in [min, max] as libc++'s uniform_real_distribution<float> computes it. */
DAP_INLINE float dap_vital_random_next(dap_vital_random_generator *g) {
  float canonical = (float)dap_vital_mt19937(g) / 4294967296.0f;
  return (g->max - g->min) * canonical + g->min;
}

#endif
