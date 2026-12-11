/* Sidechain compressor: a feed-forward compressor whose detector hears a key signal (source external) or the audio
   itself (source internal). Inputs audio left, audio right, key left, key right; outputs left and right, both with
   one gain. The EDM use: a kick on the key ducks a pad or a bass on the audio, and the release shapes the pump.

   Detection, per sample: each detector channel (the key's two, or the audio's) passes a second-order Butterworth
   highpass at `keyHighpass` (a linear trapezoidal SVF with Q = 1/sqrt 2, c/lib/dynamics.h), and the level is the
   larger |x| of the two in dB (floor -120 dB). The highpass acts on the detector only. At its lowest setting, 20 Hz,
   it is 3 dB down at 20 Hz and removes DC from the key; raised to 100-200 Hz it keeps a bass line on the key from
   ducking.

   Detector modes (plans/01-existing-processors-20261210-bfd26955.md A5: "expose detector listen and peak/RMS modes as
   explicit additions"): `detector` rms replaces each channel's |x| by the root of its mean square, a one-pole of
   x^2 with a 10 ms time constant (DAP_SIDECHAIN_RMS_SECONDS), linked by the larger mean square, so a steady sine reads
   3.01 dB under its peak and a dense mix ducks by its body rather than its peaks. `listen` puts the detector's signal
   on the outputs, highpassed, as the gain computer hears it (the key, or the audio with source internal), without the
   lookahead's delay: to set keyHighpass by ear. Both run in the loop that runs the glides, so with both off the
   loops are those of the build before.

   Gain: the gain computer of Giannoulis, Massberg and Reiss ("Digital Dynamic Range Compressor Design - A Tutorial
   and Analysis", JAES 60(6), 2012; c/lib/dynamics.h) with a quadratic soft knee gives the gain reduction in dB, x_L =
   x_G - y_G >= 0; their smooth branching peak detector follows it, y_L' = a y_L + (1 - a) x_L with a = exp(-1 /
   (attack fs)) while x_L rises above y_L and exp(-1 / (release fs)) otherwise (0 for a time of 0). Then g =
   10^((makeup
   - y_L) / 20) and the output is x + mix (g - 1) x: mix 1 is the compressed signal with makeup, a lower mix adds the
   dry signal back (parallel compression; makeup lifts the compressed part only).

   Why this design: following the gain reduction in dB after the gain computer is the placement the paper recommends,
   so attack and release act on the gain itself, in dB per time constant, whatever the ratio. The detector reads the
   sample peak, not an RMS, so a duck starts on the kick's first loud sample, which pumping needs. Linking the two
   detector channels by their maximum keeps the stereo image still when only one side of the key is loud.

   Lookahead: the audio, not the detector, passes a delay of D = round(lookahead fs) samples, so the gain computed
   from the key at sample n acts on the audio of sample n - D. The reduction then builds up before the kick's first
   cycle reaches the output, where without lookahead any attack lets the onset through. The latency is D samples (0 at
   the default); a render needs a `tail` of at least the lookahead, or the end of the input stays in the delay. The
   delay is a ring of two interleaved channels, a power of two above round(0.01 fs) frames (4 KiB at 48 kHz, 64 KiB at
   768 kHz), written on every sample whatever the lookahead, so a later change reads real audio. A lookahead change
   crossfades from the old read position to the new one with a raised cosine over L = round(0.01 fs) samples: the
   weight of the new position is 0.5 - 0.5 cos(pi k / L) on the k-th sample, k = 1 .. L - 1, from the change's sample
   on, and the new position alone from then on. A change that arrives during a crossfade waits for its end and then
   fades the same way, so the read position never jumps. Why a crossfade, not a gliding delay: a delay that glides
   reads the audio at 1 - dD/dt times its speed, so a 5 ms change over a 10 ms time constant starts at half speed, an
   octave down, a chirp on every move; the crossfade keeps the pitch and costs a comb filter for 10 ms (between two
   copies of a tone D samples apart its level dips, at worst to silence for a half period's offset). Why a parameter
   and not the instance's capacity, as the limiter's lookahead: a duck is set by ear against the attack, on a running
   card, and a capacity is fixed for the instance's life. The price is a latency that changes with the parameter,
   which a host that compensates latency reads from it.

   Glides: threshold, knee and makeup glide in dB, ratio as its slope 1 - 1/ratio (the share of the overshoot removed,
   so the reduction above the knee glides linearly) and mix linearly, each through c/lib/smooth.h's two-stage glide
   over 10 ms (dap_smooth2, DAP_SMOOTH_SECONDS), shared by both channels; while a gain computer parameter glides, its
   curve is recomputed per sample, and at the targets it is the targets' own curve again. Why: makeup and mix act on
   the output directly, so a jump stepped it; threshold, ratio and knee step the gain computer, whose step the attack
   follower turns into a ramp of 2 ms (the default attack), a corner that is still heard as a click on a sustained
   sound. Attack and release glide their coefficients (c/lib/dynamics.h, dap_dyn_glide_init), read per sample in the
   loop that runs the other glides: a time stepped to 0 snapped the follower onto the reduction in one sample.
   keyHighpass acts through the detector and needs no glide (1.30 / 1.06 below).
   VERIFIED (2026-12-06, tests/click.ts' jumpScores, which changes a parameter at the sine's crest and scores the jump
   against a 100 ms turn and the turn against the settings held; worst of 16 phases of the sine, the change moved 0 to
   210 frames past the crest in 14-frame steps): with one-pole glides and stepped coefficients, attack scored 65.19 /
   7.02 (jump / turn, 0.5 s to 0: the snap), release 1.00 / 3.38 (the turn's last step to 0), makeup 7.46 / 1.05 (the
   one-pole's slope starts at its largest); now attack 1.00 / 1.00, release 1.00 / 1.00, makeup 1.05 / 1.00 and mix
   1.02 / 1.00 (2.90 before), at the worst phase at most 1.06.
   VERIFIED (tests/click.ts's probe, a 220 Hz sine at 0.5 on all four inputs, a jump from the default to 25% / 75% of
   the range, 2026-12-06): makeup 17.3 / 30.3 -> 0.54 / 0.17, mix 25.3 / 16.5 -> 0.38 / 0.59, lookahead 1.06 / 1.08;
   the other parameters scored at most 1.08 before and after. The probe jumps at a zero crossing of the sine; moved
   to its worst phase (0 to 217 frames later, 7-frame steps), threshold scored 23.3 / 0.47 and ratio 6.4 / 7.1 before
   their glides and 1.04 / 0.46 and 1.01 / 1.01 after, makeup 600 / 1051 -> 0.54 / 0.53, mix 880 / 573 -> 1.57 /
   0.69.
   VERIFIED (scripts/ab.mjs against the build without glides and lookahead, 2026-12-06, Apple M5 Max, load average 11
   to 15, 30 rounds of 1 s after 20 s of warm-up, noise on all four inputs, median ns per input sample, two runs, Node
   26.13.1 / Bun 1.4.3): defaults 3.75 -> 3.78 and 3.31 -> 3.19 / 3.63 -> 3.56 and 3.59 -> 3.95 (x1.01 and x0.96 /
   x0.98 and x1.10, identical output); lookahead 5 ms against the old build without it x0.95 and x0.91 / x0.91 and
   x1.01: no cost above the noise. A block that starts with no glide and no crossfade moving takes a loop without
   them, the loop of the build before plus the ring; the first build, with both in the one loop, measured x1.18 /
   x1.40 (12 rounds).
   VERIFIED (2026-12-06): with lookahead 0 and no parameter event this build renders bit for bit what 5c848f2 renders
   (compiled into tmp/): 44.1, 48 and 96 kHz; noise and kick-like input with NaN, infinities, a subnormal and -0; the
   defaults, every other parameter held at four values across its range, source internal and two combinations,
   lookahead unset and set to 0; with and without a reset (420 output channels, NaN compared as NaN). Parameter events
   now glide or fade, so renders with them differ by design.

   Parameters: threshold (dB, -60 to 0, default -24), ratio (1 to 100, default 4), knee (dB, 0 to 24, default 6),
   attack (s, 0 to 0.5, default 0.002), release (s, 0 to 2, default 0.15), keyHighpass (Hz, 20 to 2000, default 20),
   source (0 external key, 1 internal: the audio itself; default 0), makeup (dB, 0 to 24, default 0), mix (0 to 1,
   default 1), lookahead (s, 0 to 0.01, default 0), detector (0 peak, 1 rms; default 0), listen (0 off, 1 on;
   default 0). Parameters set before the first sample, or right after a reset,
   apply at once; later changes glide or fade as above, attack and release too, from the next sample, and the follower
   keeps its state through them. A source change lets the highpass continue on the other signal, a click only the
   detector hears. A reset clears the highpass, the follower and the delay, and ends every glide and crossfade at its
   target.

   Neutral settings: ratio 1 makes the reduction exactly 0 dB, so with makeup 0 the gain is exactly 1; mix 0 makes
   mix (g - 1) x a signed zero; a silent external key leaves the level at -120 dB, below every threshold. In all three
   cases the audio passes bit for bit, delayed by the lookahead.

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
   internal detector, fails these tests (checked by mutation, 2026-12-05).
   VERIFIED: tests/effects/sidechain_compressor.test.ts, glides and lookahead (2026-12-06): every continuous
   parameter scores below 3 on the probe; after a makeup jump to 12 dB the gain in dB follows 12 (1 - a^(k+1)) within
   2e-3 dB and then equals a render that started at 12 dB bit for bit; after a mix jump from 1 to 0 under 13.5 dB of
   reduction the gain follows 1 + a^(k+1) (g - 1) within 1e-5 and then passes the audio bit for bit; after a threshold
   jump from -24 to -36 dB (attack, release and knee 0) the reduction follows 0.75 (level - T_k) with the gliding
   threshold T_k within 2e-3 dB; with ratio 1 the output is the audio delayed by round(lookahead fs) samples, bit for
   bit, for 1, 5 and 10 ms at 44.1, 48 and 96 kHz; a change from 2 to 7 ms gives the documented crossfade within 1e-6
   and the 7 ms delay bit for bit from its end on; a reset with lookahead 5 ms gives a fresh instance's output. On
   kicks (60 Hz, peak 0.9, decaying with 60 ms) under the default curve, the least reduced sample of the kick's first
   cycle, read at the delay, is reduced by 0.76 to 0.91 dB without lookahead (what is left of the previous kick's
   release) and, with lookahead equal to the attack, by 4.42 dB (attack 1 ms), 6.55 dB (2 ms) and 8.01 dB (5 ms);
   with twice the attack by more (11.26 dB at 2 ms). The test requires less than 1 dB without and more than 4 dB with
   lookahead at the attack time. The base build fails all of these but the reset test (checked 2026-12-06). With the
   two-stage glides (2026-12-06) the makeup, mix and threshold tests above model two one-poles in series, of a jump
   a^n (1 + n (1 - a)) remaining after n samples (a = exp(-1 / (0.005 fs))), within the same bounds; attack 0.5 s ->
   0, release 2 s -> 0, makeup 24 -> 0 and 0 -> 24 dB and mix 0 -> 1 jump and turn below 3. 3d87fea's build fails
   these.
   VERIFIED (2026-12-06): without events this build renders bit for bit what 3d87fea renders (compiled into tmp/):
   44.1, 48 and 96 kHz; noise and kick-like bursts with NaN, infinities, a subnormal and -0; the defaults, every
   parameter held at 0, 25, 75 and 100% of its range (source at each value) and two combinations; with and without a
   reset (420 output channels, compared with Object.is).
   VERIFIED (scripts/ab.mjs against 3d87fea's build in tmp/, 2026-12-06, Apple M5 Max under other agents' load (load
   average 8 to 10), two runs of 20 and 30 rounds of 1 s after 20 s of warm-up, noise on all four inputs at the
   defaults, median ns per sample, Node 26.13.1 / Bun 1.4.3, identical output): 4.06 -> 4.47 and 3.03 -> 3.01 / 4.34
   -> 4.25 and 3.36 -> 3.38 (x1.10 and x0.99 / x0.98 and x1.01), and a third Node run of 60 rounds of 2 s 3.06 -> 3.08
   (x1.01): no cost above the noise; a block at rest checks the glides once and takes the loop of the build before. */
