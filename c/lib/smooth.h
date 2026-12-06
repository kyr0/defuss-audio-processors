/* Parameter smoothing: a one-pole glide from a parameter's current value toward each new one, so that a jump of a
   gain, a mix, a time or a cutoff (a knob turned on a live card, an automation step) reaches the audio as a short
   exponential ramp instead of a step, which is heard as a click or as zipper noise.

   - dap_smooth_coefficient(seconds, sample_rate): a = exp(-1 / (seconds sample_rate)), the per-sample decay of a
     one-pole with time constant `seconds` (63% of a jump in that time, 99% in 4.6 times it); 0 for seconds <= 0,
     which makes every change a jump. Vital's SmoothValue (vendor/vital/src/synthesis/utilities/smooth_value.cpp)
     writes its decay as exp(-2 pi fc / fs): the same filter with seconds = 1 / (2 pi fc), DAP_SMOOTH_VITAL for its
     audio-rate fc of 5 Hz.
   - dap_smooth_init(s, value, a, snap): value and target at `value`. `snap` is the distance, in the parameter's own
     unit, below which the glide takes its target exactly; it ends the glide, so a smoothed parameter stops costing
     per-sample work, and a module can then compute what it computed before it was smoothed.
   - dap_smooth_set(s, target): the new target. While the smoother is fresh (no sample since init or a reset) the
     value jumps there: a processor's initial parameters, which the host sets after init and before the first sample,
     and those set right after a reset apply at once instead of gliding from the defaults.
   - dap_smooth_next(s): the value for the next sample, v = t + a (v - t), then v = t once |v - t| <= snap or once a
     step no longer changes v in float. A value
     that equals its target is returned as it is, so a parameter that never changes yields the same float on every
     sample: a smoothed module renders its defaults, and any constant setting, bit for bit as before.
   - dap_smooth_moving(s): whether the value still differs from its target; a module may recompute coefficients only
     while it does.
   - dap_smooth_reset(s): value = target, fresh again (a processor's reset).

   Why a one-pole rather than a linear ramp over a fixed time: a jump that arrives while a glide is under way
   continues from where the value is, without a corner in the value or a restart, and the cost is one multiply-add
   per parameter per sample. A linear ramp is exact in duration but needs its slope recomputed at every new target
   and leaves a corner in the value at each; Vital's per-call glides of its filters are such ramps, and the ports keep
   them where they reproduce Vital. Why the domain is the caller's: a cutoff glides in octaves (or MIDI notes, as
   Vital's), so a sweep sounds even; a gain in dB; a mix linearly.

   VERIFIED: tests/lib/smooth.test.ts compares the glide with t + (v0 - t) a^n in double precision, checks the snap,
   that a parameter set while fresh jumps, that a constant value comes back bit for bit for a million samples and that
   the coefficient is exp(-1 / (seconds fs)) within 1e-7. */
#ifndef DAP_LIB_SMOOTH_H
#define DAP_LIB_SMOOTH_H

#include "../dap.h"
#include <math.h>

#define DAP_SMOOTH_SECONDS 0.01f                 /* the library's default: 10 ms */
#define DAP_SMOOTH_VITAL 0.031830988618379067f   /* 1 / (2 pi 5 Hz): Vital's audio-rate SmoothValue */

typedef struct {
  float value, target, a, snap;
  int fresh;
} dap_smooth;

DAP_INLINE float dap_smooth_coefficient(float seconds, float sample_rate) {
  return seconds > 0.0f && sample_rate > 0.0f ? expf(-1.0f / (seconds * sample_rate)) : 0.0f;
}

DAP_INLINE void dap_smooth_init(dap_smooth *s, float value, float a, float snap) {
  s->value = s->target = value;
  s->a = a;
  s->snap = snap;
  s->fresh = 1;
}

DAP_INLINE void dap_smooth_set(dap_smooth *s, float target) {
  s->target = target;
  if (s->fresh) s->value = target;
}

DAP_INLINE void dap_smooth_reset(dap_smooth *s) {
  s->value = s->target;
  s->fresh = 1;
}

DAP_INLINE int dap_smooth_moving(const dap_smooth *s) { return s->value != s->target; }

DAP_INLINE float dap_smooth_next(dap_smooth *s) {
  s->fresh = 0;
  if (s->value == s->target) return s->value;
  float v = s->target + s->a * (s->value - s->target);
  /* A step that rounds back to the same float stalls the glide short of its target: near t the step (1 - a) |v - t|
     falls below half a float spacing of t at |v - t| < ulp(t) / (2 (1 - a)), 1.1e-4 for t = 6 at a 10 ms time
     constant and 48 kHz, which a smaller snap never reached (caught by tests/lib/smooth.test.ts). */
  if (fabsf(v - s->target) <= s->snap || v == s->value || !(v == v)) v = s->target;
  s->value = v;
  return v;
}

#endif
