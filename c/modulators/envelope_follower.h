/* Envelope follower: turns the level of a stereo input into a control signal in [0, 1], for ducking, auto-wah or any
   parameter that should follow loudness. Inputs left and right, one output; the detection is linked.

   Level: the peak detector follows p = max(|left|, |right|), the RMS detector follows p^2, each with the smooth
   branching follower of Giannoulis, Massberg and Reiss ("Digital Dynamic Range Compressor Design - A Tutorial and
   Analysis", JAES 60(6), 2012; c/lib/dynamics.h): env' = a env + (1 - a) in with a = exp(-1 / (attack fs)) while the
   input is above env and exp(-1 / (release fs)) otherwise, 0 for a time of 0. The level is 20 log10 env (peak) or
   10 log10 env (rms, the dB of the root of the mean square), floored at -120 dB. With attack equal to release the RMS
   detector is the one-pole mean square, 3 dB below a sine's peak, and the peak detector the mean of |x|; a faster
   attack pulls either toward the peaks, and attack 0 with a long release holds them.
   Map: v = clamp((level - low) / (high - low), 0, 1), so `low` and below give 0, `high` and above give 1, linear in
   dB between; invert gives 1 - v, a control that falls as the input gets louder (ducking). When high <= low the map
   is a step at `low`, v = 1 where level >= low and 0 below, the limit of the linear map as high comes down to low;
   invert flips it the same way.

   Why this design: following the linear level gives a release that falls at a constant rate in dB toward silence, as
   an analog rectifier with an RC does, so a control driven by it decays the way a sound does; a follower of the dB
   value would chase the -120 dB floor at every zero crossing. Mapping in dB matches how loudness is heard. Taking the
   louder channel, not the mean over channels, reads a signal in one channel at the level it has in both.

   Parameters: attack (s, 0 to 1, default 0.005), release (s, 0 to 5, default 0.1), detector (0 peak, 1 rms; default
   0), low (dB, -100 to 0, default -60), high (dB, -60 to 12, default 0), invert (0 off, 1 on; default 0). Changes
   apply from the next sample; a detector change keeps the follower's state and reads it the new way (a peak value as
   a mean square), so the output jumps once and then follows the new detector. A reset sets the follower to 0, so
   silence then gives 0 (1 inverted). No latency.

   VERIFIED: tests/modulators/envelope_follower.test.ts at 48 kHz, with peak and rms detectors: the output from
   silence to a constant level, the rise to a louder one and the release to a quieter one equal the map of the
   follower's closed form (env = target + (start - target) a^(k+1)) within 1e-6 (map from -100 to +12 dB); steady
   levels from -110 to +6 dB map within 1e-6 for (low, high) = (-60, 0), (-40, -10) and (-100, 12), inverted to 1
   minus that; high <= low gives the step at low; a 1 kHz sine at 0.5 reads -9.03 dB within 0.05 dB through rms with
   attack and release 0.05 s, and -6.02 dB through peak with attack 0 and release 0.5 s; noise and tones under three settings follow a double-precision model of
   this header within 3e-5 (1.1e-5 measured with rms and a 1 s release, where the float follower's roundings add up);
   the louder channel sets the level whichever side it is on; silence gives 0, inverted 1; a reset at frame n gives a
   fresh instance's output from n on. Following |x| instead of x^2 in rms, or swapping the attack and release
   coefficients, fails these tests (checked by mutation, 2026-12-05). */
#ifndef DAP_ENVELOPE_FOLLOWER_H
#define DAP_ENVELOPE_FOLLOWER_H

#include "../lib/dynamics.h"

enum {
  DAP_ENVELOPE_FOLLOWER_ATTACK = 0,
  DAP_ENVELOPE_FOLLOWER_RELEASE = 1,
  DAP_ENVELOPE_FOLLOWER_DETECTOR = 2,
  DAP_ENVELOPE_FOLLOWER_LOW = 3,
  DAP_ENVELOPE_FOLLOWER_HIGH = 4,
  DAP_ENVELOPE_FOLLOWER_INVERT = 5,
  DAP_ENVELOPE_FOLLOWER_PARAMS = 6
};