#ifndef DAP_SIDECHAIN_COMPRESSOR_H
#define DAP_SIDECHAIN_COMPRESSOR_H

#include "../lib/dynamics.h"
#include "../lib/smooth.h"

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
  DAP_SIDECHAIN_LOOKAHEAD = 9,
  DAP_SIDECHAIN_DETECTOR = 10, /* 0 peak, 1 rms */
  DAP_SIDECHAIN_LISTEN = 11,   /* 0 off, 1 on: the outputs carry the detector's signal */
  DAP_SIDECHAIN_PARAMS = 12
};

#define DAP_SIDECHAIN_LOOKAHEAD_MAX 0.01f /* s */
#define DAP_SIDECHAIN_FADE 0.01           /* s: the crossfade from one lookahead to another */
#define DAP_SIDECHAIN_SNAP_DB 1e-4f       /* the glides of threshold, knee and makeup take their target this close, dB */
#define DAP_SIDECHAIN_SNAP_SLOPE 1e-6f    /* the slope's (1 - 1/ratio) */
#define DAP_SIDECHAIN_SNAP_MIX 1e-5f      /* and mix's */
#define DAP_SIDECHAIN_RMS_SECONDS 0.01    /* the rms detector's mean-square time constant */

typedef struct {
  float sample_rate;
  float threshold, ratio, knee;
  dap_dyn_curve curve;   /* the gain computer at the targets */
  dap_smooth2 glide[3];   /* threshold (dB), slope 1 - 1/ratio, knee (dB): the gain computer while it glides */
  float attack, release; /* follower coefficients (their targets) */
  dap_smooth2 glide_attack, glide_release; /* the coefficients while they glide (c/lib/dynamics.h) */
  dap_dyn_svf highpass;
  uint32_t source;       /* 0 external key, 1 internal */
  dap_smooth2 makeup, mix; /* dB, 0..1: each glides to its target */
  float ic[2][2];        /* highpass state per detector channel */
  dap_dyn_follower reduction; /* the followed gain reduction y_L, dB */
  float most;               /* telemetry: the largest y_L of the last process call, dB */
  float *ring;           /* the audio, left and right interleaved, mask + 1 frames */
  uint32_t mask, pos;    /* pos: the frame written next */
  uint32_t delay, target, next; /* the lookahead in samples now, asked for, and fading in */
  uint32_t fade, fade_length;   /* samples into the crossfade (0: none runs) and its length */
  int fresh;             /* no sample since init or reset: a lookahead change applies at once */
  uint32_t detector, listen; /* 0 peak, 1 rms; 0 off, 1 the detector's signal on the outputs */
  float rms_a;           /* the mean square's one-pole coefficient, exp(-1 / (DAP_SIDECHAIN_RMS_SECONDS fs)) */
  float ms[2];           /* the mean square per detector channel */
} dap_sidechain_compressor;

