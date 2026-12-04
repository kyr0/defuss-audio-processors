/* YIN pitch detector (de Cheveigne and Kawahara, JASA 111(4), 2002) whose difference function comes from the FFT
   core (c/analysis/fft.h). Every `hop` samples it analyzes the latest n samples (n a power of two) and holds two outputs until
   the next analysis: the frequency in Hz and the confidence 1 - d'(tau), where d' is the cumulative mean normalized
   difference at the chosen lag.

   Difference function. With the largest lag T = ceil(sample_rate / fmin) (at most n/2) and the fixed comparison
   window W = n - T, YIN needs d(tau) = sum_{j<W} (x[j] - x[j+tau])^2 = e0 + e(tau) - 2 r(tau) for tau <= T, where e0
   and e(tau) are the energies of x[0, W) and x[tau, tau+W) and r(tau) = sum_{j<W} x[j] x[j+tau]. Convolving x with
   its first W samples reversed, h[k] = x[W-1-k] zero-padded to n, puts r(tau) at index W-1+tau; those indices never
   wrap, so a circular convolution of length n is enough: two forward real FFTs and one inverse. The energies come from
   double-precision prefix sums. The direct alternative (DAP_YIN_DIRECT=1) sums the squared differences lag by lag in
   f32x4 and stops at the first accepted dip; scripts/yin-ab.mjs times the two.

   Choice of lag. The first lag in [tau_min, T] whose d' falls below `threshold`, followed down to its local minimum;
   without one, the lag of the smallest d'. A parabola through d' at the lag and its neighbors refines it when the lag
   is a local minimum. The frequency is 0 Hz when d is 0 at every lag (a silent or constant window).
   VERIFIED: tests/analysis/yin.test.ts checks tones, harmonic tones, silence, hop timing and the agreement of both difference
   functions with a double-precision YIN. */
#ifndef DAP_YIN_H
#define DAP_YIN_H

#include <string.h>
#include "../dap.h"
#include "fft.h"

enum { DAP_YIN_FMIN, DAP_YIN_FMAX, DAP_YIN_THRESHOLD, DAP_YIN_HOP, DAP_YIN_PARAMS };

#ifndef DAP_YIN_DIRECT
#define DAP_YIN_DIRECT 0
#endif

typedef struct {
  dap_fft fft;
  float *ring;    /* the last n input samples; `write` is the oldest */
  float *x;       /* the analysis window, oldest sample first; the FFT path turns it into the correlation */
  float *h;       /* the first W samples reversed, zero padded */
  double *energy; /* energy[k] = sum of x[j]^2 for j < k */
  float *cmndf;   /* d'(tau), tau <= n/2 */
  float sample_rate, fmin, fmax, threshold;
  uint32_t n, write, count, hop;
  float frequency, confidence; /* held until the next analysis */
} dap_yin;

/* Window length for `window` seconds: the power of two nearest above, at least 64 samples; window is clamped to
   [0, 0.5] s. */
DAP_INLINE uint32_t dap_yin_size(float sample_rate, float window) {
  uint32_t n = (uint32_t)(dap_clamp(window, 0.0f, 0.5f) * sample_rate + 0.5f);
  return dap_pow2(n > 64 ? n : 64);
}

DAP_INLINE size_t dap_yin_align(size_t bytes) { return (bytes + 15u) & ~(size_t)15u; }

/* Bytes of memory a detector with window n needs. */
DAP_INLINE size_t dap_yin_bytes(uint32_t n) {
  return dap_yin_align(dap_fft_bytes(n)) + 3 * dap_yin_align(n * sizeof(float)) +
         dap_yin_align((n + 1) * sizeof(double)) + dap_yin_align((n / 2 + 1) * sizeof(float));
}

DAP_INLINE void dap_yin_reset(dap_yin *s) {
  memset(s->ring, 0, s->n * sizeof(float));
  s->write = s->count = 0;
  s->frequency = s->confidence = 0.0f;
}

