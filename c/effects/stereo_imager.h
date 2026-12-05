/* Stereo imager: mid/side width with an optional mono low end. Two inputs (left, right), two outputs.

   Mid and side: M = (L + R) / 2, S = (L - R) / 2, then L' = M + w S and R' = M - w S for the width w. Width 0 sums to
   mono, 1 keeps the image, 2 doubles the side signal. Haas widening (a short delay on one channel) is the plausible
   alternative and is rejected: it combs when the channels are summed to mono, while a mid/side gain leaves the mono
   sum L' + R' = 2M untouched at every width.

   Mono below a frequency. With `monoBelow` on, the side signal passes a fourth-order Linkwitz-Riley highpass (two
   second-order Butterworth highpasses in series), so the low end becomes mono at 24 dB per octave. A highpass alone
   would shift the side's phase against the mid's, and the image would smear above the crossover; so the mid passes
   the matching Linkwitz-Riley allpass, low + high of the same crossover. For Linkwitz-Riley the sum is a second-order
   allpass: LP^2 + HP^2 = (1 + s^4) / (s^2 + sqrt2 s + 1)^2 = (s^2 - sqrt2 s + 1) / (s^2 + sqrt2 s + 1), the state
   variable filter's allpass output x - 2k band with k = sqrt2. So the mid costs one filter stage, and the side's
   highpass and the mid's allpass have the same phase at every frequency: above the crossover M' and S' keep their
   relation, below it S' fades. Each stage is the linear trapezoidal state-variable filter of A. Simper ("Linear Trap
   Optimised SVF", Cytomic 2013), the bilinear transform of the analog prototype with the cutoff prewarped, so the
   identity holds for the digital filters too. The direct-form biquads of c/filters/linkwitz_riley_filter.h lose
   accuracy in float at low cutoffs (its header measures |low + high| 1.1e-3 off 1 at 120 Hz), and this crossover
   reaches down to 20 Hz; the state-variable form keeps its accuracy there and tolerates a cutoff that changes every
   sample. The three stages run in scalar code: two of them are independent, the third
   waits for the first side stage.

   Parameters: width (0 to 2, default 1), monoBelow (Hz, 0 to 500, default 0; below 20 Hz the crossover is off, else
   its cutoff, at most 0.49 of the sample rate), output (0 stereo, 1 mid, 2 side). Output mid puts M' on both
   channels, side puts w S' on both: the mid and side of the stereo output, which is their sum and difference. A
   change applies on the next sample. Turning the crossover on starts its filters from silence; turning it off clears
   them, so the output steps between the plain and the allpassed mid there. No latency: the allpass only shifts the
   phase of the mid's low frequencies.

   Denormals: the crossover's integrator states below 1e-20 are set to 0 at the end of each block, not on every
   sample. VERIFIED (scripts/ab.mjs against the per-sample flush, 2026-12-05, Apple M5 Max, load average 8 to 14, 12
   rounds of 1 s after 20 s of warm-up, median ns per sample, width 1.5, monoBelow 120 Hz, Node 26.13.1 / Bun 1.4.3):
   3.95 -> 3.09 / 3.35 -> 2.52 (x0.78 / x0.75), with identical output on noise; the outputs can differ only by the
   decay of states below 1e-20 within one block.

   Neutral setting: width 1 with the crossover off and output stereo copies the input bit for bit. That path is
   explicit, because M + S rounds: (L + R) / 2 + (L - R) / 2 differs from L in the last bit for some inputs.

   VERIFIED: per tests/effects/stereo_imager.test.ts, the neutral setting passes noise bit for bit, and so does
   monoBelow 19.9 Hz; widths 0, 0.3, 1.5 and 2 give M + w S and M - w S computed in float, bit for bit, and width 0
   equal outputs on every sample. With the crossover at 40, 120 and 500 Hz the module follows a double-precision model
   of this header within 1e-6 of the input's peak on stereo noise, for every output (4.7e-7 measured). A side-only sine
   at 1/16 to 2 times a 120 Hz crossover falls as the squared Butterworth highpass, r^4 / (1 + r^4) with
   r = tan(pi f / fs) / tan(pi fc / fs), within 0.05 dB (measured within 0.0001 dB, -96.33 dB at 7.5 Hz, -6.02 dB at the
   crossover), and by 24 dB per octave within 0.1 dB from 1/16 to 1/4 of it; it stays pure side. The mono sum of the
   output equals the input's mono sum through the allpass within 1e-6 at widths 0, 1 and 2. Turning the crossover off
   passes the input; turning it on again equals a fresh instance bit for bit. Dropping the mid's allpass (M' = M) fails
   the model test and the mono-sum test. */
#ifndef DAP_STEREO_IMAGER_H
#define DAP_STEREO_IMAGER_H

#include "../dap.h"

enum { DAP_STEREO_IMAGER_WIDTH = 0, DAP_STEREO_IMAGER_MONO_BELOW = 1, DAP_STEREO_IMAGER_OUTPUT = 2, DAP_STEREO_IMAGER_PARAMS = 3 };
enum { DAP_STEREO_IMAGER_STEREO = 0, DAP_STEREO_IMAGER_MID = 1, DAP_STEREO_IMAGER_SIDE = 2 };

#define DAP_STEREO_IMAGER_SQRT2 1.4142135623730951