/* round(seconds x sample_rate) for a lookahead in [0, DAP_SIDECHAIN_LOOKAHEAD_MAX] s: the latency in samples. */
DAP_INLINE uint32_t dap_sidechain_lookahead(float seconds, float sample_rate) {
  return (uint32_t)(dap_clamp(seconds, 0.0f, DAP_SIDECHAIN_LOOKAHEAD_MAX) * sample_rate + 0.5f);
}

/* Frames of the audio ring: a power of two above the longest lookahead. */
DAP_INLINE uint32_t dap_sidechain_frames(float sample_rate) {
  return dap_pow2(dap_sidechain_lookahead(DAP_SIDECHAIN_LOOKAHEAD_MAX, sample_rate) + 1u);
}

/* Bytes of caller memory: the audio ring, two floats per frame. */
DAP_INLINE size_t dap_sidechain_compressor_bytes(float sample_rate) {
  return (size_t)dap_sidechain_frames(sample_rate) * 2u * sizeof(float);
}

DAP_INLINE void dap_sidechain_compressor_set(dap_sidechain_compressor *s, uint32_t param, float value) {
  switch (param) {
    case DAP_SIDECHAIN_THRESHOLD: s->threshold = dap_clamp(value, -60.0f, 0.0f); break;
    case DAP_SIDECHAIN_RATIO: s->ratio = dap_clamp(value, 1.0f, 100.0f); break;
    case DAP_SIDECHAIN_KNEE: s->knee = dap_clamp(value, 0.0f, 24.0f); break;
    case DAP_SIDECHAIN_ATTACK:
      s->attack = dap_dyn_coefficient(dap_clamp(value, 0.0f, 0.5f), s->sample_rate);
      dap_smooth2_set(&s->glide_attack, s->attack);
      return;
    case DAP_SIDECHAIN_RELEASE:
      s->release = dap_dyn_coefficient(dap_clamp(value, 0.0f, 2.0f), s->sample_rate);
      dap_smooth2_set(&s->glide_release, s->release);
      return;
    case DAP_SIDECHAIN_KEY_HIGHPASS:
      dap_dyn_svf_set(&s->highpass, dap_clamp(value, 20.0f, 2000.0f), 0.70710678f, s->sample_rate);
      return;
    case DAP_SIDECHAIN_SOURCE: s->source = (uint32_t)dap_clamp(value + 0.5f, 0.0f, 1.0f); return;
    case DAP_SIDECHAIN_MAKEUP: dap_smooth2_set(&s->makeup, dap_clamp(value, 0.0f, 24.0f)); return;
    case DAP_SIDECHAIN_MIX: dap_smooth2_set(&s->mix, dap_clamp(value, 0.0f, 1.0f)); return;
    case DAP_SIDECHAIN_LOOKAHEAD:
      s->target = dap_sidechain_lookahead(value, s->sample_rate);
      if (s->fresh) s->delay = s->target, s->fade = 0;
      return;
    case DAP_SIDECHAIN_DETECTOR: s->detector = (uint32_t)dap_clamp(value + 0.5f, 0.0f, 1.0f); return;
    case DAP_SIDECHAIN_LISTEN: s->listen = (uint32_t)dap_clamp(value + 0.5f, 0.0f, 1.0f); return;
    default: return;
  }
  dap_dyn_curve_set(&s->curve, s->threshold, s->ratio, s->knee);
  dap_smooth2_set(&s->glide[0], s->curve.threshold);
  dap_smooth2_set(&s->glide[1], s->curve.slope);
  dap_smooth2_set(&s->glide[2], s->curve.knee);
}

