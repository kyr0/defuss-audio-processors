/* Test-only module: exports c/lib/k_weighting.h and c/lib/true_peak.h on fixed buffers, so tests/lib/k_weighting.test.ts
   and tests/lib/true_peak.test.ts can run them on any signal and sample rate. Compiled by tests/cc.ts. */
#include "../../c/lib/k_weighting.h"
#include "../../c/lib/true_peak.h"

#define EXPORT(name) __attribute__((export_name(#name)))
#define FRAMES (1u << 18)

static float in[FRAMES];
static double out[FRAMES];
static float peaks[FRAMES];
static double coeffs[10];

EXPORT(frames) uint32_t frames(void) { return FRAMES; }
EXPORT(input) float *input(void) { return in; }
EXPORT(output) double *output(void) { return out; }
EXPORT(peak_output) float *peak_output(void) { return peaks; }

/* Both stages' b0, b1, b2, a1, a2 at sample_rate. */
EXPORT(kw_coeffs) double *kw_coeffs(float sample_rate) {
  dap_k_weighting k;
  dap_k_weighting_init(&k, sample_rate);
  const dap_kw_biquad *s[2] = {&k.s1, &k.s2};
  for (int i = 0; i < 2; i++) {
    coeffs[5 * i] = s[i]->b0;
    coeffs[5 * i + 1] = s[i]->b1;
    coeffs[5 * i + 2] = s[i]->b2;
    coeffs[5 * i + 3] = s[i]->a1;
    coeffs[5 * i + 4] = s[i]->a2;
  }
  return coeffs;
}

/* K-weights input[0, n) into output. */
EXPORT(kw_run) void kw_run(float sample_rate, uint32_t n) {
  dap_k_weighting k;
  dap_kw_state s;
  dap_k_weighting_init(&k, sample_rate);
  dap_kw_reset(&s);
  for (uint32_t i = 0; i < n && i < FRAMES; i++) out[i] = dap_kw_tick(&k, &s, in[i]);
}

/* True-peak ticks of input[0, n) into peak_output; returns the oversampling factor. */
EXPORT(tp_run) uint32_t tp_run(float sample_rate, uint32_t n) {
  dap_true_peak t;
  dap_true_peak_init(&t, sample_rate);
  for (uint32_t i = 0; i < n && i < FRAMES; i++) peaks[i] = dap_true_peak_tick(&t, in[i]);
  return dap_true_peak_factor(sample_rate);
}

/* Coefficient k (oldest sample first) of interpolation phase p. */
EXPORT(tp_coeff) float tp_coeff(uint32_t p, uint32_t k) {
  dap_true_peak t;
  dap_true_peak_init(&t, 48000.0f);
  return p < 4 && k < DAP_TRUE_PEAK_TAPS ? t.c[p][k] : 0.0f;
}
