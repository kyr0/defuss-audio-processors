/* Polyphase IIR halfband filters for upsampling and downsampling by 2, and cascades of them for 4x and 8x, after
   Laurent de Soras' HIIR library (http://ldesoras.free.fr/prod.html; mirror https://github.com/unevens/hiir,
   PolyphaseIir2Designer.h, Upsampler2xFpuTpl.hpp, Downsampler2xFpuTpl.hpp, StageProcFpu.hpp; WTFPL 2).

   Structure (PolyphaseIir2Designer.h): H(z) = (A0(z^2) + z^-1 A1(z^2)) / 2, with A0 a chain of allpasses
   (a + z^-2)/(1 + a z^-2) on the coefficients a0, a2, a4, ... and A1 on a1, a3, ... Each allpass runs at the low rate,
   y = (x - y1) a + x1 (StageProcFpu), one multiply per coefficient. The upsampler feeds the input to both paths and
   emits A0's output, then A1's (2 H applied to the zero-stuffed input); the downsampler feeds the later sample of a
   pair to A0, the earlier to A1, and averages the two outputs ((H x) at every odd high-rate sample). Coefficients
   alternate between the paths in one array, as in HIIR.

   Design (PolyphaseIir2Designer::compute_coefs_spec_order_tbw, ported to C): `n` coefficients (filter order 2n + 1)
   and a transition bandwidth `transition` in (0, 1/2) of the high rate: the passband ends at (1/4 - transition) and
   the stopband starts at (1/4 + transition) times the high rate. The stopband attenuation in dB is
   dap_halfband_attenuation(n, transition) (compute_atten_from_order_tbw). The power-complementary structure keeps the
   passband ripple at about the square of the stopband's. ipowp(q, m) becomes exp(m log q) and
   pow(x, 1/4) sqrt(sqrt(x)), so the module imports no pow.

   Why IIR rather than FIR halfbands: equal stopband rejection at a fraction of the multiplies and without the FIR's
   latency of half its length; the price is phase distortion near the band edge and a fractional group delay.

   Cascades (dap_oversampler): stage s (1-based) runs between 2^(s-1) and 2^s times the base rate fs and keeps the
   passband 0 to 0.45 fs (19.8 kHz at 44.1 kHz, 21.6 kHz at 48 kHz), so its transition is 1/4 - 0.45 / 2^s: 0.025,
   0.1375 and 0.19375. Coefficient counts 9, 5 and 4 give 97.6, 100.7 and 98.2 dB of stopband attenuation by the
   design formula. Upsampling runs stage 1, 2, 3; downsampling stage 3, 2, 1, each with its own state. Group delay at
   DC: a path delays by 2 (1 - a)/(1 + a) high-rate samples per coefficient (HIIR's compute_group_delay at f = 0), A1
   by 1 more; H by the mean of its paths, d_s. Upsampling then delays by d_s high-rate samples and downsampling by
   d_s - 1, because it keeps the odd sample of each pair: (2 d_s - 1) / 2^s base samples per stage, so up plus down
   delays 3.114 base samples at 2x, 4.356 at 4x and 4.881 at 8x. No integer latency: the delay is phase.
   VERIFIED: tests/lib/halfband.test.ts finds the design function within 1e-14 of an independent double-precision port
   of HIIR's procedure; the three stages, with float coefficients, within 1e-6 dB of unity to 0.45 fs and within
   0.5 dB of the formula's attenuation from 0.55 fs; the cascades by 2, 4 and 8 within 2e-6 of a double-precision
   polyphase model on noise, each lane independent; and the DC group delays above from the measured phase slope.

   Channels: the filters run four lanes of clang's generic vector type at once (Wasm SIMD128 under -msimd128). For one
   or two channels, dap_oversampler_up2 and down2 put both paths of a halfband in one vector (path 0 in lanes 0-1,
   path 1 in lanes 2-3, coefficient pairs in `pair`) and hand over the oversampled samples two per vector: half the
   vector operations, and every lane computes what the four-lane path computes for its channel. The *_n variants take
   the coefficient count as an argument, so a caller with a constant stage count gets unrolled chains.
   VERIFIED: tests/effects/clipper.test.ts renders six channels (a four-lane group and a packed pair) and each channel
   alone (packed), equal bit for bit at 2x, 4x and 8x. */
