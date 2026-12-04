/* Vital's one-pole lowpass stage, ported from Vital (vendor/vital/src/synthesis/filters/one_pole_filter.h,
   OnePoleFilter, Copyright 2013-2019 Matt Tytel, GPL-3.0-or-later). The ports of the comb, sallen-key,
   ladder, diode, dirty and phaser filters, onepole_filter, delay and reverb build on it. It is a trapezoidal integrator: delta = g (x - s), the output s + delta,
   the new state s + 2 delta, with g from compute_coefficient (or a filter's coefficient lookup).

   Vital passes a saturation function as a template parameter (identity or futils::quickTanh); here it is a function
   pointer, which an always-inline caller resolves at compile time. The ticks reproduce Vital's arithmetic and do
   not flush subnormals: a port calls dap_vital_one_pole_flush where its control block ends, so the flushing does not
   depend on how the host splits process() calls. Vital's tickDerivative is not ported: no module calls it.
   VERIFIED: tests/vital/helpers.test.ts matches tick and tick_basic against Vital's on recorded noise, bit for bit. */
#ifndef DAP_VITAL_ONE_POLE_H
#define DAP_VITAL_ONE_POLE_H

#include "utils.h"

typedef struct {
  float current_state, filter_state, sat_filter_state;
} dap_vital_one_pole;

DAP_INLINE float dap_vital_pass(float value) { return value; }

DAP_INLINE void dap_vital_one_pole_reset(dap_vital_one_pole *f) {
  f->current_state = f->filter_state = f->sat_filter_state = 0.0f;
}

DAP_INLINE void dap_vital_one_pole_flush(dap_vital_one_pole *f) {
  f->current_state = dap_flush(f->current_state);
  f->filter_state = dap_flush(f->filter_state);
  f->sat_filter_state = dap_flush(f->sat_filter_state);
}

/* Without saturation (Vital's tickBasic). */
DAP_INLINE float dap_vital_one_pole_tick_basic(dap_vital_one_pole *f, float audio_in, float coefficient) {
  float delta = coefficient * (audio_in - f->filter_state);
  f->filter_state += delta;
  f->current_state = f->filter_state;
  f->filter_state += delta;
  return f->current_state;
}

/* Saturated state: the difference is taken against the saturated previous state, and output and next state pass
   through `saturate`. */
DAP_INLINE float dap_vital_one_pole_tick(dap_vital_one_pole *f, float audio_in, float coefficient,
                                         float (*saturate)(float)) {
  float delta = coefficient * (audio_in - f->sat_filter_state);
  f->filter_state += delta;
  f->current_state = saturate(f->filter_state);
  f->filter_state += delta;
  f->sat_filter_state = saturate(f->filter_state);
  return f->current_state;
}

/* g = tan(w / (w + 1)) with w = pi cutoff / sample_rate: Vital's warped integrator gain (not the exact bilinear
   tan(w)), which stays finite at any cutoff. */
DAP_INLINE float dap_vital_one_pole_coefficient(float cutoff_frequency, float sample_rate) {
  float delta_phase = cutoff_frequency * (DAP_VITAL_PI / sample_rate);
  return dap_vital_tan(delta_phase / (delta_phase + 1.0f));
}

#endif
