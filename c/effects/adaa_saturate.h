/* Memoryless saturation with first-order antiderivative antialiasing (Parker, Zavalishin, Le Bivic, "Reducing the
   aliasing of nonlinear waveshaping using continuous-time convolution", DAFx 2016). Each output is the mean of the
   curve f over the straight line between two consecutive inputs, (F(x[n]) - F(x[n-1])) / (x[n] - x[n-1]) with F the
   antiderivative of f. That costs one F per sample and adds half a sample of delay. The difference quotient runs in
   double, because in float it cancels to noise when consecutive inputs are close. VERIFIED: tests/effects/adaa_saturate.test.ts
   finds over 20 dB fewer aliases below the fundamental at +18 dB drive (observed 27 to 29 dB).

   Output and mix: out = mix * output * y + (1 - mix) * x, with y the curve's output and x the input. Drive raises the
   level, so `output` (dB, -24 to +24, default 0) trims the saturated signal back; `mix` (0 to 1, default 1) blends it
   with the input for parallel saturation. Why the trim acts on the saturated signal only, not on the blend: it is
   there to undo the drive's gain, so it leaves the input's level alone, and a saturated signal trimmed to the input's
   level blends at the balance `mix` says. Mix 1 at output 0 dB runs the curve alone, in the loops that ran before
   these parameters; mix 0 copies the input bit for bit while the curve's state keeps following it, so raising the mix
   later continues without a step. A change applies from its event's sample, without a glide, as drive's does.

   Why the dry path is the plain input, not delayed by the half sample the curve adds: half a sample at frequency f is a
   phase lag of pi f / fs, at most 90 degrees at Nyquist, so the two paths never cancel (a notch needs 180 degrees, at
   fs); aligning the dry as the curve's small-signal path, (x[n] + x[n-1]) / 2, would put that path's treble loss on the
   dry too. Measured once (2026-12-06, a 1e-4 impulse through this module at mix 1, tanh at drive 0 and +12 dB with the
   drive divided out, each dry path added in double): mix 0.5 gives -3.17 dB at 15 kHz and -5.23 dB at 20 kHz with the
   plain dry, 1.0 and 1.2 dB under the in-phase sum of the two paths' magnitudes, and -5.11 and -11.74 dB with the
   averaged dry, the curve's own loss; with the cubic curve -1.84 and -4.71 dB against -3.17 and -9.80 dB. A 15 kHz
   sine at 0.5 with +12 dB drive and -12 dB output blends to a fundamental of -10.06 dBFS with the plain dry and
   -12.57 dBFS with the averaged one. A first-order Thiran allpass (a = 1/3) would delay the dry by half a sample at a
   flat magnitude and gain 0.9 dB at 15 kHz and 0.7 dB at 20 kHz (computed), but mix 0 would no longer be the input.
   VERIFIED: tests/effects/adaa_saturate.test.ts checks that a small impulse at mix 0.5 gives 0.75 then 0.25, that the
   response measures -3.17 and -5.23 dB at 15 and 20 kHz and falls monotonically, never below -6.03 dB, to Nyquist;
   that mix 0 passes the input bit for bit and mix 0.5 averages input and saturated signal (observed difference 0);
   that output +6 dB scales the saturated signal by 10^(6/20) within 1e-6 (observed 1.2e-7); and that raising the mix
   from 0 continues as if the mix had been 1 throughout, bit for bit.
   VERIFIED (scripts/ab.mjs, 2026-12-06): against HEAD 413b400, compiled in tmp/ from `git archive` with the clang
   command of `make wasm`, the output is bit-identical at the defaults and at drive 18 dB with each shape. */
#ifndef DAP_ADAA_SATURATE_H
#define DAP_ADAA_SATURATE_H

#include "../dap.h"

enum { DAP_ADAA_SATURATE_TANH = 0, DAP_ADAA_SATURATE_HARD = 1, DAP_ADAA_SATURATE_CUBIC = 2 };
enum {
  DAP_ADAA_SATURATE_SHAPE = 0,
  DAP_ADAA_SATURATE_DRIVE = 1,  /* dB */
  DAP_ADAA_SATURATE_OUTPUT = 2, /* dB, gain on the saturated signal */
  DAP_ADAA_SATURATE_MIX = 3,    /* 0 input only, 1 saturated only */
  DAP_ADAA_SATURATE_PARAMS = 4
};