#ifndef DAP_LIB_HALFBAND_H
#define DAP_LIB_HALFBAND_H

#include "../dap.h"

#ifndef DAP_V4
#define DAP_V4
/* Four float lanes; lane l of every operation computes what the scalar code computes for that lane. */
typedef float dap_v4 __attribute__((__vector_size__(16), __aligned__(16)));
typedef int32_t dap_v4i __attribute__((__vector_size__(16), __aligned__(16)));
/* dap_flush per lane: magnitudes below 1e-20 become +0, and so does anything not finite (NaN fails every compare), so
   one NaN or infinite input sample cannot leave a recursive state broken for good; finite states keep their bits. */
DAP_INLINE dap_v4 dap_v4_flush(dap_v4 v) {
  dap_v4i keep = ((v >= 1e-20f) & (v <= 3.40282347e38f)) | ((v <= -1e-20f) & (v >= -3.40282347e38f));
  return (dap_v4)((dap_v4i)v & keep);
}
#endif

#define DAP_HALFBAND_MAX_COEFS 12u
#define DAP_OVERSAMPLER_MAX_STAGES 3u

/* HIIR's compute_transition_param: k and q of the elliptic design for `transition`. */
DAP_INLINE void dap_halfband_transition(double transition, double *k, double *q) {
  double kk = tan((1.0 - transition * 2.0) * DAP_PI / 4.0);
  kk *= kk;
  double kksqrt = sqrt(sqrt(1.0 - kk * kk));
  double e = 0.5 * (1.0 - kksqrt) / (1.0 + kksqrt), e2 = e * e, e4 = e2 * e2;
  *k = kk;
  *q = e * (1.0 + e4 * (2.0 + e4 * (15.0 + 150.0 * e4)));
}

/* Stopband attenuation in dB of an n-coefficient design (compute_atten_from_order_tbw). */
DAP_INLINE double dap_halfband_attenuation(uint32_t n, double transition) {
  double k, q;
  dap_halfband_transition(transition, &k, &q);
  double a = 4.0 * exp((double)(2 * n + 1) * 0.5 * log(q));
  return -10.0 * log10(a / (1.0 + a));
}

/* compute_coefs_spec_order_tbw: n coefficients for `transition` into coefs[0 .. n). */
DAP_INLINE void dap_halfband_design(double *coefs, uint32_t n, double transition) {
  double k, q;
  dap_halfband_transition(transition, &k, &q);
  int order = 2 * (int)n + 1;
  double log_q = log(q);
  for (int index = 0; index < (int)n; index++) {
    int c = index + 1;
    double num = 0.0, den = 0.0, term;
    int i = 0, sign = 1;
    do { /* compute_acc_num */
      term = exp((double)(i * (i + 1)) * log_q) * sin((double)((i * 2 + 1) * c) * DAP_PI / order) * sign;
      num += term;
      sign = -sign;
      i++;
    } while (fabs(term) > 1e-100);
    i = 1;
    sign = -1;
    do { /* compute_acc_den */
      term = exp((double)(i * i) * log_q) * cos((double)(i * 2 * c) * DAP_PI / order) * sign;
      den += term;
      sign = -sign;
      i++;
    } while (fabs(term) > 1e-100);
    double ww = num * sqrt(sqrt(q)) / (den + 0.5), wwsq = ww * ww;
    double x = sqrt((1.0 - wwsq * k) * (1.0 - wwsq / k)) / (1.0 + wwsq);
    coefs[index] = (1.0 - x) / (1.0 + x);
  }
}