typedef struct {
  float sample_rate;
  float attack, release;  /* coefficients */
  uint32_t rms, invert;
  float low, high, scale; /* scale = 1 / (high - low), 0 when high <= low (the step) */
  dap_dyn_follower env;   /* the followed peak, or mean square */
} dap_envelope_follower;

DAP_INLINE void dap_envelope_follower_set(dap_envelope_follower *f, uint32_t param, float value) {
  switch (param) {
    case DAP_ENVELOPE_FOLLOWER_ATTACK:
      f->attack = dap_dyn_coefficient(dap_clamp(value, 0.0f, 1.0f), f->sample_rate);
      return;
    case DAP_ENVELOPE_FOLLOWER_RELEASE:
      f->release = dap_dyn_coefficient(dap_clamp(value, 0.0f, 5.0f), f->sample_rate);
      return;
    case DAP_ENVELOPE_FOLLOWER_DETECTOR: f->rms = (uint32_t)dap_clamp(value + 0.5f, 0.0f, 1.0f); return;
    case DAP_ENVELOPE_FOLLOWER_LOW: f->low = dap_clamp(value, -100.0f, 0.0f); break;
    case DAP_ENVELOPE_FOLLOWER_HIGH: f->high = dap_clamp(value, -60.0f, 12.0f); break;
    case DAP_ENVELOPE_FOLLOWER_INVERT: f->invert = (uint32_t)dap_clamp(value + 0.5f, 0.0f, 1.0f); return;
    default: return;
  }
  f->scale = f->high > f->low ? (float)(1.0 / ((double)f->high - (double)f->low)) : 0.0f;
}

DAP_INLINE void dap_envelope_follower_reset(dap_envelope_follower *f) { f->env.input = f->env.distance = 0.0f; }

DAP_INLINE void dap_envelope_follower_init(dap_envelope_follower *f, float sample_rate) {
  f->sample_rate = sample_rate;
  f->low = -60.0f;
  f->high = 0.0f;
  dap_envelope_follower_set(f, DAP_ENVELOPE_FOLLOWER_ATTACK, 0.005f);
  dap_envelope_follower_set(f, DAP_ENVELOPE_FOLLOWER_RELEASE, 0.1f);
  dap_envelope_follower_set(f, DAP_ENVELOPE_FOLLOWER_DETECTOR, 0.0f);
  dap_envelope_follower_set(f, DAP_ENVELOPE_FOLLOWER_LOW, -60.0f);
  dap_envelope_follower_set(f, DAP_ENVELOPE_FOLLOWER_HIGH, 0.0f);
  dap_envelope_follower_set(f, DAP_ENVELOPE_FOLLOWER_INVERT, 0.0f);
  dap_envelope_follower_reset(f);
}

/* The map of a level in dB to [0, 1], before inversion. */
DAP_INLINE float dap_envelope_follower_map(const dap_envelope_follower *f, float level_db) {
  if (f->scale == 0.0f) return level_db >= f->low ? 1.0f : 0.0f;
  float v = (level_db - f->low) * f->scale;
  return v > 0.0f ? (v < 1.0f ? v : 1.0f) : 0.0f;
}

DAP_INLINE void dap_envelope_follower_process(dap_envelope_follower *f, const float *left, const float *right,
                                              float *out, uint32_t frames) {
  dap_dyn_follower env = f->env;
  float attack = f->attack, release = f->release;
  uint32_t rms = f->rms, invert = f->invert;
  for (uint32_t i = 0; i < frames; i++) {
    float l = fabsf(left[i]), r = fabsf(right[i]), p = 0.0f;
    p = l > p ? l : p; /* a NaN sample counts as silence */
    p = r > p ? r : p;
    p = p < DAP_DYN_CEILING ? p : DAP_DYN_CEILING;
    float level = dap_dyn_follow(&env, rms ? p * p : p, attack, release);
    float v = dap_envelope_follower_map(f, rms ? dap_dyn_power_db(level) : dap_dyn_db(level));
    out[i] = invert ? 1.0f - v : v;
  }
  f->env = env;
}

#endif
