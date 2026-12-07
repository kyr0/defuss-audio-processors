/* Upsampling by 1, 2, 4 or 8 for an oversampled chain, after Vital's Upsampler
   (vendor/vital/src/synthesis/filters/upsampler.cpp, Copyright 2013-2019 Matt Tytel, GPL-3.0-or-later), with its
   sample repetition replaced by the IIR half-band interpolators of c/lib/halfband.h. Vital's effects engine feeds its
   oversampled effect chain from an upsampler and ends it in the decimator (filters/decimator).
   Mapping onto this library's frame contract (one output frame per input frame). With F = 2^oversampling, the module
   reads the input stream at every F-th frame, counted from the stream start, as the low-rate signal, and on frames
   F i to F i + F - 1 emits the F samples the half-band cascade interpolates from x[F i]: the low-rate signal at F times
   its rate, without images. Fed every 48 kHz sample at every F-th frame of an F x 48 kHz stream (site/demos.ts), it
   is the upsampler of an oversampled chain; at one rate it is a rate reduction by F that keeps no anti-aliasing
   filter, so it follows a decimator there.
   Why interpolate rather than repeat as Vital does: repetition is a zero-order hold, whose images at k fs +- f fall
   off only as sin(x) / x, and a distortion after it turns them into intermodulation in the audio band. VERIFIED
   (2026-12-07, tmp/shots/os-probe.ts, a 1234.5 Hz tone through a hard clip at +18 dB, then the decimator): with
   repetition the chain left -40.3, -40.6 and -40.7 dB of energy off the tone's harmonics at 2x, 4x and 8x, no better
   than the clip at 48 kHz (-39.1 dB); with a band-limited upsampling (the resampler) -53.6, -66.0 and -78.1 dB. After
   the decimator at one rate the held output carried -21.9, -14.9 and -8.9 dB, heard as aliasing at 4x and 8x
   (reported by the user the same day). The half-band cascade keeps its passband to 0.45 of the low rate within
   1e-6 dB and its stopband 97.6 dB or more down, with a fractional group delay and no integer latency; an FIR
   interpolator of the same rejection would add latency of half its length.
   Parameter: oversampling, Vital's own control (0 to 3), the factor F = 2^oversampling; 0 passes the input through.
   It takes effect at the next 64-sample boundary counted from the stream start, which is also a group boundary for
   every F; a change of the factor starts the interpolators over. A reset clears them and the samples waiting, so an
   output frame never carries input from before the reset: after a reset off a group start the output is 0 until the
   next group start, where silence would have given 0 anyway. The oversampling setting and the 64-sample grid are
   control state and stay.
   VERIFIED: range and default are Vital's `oversampling` parameter (vendor/vital/src/common/synth_parameters.cpp:
   indexed, 0 to 3, default 1), which the effects engine (sound_engine.cpp) turns into the factor 1 << oversampling. The
   engine halves that factor once per power of two in sample_rate / 44,100 (integer division: once at 88.2 and 96 kHz);
   this port leaves that choice to the caller.
   VERIFIED: tests/filters/upsampler.test.ts checks what this comment states: the output depends only on every F-th
   input sample, equals the half-band cascade's interpolation, carries no image above the bound it states, and after a
   decimator at the same factor passes a tone in the decimated band and removes one above it.
   VERIFIED (2026-12-07, scripts/ab.mjs, 16 interleaved rounds against the repeating build, stereo noise): 0.6 to
   0.7 ns per sample before, 3.0 / 3.0, 4.4 / 3.6 and 2.7 / 2.8 ns after at 2x, 4x and 8x (Node / Bun). By 2 both paths
   of the halfband share one vector (3.0 against 4.8 ns with them apart); by 8 apart measured 2.7 against 4.4 ns. */
#ifndef DAP_UPSAMPLER_H
#define DAP_UPSAMPLER_H

#include "../dap.h"
#include "../lib/halfband.h"

enum { DAP_UPSAMPLER_OVERSAMPLING = 0, DAP_UPSAMPLER_PARAMS = 1 };
#define DAP_UPSAMPLER_BLOCK 64u

typedef struct {
  uint32_t next_oversampling, oversampling;
  uint32_t phase;         /* frames into the current 64-frame block */
  dap_oversampler up;
  float out[8];           /* the samples interpolated from the last group start */
} dap_upsampler;

DAP_INLINE void dap_upsampler_set(dap_upsampler *u, uint32_t param, float value) {
  if (param == DAP_UPSAMPLER_OVERSAMPLING) u->next_oversampling = (uint32_t)dap_clamp(value, 0.0f, 3.0f);
}

/* The interpolators and the samples waiting are past input: a reset clears them. */
DAP_INLINE void dap_upsampler_reset(dap_upsampler *u) {
  dap_oversampler_reset(&u->up);
  for (uint32_t i = 0; i < 8u; i++) u->out[i] = 0.0f;
}

DAP_INLINE void dap_upsampler_init(dap_upsampler *u, float sample_rate) {
  (void)sample_rate;
  u->next_oversampling = u->oversampling = 1; /* 2x, the spec default */
  u->phase = 0;
  dap_oversampler_init(&u->up, DAP_OVERSAMPLER_MAX_STAGES);
  dap_upsampler_reset(u);
}

/* The F samples interpolated from x; a constant stage count per case lets every allpass chain unroll. By 2, both
   paths of the halfband share one vector (lane 0 the channel); by 4 and 8 the paths run apart, which measured faster
   by 8 (the header's speed note). */
DAP_INLINE void dap_upsampler_interpolate(dap_upsampler *u, float x) {
  dap_v4 v = { x, 0.0f, 0.0f, 0.0f }, up[8];
  switch (u->oversampling) {
    case 1:
      dap_oversampler_up2(&u->up, v, up, 1);
      u->out[0] = up[0][0];
      u->out[1] = up[0][2];
      return;
    case 2: dap_oversampler_up_n(&u->up, v, up, 2); break;
    default: dap_oversampler_up_n(&u->up, v, up, 3); break;
  }
  for (uint32_t i = 0; i < (1u << u->oversampling); i++) u->out[i] = up[i][0];
}

/* A group of F frames never spans a 64-frame boundary (F divides 64), so the loop emits up to the end of a group or
   of the call at once. */
DAP_INLINE void dap_upsampler_process(dap_upsampler *u, const float *in, float *out, uint32_t frames) {
  for (uint32_t i = 0; i < frames;) {
    if (u->phase == 0) {
      if (u->next_oversampling != u->oversampling) {
        u->oversampling = u->next_oversampling;
        dap_upsampler_reset(u);
      }
      dap_oversampler_flush(&u->up);
    }
    const uint32_t F = 1u << u->oversampling, s = u->phase & (F - 1u);
    uint32_t n = (F == 1u ? DAP_UPSAMPLER_BLOCK - u->phase : F - s);
    if (n > frames - i) n = frames - i;
    if (F == 1u) {
      for (uint32_t k = 0; k < n; k++) out[i + k] = in[i + k];
    } else {
      if (s == 0) dap_upsampler_interpolate(u, in[i]);
      for (uint32_t k = 0; k < n; k++) out[i + k] = u->out[s + k];
    }
    u->phase = (u->phase + n) % DAP_UPSAMPLER_BLOCK;
    i += n;
  }
}

#endif
