/* Upsampling by 1, 2, 4 or 8 through sample repetition (a zero-order hold), ported from Vital
   (vendor/vital/src/synthesis/filters/upsampler.cpp, Upsampler, Copyright 2013-2019 Matt Tytel, GPL-3.0-or-later).
   Vital's effects engine feeds its oversampled effect chain this way and leaves the images to what follows: the
   chain ends in the decimator (filters/decimator), whose half-band stages attenuate what the hold leaves above the
   original band.

   Mapping onto this library's frame contract (one output frame per input frame). With F = 2^oversampling, the module
   reads the input stream at every F-th frame, counted from the stream start, as the low-rate signal and repeats each
   of those samples F times: out[F i + s] = x[F i] for s = 0 to F - 1. The output equals Vital's Upsampler fed with
   x[0], x[F], x[2F], ..., with no latency. As a stream-to-stream module that is sample and hold, which is what
   upsampling by repetition is once both sides run at one rate; the alternatives fit this contract worse: emitting the
   F-times-longer stream needs F output frames per input frame, and F output channels (one per sub-sample) would need a
   channel count that follows a parameter. Glue code that runs a core at F times the rate needs no module for this: it
   passes each sample to that core F times.

   Parameter: oversampling, Vital's own control (0 to 3), the factor F = 2^oversampling; 0 passes the input through.
   It takes effect at the next 64-sample boundary counted from the stream start, which is also a group boundary for
   every F. A reset zeroes the held sample, so an output frame never repeats input from before the reset: after a
   reset off a group start the output is 0 until the next group start, where silence would have given 0 anyway. The
   oversampling setting and the 64-sample grid are control state and stay. Vital's upsampler has no state to reset:
   it repeats each sample of one process() call within that call, so the held sample exists only in this port's
   frame mapping.
   VERIFIED: per tests/runtime.test.ts, after a reset on an odd frame (off every group) silence gives a fresh
   instance's output bit for bit; with the held sample kept, the same test failed (2026-12-04).
   VERIFIED: range and default are Vital's `oversampling` parameter (vendor/vital/src/common/synth_parameters.cpp:
   indexed, 0 to 3, default 1), which the effects engine (sound_engine.cpp) turns into the factor 1 << oversampling. The
   engine halves that factor once per power of two in sample_rate / 44,100 (integer division: once at 88.2 and 96 kHz);
   this port leaves that choice to the caller.
   VERIFIED: per tests/filters/upsampler.test.ts, the output equals Vital's frame for frame by 2 and 8 and across
   switches between 4, pass-through and 8, bit for bit; after a decimator at the same factor it is the decimator's
   output delayed by one frame. */
#ifndef DAP_UPSAMPLER_H
#define DAP_UPSAMPLER_H

#include "../dap.h"

enum { DAP_UPSAMPLER_OVERSAMPLING = 0, DAP_UPSAMPLER_PARAMS = 1 };
#define DAP_UPSAMPLER_BLOCK 64u

typedef struct {
  uint32_t next_oversampling, oversampling;
  uint32_t phase; /* frames into the current 64-frame block */
  float held;
} dap_upsampler;

DAP_INLINE void dap_upsampler_set(dap_upsampler *u, uint32_t param, float value) {
  if (param == DAP_UPSAMPLER_OVERSAMPLING) u->next_oversampling = (uint32_t)dap_clamp(value, 0.0f, 3.0f);
}

/* The held sample is past input: a reset zeroes it. */
DAP_INLINE void dap_upsampler_reset(dap_upsampler *u) { u->held = 0.0f; }

DAP_INLINE void dap_upsampler_init(dap_upsampler *u, float sample_rate) {
  (void)sample_rate;
  u->next_oversampling = u->oversampling = 1; /* 2x, the spec default */
  u->phase = 0;
  u->held = 0.0f;
}

DAP_INLINE float dap_upsampler_tick(dap_upsampler *u, float x) {
  if (u->phase == 0) u->oversampling = u->next_oversampling;
  if ((u->phase & ((1u << u->oversampling) - 1u)) == 0) u->held = x;
  u->phase = (u->phase + 1u) % DAP_UPSAMPLER_BLOCK;
  return u->held;
}

DAP_INLINE void dap_upsampler_process(dap_upsampler *u, const float *in, float *out, uint32_t frames) {
  dap_upsampler s = *u;
  for (uint32_t i = 0; i < frames; i++) out[i] = dap_upsampler_tick(&s, in[i]);
  *u = s;
}

#endif
