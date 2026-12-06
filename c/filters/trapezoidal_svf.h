/* Second-order state-variable filter, linear trapezoidal integration (A. Simper, "Linear Trap Optimised SVF", Cytomic
   2013). Every response is out = m0*x + m1*band + m2*low, so all eight modes share one branch-free loop. The responses
   equal the bilinear transforms of the RBJ Audio EQ Cookbook prototypes; unlike a direct-form biquad the state stays
   well conditioned at low cutoffs and under per-sample modulation. VERIFIED: tests/filters/filters.test.ts finds all eight
   modes within 2e-4 of the cookbook's complex response. */
#ifndef DAP_TRAPEZOIDAL_SVF_H
#define DAP_TRAPEZOIDAL_SVF_H

#include "../dap.h"
#include "../lib/smooth.h"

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

/* Stores a parameter without recomputing the coefficients; returns whether it is one. */
DAP_INLINE int dap_trapezoidal_svf_store(dap_trapezoidal_svf *f, uint32_t param, float value) {
  switch (param) {
    case DAP_TRAPEZOIDAL_SVF_MODE: f->mode = (uint32_t)dap_clamp(value + 0.5f, 0.0f, (float)DAP_TRAPEZOIDAL_SVF_HIGHSHELF); break;
    case DAP_TRAPEZOIDAL_SVF_CUTOFF: f->cutoff = value; break; /* dap_prewarp clamps */
    case DAP_TRAPEZOIDAL_SVF_Q: f->q = dap_clamp(value, 0.025f, 40.0f); break;
    case DAP_TRAPEZOIDAL_SVF_GAIN: f->gain_db = dap_clamp(value, -48.0f, 48.0f); break;
    default: return 0;
  }
  return 1;
}