DAP_INLINE void dap_sidechain_compressor_reset(dap_sidechain_compressor *s) {
  s->ic[0][0] = s->ic[0][1] = s->ic[1][0] = s->ic[1][1] = 0.0f;
  s->ms[0] = s->ms[1] = 0.0f;
  s->reduction.input = s->reduction.distance = 0.0f;
  for (uint32_t k = 0; k < 3u; k++) dap_smooth2_reset(&s->glide[k]);
  dap_smooth2_reset(&s->makeup);
  dap_smooth2_reset(&s->mix);
  dap_smooth2_reset(&s->glide_attack);
  dap_smooth2_reset(&s->glide_release);
  for (uint32_t k = 0; k < 2u * (s->mask + 1u); k++) s->ring[k] = 0.0f;
  s->pos = 0;
  s->delay = s->target;
  s->fade = 0;
  s->fresh = 1;
}

/* `memory`: dap_sidechain_compressor_bytes(sample_rate) bytes, 4-byte aligned. */
DAP_INLINE void dap_sidechain_compressor_init(dap_sidechain_compressor *s, float sample_rate, void *memory) {
  s->sample_rate = sample_rate;
  s->ring = (float *)memory;
  s->mask = dap_sidechain_frames(sample_rate) - 1u;
  uint32_t fade = (uint32_t)(DAP_SIDECHAIN_FADE * (double)sample_rate + 0.5);
  s->fade_length = fade > 2u ? fade : 2u;
  s->target = 0;
  s->detector = s->listen = 0;
  s->rms_a = (float)exp(-1.0 / (DAP_SIDECHAIN_RMS_SECONDS * (double)sample_rate));
  float a = dap_smooth_coefficient2(DAP_SMOOTH_SECONDS, sample_rate);
  dap_smooth2_init(&s->glide[0], 0.0f, a, DAP_SIDECHAIN_SNAP_DB);
  dap_smooth2_init(&s->glide[1], 0.0f, a, DAP_SIDECHAIN_SNAP_SLOPE);
  dap_smooth2_init(&s->glide[2], 0.0f, a, DAP_SIDECHAIN_SNAP_DB);
  dap_smooth2_init(&s->makeup, 0.0f, a, DAP_SIDECHAIN_SNAP_DB);
  dap_smooth2_init(&s->mix, 1.0f, a, DAP_SIDECHAIN_SNAP_MIX);
  dap_dyn_glide_init(&s->glide_attack, 0.0f, sample_rate);
  dap_dyn_glide_init(&s->glide_release, 0.0f, sample_rate);
  dap_sidechain_compressor_set(s, DAP_SIDECHAIN_THRESHOLD, -24.0f);
  dap_sidechain_compressor_set(s, DAP_SIDECHAIN_RATIO, 4.0f);
  dap_sidechain_compressor_set(s, DAP_SIDECHAIN_KNEE, 6.0f);
  dap_sidechain_compressor_set(s, DAP_SIDECHAIN_ATTACK, 0.002f);
  dap_sidechain_compressor_set(s, DAP_SIDECHAIN_RELEASE, 0.15f);
  dap_sidechain_compressor_set(s, DAP_SIDECHAIN_KEY_HIGHPASS, 20.0f);
  dap_sidechain_compressor_set(s, DAP_SIDECHAIN_SOURCE, 0.0f);
  dap_sidechain_compressor_reset(s);
}