/* The two integrator states of one state-variable stage. */
typedef struct {
  float ic1, ic2;
} dap_stereo_imager_svf;

typedef struct {
  float sample_rate;
  float width, mono_below; /* mono_below 0: the crossover is off */
  uint32_t output;
  float a1, a2, a3, k; /* Butterworth stage at mono_below */
  dap_stereo_imager_svf mid, side1, side2;
} dap_stereo_imager;

DAP_INLINE void dap_stereo_imager_reset(dap_stereo_imager *m) {
  m->mid = m->side1 = m->side2 = (dap_stereo_imager_svf){ 0.0f, 0.0f };
}

DAP_INLINE void dap_stereo_imager_set(dap_stereo_imager *m, uint32_t param, float value) {
  switch (param) {
    case DAP_STEREO_IMAGER_WIDTH: m->width = dap_clamp(value, 0.0f, 2.0f); return;
    case DAP_STEREO_IMAGER_OUTPUT: m->output = (uint32_t)dap_clamp(value + 0.5f, 0.0f, 2.0f); return;
    case DAP_STEREO_IMAGER_MONO_BELOW: {
      float hz = dap_clamp(value, 0.0f, 500.0f);
      if (hz < 20.0f) {
        if (m->mono_below > 0.0f) dap_stereo_imager_reset(m);
        m->mono_below = 0.0f;
        return;
      }
      m->mono_below = dap_hz(hz, 20.0f, 500.0f, m->sample_rate);
      /* Simper's coefficients in double: g = tan(pi f / fs), k = sqrt2 (Q = 1/sqrt2). */
      double g = tan(DAP_PI * (double)m->mono_below / (double)m->sample_rate);
      double a1 = 1.0 / (1.0 + g * (g + DAP_STEREO_IMAGER_SQRT2));
      m->a1 = (float)a1;
      m->a2 = (float)(g * a1);
      m->a3 = (float)(g * g * a1);
      return;
    }
    default: return;
  }
}

DAP_INLINE void dap_stereo_imager_init(dap_stereo_imager *m, float sample_rate) {
  m->sample_rate = sample_rate;
  m->k = (float)DAP_STEREO_IMAGER_SQRT2;
  m->a1 = m->a2 = m->a3 = 0.0f;
  m->mono_below = 0.0f;
  dap_stereo_imager_set(m, DAP_STEREO_IMAGER_WIDTH, 1.0f);
  dap_stereo_imager_set(m, DAP_STEREO_IMAGER_OUTPUT, 0.0f);
  dap_stereo_imager_reset(m);
}

/* One stage: returns the band output v1 and stores the low output v2 in *low. */
DAP_INLINE float dap_stereo_imager_tick(dap_stereo_imager_svf *s, float x, float a1, float a2, float a3, float *low) {
  float v3 = x - s->ic2;
  float v1 = a1 * s->ic1 + a2 * v3;
  float v2 = s->ic2 + a2 * s->ic1 + a3 * v3;
  s->ic1 = 2.0f * v1 - s->ic1;
  s->ic2 = 2.0f * v2 - s->ic2;
  *low = v2;
  return v1;
}

/* l, r in; out_l, out_r out (they may alias the inputs). */
DAP_INLINE void dap_stereo_imager_process(dap_stereo_imager *m, const float *l, const float *r, float *out_l,
                                          float *out_r, uint32_t frames) {
  const float w = m->width;
  const uint32_t output = m->output;
  const int crossover = m->mono_below > 0.0f;
  if (w == 1.0f && !crossover && output == DAP_STEREO_IMAGER_STEREO) {
    for (uint32_t i = 0; i < frames; i++) out_l[i] = l[i], out_r[i] = r[i];
    return;
  }
  const float a1 = m->a1, a2 = m->a2, a3 = m->a3, k = m->k;
  dap_stereo_imager_svf mid = m->mid, side1 = m->side1, side2 = m->side2;
  for (uint32_t i = 0; i < frames; i++) {
    float x = l[i], y = r[i];
    float mm = (x + y) * 0.5f, ss = (x - y) * 0.5f;
    if (crossover) {
      float low, band = dap_stereo_imager_tick(&mid, mm, a1, a2, a3, &low);
      mm = mm - 2.0f * k * band; /* allpass: x - 2k band */
      band = dap_stereo_imager_tick(&side1, ss, a1, a2, a3, &low);
      ss = ss - k * band - low; /* highpass: x - k band - low */
      band = dap_stereo_imager_tick(&side2, ss, a1, a2, a3, &low);
      ss = ss - k * band - low;
    }
    ss *= w;
    if (output == DAP_STEREO_IMAGER_STEREO) out_l[i] = mm + ss, out_r[i] = mm - ss;
    else if (output == DAP_STEREO_IMAGER_MID) out_l[i] = out_r[i] = mm;
    else out_l[i] = out_r[i] = ss;
  }
  /* Denormal guard once per block. */
  m->mid = (dap_stereo_imager_svf){ dap_flush(mid.ic1), dap_flush(mid.ic2) };
  m->side1 = (dap_stereo_imager_svf){ dap_flush(side1.ic1), dap_flush(side1.ic2) };
  m->side2 = (dap_stereo_imager_svf){ dap_flush(side2.ic1), dap_flush(side2.ic2) };
}

#endif