DAP_INLINE void dap_yin_set(dap_yin *s, uint32_t param, float value) {
  switch (param) {
    case DAP_YIN_FMIN: s->fmin = dap_clamp(value, 20.0f, 20000.0f); break;
    case DAP_YIN_FMAX: s->fmax = dap_clamp(value, 20.0f, 20000.0f); break;
    case DAP_YIN_THRESHOLD: s->threshold = dap_clamp(value, 0.0f, 1.0f); break;
    case DAP_YIN_HOP:
      s->hop = (uint32_t)(dap_clamp(value, 0.001f, 1.0f) * s->sample_rate + 0.5f);
      if (s->hop < 1) s->hop = 1;
      break;
  }
}

/* n: a power of two >= 64 (dap_yin_size); memory: dap_yin_bytes(n) bytes, 16-byte aligned. Returns 0 or -1. */
DAP_INLINE int dap_yin_init(dap_yin *s, float sample_rate, uint32_t n, void *memory) {
  char *p = (char *)memory;
  if (n < 64 || (n & (n - 1)) || dap_fft_init(&s->fft, n, p)) return -1;
  p += dap_yin_align(dap_fft_bytes(n));
  s->ring = (float *)p, p += dap_yin_align(n * sizeof(float));
  s->x = (float *)p, p += dap_yin_align(n * sizeof(float));
  s->h = (float *)p, p += dap_yin_align(n * sizeof(float));
  s->energy = (double *)p, p += dap_yin_align((n + 1) * sizeof(double));
  s->cmndf = (float *)p;
  s->n = n;
  s->sample_rate = sample_rate;
  dap_yin_set(s, DAP_YIN_FMIN, 60.0f);
  dap_yin_set(s, DAP_YIN_FMAX, 2000.0f);
  dap_yin_set(s, DAP_YIN_THRESHOLD, 0.1f);
  dap_yin_set(s, DAP_YIN_HOP, 0.01f);
  dap_yin_reset(s);
  return 0;
}

/* d'(tau) from d(tau) and the running sum of d(1..tau). */
DAP_INLINE float dap_yin_cmndf(double d, double sum, uint32_t tau) { return sum > 0.0 ? (float)(d * tau / sum) : 1.0f; }

/* True when the lag before tau is the first accepted dip: below the threshold, and tau does not go lower. */
DAP_INLINE int dap_yin_dip(const float *cm, uint32_t tau, uint32_t tau_min, float threshold) {
  return tau - 1 >= tau_min && cm[tau - 1] < threshold && cm[tau] >= cm[tau - 1];
}

#if DAP_YIN_DIRECT
typedef float dap_yin_f4 __attribute__((vector_size(16), aligned(4)));

/* sum_{j<w} (x[j] - x[j+tau])^2 in four f32x4 accumulators. */
DAP_INLINE float dap_yin_direct(const float *x, uint32_t w, uint32_t tau) {
  dap_yin_f4 a0 = {0}, a1 = {0}, a2 = {0}, a3 = {0};
  const float *y = x + tau;
  uint32_t j = 0;
  for (; j + 16 <= w; j += 16) {
    dap_yin_f4 d0 = *(const dap_yin_f4 *)(x + j) - *(const dap_yin_f4 *)(y + j);
    dap_yin_f4 d1 = *(const dap_yin_f4 *)(x + j + 4) - *(const dap_yin_f4 *)(y + j + 4);
    dap_yin_f4 d2 = *(const dap_yin_f4 *)(x + j + 8) - *(const dap_yin_f4 *)(y + j + 8);
    dap_yin_f4 d3 = *(const dap_yin_f4 *)(x + j + 12) - *(const dap_yin_f4 *)(y + j + 12);
    a0 += d0 * d0, a1 += d1 * d1, a2 += d2 * d2, a3 += d3 * d3;
  }
  for (; j + 4 <= w; j += 4) {
    dap_yin_f4 d = *(const dap_yin_f4 *)(x + j) - *(const dap_yin_f4 *)(y + j);
    a0 += d * d;
  }
  a0 = (a0 + a1) + (a2 + a3);
  float sum = (a0[0] + a0[1]) + (a0[2] + a0[3]);
  for (; j < w; j++) sum += (x[j] - y[j]) * (x[j] - y[j]);
  return sum;
}
#endif