typedef struct {
  uint32_t n;
  float coef[DAP_HALFBAND_MAX_COEFS];
  dap_v4 pair[(DAP_HALFBAND_MAX_COEFS + 1) / 2]; /* {a_2j, a_2j, a_2j+1, a_2j+1}; a lone last a_n-1 in all lanes */
  dap_v4 x[DAP_HALFBAND_MAX_COEFS], y[DAP_HALFBAND_MAX_COEFS]; /* each allpass's last input and output */
} dap_halfband;

DAP_INLINE void dap_halfband_reset(dap_halfband *h) {
  for (uint32_t i = 0; i < DAP_HALFBAND_MAX_COEFS; i++) h->x[i] = h->y[i] = (dap_v4){ 0.0f, 0.0f, 0.0f, 0.0f };
}

/* n <= DAP_HALFBAND_MAX_COEFS coefficients from dap_halfband_design, rounded to float as HIIR's float filters do. */
DAP_INLINE void dap_halfband_init(dap_halfband *h, const double *coefs, uint32_t n) {
  h->n = n < DAP_HALFBAND_MAX_COEFS ? n : DAP_HALFBAND_MAX_COEFS;
  for (uint32_t i = 0; i < h->n; i++) h->coef[i] = (float)coefs[i];
  for (uint32_t j = 0; 2 * j < h->n; j++) {
    float a = h->coef[2 * j], b = 2 * j + 1 < h->n ? h->coef[2 * j + 1] : a;
    h->pair[j] = (dap_v4){ a, a, b, b };
  }
  dap_halfband_reset(h);
}

/* Both paths, one allpass per coefficient: path 0 on even indices, path 1 on odd. n is h->n; a constant n lets the
   compiler unroll the chain. */
DAP_INLINE void dap_halfband_paths_n(dap_halfband *h, dap_v4 *p0, dap_v4 *p1, uint32_t n) {
  dap_v4 s0 = *p0, s1 = *p1;
  uint32_t i = 0;
  for (; i + 1 < n; i += 2) {
    dap_v4 t0 = (s0 - h->y[i]) * h->coef[i] + h->x[i];
    dap_v4 t1 = (s1 - h->y[i + 1]) * h->coef[i + 1] + h->x[i + 1];
    h->x[i] = s0;
    h->x[i + 1] = s1;
    h->y[i] = s0 = t0;
    h->y[i + 1] = s1 = t1;
  }
  if (i < n) { /* odd count: the last coefficient is path 0's */
    dap_v4 t0 = (s0 - h->y[i]) * h->coef[i] + h->x[i];
    h->x[i] = s0;
    h->y[i] = s0 = t0;
  }
  *p0 = s0;
  *p1 = s1;
}
DAP_INLINE void dap_halfband_paths(dap_halfband *h, dap_v4 *p0, dap_v4 *p1) { dap_halfband_paths_n(h, p0, p1, h->n); }

/* One input sample, two output samples, out[0] first in time (Upsampler2xFpuTpl::process_sample). */
DAP_INLINE void dap_halfband_up_n(dap_halfband *h, dap_v4 in, dap_v4 *out, uint32_t n) {
  dap_v4 even = in, odd = in;
  dap_halfband_paths_n(h, &even, &odd, n);
  out[0] = even;
  out[1] = odd;
}
DAP_INLINE void dap_halfband_up(dap_halfband *h, dap_v4 in, dap_v4 *out) { dap_halfband_up_n(h, in, out, h->n); }

/* Two input samples, in[0] first in time, one output sample (Downsampler2xFpuTpl::process_sample). */
DAP_INLINE dap_v4 dap_halfband_down_n(dap_halfband *h, const dap_v4 *in, uint32_t n) {
  dap_v4 s0 = in[1], s1 = in[0];
  dap_halfband_paths_n(h, &s0, &s1, n);
  return 0.5f * (s0 + s1);
}
DAP_INLINE dap_v4 dap_halfband_down(dap_halfband *h, const dap_v4 *in) { return dap_halfband_down_n(h, in, h->n); }

