/* Memoryless saturation with first-order antiderivative antialiasing (Parker, Zavalishin, Le Bivic, "Reducing the
   aliasing of nonlinear waveshaping using continuous-time convolution", DAFx 2016). Each output is the mean of the
   curve f over the straight line between two consecutive inputs, (F(x[n]) - F(x[n-1])) / (x[n] - x[n-1]) with F the
   antiderivative of f. That costs one F per sample and adds half a sample of delay. The difference quotient runs in
   double, because in float it cancels to noise when consecutive inputs are close. VERIFIED: tests/effects/adaa_saturate.test.ts
   finds over 20 dB fewer aliases below the fundamental at +18 dB drive (observed 27 to 29 dB). */
#ifndef DAP_ADAA_SATURATE_H
#define DAP_ADAA_SATURATE_H

#include "../dap.h"

enum { DAP_ADAA_SATURATE_TANH = 0, DAP_ADAA_SATURATE_HARD = 1, DAP_ADAA_SATURATE_CUBIC = 2 };
enum { DAP_ADAA_SATURATE_SHAPE = 0, DAP_ADAA_SATURATE_DRIVE = 1, DAP_ADAA_SATURATE_PARAMS = 2 };

typedef struct {
  uint32_t shape;
  float drive;   /* linear input gain */
  double x1, f1; /* previous scaled input and F(previous) */
} dap_adaa_saturate;

/* tanh: f = tanh x, F = log cosh x = |x| + log1p(exp(-2|x|)) - log 2, which never overflows. */
DAP_INLINE double dap_adaa_saturate_tanh_f(double x) { return tanh(x); }
DAP_INLINE double dap_adaa_saturate_tanh_F(double x) {
  double a = fabs(x);
  return a + log1p(exp(-2.0 * a)) - 0.69314718055994530942;
}
/* hard clip to [-1, 1]. */
DAP_INLINE double dap_adaa_saturate_hard_f(double x) { return x < -1.0 ? -1.0 : (x > 1.0 ? 1.0 : x); }
DAP_INLINE double dap_adaa_saturate_hard_F(double x) {
  double a = fabs(x);
  return a <= 1.0 ? 0.5 * x * x : a - 0.5;
}
/* cubic soft clip: 1.5x - 0.5x^3 inside [-1, 1] (slope 0 at the knee), +-1 outside. */
DAP_INLINE double dap_adaa_saturate_cubic_f(double x) {
  return x < -1.0 ? -1.0 : (x > 1.0 ? 1.0 : x * (1.5 - 0.5 * x * x));
}
DAP_INLINE double dap_adaa_saturate_cubic_F(double x) {
  double a = fabs(x), x2 = x * x;
  return a <= 1.0 ? x2 * (0.75 - 0.125 * x2) : a - 0.375;
}

#define DAP_ADAA_SATURATE_EPS 1e-6

#define DAP_ADAA_SATURATE_TICK(NAME)                                                                   \
  DAP_INLINE float dap_adaa_saturate_tick_##NAME(dap_adaa_saturate *s, float in) {                          \
    double x = (double)s->drive * (double)in, d = x - s->x1, fx = dap_adaa_saturate_##NAME##_F(x);     \
    double y = fabs(d) > DAP_ADAA_SATURATE_EPS ? (fx - s->f1) / d : dap_adaa_saturate_##NAME##_f(0.5 * (x + s->x1)); \
    s->x1 = x;                                                                                    \
    s->f1 = fx;                                                                                   \
    return (float)y;                                                                              \
  }
DAP_ADAA_SATURATE_TICK(tanh)
DAP_ADAA_SATURATE_TICK(hard)
DAP_ADAA_SATURATE_TICK(cubic)
#undef DAP_ADAA_SATURATE_TICK

DAP_INLINE void dap_adaa_saturate_reset(dap_adaa_saturate *s) {
  s->x1 = 0.0;
  s->f1 = s->shape == DAP_ADAA_SATURATE_TANH ? dap_adaa_saturate_tanh_F(0.0)
        : s->shape == DAP_ADAA_SATURATE_HARD ? dap_adaa_saturate_hard_F(0.0)
                                        : dap_adaa_saturate_cubic_F(0.0);
}

/* A shape change keeps x1 and recomputes F(x1) under the new curve, so the next difference quotient stays valid. */
DAP_INLINE void dap_adaa_saturate_set(dap_adaa_saturate *s, uint32_t param, float value) {
  if (param == DAP_ADAA_SATURATE_SHAPE) {
    double x1 = s->x1;
    s->shape = (uint32_t)dap_clamp(value + 0.5f, 0.0f, (float)DAP_ADAA_SATURATE_CUBIC);
    s->f1 = s->shape == DAP_ADAA_SATURATE_TANH ? dap_adaa_saturate_tanh_F(x1)
          : s->shape == DAP_ADAA_SATURATE_HARD ? dap_adaa_saturate_hard_F(x1)
                                          : dap_adaa_saturate_cubic_F(x1);
  } else if (param == DAP_ADAA_SATURATE_DRIVE) {
    s->drive = powf(10.0f, dap_clamp(value, -24.0f, 48.0f) / 20.0f);
  }
}

DAP_INLINE void dap_adaa_saturate_init(dap_adaa_saturate *s, float sample_rate) {
  (void)sample_rate; /* memoryless curve: the signature matches the other cores */
  s->shape = DAP_ADAA_SATURATE_TANH;
  s->drive = 1.0f;
  dap_adaa_saturate_reset(s);
}

DAP_INLINE void dap_adaa_saturate_process(dap_adaa_saturate *s, const float *in, float *out, uint32_t n) {
  dap_adaa_saturate t = *s;
  if (t.shape == DAP_ADAA_SATURATE_TANH)
    for (uint32_t i = 0; i < n; i++) out[i] = dap_adaa_saturate_tick_tanh(&t, in[i]);
  else if (t.shape == DAP_ADAA_SATURATE_HARD)
    for (uint32_t i = 0; i < n; i++) out[i] = dap_adaa_saturate_tick_hard(&t, in[i]);
  else
    for (uint32_t i = 0; i < n; i++) out[i] = dap_adaa_saturate_tick_cubic(&t, in[i]);
  *s = t;
}

#endif