/* One analysis of the latest n samples; updates the held frequency and confidence. */
static void dap_yin_analyze(dap_yin *s) {
  uint32_t n = s->n, half = n / 2;
  float *x = s->x, *cm = s->cmndf;
  memcpy(x, s->ring + s->write, (n - s->write) * sizeof(float));
  memcpy(x + (n - s->write), s->ring, s->write * sizeof(float));

  uint32_t tau_max = (uint32_t)ceilf(s->sample_rate / s->fmin);
  tau_max = tau_max < 3 ? 3 : tau_max > half ? half : tau_max;
  uint32_t tau_min = (uint32_t)(s->sample_rate / s->fmax);
  tau_min = tau_min < 2 ? 2 : tau_min > tau_max - 1 ? tau_max - 1 : tau_min;
  uint32_t w = n - tau_max, tau = 1, pick = 0;
  double sum = 0.0;
  cm[0] = 1.0f;

#if DAP_YIN_DIRECT
  for (; tau <= tau_max; tau++) {
    float d = dap_yin_direct(x, w, tau);
    sum += d;
    cm[tau] = dap_yin_cmndf(d, sum, tau);
    if (dap_yin_dip(cm, tau, tau_min, s->threshold)) { pick = tau - 1; break; }
  }
#else
  double *e = s->energy, acc = 0.0;
  float *h = s->h;
  e[0] = 0.0;
  for (uint32_t k = 0; k < n; k++) e[k + 1] = acc += (double)x[k] * x[k];
  for (uint32_t k = 0; k < w; k++) h[k] = x[w - 1 - k];
  memset(h + w, 0, (n - w) * sizeof(float));
  dap_fft_convolve(&s->fft, x, h, 1.0f / (float)n); /* x[w-1+tau] = r(tau) */
  const float *r = x + (w - 1);
  double e0 = e[w];
  for (; tau <= tau_max; tau++) {
    double pair = e0 + (e[tau + w] - e[tau]), d = pair - 2.0 * r[tau];
    /* Below 1e-6 of the pair's energy, d is rounding noise of the float32 FFT: count it as 0. */
    if (d < 1e-6 * pair) d = 0.0;
    sum += d;
    cm[tau] = dap_yin_cmndf(d, sum, tau);
    if (dap_yin_dip(cm, tau, tau_min, s->threshold)) { pick = tau - 1; break; }
  }
#endif

  if (!pick) {
    if (!(sum > 0.0)) {
      s->frequency = s->confidence = 0.0f;
      return;
    }
    if (cm[tau_max] < s->threshold) pick = tau_max;
    else {
      pick = tau_min;
      for (uint32_t t = tau_min + 1; t <= tau_max; t++)
        if (cm[t] < cm[pick]) pick = t;
    }
  }
  float period = (float)pick;
  if (pick > 1 && pick < tau_max) {
    float a = cm[pick - 1], b = cm[pick], c = cm[pick + 1];
    if (b <= a && b <= c && a + c > 2.0f * b) period += 0.5f * (a - c) / (a + c - 2.0f * b);
  }
  s->frequency = s->sample_rate / period;
  s->confidence = dap_clamp(1.0f - cm[pick], 0.0f, 1.0f);
}

/* Pushes `frames` samples; at every hop-th sample it analyzes, and that sample's outputs already carry the result. */
DAP_INLINE void dap_yin_process(dap_yin *s, const float *in, float *frequency, float *confidence, uint32_t frames) {
  uint32_t mask = s->n - 1;
  for (uint32_t i = 0; i < frames;) {
    uint32_t due = s->count < s->hop ? s->hop - s->count : 1;
    uint32_t run = frames - i < due ? frames - i : due;
    for (uint32_t end = i + run; i < end; i++) {
      s->ring[s->write] = in[i];
      s->write = (s->write + 1) & mask;
      frequency[i] = s->frequency;
      confidence[i] = s->confidence;
    }
    s->count += run;
    if (s->count >= s->hop) {
      dap_yin_analyze(s);
      s->count = 0;
      frequency[i - 1] = s->frequency;
      confidence[i - 1] = s->confidence;
    }
  }
}

#endif