/* Two channels, both paths in one vector: s = {path 0 lanes 0-1, path 1 lanes 2-3}, the state of coefficient pair j
   in x[j] and y[j]. Each lane does what dap_halfband_paths_n does for its channel and path, bit for bit. */
DAP_INLINE dap_v4 dap_halfband_paths2(dap_halfband *h, dap_v4 s, uint32_t n) {
  uint32_t j = 0;
  for (; 2 * j + 1 < n; j++) {
    dap_v4 t = (s - h->y[j]) * h->pair[j] + h->x[j];
    h->x[j] = s;
    h->y[j] = s = t;
  }
  if (2 * j < n) { /* odd count: the last coefficient is path 0's; path 1 passes */
    dap_v4 t = (s - h->y[j]) * h->pair[j] + h->x[j];
    h->x[j] = s;
    h->y[j] = t;
    s = __builtin_shufflevector(t, s, 0, 1, 6, 7);
  }
  return s;
}

/* Denormal guard for the recursive state, once per block. */
DAP_INLINE void dap_halfband_flush(dap_halfband *h) {
  for (uint32_t i = 0; i < h->n; i++) {
    h->x[i] = dap_v4_flush(h->x[i]);
    h->y[i] = dap_v4_flush(h->y[i]);
  }
}

/* Upsampling and downsampling by 2^stages, stages 0 to 3, for a processor that runs a nonlinearity in between. */
typedef struct {
  uint32_t stages;
  dap_halfband up[DAP_OVERSAMPLER_MAX_STAGES], down[DAP_OVERSAMPLER_MAX_STAGES];
} dap_oversampler;

static const uint32_t dap_oversampler_coefs[DAP_OVERSAMPLER_MAX_STAGES] = { 9u, 5u, 4u };

/* Transition of stage s (0-based): the passband ends at 0.45 of the base rate. */
DAP_INLINE double dap_oversampler_transition(uint32_t s) { return 0.25 - 0.45 / (double)(2u << s); }

DAP_INLINE void dap_oversampler_reset(dap_oversampler *o) {
  for (uint32_t s = 0; s < DAP_OVERSAMPLER_MAX_STAGES; s++) {
    dap_halfband_reset(&o->up[s]);
    dap_halfband_reset(&o->down[s]);
  }
}

/* Designs all three stages; `stages` (0 to 3) selects how many run. */
DAP_INLINE void dap_oversampler_init(dap_oversampler *o, uint32_t stages) {
  for (uint32_t s = 0; s < DAP_OVERSAMPLER_MAX_STAGES; s++) {
    double c[DAP_HALFBAND_MAX_COEFS];
    dap_halfband_design(c, dap_oversampler_coefs[s], dap_oversampler_transition(s));
    dap_halfband_init(&o->up[s], c, dap_oversampler_coefs[s]);
    dap_halfband_init(&o->down[s], c, dap_oversampler_coefs[s]);
  }
  o->stages = stages < DAP_OVERSAMPLER_MAX_STAGES ? stages : DAP_OVERSAMPLER_MAX_STAGES;
}

/* One base-rate sample in, 2^stages samples out in out[], first in time first. With a constant `stages` the stages'
   coefficient counts are constants too (o->up[s].n is dap_oversampler_coefs[s]), so every chain unrolls. */
