/* Second-order state-variable filter, linear trapezoidal integration (A. Simper, "Linear Trap Optimised SVF", Cytomic
   2013). Every response is out = m0*x + m1*band + m2*low, so all eight modes share one branch-free loop. The responses
   equal the bilinear transforms of the RBJ Audio EQ Cookbook prototypes; unlike a direct-form biquad the state stays
   well conditioned at low cutoffs and under per-sample modulation. VERIFIED: tests/filters/filters.test.ts finds all eight
   modes within 2e-4 of the cookbook's complex response. */
#ifndef DAP_TRAPEZOIDAL_SVF_H
#define DAP_TRAPEZOIDAL_SVF_H

#include "../dap.h"

enum {
  DAP_TRAPEZOIDAL_SVF_LOWPASS = 0,
  DAP_TRAPEZOIDAL_SVF_HIGHPASS = 1,
  DAP_TRAPEZOIDAL_SVF_BANDPASS = 2, /* constant 0 dB peak gain */
  DAP_TRAPEZOIDAL_SVF_NOTCH = 3,
  DAP_TRAPEZOIDAL_SVF_ALLPASS = 4,
  DAP_TRAPEZOIDAL_SVF_BELL = 5,
  DAP_TRAPEZOIDAL_SVF_LOWSHELF = 6,
  DAP_TRAPEZOIDAL_SVF_HIGHSHELF = 7,
};
enum { DAP_TRAPEZOIDAL_SVF_MODE = 0, DAP_TRAPEZOIDAL_SVF_CUTOFF = 1, DAP_TRAPEZOIDAL_SVF_Q = 2, DAP_TRAPEZOIDAL_SVF_GAIN = 3, DAP_TRAPEZOIDAL_SVF_PARAMS = 4 };

typedef struct {
  float sample_rate, cutoff, q, gain_db;
  uint32_t mode;
  float a1, a2, a3, m0, m1, m2;
  float ic1, ic2;
} dap_trapezoidal_svf;

/* Coefficients in double: tan near Nyquist and A^2 - 1 near 0 dB lose digits in float. */
DAP_INLINE void dap_trapezoidal_svf_update(dap_trapezoidal_svf *f) {
  double a = pow(10.0, f->gain_db / 40.0);
  double g = dap_prewarp(f->cutoff, f->sample_rate);
  double k = 1.0 / f->q;
  double m0 = 0.0, m1 = 0.0, m2 = 0.0;
  switch (f->mode) {
    case DAP_TRAPEZOIDAL_SVF_LOWPASS: m2 = 1.0; break;
    case DAP_TRAPEZOIDAL_SVF_HIGHPASS: m0 = 1.0; m1 = -k; m2 = -1.0; break;
    case DAP_TRAPEZOIDAL_SVF_BANDPASS: m1 = k; break;
    case DAP_TRAPEZOIDAL_SVF_NOTCH: m0 = 1.0; m1 = -k; break;
    case DAP_TRAPEZOIDAL_SVF_ALLPASS: m0 = 1.0; m1 = -2.0 * k; break;
    case DAP_TRAPEZOIDAL_SVF_BELL: k = 1.0 / (f->q * a); m0 = 1.0; m1 = k * (a * a - 1.0); break;
    case DAP_TRAPEZOIDAL_SVF_LOWSHELF: g /= sqrt(a); m0 = 1.0; m1 = k * (a - 1.0); m2 = a * a - 1.0; break;
    default: g *= sqrt(a); m0 = a * a; m1 = k * (1.0 - a) * a; m2 = 1.0 - a * a; break; /* high shelf */
  }
  double a1 = 1.0 / (1.0 + g * (g + k));
  f->a1 = (float)a1;
  f->a2 = (float)(g * a1);
  f->a3 = (float)(g * g * a1);
  f->m0 = (float)m0;
  f->m1 = (float)m1;
  f->m2 = (float)m2;
}

DAP_INLINE void dap_trapezoidal_svf_set(dap_trapezoidal_svf *f, uint32_t param, float value) {
  switch (param) {
    case DAP_TRAPEZOIDAL_SVF_MODE: f->mode = (uint32_t)dap_clamp(value + 0.5f, 0.0f, (float)DAP_TRAPEZOIDAL_SVF_HIGHSHELF); break;
    case DAP_TRAPEZOIDAL_SVF_CUTOFF: f->cutoff = value; break; /* dap_prewarp clamps */
    case DAP_TRAPEZOIDAL_SVF_Q: f->q = dap_clamp(value, 0.025f, 40.0f); break;
    case DAP_TRAPEZOIDAL_SVF_GAIN: f->gain_db = dap_clamp(value, -48.0f, 48.0f); break;
    default: return;
  }
  dap_trapezoidal_svf_update(f);
}

DAP_INLINE void dap_trapezoidal_svf_reset(dap_trapezoidal_svf *f) { f->ic1 = f->ic2 = 0.0f; }

DAP_INLINE void dap_trapezoidal_svf_init(dap_trapezoidal_svf *f, float sample_rate) {
  f->sample_rate = sample_rate;
  f->cutoff = 1000.0f;
  f->q = 0.70710678f;
  f->gain_db = 0.0f;
  f->mode = DAP_TRAPEZOIDAL_SVF_LOWPASS;
  dap_trapezoidal_svf_reset(f);
  dap_trapezoidal_svf_update(f);
}

DAP_INLINE float dap_trapezoidal_svf_tick(dap_trapezoidal_svf *f, float x) {
  float v3 = x - f->ic2;
  float v1 = f->a1 * f->ic1 + f->a2 * v3;
  float v2 = f->ic2 + f->a2 * f->ic1 + f->a3 * v3;
  f->ic1 = 2.0f * v1 - f->ic1;
  f->ic2 = 2.0f * v2 - f->ic2;
  return f->m0 * x + f->m1 * v1 + f->m2 * v2;
}

DAP_INLINE void dap_trapezoidal_svf_process(dap_trapezoidal_svf *f, const float *in, float *out, uint32_t n) {
  dap_trapezoidal_svf s = *f;
  for (uint32_t i = 0; i < n; i++) out[i] = dap_trapezoidal_svf_tick(&s, in[i]);
  f->ic1 = dap_flush(s.ic1);
  f->ic2 = dap_flush(s.ic2);
}

#endif
