/* DC blocker, ported from Vital (vendor/vital/src/synthesis/filters/dc_filter.cpp, Copyright 2013-2019 Matt Tytel,
   GPL-3.0-or-later): y[n] = x[n] - x[n-1] + c y[n-1] with c = 1 - 1 / sample_rate. The pole sits 1 / sample_rate inside
   the unit circle, so the time constant is one second (0.15% longer at 48 kHz, from rounding c to float32) and the
   corner about 0.16 Hz at every sample rate. A one-pole
   highpass (filters/onepole_filter) would do the same job with a corner to set; this one has none, so it can stay in a
   signal path without a parameter. VERIFIED: tests/filters/dc_filter.test.ts matches Vital's output sample for sample
   on a step, noise and an impulse (tests/fixtures/filters/dc_filter). */
#ifndef DAP_DC_FILTER_H
#define DAP_DC_FILTER_H

#include "../dap.h"

enum { DAP_DC_FILTER_PARAMS = 0 };

typedef struct {
  float coefficient, past_in, past_out;
} dap_dc_filter;

DAP_INLINE void dap_dc_filter_reset(dap_dc_filter *s) { s->past_in = s->past_out = 0.0f; }

DAP_INLINE void dap_dc_filter_init(dap_dc_filter *s, float sample_rate) {
  s->coefficient = 1.0f - 1.0f / sample_rate;
  dap_dc_filter_reset(s);
}

DAP_INLINE void dap_dc_filter_set(dap_dc_filter *s, uint32_t param, float value) { (void)s, (void)param, (void)value; }

/* Vital's order of operations, (x - past_in) + past_out * c, so the output matches it bit for bit. */
DAP_INLINE float dap_dc_filter_tick(dap_dc_filter *s, float x) {
  float y = (x - s->past_in) + s->past_out * s->coefficient;
  s->past_in = x;
  s->past_out = dap_flush(y);
  return y;
}

DAP_INLINE void dap_dc_filter_process(dap_dc_filter *s, const float *in, float *out, uint32_t frames) {
  dap_dc_filter st = *s;
  for (uint32_t i = 0; i < frames; i++) out[i] = dap_dc_filter_tick(&st, in[i]);
  *s = st;
}

#endif