typedef struct {
  uint32_t shape;
  float drive;   /* linear input gain */
  float output;  /* linear gain on the curve's output */
  float mix;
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

/* F under the given shape. */
DAP_INLINE double dap_adaa_saturate_F(uint32_t shape, double x) {
  return shape == DAP_ADAA_SATURATE_TANH ? dap_adaa_saturate_tanh_F(x)
       : shape == DAP_ADAA_SATURATE_HARD ? dap_adaa_saturate_hard_F(x)
                                         : dap_adaa_saturate_cubic_F(x);
}

DAP_INLINE void dap_adaa_saturate_reset(dap_adaa_saturate *s) {
  s->x1 = 0.0;
  s->f1 = dap_adaa_saturate_F(s->shape, 0.0);
}

/* A shape change keeps x1 and recomputes F(x1) under the new curve, so the next difference quotient stays valid. */
DAP_INLINE void dap_adaa_saturate_set(dap_adaa_saturate *s, uint32_t param, float value) {
  if (param == DAP_ADAA_SATURATE_SHAPE) {
    s->shape = (uint32_t)dap_clamp(value + 0.5f, 0.0f, (float)DAP_ADAA_SATURATE_CUBIC);
    s->f1 = dap_adaa_saturate_F(s->shape, s->x1);
  } else if (param == DAP_ADAA_SATURATE_DRIVE) {
    s->drive = powf(10.0f, dap_clamp(value, -24.0f, 48.0f) / 20.0f);
  } else if (param == DAP_ADAA_SATURATE_OUTPUT) {
    s->output = powf(10.0f, dap_clamp(value, -24.0f, 24.0f) / 20.0f); /* 0 dB gives exactly 1 */
  } else if (param == DAP_ADAA_SATURATE_MIX) {
    s->mix = dap_clamp(value, 0.0f, 1.0f);
  }
}

DAP_INLINE void dap_adaa_saturate_init(dap_adaa_saturate *s, float sample_rate) {
  (void)sample_rate; /* memoryless curve: the signature matches the other cores */
  s->shape = DAP_ADAA_SATURATE_TANH;
  s->drive = 1.0f;
  s->output = 1.0f;
  s->mix = 1.0f;
  dap_adaa_saturate_reset(s);
}

/* The blend, for mix below 1 or an output trim: mix * output * curve + (1 - mix) * input. At mix 0 the input alone;
   the curve's state is only the last scaled input and its F, so setting it from the block's last sample leaves it
   where running the curve would have, and raising the mix later continues without a step. Each sample reads its input
   before writing its output, so in may equal out. A function of its own, out of line, so that
   dap_adaa_saturate_process keeps the loops it had before these parameters. */
static inline __attribute__((noinline)) void dap_adaa_saturate_blend(dap_adaa_saturate *s, const float *in, float *out,
                                                                      uint32_t n) {
  if (s->mix == 0.0f) {
    if (n) {
      s->x1 = (double)s->drive * (double)in[n - 1];
      s->f1 = dap_adaa_saturate_F(s->shape, s->x1);
    }
    for (uint32_t i = 0; i < n; i++) out[i] = in[i];
    return;
  }
  dap_adaa_saturate t = *s;
  const float wet = t.mix * t.output, dry = 1.0f - t.mix;
  if (t.shape == DAP_ADAA_SATURATE_TANH)
    for (uint32_t i = 0; i < n; i++) {
      float x = in[i];
      out[i] = wet * dap_adaa_saturate_tick_tanh(&t, x) + dry * x;
    }
  else if (t.shape == DAP_ADAA_SATURATE_HARD)
    for (uint32_t i = 0; i < n; i++) {
      float x = in[i];
      out[i] = wet * dap_adaa_saturate_tick_hard(&t, x) + dry * x;
    }
  else
    for (uint32_t i = 0; i < n; i++) {
      float x = in[i];
      out[i] = wet * dap_adaa_saturate_tick_cubic(&t, x) + dry * x;
    }
  *s = t;
}

/* Mix 1 at output 0 dB: the curve alone. */
DAP_INLINE void dap_adaa_saturate_process(dap_adaa_saturate *s, const float *in, float *out, uint32_t n) {
  if (s->mix != 1.0f || s->output != 1.0f) {
    dap_adaa_saturate_blend(s, in, out, n);
    return;
  }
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