/* Highpassed detector sample of one channel. */
DAP_INLINE float dap_sidechain_highpass(const dap_dyn_svf *f, float *ic, float x) {
  float low, band = dap_dyn_svf_tick(f, ic, x, &low);
  return x - f->k * band - low;
}

/* One block. `general` (a constant at each call site) runs the glides and the lookahead's crossfade; a block that
   starts with none of them moving takes the loop without them, which is the loop of the build before the glides plus
   the audio ring. `delayed` (a constant too) reads the ring; at lookahead 0 the general loop reads it as well, and
   gets the same bits back. */
DAP_INLINE void dap_sidechain_compressor_run(dap_sidechain_compressor *s, const float *in_l, const float *in_r,
                                             const float *key_l, const float *key_r, float *out_l, float *out_r,
                                             uint32_t frames, int general, int delayed) {
  const float *det_l = s->source ? in_l : key_l, *det_r = s->source ? in_r : key_r;
  dap_dyn_svf hp = s->highpass;
  dap_dyn_curve curve = s->curve;
  dap_smooth2 glide[3] = {s->glide[0], s->glide[1], s->glide[2]};
  int gliding = dap_smooth2_moving(&glide[0]) | dap_smooth2_moving(&glide[1]) | dap_smooth2_moving(&glide[2]);
  float ic0[2] = {s->ic[0][0], s->ic[0][1]}, ic1[2] = {s->ic[1][0], s->ic[1][1]};
  dap_dyn_follower follower = s->reduction;
  float attack = s->attack, release = s->release;
  dap_smooth2 makeup = s->makeup, mix = s->mix, ga = s->glide_attack, gr = s->glide_release;
  float *ring = s->ring;
  const uint32_t mask = s->mask, target = s->target, length = s->fade_length;
  uint32_t pos = s->pos, delay = s->delay, next = s->next, fade = s->fade;
  float most = 0.0f;
  /* the rms detector and listen run in the general loop only (dap_sidechain_compressor_process sends them there), so
     the loops of the defaults stay those of the build before */
  const int rms = general && s->detector, listen = general && s->listen;
  const float ra = s->rms_a;
  float ms0 = s->ms[0], ms1 = s->ms[1];
  for (uint32_t i = 0; i < frames; i++) {
    if (general && gliding) { /* the curve at the glides' values; at their targets, the targets' own curve */
      float knee = dap_smooth2_next(&glide[2]);
      curve.threshold = dap_smooth2_next(&glide[0]);
      curve.slope = dap_smooth2_next(&glide[1]);
      curve.knee = knee;
      curve.inv_two_knee = knee > 0.0f ? 0.5f / knee : 0.0f;
      gliding = dap_smooth2_moving(&glide[0]) | dap_smooth2_moving(&glide[1]) | dap_smooth2_moving(&glide[2]);
      if (!gliding) curve = s->curve;
    }
    if (general) attack = dap_smooth2_next(&ga), release = dap_smooth2_next(&gr); /* at rest: the targets */
    float xl = dap_sidechain_highpass(&hp, ic0, dap_dyn_sane(det_l[i]));
    float xr = dap_sidechain_highpass(&hp, ic1, dap_dyn_sane(det_r[i]));
    float hl = fabsf(xl), hr = fabsf(xr), level;
    if (rms) { /* the larger mean square of the two channels, its root as the level */
      ms0 = ra * ms0 + (1.0f - ra) * xl * xl;
      ms1 = ra * ms1 + (1.0f - ra) * xr * xr;
      level = sqrtf(ms1 > ms0 ? ms1 : ms0);
    } else level = hr > hl ? hr : hl;
    float y = dap_dyn_follow(&follower, dap_dyn_reduction(&curve, dap_dyn_db(level)), attack, release);
    most = y > most ? y : most;
    float m = general ? dap_smooth2_next(&mix) : mix.value, up = general ? dap_smooth2_next(&makeup) : makeup.value;
    float w = m * (dap_dyn_gain(up - y) - 1.0f) + 0.0f; /* + 0: mix 0 gives +0, so -0 inputs stay -0 */
    /* The audio enters the ring and leaves it `delay` frames later; at delay 0 the same bits come back. */
    float l = in_l[i], r = in_r[i];
    ring[2u * pos] = l, ring[2u * pos + 1u] = r;
    if (general || delayed) {
      if (general && !fade && delay != target) next = target, fade = 1u;
      uint32_t at = 2u * ((pos - delay) & mask);
      l = ring[at], r = ring[at + 1u];
      if (general && fade) { /* a raised-cosine crossfade from the old read position to the new one */
        uint32_t to = 2u * ((pos - next) & mask);
        float c = 0.5f - 0.5f * cosf((float)DAP_PI * (float)fade / (float)length);
        l += c * (ring[to] - l);
        r += c * (ring[to + 1u] - r);
        if (++fade == length) delay = next, fade = 0;
      }
    }
    pos = (pos + 1u) & mask;
    if (listen) { /* the detector's signal as the gain computer hears it, highpassed */
      out_l[i] = xl;
      out_r[i] = xr;
      continue;
    }
    out_l[i] = l + w * l;
    out_r[i] = r + w * r;
  }
  s->ms[0] = dap_dyn_flush(ms0), s->ms[1] = dap_dyn_flush(ms1);
  s->ic[0][0] = dap_dyn_flush(ic0[0]), s->ic[0][1] = dap_dyn_flush(ic0[1]);
  s->ic[1][0] = dap_dyn_flush(ic1[0]), s->ic[1][1] = dap_dyn_flush(ic1[1]);
  s->reduction = follower;
  s->glide[0] = glide[0], s->glide[1] = glide[1], s->glide[2] = glide[2];
  s->makeup = makeup, s->mix = mix, s->glide_attack = ga, s->glide_release = gr;
  s->pos = pos, s->delay = delay, s->next = next, s->fade = fade;
  s->most = most;
}

