/* Interpolator, a generator: one output that glides to each new value it is set to, for automating a parameter
   without steps (requested 2026-12-07: "an interpolator for numeric values ... for automation parameters").

   Glide. Setting `value` to a new target starts a glide from the value the output has reached to that target over
   `time` seconds, N = round(time fs) samples: on the k-th sample after the change (k = 1 to N) the output is
   start + (target - start) f(k / N), and from the N-th on it is the target exactly. A change during a glide starts the
   next one from where the output is, so the output never steps; only its slope turns. A time below half a sample, or
   0, jumps.
   Shape: f(u) = (1 - e^(-k u)) / (1 - e^(-k)) with k = 8 curve, straight at curve 0, fast first above 0 and slow first
   below. It is the shape the site's envelope chart draws for an attack curve (defuss-shadcn's envelope, `shape`), so
   the chart beside the card shows what the module does. Why this shape rather than tape_stop's powers: it has a
   finite, nonzero slope at both ends for every curve, and the chart that edits it is the page's own.
   Per sample the glide multiplies e^(-k u) by e^(-k / N) in double: no exp per sample. VERIFIED (2026-12-07, the same
   recurrence in double against exp at every sample of a 480,000-sample glide, 10 s at 48 kHz, curves -1, -0.3, 0.3
   and 1): f stays within 7.3e-12 of its exact value, far below float's step at any target.

   Parameters: value (the target, -1,000,000 to 1,000,000), time (seconds, 0 to 10, default 0.25) and curve (-1 to 1,
   default 0). Time and curve apply to the next glide; the running one keeps its own. Setting the value it already
   glides to changes nothing.
   A fresh instance takes the values it is set to before its first sample at once: the first value is where it starts,
   not the end of a glide from 0. A reset ends a running glide at its target and makes the instance fresh again, so a
   value set on the reset's own frame is taken at once and a later one glides, as c/lib/smooth.h's smoothers do.
   VERIFIED: tests/modulators/interpolator.test.ts checks the first value, the glide against a double model of the
   shape within 1e-4 at curves 0, 0.5, -1 and 1 with the target held exactly after it, no step on a change mid-glide,
   time 0, time and curve applying to the next glide, and the reset; e2e/consumer/offline.mjs renders 33, a glide,
   then 80 through the installed package. */
#ifndef DAP_INTERPOLATOR_H
#define DAP_INTERPOLATOR_H

#include "../dap.h"

enum { DAP_INTERPOLATOR_VALUE = 0, DAP_INTERPOLATOR_TIME, DAP_INTERPOLATOR_CURVE, DAP_INTERPOLATOR_PARAMS };

typedef struct {
  float sample_rate, time, curve;
  double target, out;         /* the value glided to, and the output reached */
  double start, delta;        /* the running glide: from start by delta */
  double decay, step, norm;   /* e^(-k u) so far, its factor per sample, 1 / (1 - e^(-k)); norm 0: a straight glide */
  double u, du;               /* the straight glide's position and step */
  uint32_t left;              /* samples until the glide ends */
  int fresh;
} dap_interpolator;

DAP_INLINE void dap_interpolator_reset(dap_interpolator *s) {
  s->out = s->target;
  s->left = 0;
  s->fresh = 1;
}

DAP_INLINE void dap_interpolator_init(dap_interpolator *s, float sample_rate) {
  s->sample_rate = sample_rate;
  s->time = 0.25f;
  s->curve = 0.0f;
  s->target = 0.0;
  dap_interpolator_reset(s);
}

/* A glide from the output to the target, with the current time and curve. */
DAP_INLINE void dap_interpolator_start(dap_interpolator *s) {
  const double n = floor((double)s->time * (double)s->sample_rate + 0.5);
  if (s->fresh || !(n >= 1.0)) {
    s->out = s->target;
    s->left = 0;
    return;
  }
  s->start = s->out;
  s->delta = s->target - s->out;
  s->left = n > 4294967295.0 ? 4294967295u : (uint32_t)n;
  const double k = 8.0 * (double)s->curve;
  if (fabs(k) < 1e-4) { /* the chart draws a straight line here too */
    s->norm = 0.0;
    s->u = 0.0;
    s->du = 1.0 / n;
  } else {
    s->decay = 1.0;
    s->step = exp(-k / n);
    s->norm = 1.0 / (1.0 - exp(-k));
  }
}

DAP_INLINE void dap_interpolator_set(dap_interpolator *s, uint32_t param, float value) {
  if (!(value == value)) return; /* NaN: keep the last value */
  switch (param) {
    case DAP_INTERPOLATOR_VALUE:
      value = dap_clamp(value, -1000000.0f, 1000000.0f);
      if ((double)value == s->target && !s->fresh) return;
      s->target = (double)value;
      dap_interpolator_start(s);
      break;
    case DAP_INTERPOLATOR_TIME: s->time = dap_clamp(value, 0.0f, 10.0f); break;
    case DAP_INTERPOLATOR_CURVE: s->curve = dap_clamp(value, -1.0f, 1.0f); break;
  }
}

DAP_INLINE void dap_interpolator_process(dap_interpolator *s, float *out, uint32_t frames) {
  s->fresh = 0;
  uint32_t i = 0;
  for (; i < frames && s->left > 0; i++) {
    double f;
    if (s->norm == 0.0) f = (s->u += s->du);
    else f = (1.0 - (s->decay *= s->step)) * s->norm;
    s->out = --s->left ? s->start + s->delta * f : s->target;
    out[i] = (float)s->out;
  }
  const float held = (float)s->out;
  for (; i < frames; i++) out[i] = held;
}

#endif
