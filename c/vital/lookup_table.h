/* Vital's one-dimensional lookup table with Catmull-Rom interpolation, ported from Vital
   (vendor/vital/src/synthesis/lookups/lookup_table.h, OneDimLookup, Copyright 2013-2019 Matt Tytel, GPL-3.0-or-later).
   Vital's filters read their coefficients from such tables instead of calling tan() per sample; a port must read the
   same table the same way to compute the same coefficients.

   The table holds resolution + 4 values of f at x = scale (i - 1) / (resolution - 1), i = 0 .. resolution + 3, and a
   lookup at x interpolates around index x * resolution / scale. The two spacings differ by 1 / resolution, as in
   Vital. The table lives in caller-owned memory (dap_vital_lookup_floats(resolution) floats), filled once.
   Indexing follows the NEON build (utils.h): the index truncates, and an x of -scale / resolution or below reads the
   table's end, because Vital clamps the index with an unsigned minimum. VERIFIED: tests/vital/helpers.test.ts
   reads Vital's recorded one-pole coefficient table through this lookup and matches Vital's lookups bit for bit, on
   ratios from -0.01 to 1. */
#ifndef DAP_VITAL_LOOKUP_TABLE_H
#define DAP_VITAL_LOOKUP_TABLE_H

#include "utils.h"

typedef struct {
  const float *table;
  float scale; /* resolution / x range */
  uint32_t resolution;
} dap_vital_lookup;

DAP_INLINE uint32_t dap_vital_lookup_floats(uint32_t resolution) { return resolution + 4u; }

/* Fills table (dap_vital_lookup_floats(resolution) floats) with function at Vital's points. */
DAP_INLINE void dap_vital_lookup_fill(float *table, uint32_t resolution, float scale, float (*function)(float)) {
  for (uint32_t i = 0; i < resolution + 4u; ++i) {
    float t = ((float)i - 1.0f) / ((float)resolution - 1.0f);
    table[i] = function(t * scale);
  }
}

/* Reads a filled table, computed by dap_vital_lookup_fill or recorded elsewhere. */
DAP_INLINE void dap_vital_lookup_init(dap_vital_lookup *l, const float *table, uint32_t resolution, float scale) {
  l->table = table;
  l->scale = (float)resolution / scale;
  l->resolution = resolution;
}

DAP_INLINE float dap_vital_lookup_cubic(const dap_vital_lookup *l, float value) {
  float boost = value * l->scale;
  uint32_t index = (uint32_t)dap_vital_to_int(boost);
  index = index < l->resolution ? index : l->resolution; /* poly_int::min/max on NEON compare unsigned */
  float t = boost - dap_vital_to_float((int32_t)index);
  float w[4];
  dap_vital_catmull_weights(t, w);
  return dap_vital_weighted_sum(w, l->table + index);
}

#endif
