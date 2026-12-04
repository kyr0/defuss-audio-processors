/* First-order lowpass or highpass, topology-preserving transform (Zavalishin, "The Art of VA Filter Design", ch. 3).
   The response is the bilinear transform of 1/(1+s) prewarped at the cutoff, so it stays exact up to Nyquist and
   modulation never destabilizes it. VERIFIED: tests/filters/filters.test.ts matches the bilinear prototype within 1e-4 of the
   complex response. */
#ifndef DAP_ONEPOLE_FILTER_H
#define DAP_ONEPOLE_FILTER_H

#include "../dap.h"

enum { DAP_ONEPOLE_FILTER_LOWPASS = 0, DAP_ONEPOLE_FILTER_HIGHPASS = 1 };
enum { DAP_ONEPOLE_FILTER_MODE = 0, DAP_ONEPOLE_FILTER_CUTOFF = 1, DAP_ONEPOLE_FILTER_PARAMS = 2 };

typedef struct {
  float sample_rate;
  float g; /* G = g / (1 + g), g = tan(pi fc / fs) */
  float s; /* integrator state */
  uint32_t mode;
} dap_onepole_filter;

DAP_INLINE void dap_onepole_filter_cutoff(dap_onepole_filter *f, float hz) {
  double g = dap_prewarp(hz, f->sample_rate);
  f->g = (float)(g / (1.0 + g));
}

DAP_INLINE void dap_onepole_filter_set(dap_onepole_filter *f, uint32_t param, float value) {
  if (param == DAP_ONEPOLE_FILTER_MODE) f->mode = value >= 0.5f ? DAP_ONEPOLE_FILTER_HIGHPASS : DAP_ONEPOLE_FILTER_LOWPASS;
  else if (param == DAP_ONEPOLE_FILTER_CUTOFF) dap_onepole_filter_cutoff(f, value);
}

DAP_INLINE void dap_onepole_filter_reset(dap_onepole_filter *f) { f->s = 0.0f; }

DAP_INLINE void dap_onepole_filter_init(dap_onepole_filter *f, float sample_rate) {
  f->sample_rate = sample_rate;
  f->mode = DAP_ONEPOLE_FILTER_LOWPASS;
  f->s = 0.0f;
  dap_onepole_filter_cutoff(f, 1000.0f);
}

DAP_INLINE float dap_onepole_filter_lowpass(dap_onepole_filter *f, float x) {
  float v = (x - f->s) * f->g;
  float y = v + f->s;
  f->s = y + v;
  return y;
}

DAP_INLINE float dap_onepole_filter_highpass(dap_onepole_filter *f, float x) { return x - dap_onepole_filter_lowpass(f, x); }

/* The mode test sits outside the loops and the state lives in a local copy, so each loop compiles to straight-line
   register code. */
DAP_INLINE void dap_onepole_filter_process(dap_onepole_filter *f, const float *in, float *out, uint32_t n) {
  dap_onepole_filter s = *f;
  if (s.mode == DAP_ONEPOLE_FILTER_HIGHPASS)
    for (uint32_t i = 0; i < n; i++) out[i] = dap_onepole_filter_highpass(&s, in[i]);
  else
    for (uint32_t i = 0; i < n; i++) out[i] = dap_onepole_filter_lowpass(&s, in[i]);
  f->s = dap_flush(s.s);
}

#endif
