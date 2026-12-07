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

   Parameters: value (the target, -1,000,000 to 1,000,000), time (seconds, 0 to 10, default 0.25), curve (-1 to 1,
   default 0) and source (0 the value parameter, the default; 1 the input). Time and curve apply to the next glide; the
   running one keeps its own. Setting the value it already glides to changes nothing.
   Input (requested 2026-12-07: a parameter_producer feeds it "steady input"). With source 1 the target is the input
   signal: every sample whose value differs from the input's previous one starts a glide to it, so a held step glides
   once, and the value parameter waits until source returns to 0, which glides to it. The chain is one way: the module
   reads its input and writes its output, contains no other module and imports nothing, so a loop can only be closed by
   glue code that routes an output back into an upstream parameter, which glue must not do (c/producers/ARCH.md). Why an
   input rather than events: a producer's output then feeds it sample for sample, live and offline, with no glue
   converting steps to events. A NaN in the input is ignored.
   The glide's per-sample factors depend only on time, curve and the sample rate, so they are computed when those
   change, not per glide: an input that changes every sample restarts a glide every sample at the cost of a few
   assignments.
   A fresh instance takes the values it is set to before its first sample at once: the first value is where it starts,
   not the end of a glide from 0. A reset ends a running glide at its target and makes the instance fresh again, so a
   value set on the reset's own frame is taken at once and a later one glides, as c/lib/smooth.h's smoothers do.
   VERIFIED: tests/modulators/interpolator.test.ts checks the first value, the glide against a double model of the
   shape within 1e-4 at curves 0, 0.5, -1 and 1 with the target held exactly after it, no step on a change mid-glide,
   time 0, time and curve applying to the next glide, the reset, and the input: its first sample is the start, each
   change glides as a value would, a parameter_producer's steps glide without a step, source 0 glides back to the
   value; e2e/consumer/offline.mjs renders 33, a glide, then 80, and a parameter_producer through it, through the
   installed package. */
#ifndef DAP_INTERPOLATOR_H
#define DAP_INTERPOLATOR_H

#include "../dap.h"

enum { DAP_INTERPOLATOR_VALUE = 0, DAP_INTERPOLATOR_TIME, DAP_INTERPOLATOR_CURVE, DAP_INTERPOLATOR_SOURCE, DAP_INTERPOLATOR_PARAMS };

typedef struct {
  float sample_rate, time, curve, value;
  double target, out;         /* the value glided to, and the output reached */
  double start, delta;        /* the running glide: from start by delta */
  double decay, step, norm;   /* e^(-k u) so far, its factor per sample, 1 / (1 - e^(-k)); norm 0: a straight glide */
  double u, du;               /* the straight glide's position and step */
  uint32_t left;              /* samples until the glide ends */
  /* the next glide's length and factors, from time, curve and the sample rate */
  uint32_t next_n;
  double next_step, next_norm, next_du;
  float last_in;              /* the input's previous sample, while heard */
  int fresh, source, heard;
} dap_interpolator;

/* The next glide's length and factors from time and curve: N = round(time fs) samples (0: a jump), e^(-k / N) and
   1 / (1 - e^(-k)) with k = 8 curve, or norm 0 and 1 / N for a straight glide. */
DAP_INLINE void dap_interpolator_shape(dap_interpolator *s) {
  const double n = floor((double)s->time * (double)s->sample_rate + 0.5), k = 8.0 * (double)s->curve;
  s->next_n = !(n >= 1.0) ? 0u : n > 4294967295.0 ? 4294967295u : (uint32_t)n;
  if (!s->next_n) return;
  if (fabs(k) < 1e-4) { /* the chart draws a straight line here too */
    s->next_norm = 0.0;
    s->next_du = 1.0 / n;
  } else {
    s->next_step = exp(-k / n);
    s->next_norm = 1.0 / (1.0 - exp(-k));
  }
}

DAP_INLINE void dap_interpolator_reset(dap_interpolator *s) {
  s->out = s->target;
  s->left = 0;
  s->fresh = 1;
  s->heard = 0;
}

DAP_INLINE void dap_interpolator_init(dap_interpolator *s, float sample_rate) {
  s->sample_rate = sample_rate;
  s->time = 0.25f;
  s->curve = 0.0f;
  s->value = 0.0f;
  s->source = 0;
  s->target = 0.0;
  dap_interpolator_shape(s);
  dap_interpolator_reset(s);
}

/* A glide from the output to `target`, with the current time and curve; fresh, or without a length, a jump. Setting
   the target it already glides to changes nothing. */
DAP_INLINE void dap_interpolator_to(dap_interpolator *s, float target) {
  target = dap_clamp(target, -1000000.0f, 1000000.0f);
  if ((double)target == s->target && !s->fresh) return;
  s->target = (double)target;
  if (s->fresh || !s->next_n) {
    s->out = s->target;
    s->left = 0;
    return;
  }
  s->start = s->out;
  s->delta = s->target - s->out;
  s->left = s->next_n;
  s->norm = s->next_norm;
  if (s->norm == 0.0) {
    s->u = 0.0;
    s->du = s->next_du;
  } else {
    s->decay = 1.0;
    s->step = s->next_step;
  }
}

DAP_INLINE void dap_interpolator_set(dap_interpolator *s, uint32_t param, float value) {
  if (!(value == value)) return; /* NaN: keep the last value */
  switch (param) {
    case DAP_INTERPOLATOR_VALUE:
      s->value = dap_clamp(value, -1000000.0f, 1000000.0f);
      if (!s->source) dap_interpolator_to(s, s->value);
      break;
    case DAP_INTERPOLATOR_TIME: s->time = dap_clamp(value, 0.0f, 10.0f); dap_interpolator_shape(s); break;
    case DAP_INTERPOLATOR_CURVE: s->curve = dap_clamp(value, -1.0f, 1.0f); dap_interpolator_shape(s); break;
    case DAP_INTERPOLATOR_SOURCE: {
      const int source = value >= 0.5f;
      if (source == s->source) break;
      s->source = source;
      s->heard = 0; /* the input's next sample is new */
      if (!source) dap_interpolator_to(s, s->value);
      break;
    }
  }
}

/* One sample of the running glide, or the held output. */
DAP_INLINE double dap_interpolator_next(dap_interpolator *s) {
  if (s->left) {
    const double f = s->norm == 0.0 ? (s->u += s->du) : (1.0 - (s->decay *= s->step)) * s->norm;
    s->out = --s->left ? s->start + s->delta * f : s->target;
  }
  return s->out;
}

/* `in` is the input (read with source 1, else ignored and may be null). */
DAP_INLINE void dap_interpolator_process(dap_interpolator *s, const float *in, float *out, uint32_t frames) {
  uint32_t i = 0;
  if (s->source && in) {
    for (; i < frames; i++) {
      const float x = in[i];
      if (x == x && (!s->heard || x != s->last_in)) {
        s->last_in = x;
        s->heard = 1;
        dap_interpolator_to(s, x);
      }
      s->fresh = 0;
      out[i] = (float)dap_interpolator_next(s);
    }
    return;
  }
  s->fresh = 0;
  for (; i < frames && s->left > 0; i++) out[i] = (float)dap_interpolator_next(s);
  const float held = (float)s->out;
  for (; i < frames; i++) out[i] = held;
}

#endif