DAP_INLINE void dap_trapezoidal_svf_set(dap_trapezoidal_svf *f, uint32_t param, float value) {
  if (dap_trapezoidal_svf_store(f, param, value)) dap_trapezoidal_svf_update(f);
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

/* ---- the module's glide: cutoff and Q in octaves, gain in dB, one set of smoothers for all channels ----
   Each of the three glides toward a new value as a one-pole of DAP_SMOOTH_SECONDS (c/lib/smooth.h), so a jump of a
   knob or an automation sweeps the response over about 10 ms instead of stepping it (a cutoff jump from 1 kHz to
   15 kHz stepped the output: click score 253, a Q jump 6.2; tests/click.ts). Why these domains: octaves make a cutoff
   sweep even in pitch and a Q sweep even over its three decades (0.025 to 40), and dB is how a gain is heard. While
   any of them glides, the coefficients follow per sample, computed once for all channels by
   dap_trapezoidal_svf_update in double (a pow and a tan each); a parameter that has landed enters as set, so once all
   three have landed the coefficients are those an unsmoothed set computes, bit for bit, and a constant setting renders
   as before. The mode is an enumeration: it switches at once. Why per-sample coefficients rather than a glide of the
   coefficients themselves: the SVF stays stable under any per-sample modulation of g and k (Simper 2013), and a glide
   of the parameters keeps the sweep even, where interpolated coefficients would move unevenly in frequency.
   VERIFIED (2026-12-06): the module renders bit for bit what 5c848f2 renders with the defaults and every parameter held
   at non-default values (each mode), 1, 2 and 5 channels, no events (Object.is per sample, 60 renders). Click scores
   (jump from the default to 25% / 75% of the range, the worse): cutoff 252.95 -> 1.09, q 6.24 -> 1.10, gain 0.99 ->
   0.99; tests/filters/filters.test.ts holds all three below 3 and follows a bell whose cutoff, Q and gain jump at once
   with a double-precision model of the glides within 1e-4 (measured 1.7e-6).
   VERIFIED (2026-12-06, scripts/ab.mjs, Apple M5 Max, 30 interleaved rounds, median ns per sample, Node 26.13.1 / Bun
   1.4.3, stereo): held 3.63 -> 3.57 / 3.44 -> 3.39; while gliding (a jump every 50 ms) 8.8 / 9.7 ns per channel-sample
   for the cutoff, 11.6 / 10.8 for the gain of a bell, the double-precision update per sample. */
typedef struct {
  dap_trapezoidal_svf target; /* the parameters as set and their coefficients; its state is unused */
  dap_smooth cutoff, q, gain; /* log2 Hz (clamped), log2 Q, dB */
} dap_trapezoidal_svf_glide;

DAP_INLINE void dap_trapezoidal_svf_glide_init(dap_trapezoidal_svf_glide *g, float sample_rate) {
  dap_trapezoidal_svf_init(&g->target, sample_rate);
  float a = dap_smooth_coefficient(DAP_SMOOTH_SECONDS, sample_rate);
  dap_smooth_init(&g->cutoff, log2f(dap_hz(g->target.cutoff, 1.0f, 20000.0f, sample_rate)), a, 1e-4f);
  dap_smooth_init(&g->q, log2f(g->target.q), a, 1e-4f);
  dap_smooth_init(&g->gain, g->target.gain_db, a, 1e-3f);
}

DAP_INLINE int dap_trapezoidal_svf_glide_moving(const dap_trapezoidal_svf_glide *g) {
  return dap_smooth_moving(&g->cutoff) | dap_smooth_moving(&g->q) | dap_smooth_moving(&g->gain);
}

/* A new parameter value; returns 1 if the module must set it on its cores at once (nothing glides), 0 if it glides. */
DAP_INLINE int dap_trapezoidal_svf_glide_set(dap_trapezoidal_svf_glide *g, uint32_t param, float value) {
  dap_trapezoidal_svf *t = &g->target;
  dap_trapezoidal_svf_set(t, param, value);
  if (param == DAP_TRAPEZOIDAL_SVF_CUTOFF)
    dap_smooth_set(&g->cutoff, log2f(dap_hz(t->cutoff, 1.0f, 20000.0f, t->sample_rate)));
  else if (param == DAP_TRAPEZOIDAL_SVF_Q) dap_smooth_set(&g->q, log2f(t->q));
  else if (param == DAP_TRAPEZOIDAL_SVF_GAIN) dap_smooth_set(&g->gain, t->gain_db);
  return !dap_trapezoidal_svf_glide_moving(g);
}

DAP_INLINE void dap_trapezoidal_svf_glide_reset(dap_trapezoidal_svf_glide *g) {
  dap_smooth_reset(&g->cutoff);
  dap_smooth_reset(&g->q);
  dap_smooth_reset(&g->gain);
}

/* The coefficients of the next n samples, a1 a2 a3 m0 m1 m2 in c[0 .. 6n) sample by sample. */
DAP_INLINE void dap_trapezoidal_svf_glide_run(dap_trapezoidal_svf_glide *g, float *c, uint32_t n) {
  dap_trapezoidal_svf f = g->target;
  for (uint32_t i = 0; i < n; i++, c += 6) {
    float cutoff = dap_smooth_next(&g->cutoff), q = dap_smooth_next(&g->q), gain = dap_smooth_next(&g->gain);
    f.cutoff = dap_smooth_moving(&g->cutoff) ? exp2f(cutoff) : g->target.cutoff;
    f.q = dap_smooth_moving(&g->q) ? exp2f(q) : g->target.q;
    f.gain_db = gain; /* a landed gain is the target itself */
    dap_trapezoidal_svf_update(&f);
    c[0] = f.a1, c[1] = f.a2, c[2] = f.a3, c[3] = f.m0, c[4] = f.m1, c[5] = f.m2;
  }
}

/* dap_trapezoidal_svf_process with per-sample coefficients from dap_trapezoidal_svf_glide_run; the core keeps the
   last set. */
DAP_INLINE void dap_trapezoidal_svf_process_glide(dap_trapezoidal_svf *f, const float *in, float *out, const float *c,
                                                  uint32_t n) {
  dap_trapezoidal_svf s = *f;
  for (uint32_t i = 0; i < n; i++, c += 6) {
    s.a1 = c[0], s.a2 = c[1], s.a3 = c[2], s.m0 = c[3], s.m1 = c[4], s.m2 = c[5];
    out[i] = dap_trapezoidal_svf_tick(&s, in[i]);
  }
  s.ic1 = dap_flush(s.ic1);
  s.ic2 = dap_flush(s.ic2);
  *f = s;
}

#endif
