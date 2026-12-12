/* Shared helpers of the header-only DSP cores. Every core is a plain struct plus static inline functions, so
   glue code can embed several cores by value and the compiler can fuse their per-sample code into one loop. */
#ifndef DAP_H
#define DAP_H

#include <math.h>
#include <stddef.h>
#include <stdint.h>

#define DAP_INLINE static inline __attribute__((always_inline))
#define DAP_PI 3.14159265358979323846

/* Clamp that maps NaN to lo, so a bad parameter can never poison filter state. */
DAP_INLINE float dap_clamp(float x, float lo, float hi) {
  x = x >= lo ? x : lo;
  return x <= hi ? x : hi;
}

/* Recursive state below 1e-20 (-400 dBFS) becomes 0, because Wasm has no flush-to-zero mode. HYPOTHESIS: subnormal
   arithmetic slows x86 hosts by up to two orders of magnitude; falsifier: time a decaying reverb tail without dap_flush
   on x86. VERIFIED: tests/effects/reverb.test.ts finds exact zeros and no subnormal value in a reverb tail. */
DAP_INLINE float dap_flush(float x) { return fabsf(x) < 1e-20f ? 0.0f : x; }

/* A frequency clamped to [lo, hi], and never above 0.49 * sample_rate. */
DAP_INLINE float dap_hz(float hz, float lo, float hi, float sample_rate) {
  return dap_clamp(hz, lo, fminf(hi, 0.49f * sample_rate));
}

/* Prewarped bilinear-transform integrator gain tan(pi * hz / sample_rate) for hz in [1, 20000] Hz. */
DAP_INLINE double dap_prewarp(float hz, float sample_rate) {
  return tan(DAP_PI * (double)dap_hz(hz, 1.0f, 20000.0f, sample_rate) / (double)sample_rate);
}

/* 4-point, 3rd-order Hermite interpolation between x0 and x1 at t in [0, 1); xm1 precedes x0, x2 follows x1. */
DAP_INLINE float dap_hermite(float xm1, float x0, float x1, float x2, float t) {
  float c1 = 0.5f * (x1 - xm1);
  float c2 = xm1 - 2.5f * x0 + 2.0f * x1 - 0.5f * x2;
  float c3 = 0.5f * (x2 - xm1) + 1.5f * (x0 - x1);
  return ((c3 * t + c2) * t + c1) * t + x0;
}

/* Smallest power of two >= n (n >= 1). */
DAP_INLINE uint32_t dap_pow2(uint32_t n) {
  uint32_t p = 1;
  while (p < n) p <<= 1;
  return p;
}

#endif
