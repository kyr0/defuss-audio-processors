/* Decimation by 2, 4 or 8 from chained IIR half-band stages, ported from Vital
   (vendor/vital/src/synthesis/filters/decimator.cpp, Decimator, Copyright 2013-2019 Matt Tytel, GPL-3.0-or-later).
   Each stage halves the rate with the polyphase allpass filter of filters/iir_halfband_decimator; every stage but the
   last uses the order-9 filter, and the last, which sets the transition band at the output rate, the order-25 one.
   The early stages can be cheap because what they let through near their own Nyquist frequency still lies above the
   final band edge, where the last stage removes it. Vital's synth and effects engines both end their oversampled
   processing with a Decimator(3); the effects engine starts it with its Upsampler (filters/upsampler).

   Parameter: oversampling, Vital's own control (0 to 3): the input runs at 2^oversampling times the output rate, so
   the module decimates by 1, 2, 4 or 8. At 0 it passes the input through. It takes effect at the next 64-sample
   boundary counted from the stream start, where every group of 2^oversampling inputs is complete. When the stage count
   changes, Vital resets the active stages and reassigns the sharp one, except on a return from 0 to the count before
   it; this port does the same. A reset clears every stage, the waiting inputs and the held output at once, so the
   output from then on is what a fresh instance gives for input that was silent until the reset.
   VERIFIED: range and default are Vital's `oversampling` parameter (vendor/vital/src/common/synth_parameters.cpp:
   indexed, 0 to 3, default 1), which the synth's sound engine turns into the factor 1 << oversampling. The engine
   halves that factor once per power of two in sample_rate / 44,100 (integer division: once at 88.2 and 96 kHz); this
   port leaves that choice to the caller.

   Mapping onto this library's frame contract (one output frame per input frame). With F = 2^oversampling, the
   decimated sample y[m] is complete on the frame that completes its group of F inputs, F m + F - 1, with groups
   counted from the stream start. The module brings y back to the input rate there: it runs y[m] through the IIR
   half-band interpolators of c/lib/halfband.h (the cascade the Vital filters and the clipper oversample with) and
   emits the F samples they give on frames F m + F - 1 through F m + 2F - 2. The output is thus the input with
   everything above the decimated rate's band removed, as a listener at the input rate expects of a rate reduction,
   and y[m] itself stays in the core (dap_decimator.y) for glue code that runs at both rates.
   Why interpolate rather than hold: the port held y[m] for F frames until 2026-12-07, a zero-order hold, whose images
   lie at k fs / F +- f and fall off only as sin(x) / x. VERIFIED (2026-12-07, tmp/shots/os-probe.ts, a 1234.5 Hz
   tone): the held output carried -21.9, -14.9 and -8.9 dB of energy off the tone's harmonics at 2x, 4x and 8x, heard
   as aliasing at 4x and 8x (reported by the user the same day). The half-band cascade keeps its passband to 0.45 of
   the decimated rate within 1e-6 dB and its stopband 97.6 dB or more down (c/lib/halfband.h), and adds a fractional
   group delay, no integer latency. Zero-stuffing would keep y[m] on its frame but divide the level by F and leave
   every image at full level.
   VERIFIED: per tests/filters/decimator.test.ts, the core's decimated samples equal Vital's by 2, 4 and 8 and across
   switches between 4, pass-through, 4 again and 2, bit for bit; by 2 they equal the sharp half-band decimator's; by 4,
   tones from 500 Hz to 7 kHz come out at the product of the plain stage's response at 48 kHz and the sharp stage's at
   24 kHz within 0.01 dB, or below -100 dB where that product is; and the module's output carries no image of a tone
   above the bound that test states.
   VERIFIED (2026-12-07, scripts/ab.mjs, 16 interleaved rounds against the held build, stereo noise): 4.7 to 5.1 ns
   per sample before, 8.3 / 8.3, 10.0 / 10.1 and 10.0 / 12.0 ns after at 2x, 4x and 8x (Node / Bun), x1.7 to x2.3. By
   2 the halfband runs both paths in one vector (dap_oversampler_up2), which measured 9.9 against 10.5 ns there and
   13.3 against 10.1 ns by 8, where the cascade runs its paths apart. */
#ifndef DAP_DECIMATOR_H
#define DAP_DECIMATOR_H

#include "iir_halfband_decimator.h"
#include "../lib/halfband.h"

enum { DAP_DECIMATOR_OVERSAMPLING = 0, DAP_DECIMATOR_PARAMS = 1 };
#define DAP_DECIMATOR_MAX_STAGES 3u /* Vital's sound engines build Decimator(3) */
#define DAP_DECIMATOR_BLOCK 64u

