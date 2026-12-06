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
   apply from the next sample, attack, release, low and high through glides (below); a detector change keeps the
   follower's state and reads it the new way (a peak value as a mean square), so the output jumps once and then
   follows the new detector, and an invert change flips the output at once. Parameters set before the first sample or
   right after a reset apply at once. A reset sets the follower to 0, so silence then gives 0 (1 inverted), and ends
   the glides. No latency.

   Glides: attack and release glide their coefficients (c/lib/dynamics.h, dap_dyn_glide_init). A change of low or high
   maps the level the new way at once, and the output glides from its last value onto the new map: on the sample of
   the change the module adds the old map's value minus the new one's to an offset, which falls to 0 through
   c/lib/smooth.h's two-stage glide over 10 ms (dap_smooth2), before invert. A block that starts with every glide at
   rest and the map unchanged takes the loop of the build before. Why: a change of low or high stepped the output, a
   time constant stepped the follower's speed, and one stepped to 0 snapped the follower onto its input. Why an offset
   rather than a glide of low and high: the map is clamped at low and high, and a glide carries that corner across the
   level at the glide's speed. VERIFIED (2026-12-06, tests/click.ts' jumpScores, the output as a gain on a 220 Hz sine
   at 0.5, changed at its crest; worst of 16 phases of the sine, the change moved 0 to 210 frames past the crest in
   14-frame steps): before, attack scored 89.85 / 2.78 (jump / slow turn), release 1.00 / 4.10, low 40.31 / 151.89 and
   high 59.28 / 17.06. Glides of low and high in dB scored low 0 -> -100 dB at 9.68 with 10 ms and 2.84 with 30 ms
   (5.40 at the worst phase): the level, -6.5 dB, crosses low 6.5% into the glide, where a 10 ms glide moves 5.4 times
   faster than the 100 ms turn (computed from its step response). With the offset and the coefficient glides: attack
   1.02 / 1.01, release 1.00 / 1.01, low 1.09 / 1.00, high 1.02 / 1.00; at the worst phase at most 1.09.

   VERIFIED: tests/modulators/envelope_follower.test.ts at 48 kHz, with peak and rms detectors: the output from
   silence to a constant level, the rise to a louder one and the release to a quieter one equal the map of the
   follower's closed form (env = target + (start - target) a^(k+1)) within 1e-6 (map from -100 to +12 dB); steady
   levels from -110 to +6 dB map within 1e-6 for (low, high) = (-60, 0), (-40, -10) and (-100, 12), inverted to 1
   minus that; high <= low gives the step at low; a 1 kHz sine at 0.5 reads -9.03 dB within 0.05 dB through rms with
   attack and release 0.05 s, and -6.02 dB through peak with attack 0 and release 0.5 s; noise and tones under three
   settings follow a double-precision model of this header within 3e-5 (1.1e-5 measured with rms and a 1 s release,
   where the float follower's roundings add up); the louder channel sets the level whichever side it is on; silence
   gives 0, inverted 1; a reset at frame n gives a fresh instance's output from n on. Following |x| instead of x^2 in
   rms, or swapping the attack and release coefficients, fails these tests (checked by mutation, 2026-12-05).
   VERIFIED: tests/modulators/envelope_follower.test.ts, glides (2026-12-06): attack 1 s -> 0, release 5 s -> 0, low
   0 -> -100 and -60 -> -25 dB, high 0 -> 12 and 12 -> -60 dB jump and turn below 3; on a steady -20 dB level, a jump
   of low to -30 dB or high to -10 dB gives the new map plus the old map's difference times a^n (1 + n (1 - a)) within
   1e-6 (a = exp(-1 / (0.005 fs)); 9.9e-7 measured, the glide's 1e-6 snap), and from 4,000 samples on the output of a
   render held at the new setting, bit for bit. 3d87fea's build fails both.
   VERIFIED (2026-12-06): without events this build renders bit for bit what 3d87fea renders (compiled into tmp/):
   44.1, 48 and 96 kHz; noise and kick-like bursts with NaN, infinities, a subnormal and -0; the defaults, every
   parameter held at 0, 25, 75 and 100% of its range (detector and invert at each value) and two combinations; with
   and without a reset (126 output channels, compared with Object.is).
   VERIFIED (scripts/ab.mjs against 3d87fea's build in tmp/, 2026-12-06, Apple M5 Max under other agents' load (load
   average 8 to 10), two runs of 20 and 30 rounds of 1 s after 20 s of warm-up, stereo noise at the defaults, median
   ns per sample, Node 26.13.1 / Bun 1.4.3, identical output): 2.39 -> 2.7 and 2.43 -> 2.42 / 3.09 -> 3.28 and 2.63 ->
   2.58 (x1.13 and x1.00 / x1.06 and x0.98), and a third Node run of 60 rounds of 2 s 2.72 -> 2.69 (x0.99): no cost
   above the noise; a block at rest checks the glides once and takes the loop of the build before. */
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

#define DAP_ENVELOPE_FOLLOWER_SNAP 1e-6f /* the map's glide takes its target, the new map, this close */

typedef struct {
  float sample_rate;
  float attack, release;  /* coefficients (their targets) */
  uint32_t rms, invert;
  float low, high, scale; /* scale = 1 / (high - low), 0 when high <= low (the step); as set */
  float low_now, scale_now; /* the map the output follows: low and scale as of the last sample */
  int fresh;              /* no sample since init or reset: a new map applies at once */
  dap_smooth2 glide_attack, glide_release; /* the coefficients while they glide (c/lib/dynamics.h) */
  dap_smooth2 offset;     /* the output's distance to the map, gliding to 0 after a map change */
  dap_dyn_follower env;   /* the followed peak, or mean square */
} dap_envelope_follower;

DAP_INLINE void dap_envelope_follower_set(dap_envelope_follower *f, uint32_t param, float value) {
  switch (param) {
    case DAP_ENVELOPE_FOLLOWER_ATTACK:
      f->attack = dap_dyn_coefficient(dap_clamp(value, 0.0f, 1.0f), f->sample_rate);
      dap_smooth2_set(&f->glide_attack, f->attack);
      return;
    case DAP_ENVELOPE_FOLLOWER_RELEASE:
      f->release = dap_dyn_coefficient(dap_clamp(value, 0.0f, 5.0f), f->sample_rate);
      dap_smooth2_set(&f->glide_release, f->release);
      return;
    case DAP_ENVELOPE_FOLLOWER_DETECTOR: f->rms = (uint32_t)dap_clamp(value + 0.5f, 0.0f, 1.0f); return;
    case DAP_ENVELOPE_FOLLOWER_LOW: f->low = dap_clamp(value, -100.0f, 0.0f); break;
    case DAP_ENVELOPE_FOLLOWER_HIGH: f->high = dap_clamp(value, -60.0f, 12.0f); break;
    case DAP_ENVELOPE_FOLLOWER_INVERT: f->invert = (uint32_t)dap_clamp(value + 0.5f, 0.0f, 1.0f); return;
    default: return;
  }
  f->scale = f->high > f->low ? (float)(1.0 / ((double)f->high - (double)f->low)) : 0.0f;
  if (f->fresh) f->low_now = f->low, f->scale_now = f->scale;
}

DAP_INLINE void dap_envelope_follower_reset(dap_envelope_follower *f) {
  f->env.input = f->env.distance = 0.0f;
  dap_smooth2_reset(&f->glide_attack);
  dap_smooth2_reset(&f->glide_release);
  dap_smooth2_reset(&f->offset);
  f->low_now = f->low, f->scale_now = f->scale;
  f->fresh = 1;
}

DAP_INLINE void dap_envelope_follower_init(dap_envelope_follower *f, float sample_rate) {
  f->sample_rate = sample_rate;
  f->low = -60.0f;
  f->high = 0.0f;
  f->fresh = 1;
  dap_dyn_glide_init(&f->glide_attack, 0.0f, sample_rate);
  dap_dyn_glide_init(&f->glide_release, 0.0f, sample_rate);
  dap_smooth2_init(&f->offset, 0.0f, dap_smooth_coefficient2(DAP_SMOOTH_SECONDS, sample_rate),
                   DAP_ENVELOPE_FOLLOWER_SNAP);
  dap_envelope_follower_set(f, DAP_ENVELOPE_FOLLOWER_ATTACK, 0.005f);
  dap_envelope_follower_set(f, DAP_ENVELOPE_FOLLOWER_RELEASE, 0.1f);
  dap_envelope_follower_set(f, DAP_ENVELOPE_FOLLOWER_DETECTOR, 0.0f);
  dap_envelope_follower_set(f, DAP_ENVELOPE_FOLLOWER_LOW, -60.0f);
  dap_envelope_follower_set(f, DAP_ENVELOPE_FOLLOWER_HIGH, 0.0f);
  dap_envelope_follower_set(f, DAP_ENVELOPE_FOLLOWER_INVERT, 0.0f);
  dap_envelope_follower_reset(f);
}

/* The map of a level in dB to [0, 1], before inversion, with `scale` as dap_envelope_follower_set computes it. */
DAP_INLINE float dap_envelope_follower_map(float low, float scale, float level_db) {
  if (scale == 0.0f) return level_db >= low ? 1.0f : 0.0f;
  float v = (level_db - low) * scale;
  return v > 0.0f ? (v < 1.0f ? v : 1.0f) : 0.0f;
}

/* One block. `glides` (a constant at each call site) runs the coefficient glides and the map's offset; a block that
   starts with all of them at rest and the map unchanged takes the loop without them, the loop of the build before. */
DAP_INLINE void dap_envelope_follower_run(dap_envelope_follower *f, const float *left, const float *right, float *out,
                                          uint32_t frames, int glides) {
  dap_dyn_follower env = f->env;
  const float low = f->low, scale = f->scale;
  float attack = f->attack, release = f->release, low_now = f->low_now, scale_now = f->scale_now;
  dap_smooth2 ga = f->glide_attack, gr = f->glide_release, offset = f->offset;
  uint32_t rms = f->rms, invert = f->invert;
  for (uint32_t i = 0; i < frames; i++) {
    if (glides) { /* at rest the glides give the targets' own coefficients */
      attack = dap_smooth2_next(&ga);
      release = dap_smooth2_next(&gr);
    }
    float l = fabsf(left[i]), r = fabsf(right[i]), p = 0.0f;
    p = l > p ? l : p; /* a NaN sample counts as silence */
    p = r > p ? r : p;
    p = p < DAP_DYN_CEILING ? p : DAP_DYN_CEILING;
    float level = dap_dyn_follow(&env, rms ? p * p : p, attack, release);
    float db = rms ? dap_dyn_power_db(level) : dap_dyn_db(level);
    float v = dap_envelope_follower_map(low, scale, db);
    if (glides) {
      if (low_now != low || scale_now != scale) { /* a new map: the output keeps its value and glides onto it */
        float d = dap_envelope_follower_map(low_now, scale_now, db) - v;
        offset.value += d, offset.mid += d;
        low_now = low, scale_now = scale;
      }
      v += dap_smooth2_next(&offset); /* 0 at rest, and v + 0 = v for v in [0, 1] */
    }
    out[i] = invert ? 1.0f - v : v;
  }
  f->env = env;
  f->glide_attack = ga, f->glide_release = gr, f->offset = offset;
  f->low_now = low_now, f->scale_now = scale_now;
}

DAP_INLINE void dap_envelope_follower_process(dap_envelope_follower *f, const float *left, const float *right,
                                              float *out, uint32_t frames) {
  if (!frames) return;
  f->fresh = 0;
  int glides = f->low_now != f->low || f->scale_now != f->scale;
  dap_smooth2 *all[3] = {&f->glide_attack, &f->glide_release, &f->offset};
  /* Only dap_smooth2_next ends a glide's freshness (a set while fresh jumps); on one at rest it returns the value
     unchanged, so calling it once per block makes every later set glide. */
  for (uint32_t k = 0; k < 3u; k++)
    if (dap_smooth2_moving(all[k])) glides = 1;
    else (void)dap_smooth2_next(all[k]);
  if (glides) dap_envelope_follower_run(f, left, right, out, frames, 1);
  else dap_envelope_follower_run(f, left, right, out, frames, 0);
}

#endif
