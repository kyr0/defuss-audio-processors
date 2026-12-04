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

   Mapping onto this library's frame contract (one output frame per input frame), as for the half-band decimators: with
   F = 2^oversampling, each output y[m] is held for F frames from the frame that completes its group of F inputs,
   out[F m + F - 1] through out[F m + 2F - 2], with groups counted from the stream start. The hold keeps unity gain
   at DC and equals Vital's Upsampler at the same factor applied to the decimated stream, delayed by one frame, where
   zero-stuffing would divide the level by F and keep every image at full level; emitting y[m] on the frame that
   completes its group is the lowest latency the grouping allows. Glue code that runs at both rates chains
   dap_iir_halfband_decimate calls itself, one pair in, one sample out per stage.
   VERIFIED: per tests/filters/decimator.test.ts, every decimated sample equals Vital's by 2, 4 and 8 and across
   switches between 4, pass-through, 4 again and 2, bit for bit; by 2 the output equals the sharp half-band decimator's;
   by 4, tones from 500 Hz to 7 kHz come out at the product of the plain stage's response at 48 kHz and the sharp
   stage's at 24 kHz within 0.01 dB, or below -100 dB where that product is. */
#ifndef DAP_DECIMATOR_H
#define DAP_DECIMATOR_H

#include "iir_halfband_decimator.h"

enum { DAP_DECIMATOR_OVERSAMPLING = 0, DAP_DECIMATOR_PARAMS = 1 };
#define DAP_DECIMATOR_MAX_STAGES 3u /* Vital's sound engines build Decimator(3) */
#define DAP_DECIMATOR_BLOCK 64u

typedef struct {
  dap_iir_halfband stages[DAP_DECIMATOR_MAX_STAGES];
  float even[DAP_DECIMATOR_MAX_STAGES]; /* each stage's even input, waiting for its odd one */
  uint32_t next_stages, num_stages;     /* num_stages: in effect since the last 64-sample boundary */
  int32_t configured;                   /* Vital's num_stages_: -1 until a nonzero count is set up */
  uint32_t phase;                       /* frames into the current 64-frame block */
  float held;
} dap_decimator;

DAP_INLINE void dap_decimator_set(dap_decimator *d, uint32_t param, float value) {
  if (param == DAP_DECIMATOR_OVERSAMPLING) d->next_stages = (uint32_t)dap_clamp(value, 0.0f, 3.0f);
}

DAP_INLINE void dap_decimator_reset(dap_decimator *d) {
  for (uint32_t i = 0; i < DAP_DECIMATOR_MAX_STAGES; i++) {
    dap_iir_halfband_reset(&d->stages[i]);
    d->even[i] = 0.0f;
  }
  d->held = 0.0f;
}

DAP_INLINE void dap_decimator_init(dap_decimator *d, float sample_rate) {
  (void)sample_rate;
  d->next_stages = d->num_stages = 1; /* 2x, the spec default */
  d->configured = -1;
  d->phase = 0;
  for (uint32_t i = 0; i < DAP_DECIMATOR_MAX_STAGES; i++) d->stages[i].sharp = 0;
  dap_decimator_reset(d);
}

/* Decimator::process's stage setup for `stages` stages. */
DAP_INLINE void dap_decimator_configure(dap_decimator *d, uint32_t stages) {
  d->num_stages = stages;
  if (stages == 0 || (int32_t)stages == d->configured) return;
  for (uint32_t i = 0; i < stages; i++) dap_iir_halfband_reset(&d->stages[i]);
  d->configured = (int32_t)stages;
  for (uint32_t i = 0; i < DAP_DECIMATOR_MAX_STAGES; i++) d->stages[i].sharp = i == stages - 1;
}

/* Streaming form: stage s takes an input whenever the s lowest bits of the frame count are all 1, and that input is
   its odd one when bit s is 1. */
DAP_INLINE float dap_decimator_tick(dap_decimator *d, float x) {
  if (d->phase == 0) dap_decimator_configure(d, d->next_stages);
  float v = x;
  uint32_t s = 0;
  for (; s < d->num_stages; s++) {
    if (!((d->phase >> s) & 1u)) {
      d->even[s] = v;
      break;
    }
    v = dap_iir_halfband_decimate(&d->stages[s], d->even[s], v);
  }
  if (s == d->num_stages) d->held = v;
  d->phase = (d->phase + 1u) % DAP_DECIMATOR_BLOCK;
  return d->held;
}

DAP_INLINE void dap_decimator_process(dap_decimator *d, const float *in, float *out, uint32_t frames) {
  dap_decimator s = *d;
  for (uint32_t i = 0; i < frames; i++) out[i] = dap_decimator_tick(&s, in[i]);
  *d = s;
}

#endif