typedef struct {
  dap_iir_halfband stages[DAP_DECIMATOR_MAX_STAGES];
  float even[DAP_DECIMATOR_MAX_STAGES]; /* each stage's even input, waiting for its odd one */
  uint32_t next_stages, num_stages;     /* num_stages: in effect since the last 64-sample boundary */
  int32_t configured;                   /* Vital's num_stages_: -1 until a nonzero count is set up */
  uint32_t phase;                       /* frames into the current 64-frame block */
  float y;                              /* the last decimated sample: Vital's output */
  uint32_t emitted, group;              /* frames of out[] emitted, and how many it holds */
  dap_oversampler up;                   /* interpolates y back to the input rate */
  float out[1u << DAP_DECIMATOR_MAX_STAGES];
} dap_decimator;

DAP_INLINE void dap_decimator_set(dap_decimator *d, uint32_t param, float value) {
  if (param == DAP_DECIMATOR_OVERSAMPLING) d->next_stages = (uint32_t)dap_clamp(value, 0.0f, 3.0f);
}

DAP_INLINE void dap_decimator_reset(dap_decimator *d) {
  for (uint32_t i = 0; i < DAP_DECIMATOR_MAX_STAGES; i++) {
    dap_iir_halfband_reset(&d->stages[i]);
    d->even[i] = 0.0f;
  }
  dap_oversampler_reset(&d->up);
  for (uint32_t i = 0; i < (1u << DAP_DECIMATOR_MAX_STAGES); i++) d->out[i] = 0.0f;
  d->y = 0.0f;
  d->emitted = d->group = 1;
}

DAP_INLINE void dap_decimator_init(dap_decimator *d, float sample_rate) {
  (void)sample_rate;
  d->next_stages = d->num_stages = 1; /* 2x, the spec default */
  d->configured = -1;
  d->phase = 0;
  for (uint32_t i = 0; i < DAP_DECIMATOR_MAX_STAGES; i++) d->stages[i].sharp = 0;
  dap_oversampler_init(&d->up, DAP_DECIMATOR_MAX_STAGES);
  dap_decimator_reset(d);
}

/* Decimator::process's stage setup for `stages` stages; the interpolators start over whenever Vital's stages do. */
DAP_INLINE void dap_decimator_configure(dap_decimator *d, uint32_t stages) {
  d->num_stages = stages;
  if (stages == 0 || (int32_t)stages == d->configured) return;
  for (uint32_t i = 0; i < stages; i++) dap_iir_halfband_reset(&d->stages[i]);
  dap_oversampler_reset(&d->up);
  d->configured = (int32_t)stages;
  for (uint32_t i = 0; i < DAP_DECIMATOR_MAX_STAGES; i++) d->stages[i].sharp = i == stages - 1;
}

/* Streaming form: stage s takes an input whenever the s lowest bits of the frame count are all 1, and that input is
   its odd one when bit s is 1. A completed y[m] is interpolated into out[], which this frame and the next F - 1 emit.
   After a change of the factor, the frames before the first new group completes finish the last group's samples and
   then repeat its last one. */
DAP_INLINE float dap_decimator_tick(dap_decimator *d, float x) {
  if (d->phase == 0) {
    dap_decimator_configure(d, d->next_stages);
    dap_oversampler_flush(&d->up);
  }
  const uint32_t phase = d->phase;
  d->phase = (phase + 1u) % DAP_DECIMATOR_BLOCK;
  if (d->num_stages == 0) { /* a later factor starts from the last sample passed */
    d->group = d->emitted = 1;
    return d->y = d->out[0] = x;
  }
  float v = x;
  for (uint32_t s = 0; s < d->num_stages; s++) {
    if (!((phase >> s) & 1u)) {
      d->even[s] = v;
      return d->out[d->emitted < d->group ? d->emitted++ : d->group - 1u];
    }
    v = dap_iir_halfband_decimate(&d->stages[s], d->even[s], v);
  }
  d->y = v;
  dap_v4 up[1u << DAP_DECIMATOR_MAX_STAGES], in = { v, 0.0f, 0.0f, 0.0f };
  d->group = 1u << d->num_stages;
  switch (d->num_stages) { /* constant stage counts unroll the chains; by 2 both paths share one vector */
    case 1:
      dap_oversampler_up2(&d->up, in, up, 1);
      d->out[0] = up[0][0];
      d->out[1] = up[0][2];
      d->emitted = 1;
      return d->out[0];
    case 2: dap_oversampler_up_n(&d->up, in, up, 2); break;
    default: dap_oversampler_up_n(&d->up, in, up, 3); break;
  }
  for (uint32_t i = 0; i < d->group; i++) d->out[i] = up[i][0];
  d->emitted = 1;
  return d->out[0];
}

DAP_INLINE void dap_decimator_process(dap_decimator *d, const float *in, float *out, uint32_t frames) {
  for (uint32_t i = 0; i < frames; i++) out[i] = dap_decimator_tick(d, in[i]);
}

#endif
