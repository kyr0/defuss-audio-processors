/* First-order lowpass or highpass (6 dB per octave): Vital's one-pole stage with the exact bilinear coefficient.

   The stage is Vital's OnePoleFilter::tickBasic (vendor/vital/src/synthesis/filters/one_pole_filter.h, Copyright
   2013-2019 Matt Tytel, GPL-3.0-or-later), shared with the other Vital ports through c/vital/one_pole.h: a trapezoidal
   integrator, delta = G (x - s), output s + delta, new state s + 2 delta. That is Zavalishin's topology-preserving
   transform ("The Art of VA Filter Design", ch. 3), which this module computed before the port, operation for
   operation. The highpass is x minus the lowpass, as in Vital's comb filter.

   Parameters: mode (0 lowpass, 1 highpass) and cutoff in Hz, clamped to [1, 20000] and to 0.49 * sample_rate (NaN
   becomes 1 Hz). Both take effect on the next sample, not on a 64-sample boundary: nothing here comes from Vital's
   block-wise parameter handling. VERIFIED: no Vital parameter feeds either (OnePoleFilter is a building block inside
   Vital's filters and effects; vendor/vital/src/common/synth_parameters.cpp has no entry for it), so the ranges and
   defaults are this port's.

   The coefficient is the exact one, G = t / (1 + t) with t = tan(pi cutoff / sample_rate): the bilinear transform of
   1 / (1 + s / wc) prewarped at the cutoff. Vital computes tan(w / (w + 1)) with w = pi cutoff / sample_rate instead,
   which stays finite past Nyquist but detunes the cutoff. Compared at 48 kHz:
   - Accuracy. VERIFIED: per tests/filters/onepole_filter.test.ts, Vital's recorded coefficients put the -3 dB point 1
     cent low at 2 kHz, 15 at 5 kHz, 88 at 10 kHz and 378 at 20 kHz (at 16.08 kHz). This module's lies within 0.001
     cents of the cutoff from 1 Hz to 20 kHz at 44.1, 48, 96 and 192 kHz; a probe over 19,812 cutoffs per rate measured
     4.3e-4 cents at worst, against 1.3e-4 when t was computed in double.
   - Per-sample cutoff modulation. Both run the same stage, so they react to a cutoff change identically. VERIFIED:
     per tests/filters/onepole_filter.test.ts, Vital's tickBasic fed with this module's coefficient equals this module
     bit for bit on noise at a fixed cutoff in both modes, and within 7.5e-8 with the cutoff changed on every sample,
     where Apple's and musl's tanf round some of the 4,096 coefficients 1 ULP apart.
   - Saturation. Vital's tick() can bend the state through a curve (futils::quickTanh in its dirty filter). That is a
     distortion, not a better one-pole. VERIFIED: measured natively with c/vital/one_pole.h (2026-12-04), a 100 Hz
     sine through a 1 kHz lowpass gets 0.76% THD at amplitude 0.5, 6.8% at 1 and 18% at 2 (harmonics 2 to 5), where
     tickBasic adds none. This module stays linear; a port that wants the curve calls dap_vital_one_pole_tick.
   - Cost. A sample costs one multiply and three adds in both. A cutoff change costs one tanf. VERIFIED: measured in
     Wasm (2026-12-04, interleaved A/B rounds of 2^20 samples, cutoff set before every sample, medians): 4.3 ns per
     sample in Node 26 and 2.9 ns in Bun 1.4.3, against 7.2 and 5.4 ns when this module computed t with the
     double-precision tan, and 3.9 and 2.5 ns with Vital's formula; 2.4 and 2.3 ns at a fixed cutoff, the same before
     and after. Glue code that modulates per sample therefore pays about 40% less, for 0.0003 cents of accuracy. */
#ifndef DAP_ONEPOLE_FILTER_H
#define DAP_ONEPOLE_FILTER_H

#include "../vital/one_pole.h"

enum { DAP_ONEPOLE_FILTER_LOWPASS = 0, DAP_ONEPOLE_FILTER_HIGHPASS = 1 };
enum { DAP_ONEPOLE_FILTER_MODE = 0, DAP_ONEPOLE_FILTER_CUTOFF = 1, DAP_ONEPOLE_FILTER_PARAMS = 2 };

typedef struct {
  float sample_rate;
  float g; /* G = t / (1 + t), t = tan(pi fc / fs) */
  dap_vital_one_pole stage;
  uint32_t mode;
} dap_onepole_filter;

/* The integrator gain G for a cutoff in Hz (clamped as above). */
DAP_INLINE float dap_onepole_filter_coefficient(float hz, float sample_rate) {
  float t = tanf((float)DAP_PI * dap_hz(hz, 1.0f, 20000.0f, sample_rate) / sample_rate);
  return t / (1.0f + t);
}

DAP_INLINE void dap_onepole_filter_cutoff(dap_onepole_filter *f, float hz) {
  f->g = dap_onepole_filter_coefficient(hz, f->sample_rate);
}

DAP_INLINE void dap_onepole_filter_set(dap_onepole_filter *f, uint32_t param, float value) {
  if (param == DAP_ONEPOLE_FILTER_MODE) f->mode = value >= 0.5f ? DAP_ONEPOLE_FILTER_HIGHPASS : DAP_ONEPOLE_FILTER_LOWPASS;
  else if (param == DAP_ONEPOLE_FILTER_CUTOFF) dap_onepole_filter_cutoff(f, value);
}

DAP_INLINE void dap_onepole_filter_reset(dap_onepole_filter *f) { dap_vital_one_pole_reset(&f->stage); }

DAP_INLINE void dap_onepole_filter_init(dap_onepole_filter *f, float sample_rate) {
  f->sample_rate = sample_rate;
  f->mode = DAP_ONEPOLE_FILTER_LOWPASS;
  dap_onepole_filter_reset(f);
  dap_onepole_filter_cutoff(f, 1000.0f);
}

DAP_INLINE float dap_onepole_filter_lowpass(dap_onepole_filter *f, float x) {
  return dap_vital_one_pole_tick_basic(&f->stage, x, f->g);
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
  dap_vital_one_pole_flush(&s.stage);
  f->stage = s.stage;
}

#endif
