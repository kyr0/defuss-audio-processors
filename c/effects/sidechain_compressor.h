/* Sidechain compressor: a feed-forward compressor whose detector hears a key signal (source external) or the audio
   itself (source internal). Inputs audio left, audio right, key left, key right; outputs left and right, both with
   one gain. The EDM use: a kick on the key ducks a pad or a bass on the audio, and the release shapes the pump.

   Detection, per sample: each detector channel (the key's two, or the audio's) passes a second-order Butterworth
   highpass at `keyHighpass` (a linear trapezoidal SVF with Q = 1/sqrt 2, c/lib/dynamics.h), and the level is the
   larger |x| of the two in dB (floor -120 dB). The highpass acts on the detector only. At its lowest setting, 20 Hz,
   it is 3 dB down at 20 Hz and removes DC from the key; raised to 100-200 Hz it keeps a bass line on the key from
   ducking.

   Gain: the gain computer of Giannoulis, Massberg and Reiss ("Digital Dynamic Range Compressor Design - A Tutorial
   and Analysis", JAES 60(6), 2012; c/lib/dynamics.h) with a quadratic soft knee gives the gain reduction in dB, x_L =
   x_G - y_G >= 0; their smooth branching peak detector follows it, y_L' = a y_L + (1 - a) x_L with a = exp(-1 /
   (attack fs)) while x_L rises above y_L and exp(-1 / (release fs)) otherwise (0 for a time of 0). Then g = 10^((makeup
   - y_L) / 20) and the output is x + mix (g - 1) x: mix 1 is the compressed signal with makeup, a lower mix adds the
   dry signal back (parallel compression; makeup lifts the compressed part only).

   Why this design: following the gain reduction in dB after the gain computer is the placement the paper recommends,
   so attack and release act on the gain itself, in dB per time constant, whatever the ratio. The detector reads the sample peak, not an RMS, so a duck starts on the kick's first loud sample, which pumping needs.
   Linking the two detector channels by their maximum keeps the stereo image still when only one side of the key is
   loud. There is no lookahead and no latency.

   Parameters: threshold (dB, -60 to 0, default -24), ratio (1 to 100, default 4), knee (dB, 0 to 24, default 6),
   attack (s, 0 to 0.5, default 0.002), release (s, 0 to 2, default 0.15), keyHighpass (Hz, 20 to 2000, default 20),
   source (0 external key, 1 internal: the audio itself; default 0), makeup (dB, 0 to 24, default 0), mix (0 to 1,
   default 1). A change applies from the next sample; the follower keeps its state through it. A source change lets
   the highpass continue on the other signal, a click only the detector hears. A reset clears the highpass and the
   follower.

   Neutral settings: ratio 1 makes the reduction exactly 0 dB, so with makeup 0 the gain is exactly 1; mix 0 makes
   mix (g - 1) x a signed zero; a silent external key leaves the level at -120 dB, below every threshold. In all three
   cases the audio passes bit for bit.

   VERIFIED: per tests/effects/nonfinite.test.ts, one NaN and one infinite input sample leave the output finite again
   from the next process block on, at the clean render's level (fix of the 2026-12-05 review).
   VERIFIED: tests/effects/sidechain_compressor.test.ts at 48 kHz: with attack and release 0 and a steady key at
   fs/2 (which the highpass passes unchanged), the gain equals the paper's curve within 0.01 dB at levels from -60 to
   0 dB for (threshold, ratio, knee) = (-24, 4, 6), (-30, 100, 0) and (-20, 2, 24), and with makeup 6 dB and mix 0.5;
   after a key step from -40 to -6 dB and back, the reduction in dB follows 13.5 (1 - a^(k+1)) and then its value
   times r^(k+1) within 0.02 dB (attack 10 ms, release 100 ms); kick and noise keys, four settings among them source
   internal and attack and release 0, follow a double-precision model of this header within 2e-3 dB (the float
   highpass's error, 1.4e-4 of the signal at worst, measured); 60 Hz kicks on the key duck a steady 220 Hz tone by
   more than 10 dB 20 to 30 ms into each kick and, with release 0.1 s, leave it within 0.5 dB of the input before the
   next, while source internal holds the tone's level within 0.1 dB; a 50 Hz key at -6 dB ducks by more than 10 dB
   with keyHighpass 20 Hz and by less than 1 dB with 150 Hz (13.2 and 0.19 dB measured); a key in either channel
   gives both outputs the same gain; ratio 1, mix 0 and a silent key pass the audio bit for bit; a reset at frame n
   gives a fresh instance's output from n on. Swapping the attack and release coefficients, or the external and
   internal detector, fails these tests (checked by mutation, 2026-12-05). */
#ifndef DAP_SIDECHAIN_COMPRESSOR_H
#define DAP_SIDECHAIN_COMPRESSOR_H

#include "../lib/dynamics.h"

enum {
  DAP_SIDECHAIN_THRESHOLD = 0,
  DAP_SIDECHAIN_RATIO = 1,
  DAP_SIDECHAIN_KNEE = 2,
  DAP_SIDECHAIN_ATTACK = 3,
  DAP_SIDECHAIN_RELEASE = 4,
  DAP_SIDECHAIN_KEY_HIGHPASS = 5,
  DAP_SIDECHAIN_SOURCE = 6,
  DAP_SIDECHAIN_MAKEUP = 7,
  DAP_SIDECHAIN_MIX = 8,
  DAP_SIDECHAIN_PARAMS = 9
};