DAP_INLINE void dap_oversampler_up_n(dap_oversampler *o, dap_v4 in, dap_v4 *out, uint32_t stages) {
  dap_v4 low[1u << (DAP_OVERSAMPLER_MAX_STAGES - 1)];
  out[0] = in;
  uint32_t n = 1;
  for (uint32_t s = 0; s < stages; s++, n *= 2) {
    for (uint32_t i = 0; i < n; i++) low[i] = out[i];
    for (uint32_t i = 0; i < n; i++) dap_halfband_up_n(&o->up[s], low[i], &out[2 * i], dap_oversampler_coefs[s]);
  }
}
DAP_INLINE void dap_oversampler_up(dap_oversampler *o, dap_v4 in, dap_v4 *out) {
  dap_oversampler_up_n(o, in, out, o->stages);
}

/* 2^stages samples in (destroyed), one base-rate sample out. */
DAP_INLINE dap_v4 dap_oversampler_down_n(dap_oversampler *o, dap_v4 *in, uint32_t stages) {
  uint32_t n = 1u << stages;
  for (uint32_t s = stages; s-- > 0; n /= 2)
    for (uint32_t i = 0; i < n / 2; i++) in[i] = dap_halfband_down_n(&o->down[s], &in[2 * i], dap_oversampler_coefs[s]);
  return in[0];
}
DAP_INLINE dap_v4 dap_oversampler_down(dap_oversampler *o, dap_v4 *in) {
  return dap_oversampler_down_n(o, in, o->stages);
}

/* Two channels (lanes 0-1 of `in`) up by 2^stages, stages 1 to 3, into 2^(stages - 1) pairs {earlier, later} (lanes 0-1
   and 2-3), first in time first: dap_oversampler_up_n's samples, both paths of each halfband in one vector. */
DAP_INLINE void dap_oversampler_up2(dap_oversampler *o, dap_v4 in, dap_v4 *pairs, uint32_t stages) {
  dap_v4 v[1u << (DAP_OVERSAMPLER_MAX_STAGES - 1)];
  v[0] = __builtin_shufflevector(in, in, 0, 1, 0, 1);
  uint32_t m = 1;
  for (uint32_t s = 0; s < stages; s++) {
    for (uint32_t i = 0; i < m; i++) pairs[i] = dap_halfband_paths2(&o->up[s], v[i], dap_oversampler_coefs[s]);
    if (s + 1 < stages) {
      for (uint32_t i = m; i-- > 0;) {
        v[2 * i + 1] = __builtin_shufflevector(pairs[i], pairs[i], 2, 3, 2, 3);
        v[2 * i] = __builtin_shufflevector(pairs[i], pairs[i], 0, 1, 0, 1);
      }
      m *= 2;
    }
  }
}

/* 2^(stages - 1) pairs in (destroyed), as dap_oversampler_up2 gives them, one base-rate sample out in lanes 0-1. */
DAP_INLINE dap_v4 dap_oversampler_down2(dap_oversampler *o, dap_v4 *pairs, uint32_t stages) {
  uint32_t m = 1u << (stages - 1);
  dap_v4 r[1u << (DAP_OVERSAMPLER_MAX_STAGES - 1)];
  for (uint32_t s = stages; s-- > 0;) {
    for (uint32_t i = 0; i < m; i++) { /* path 0 takes the later sample of a pair, path 1 the earlier */
      dap_v4 t = dap_halfband_paths2(&o->down[s], __builtin_shufflevector(pairs[i], pairs[i], 2, 3, 0, 1),
                                     dap_oversampler_coefs[s]);
      r[i] = 0.5f * (t + __builtin_shufflevector(t, t, 2, 3, 0, 1));
    }
    if (s > 0) {
      m /= 2;
      for (uint32_t i = 0; i < m; i++) pairs[i] = __builtin_shufflevector(r[2 * i], r[2 * i + 1], 0, 1, 4, 5);
    }
  }
  return r[0];
}

DAP_INLINE void dap_oversampler_flush(dap_oversampler *o) {
  for (uint32_t s = 0; s < o->stages; s++) {
    dap_halfband_flush(&o->up[s]);
    dap_halfband_flush(&o->down[s]);
  }
}

#endif