/* in_l, in_r: audio; key_l, key_r: key; out may alias the audio. */
DAP_INLINE void dap_sidechain_compressor_process(dap_sidechain_compressor *s, const float *in_l, const float *in_r,
                                                 const float *key_l, const float *key_r, float *out_l, float *out_r,
                                                 uint32_t frames) {
  if (!frames) return;
  dap_smooth2 *all[7] = {&s->glide[0], &s->glide[1], &s->glide[2], &s->makeup, &s->mix, &s->glide_attack,
                         &s->glide_release};
  int general = s->fade || s->delay != s->target || s->detector || s->listen;
  /* Only dap_smooth_next ends a smoother's freshness (a set while fresh jumps); on one at rest it returns the value
     unchanged, so calling it once per block makes every later set glide. A lookahead change fades from now on too. */
  for (uint32_t k = 0; k < 7u; k++)
    if (dap_smooth2_moving(all[k])) general = 1;
    else (void)dap_smooth2_next(all[k]);
  s->fresh = 0;
  if (general) dap_sidechain_compressor_run(s, in_l, in_r, key_l, key_r, out_l, out_r, frames, 1, 1);
  else if (s->delay) dap_sidechain_compressor_run(s, in_l, in_r, key_l, key_r, out_l, out_r, frames, 0, 1);
  else dap_sidechain_compressor_run(s, in_l, in_r, key_l, key_r, out_l, out_r, frames, 0, 0);
}

#endif