typedef struct {
  float sample_rate;
  float threshold, ratio, knee;
  dap_dyn_curve curve;
  float attack, release; /* follower coefficients */
  dap_dyn_svf highpass;
  uint32_t source;       /* 0 external key, 1 internal */
  float makeup, mix;     /* dB, 0..1 */
  float ic[2][2];        /* highpass state per detector channel */
  dap_dyn_follower reduction; /* the followed gain reduction y_L, dB */
} dap_sidechain_compressor;

DAP_INLINE void dap_sidechain_compressor_set(dap_sidechain_compressor *s, uint32_t param, float value) {
  switch (param) {
    case DAP_SIDECHAIN_THRESHOLD: s->threshold = dap_clamp(value, -60.0f, 0.0f); break;
    case DAP_SIDECHAIN_RATIO: s->ratio = dap_clamp(value, 1.0f, 100.0f); break;
    case DAP_SIDECHAIN_KNEE: s->knee = dap_clamp(value, 0.0f, 24.0f); break;
    case DAP_SIDECHAIN_ATTACK:
      s->attack = dap_dyn_coefficient(dap_clamp(value, 0.0f, 0.5f), s->sample_rate);
      return;
    case DAP_SIDECHAIN_RELEASE:
      s->release = dap_dyn_coefficient(dap_clamp(value, 0.0f, 2.0f), s->sample_rate);
      return;
    case DAP_SIDECHAIN_KEY_HIGHPASS:
      dap_dyn_svf_set(&s->highpass, dap_clamp(value, 20.0f, 2000.0f), 0.70710678f, s->sample_rate);
      return;
    case DAP_SIDECHAIN_SOURCE: s->source = (uint32_t)dap_clamp(value + 0.5f, 0.0f, 1.0f); return;
    case DAP_SIDECHAIN_MAKEUP: s->makeup = dap_clamp(value, 0.0f, 24.0f); return;
    case DAP_SIDECHAIN_MIX: s->mix = dap_clamp(value, 0.0f, 1.0f); return;
    default: return;
  }
  dap_dyn_curve_set(&s->curve, s->threshold, s->ratio, s->knee);
}

DAP_INLINE void dap_sidechain_compressor_reset(dap_sidechain_compressor *s) {
  s->ic[0][0] = s->ic[0][1] = s->ic[1][0] = s->ic[1][1] = 0.0f;
  s->reduction.input = s->reduction.distance = 0.0f;
}

DAP_INLINE void dap_sidechain_compressor_init(dap_sidechain_compressor *s, float sample_rate) {
  s->sample_rate = sample_rate;
  dap_sidechain_compressor_set(s, DAP_SIDECHAIN_THRESHOLD, -24.0f);
  dap_sidechain_compressor_set(s, DAP_SIDECHAIN_RATIO, 4.0f);
  dap_sidechain_compressor_set(s, DAP_SIDECHAIN_KNEE, 6.0f);
  dap_sidechain_compressor_set(s, DAP_SIDECHAIN_ATTACK, 0.002f);
  dap_sidechain_compressor_set(s, DAP_SIDECHAIN_RELEASE, 0.15f);
  dap_sidechain_compressor_set(s, DAP_SIDECHAIN_KEY_HIGHPASS, 20.0f);
  dap_sidechain_compressor_set(s, DAP_SIDECHAIN_SOURCE, 0.0f);
  dap_sidechain_compressor_set(s, DAP_SIDECHAIN_MAKEUP, 0.0f);
  dap_sidechain_compressor_set(s, DAP_SIDECHAIN_MIX, 1.0f);
  dap_sidechain_compressor_reset(s);
}

/* Highpassed detector sample of one channel. */
DAP_INLINE float dap_sidechain_highpass(const dap_dyn_svf *f, float *ic, float x) {
  float low, band = dap_dyn_svf_tick(f, ic, x, &low);
  return x - f->k * band - low;
}

/* in_l, in_r: audio; key_l, key_r: key; out may alias the audio. */
DAP_INLINE void dap_sidechain_compressor_process(dap_sidechain_compressor *s, const float *in_l, const float *in_r,
                                                 const float *key_l, const float *key_r, float *out_l, float *out_r,
                                                 uint32_t frames) {
  const float *det_l = s->source ? in_l : key_l, *det_r = s->source ? in_r : key_r;
  dap_dyn_svf hp = s->highpass;
  dap_dyn_curve curve = s->curve;
  float ic0[2] = {s->ic[0][0], s->ic[0][1]}, ic1[2] = {s->ic[1][0], s->ic[1][1]};
  dap_dyn_follower follower = s->reduction;
  float attack = s->attack, release = s->release, makeup = s->makeup, mix = s->mix;
  for (uint32_t i = 0; i < frames; i++) {
    float hl = fabsf(dap_sidechain_highpass(&hp, ic0, dap_dyn_sane(det_l[i])));
    float hr = fabsf(dap_sidechain_highpass(&hp, ic1, dap_dyn_sane(det_r[i])));
    float level = hr > hl ? hr : hl;
    float y = dap_dyn_follow(&follower, dap_dyn_reduction(&curve, dap_dyn_db(level)), attack, release);
    float w = mix * (dap_dyn_gain(makeup - y) - 1.0f) + 0.0f; /* + 0: mix 0 gives +0, so -0 inputs stay -0 */
    float l = in_l[i], r = in_r[i];
    out_l[i] = l + w * l;
    out_r[i] = r + w * r;
  }
  s->ic[0][0] = dap_dyn_flush(ic0[0]), s->ic[0][1] = dap_dyn_flush(ic0[1]);
  s->ic[1][0] = dap_dyn_flush(ic1[0]), s->ic[1][1] = dap_dyn_flush(ic1[1]);
  s->reduction = follower;
}

#endif
