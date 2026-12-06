/* Transient shaper: raises or lowers the attack and the sustain of every sound independently of its level, on the
   principle of SPL's Transient Designer, differential envelopes. One output per input channel; the detection is
   linked, so every channel gets the same gain, computed from the largest |x| of any channel on each sample.

   Envelopes, all on the linear level:
   - E, the fast follower: the maximum of the linked |x| over the last W = round(0.02 fs) samples (a sliding window
     maximum by M. van Herk's and J. Gil and M. Werman's block method: the window is the previous block of W samples
     from the current position on plus the current block so far, so E = max(suffix maximum, prefix maximum), and a
     block's suffix maxima are computed once when it completes, about three comparisons per sample without a
     data-dependent loop). It rises on the sample a peak arrives (attack 0) and falls W samples after
     the peak (a hold of 20 ms, then release 0).
   - A, the slow-attack follower: follows E with time constant `speed` while E is above it and drops to E at once
     when E falls below it.
   - R, the slow-release follower: rises to E at once and falls toward E with time constant `length`.
   Both use the smooth branching follower of c/lib/dynamics.h, a = exp(-1 / (t fs)). With levels in dB (floor -120),
   the attack difference is E - A >= 0, large while a sound starts and 0 once A has caught up; the sustain difference
   is R - E >= 0, positive while a sound decays (and growing while it falls faster than R may), 0 on a steady sound.
   Each difference is capped at 24 dB, and the gain is g = clamp(attack min(E - A, 24) + sustain min(R - E, 24), -24,
   24) + output, in dB; y = x 10^(g / 20). The cap makes the amounts proportional: from silence E - A starts near
   120 dB, so without it any attack above 0.2 would hit the 24 dB clamp on every onset after a pause, and attack 0.5
   gives at most +12 dB with it.
   The gain in dB then glides toward that value through a one-pole smoother with a 1 ms time constant, and the output
   gain is added after it: g_s = g + a (g_s - g), a = exp(-1 / (0.001 fs)), taking g exactly once within 1e-6 dB. Why:
   E jumps at every onset and drops in one step where a peak leaves its window, and the differences pass those steps
   to the gain. VERIFIED: on the docs groove with the docs card's settings (attack 0.5, sustain -0.5, output -6) the
   unsmoothed gain jumped by up to 13.3 dB from one sample to the next, 100 times by more than 1 dB in 10.6 s, which
   was heard as crackle (reported 2026-12-05); with the smoother the largest move is 0.35 dB per sample. It costs 8%:
   9.24 -> 10.0 ns per sample (scripts/ab.mjs, Node 26.13.1, 12 rounds, stereo noise, attack 0.5, sustain -0.5).

   Why the fast follower is a 20 ms window maximum: a follower with an exponential release dips between the crests of
   a low tone, the more the longer the period, and both differences turn those dips into gain ripple, an amplitude
   modulation at twice the tone's frequency; a release long enough to bridge a bass tone's period would no longer
   follow a drum's decay. A window of 20 ms holds every crest until the next arrives for any tone above 25 Hz, so E
   stays flat on a steady tone (up to the spread of its sampled crests), A and R settle on it, both differences go
   to 0 and the tone passes at the output gain. The price: E reports a decay up to 20 ms late. Attack 0 and hold 20 ms
   are fixed because `speed` and `length`, the slow followers' times, set the shape, and nothing rises faster than the
   sample peak. A and R follow E, not |x|, so both differences compare against the same ripple-free level. There is no
   lookahead and no latency: a transient's gain starts to move on its first sample and covers 63% of its way in 1 ms.

   Parameters: attack (-1 to 1, default 0: +1 adds the attack difference in dB to the onset, -1 subtracts it), sustain
   (-1 to 1, default 0: +1 lengthens decays, -1 shortens them), speed (s, 0.001 to 0.1, default 0.02: A's attack
   time, so how long an onset counts as attack), length (s, 0.02 to 2, default 0.2: R's release time), output (dB,
   -24 to 24, default 0), mix (0 to 1, default 1). Changes apply from the next sample, output and mix as glides
   (below); those set before the first sample or right after a reset apply at once. A reset empties the window and the
   followers, as after init, and ends both glides at their targets. The window takes 2 round(0.02 fs) + 1 floats of
   instance memory (7,684 bytes at 48 kHz).

   Glides: output glides in dB and mix linearly toward a new value, each through c/lib/smooth.h's two-stage glide over
   10 ms (dap_smooth2, DAP_SMOOTH_SECONDS); while either moves, the dry part (1 - mix) o is recomputed per sample,
   and at their targets the gain is computed from the targets' own values, as before the glides. Why: both act on the
   output directly, after the 1 ms smoother of the shaped gain, so a jump stepped it. Attack and sustain need no glide
   of their own: they scale the differences before that smoother, which already moves the gain at most 24 (1 -
   e^(-1/48)) = 0.49 dB per sample. Speed and length are the followers' time constants and move nothing at once.
   VERIFIED (2026-12-06): tests/click.ts's probe (a 220 Hz sine at 0.5, a jump from the default to 25% / 75% of the
   range) scored output 26.0 / 26.0 before and 0.88 / 0.30 after; every other parameter 1.00 before and after (a
   steady tone has no attack or sustain difference). Moved to its worst phase (0 to 217 frames after the probe's zero
   crossing, 7-frame steps), output scored 903 / 904 before and 4.46 / 0.62 after: the one-pole starts with a corner
   in its slope, 12 dB per 10 ms at once, which shows where it meets a crest of the tone; the probe jumps where the
   tone crosses zero, 110 periods in, and does not see it. VERIFIED (2026-12-06, tests/click.ts' jumpScores, which
   changes a parameter at the sine's crest): the one-pole's output scored 12.99 (jump from 24 to -24 dB) against 1.14
   for the 100 ms turn; the two-stage glide, whose slope starts at 0, scores 1.11 / 1.06, and at most 1.11 at the
   worst of 16 phases of the sine (the change moved 0 to 210 frames past the crest in 14-frame steps). On a 200 Hz
   burst decaying with 0.1 s, a jump of mix from 1 to 0.25 30 samples into an onset at attack 1 moved the gain by 6.36
   dB in one sample before and by at most 0.27 dB after, what the onset itself moves it (0.28 dB); a jump of attack
   from 0 to 1 at an onset moves it by at most 0.495 dB, of sustain during a decay by 0.149 dB.
   VERIFIED (scripts/ab.mjs against the build without the glides, 2026-12-06, Apple M5 Max, load average 11 to 15, 30
   rounds of 1 s after 20 s of warm-up, stereo noise, attack 0.5, sustain -0.5, median ns per sample, two runs, Node
   26.13.1 / Bun 1.4.3, identical output): 10.17 -> 9.55 and 9.15 -> 9.74 / 10.03 -> 9.72 and 10.36 -> 10.49 (x0.94
   and x1.06 / x0.97 and x1.01): no cost above the noise, as the glides cost one predictable branch per sample while
   they rest.
   VERIFIED (2026-12-06): with no parameter event this build renders bit for bit what 5c848f2 renders (compiled into
   tmp/): 44.1, 48 and 96 kHz; 1, 2 and 5 channels; noise and kick-like input with NaN, infinities, a subnormal and
   -0; the defaults, every parameter held at four values across its range and two combinations; with and without a
   reset (1,248 output channels, NaN compared as NaN). Output and mix events now glide, so renders with them differ by
   design.
   VERIFIED (before the gain smoother: scripts/ab.mjs against the build with a monotonic deque, 2026-12-05, Apple M5
   Max, load average 8 to 14, 12 rounds of 1 s after 20 s of warm-up, median ns per sample, stereo noise, attack 0.5,
   sustain -0.5, Node 26.13.1 / Bun 1.4.3, identical output): 8.56 -> 7.48 / 9.34 -> 8.60 (x0.87 / x0.92). The
   deque's pops, a loop whose length the noise decides, took 30% (a probe with E = |x|: x0.70); libm's log2f, three
   calls per sample, about 9%.

   Mix: y = x ((1 - mix) o + mix G), with G = 10^((g_s + output) / 20) the shaped gain above and o = 10^(output / 20):
   the shaped signal blended with the dry one, both at the output level, so `output` stays the level after the blend
   (the gain is o ((1 - mix) + mix 10^(g_s / 20)) up to rounding). Why: parallel shaping, the transient shaper's
   counterpart of parallel compression. Blending the dry signal back keeps a drum's natural attack under a strong cut
   and tames a boost: at mix 0.5 a cut takes at most 6.02 dB off, since 0.5 + 0.5 G > 0.5. At mix 1, (1 - mix) o = 0
   and 0 + 1 G = G, so the gain is G exactly, as in the build without mix, for every output; (1 - mix) o is computed
   when a parameter changes, so the blend costs one multiply-add per sample.
   VERIFIED (2026-12-06): at mix 1 this build renders bit for bit what the build without the parameter (413b400,
   compiled into tmp/) renders: 44.1, 48 and 96 kHz; noise and tone bursts, with NaN, infinities and subnormals; the
   defaults and five settings, among them output +6 and -6 dB; output, sustain and reset events; mix unset and set to
   1 (144 output channels, NaN compared as NaN). scripts/ab.mjs also reports identical output at the defaults, at the
   same speed: 7.68 -> 7.65 ns per sample (Node 26.13.1, 12 rounds, stereo).
   VERIFIED: tests/effects/transient_shaper.test.ts, mix: with attack +1 and sustain -1 on a tone burst and decaying
   noise, mix 0 passes the input bit for bit, and mix 0.5 equals the mean of the input and the mix 1 output within
   2^-22 of the larger (1.92 x 2^-24 measured); at mix 0 and output +6 dB the gain is 6 dB within 1e-4 dB (8.1e-7 dB
   measured); attack -1 lowers the RMS of a burst's first 10 ms by 13.46 dB at mix 1 and by 4.44 dB at mix 0.5, within
   the 6.02 dB bound. A blend without the dry part, a dry part without the output gain, and an ignored mix each fail
   these tests (checked by mutation, 2026-12-06).
   VERIFIED: tests/effects/transient_shaper.test.ts, glides (2026-12-06): every parameter scores below 3 on the probe;
   on a decaying burst (attack 1) and on drum-like noise hits beside a burst (attack -1, sustain 1, output 6, mix
   0.5), jumps of output to -12 and -3 dB and of mix to 0.25 and 1 give a gain within 2e-3 dB of the model above with
   both glides. The base build fails both tests (checked 2026-12-06). With the two-stage glides (2026-12-06) the
   model's glides are two one-poles in series, each with a 5 ms time constant, and output jumped from 24 to -24 dB or
   from 0 to 24 dB scores below 3 in jumpScores; 3d87fea's build fails both.
   VERIFIED (2026-12-06): without events this build renders bit for bit what 3d87fea renders (compiled into tmp/):
   44.1, 48 and 96 kHz; 1, 2 and 5 channels of noise and kick-like bursts with NaN, infinities, a subnormal and -0;
   the defaults, every parameter held at 0, 25, 75 and 100% of its range and two combinations; with and without a
   reset (1,248 output channels, compared with Object.is).
   VERIFIED (scripts/ab.mjs against 3d87fea's build in tmp/, 2026-12-06, Apple M5 Max under other agents' load (load
   average 8 to 10), two runs of 20 and 30 rounds of 1 s after 20 s of warm-up, stereo noise at the defaults, median
   ns per sample, Node 26.13.1 / Bun 1.4.3, identical output): 8.62 -> 8.83 and 7.91 -> 7.93 / 10.88 -> 10.12 and 8.81
   -> 9.12 (x1.02 and x1.00 / x0.93 and x1.03): no cost above the noise; a block at rest checks the glides once and
   takes the loop of the build before.

   Neutral setting: attack 0, sustain 0 and output 0 make g exactly 0 dB and the gain exactly 1 at any mix, so the
   input passes bit for bit: (1 - mix) + mix rounds to 1 for every float mix in [0, 1]. Above 0.5, 1 - mix is exact;
   below, it is off by at most 2^-25, half a float step under 1, and the sum rounds back to 1 (checked on 2 million
   random mixes, 2026-12-06, and in tests/effects/transient_shaper.test.ts at mix 0.1, 0.3 and 0.7).

   VERIFIED: tests/effects/transient_shaper.test.ts at 48 kHz: noise and decaying tone bursts under three settings
   follow a double-precision model of this header within 2e-3 dB of gain (9.9e-5 dB at worst, measured); attack,
   sustain and output 0 pass the input bit for bit; with attack and sustain both +1 or both -1, steady sines at 30,
   50, 100, 1000 and 5000 Hz pass at unity gain within 0.01 dB from 0.2 s on (4.8e-4 dB measured); on a 200 Hz burst
   decaying with a 0.1 s time constant, attack +1 raises the RMS of its first 10 ms by more than 12 dB (16.2 dB
   measured) and attack -1 lowers it by more than 10 dB (13.5 dB), and from 0.15 s after the onset on both pass the
   burst bit for bit; sustain -1 shortens its 20 dB fall from 0.235 s to below 0.15 s (0.140 s measured) and sustain
   +1 lengthens it beyond 0.4 s (0.51 s); on drum-like noise hits and a tone burst the gain moves by at most 0.5 dB
   per sample; on a burst after silence the gain reaches within 0.02 dB and never passes +-24 dB plus the output gain
   at attack and sustain +-1, and at speed 0.1 +12 dB at attack 0.5 and -6 dB at attack -0.25 (at the default speed
   the attack difference holds its cap for 1.3 ms, too short for the smoother: 10.4 dB of 12 measured); a burst in one
   channel sets the gain of the other; a reset at frame n gives a fresh instance's output from n on. A one-sample
   window (followers on |x|) fails the steady-tone and onset tests, and swapping A's attack and release fails the
   model and onset tests (checked by mutation, 2026-12-05). */
#ifndef DAP_TRANSIENT_SHAPER_H
#define DAP_TRANSIENT_SHAPER_H

#include "../lib/dynamics.h"
#include "../lib/smooth.h"

enum {
  DAP_TRANSIENT_SHAPER_ATTACK = 0,
  DAP_TRANSIENT_SHAPER_SUSTAIN = 1,
  DAP_TRANSIENT_SHAPER_SPEED = 2,
  DAP_TRANSIENT_SHAPER_LENGTH = 3,
  DAP_TRANSIENT_SHAPER_OUTPUT = 4,
  DAP_TRANSIENT_SHAPER_MIX = 5,
  DAP_TRANSIENT_SHAPER_PARAMS = 6
};

#define DAP_TRANSIENT_SHAPER_WINDOW 0.02 /* s */
#define DAP_TRANSIENT_SHAPER_LIMIT 24.0f /* dB */
#define DAP_TRANSIENT_SHAPER_GLIDE 0.001 /* s: the gain smoother's time constant */
#define DAP_TRANSIENT_SHAPER_SNAP 1e-6f  /* dB: closer than this, the smoothed gain takes its target */
#define DAP_TRANSIENT_SHAPER_SNAP_DB 1e-4f  /* the output glide takes its target this close, in dB */
#define DAP_TRANSIENT_SHAPER_SNAP_MIX 1e-5f /* and the mix glide */

typedef struct {
  float sample_rate;
  float attack, sustain, output;  /* amounts, output in dB (its target) */
  float mix, dry;                 /* mix 0..1 (its target); dry = (1 - mix) x the output gain, linear, at the targets */
  dap_smooth2 glide_output, glide_mix; /* output and mix while they glide toward their targets */
  float speed, length;            /* follower coefficients */
  float glide, gain;              /* the smoother's coefficient and its state: the smoothed gain in dB */
  float *block;                   /* the levels of the current block of `window` samples ... */
  float *suffix;                  /* ... and the previous block's suffix maxima, suffix[window] = 0 */
  float prefix;                   /* the current block's maximum so far */
  uint32_t window, pos;           /* pos: index of the next sample in its block */
  dap_dyn_follower a, r;          /* followers A and R */
} dap_transient_shaper;

DAP_INLINE uint32_t dap_transient_shaper_window(float sample_rate) {
  uint32_t w = (uint32_t)(DAP_TRANSIENT_SHAPER_WINDOW * (double)sample_rate + 0.5);
  return w ? w : 1u;
}

/* Bytes of caller memory: one block of levels and one of suffix maxima, plus the suffix's terminating 0. */
DAP_INLINE size_t dap_transient_shaper_bytes(float sample_rate) {
  return (size_t)(2u * dap_transient_shaper_window(sample_rate) + 1u) * sizeof(float);
}

DAP_INLINE void dap_transient_shaper_set(dap_transient_shaper *t, uint32_t param, float value) {
  switch (param) {
    case DAP_TRANSIENT_SHAPER_ATTACK: t->attack = dap_clamp(value, -1.0f, 1.0f); return;
    case DAP_TRANSIENT_SHAPER_SUSTAIN: t->sustain = dap_clamp(value, -1.0f, 1.0f); return;
    case DAP_TRANSIENT_SHAPER_SPEED:
      t->speed = dap_dyn_coefficient(dap_clamp(value, 0.001f, 0.1f), t->sample_rate);
      return;
    case DAP_TRANSIENT_SHAPER_LENGTH:
      t->length = dap_dyn_coefficient(dap_clamp(value, 0.02f, 2.0f), t->sample_rate);
      return;
    case DAP_TRANSIENT_SHAPER_OUTPUT:
      t->output = dap_clamp(value, -24.0f, 24.0f);
      dap_smooth2_set(&t->glide_output, t->output);
      break;
    case DAP_TRANSIENT_SHAPER_MIX:
      t->mix = dap_clamp(value, 0.0f, 1.0f);
      dap_smooth2_set(&t->glide_mix, t->mix);
      break;
    default: return;
  }
  t->dry = (1.0f - t->mix) * dap_dyn_gain(t->output); /* 0 at mix 1; 1 at mix 0 and output 0 dB */
}

DAP_INLINE void dap_transient_shaper_reset(dap_transient_shaper *t) {
  t->pos = 0;
  t->prefix = 0.0f;
  for (uint32_t k = 0; k <= t->window; k++) t->suffix[k] = 0.0f; /* levels are >= 0: an empty past reads 0 */
  t->a.input = t->a.distance = t->r.input = t->r.distance = 0.0f;
  t->gain = 0.0f;
  dap_smooth2_reset(&t->glide_output);
  dap_smooth2_reset(&t->glide_mix);
}

/* `memory`: dap_transient_shaper_bytes(sample_rate) bytes, 4-byte aligned. */
DAP_INLINE void dap_transient_shaper_init(dap_transient_shaper *t, float sample_rate, void *memory) {
  t->sample_rate = sample_rate;
  t->window = dap_transient_shaper_window(sample_rate);
  t->block = (float *)memory;
  t->suffix = t->block + t->window;
  t->glide = dap_dyn_coefficient((float)DAP_TRANSIENT_SHAPER_GLIDE, sample_rate);
  float a = dap_smooth_coefficient2(DAP_SMOOTH_SECONDS, sample_rate);
  dap_smooth2_init(&t->glide_output, 0.0f, a, DAP_TRANSIENT_SHAPER_SNAP_DB);
  dap_smooth2_init(&t->glide_mix, 1.0f, a, DAP_TRANSIENT_SHAPER_SNAP_MIX);
  dap_transient_shaper_set(t, DAP_TRANSIENT_SHAPER_ATTACK, 0.0f);
  dap_transient_shaper_set(t, DAP_TRANSIENT_SHAPER_SUSTAIN, 0.0f);
  dap_transient_shaper_set(t, DAP_TRANSIENT_SHAPER_SPEED, 0.02f);
  dap_transient_shaper_set(t, DAP_TRANSIENT_SHAPER_LENGTH, 0.2f);
  t->mix = 1.0f;
  dap_transient_shaper_set(t, DAP_TRANSIENT_SHAPER_OUTPUT, 0.0f);
  dap_transient_shaper_set(t, DAP_TRANSIENT_SHAPER_MIX, 1.0f);
  dap_transient_shaper_reset(t);
}

/* One sample: `level` is the linked |x|. Returns the shaped gain in dB for this sample, before the output gain. */
DAP_INLINE float dap_transient_shaper_tick(dap_transient_shaper *t, float level) {
  /* The window [n - W + 1, n] is the previous block from pos + 1 on and the current block up to pos (van Herk,
     Gil and Werman): its maximum is max(suffix[pos + 1], prefix), with no data-dependent loop. */
  uint32_t pos = t->pos;
  t->block[pos] = level;
  float prefix = pos == 0 || level > t->prefix ? level : t->prefix;
  float before = t->suffix[pos + 1];
  float e = prefix > before ? prefix : before;
  t->prefix = prefix;
  if (++pos == t->window) { /* the block is complete: its suffix maxima serve the next block */
    float m = 0.0f;
    for (uint32_t k = t->window; k-- > 0;) {
      m = t->block[k] > m ? t->block[k] : m;
      t->suffix[k] = m;
    }
    pos = 0;
  }
  t->pos = pos;
  float a = dap_dyn_follow(&t->a, e, t->speed, 0.0f);
  float r = dap_dyn_follow(&t->r, e, 0.0f, t->length);
  float level_db = dap_dyn_db(e);
  float attack_diff = level_db - dap_dyn_db(a), sustain_diff = dap_dyn_db(r) - level_db; /* both >= 0 */
  attack_diff = attack_diff < DAP_TRANSIENT_SHAPER_LIMIT ? attack_diff : DAP_TRANSIENT_SHAPER_LIMIT;
  sustain_diff = sustain_diff < DAP_TRANSIENT_SHAPER_LIMIT ? sustain_diff : DAP_TRANSIENT_SHAPER_LIMIT;
  float db = t->attack * attack_diff + t->sustain * sustain_diff;
  db = db > -DAP_TRANSIENT_SHAPER_LIMIT ? (db < DAP_TRANSIENT_SHAPER_LIMIT ? db : DAP_TRANSIENT_SHAPER_LIMIT)
                                        : -DAP_TRANSIENT_SHAPER_LIMIT;
  float g = db + t->glide * (t->gain - db);
  g = fabsf(g - db) < DAP_TRANSIENT_SHAPER_SNAP ? db : g;
  t->gain = g;
  return g;
}

/* in[c] and out[c] for c < channels; out may alias in. */
DAP_INLINE void dap_transient_shaper_process(dap_transient_shaper *t, const float *const *in, float *const *out,
                                             uint32_t channels, uint32_t frames) {
  dap_transient_shaper st = *t;
  int gliding = dap_smooth2_moving(&st.glide_output) | dap_smooth2_moving(&st.glide_mix);
  /* Only dap_smooth_next ends a smoother's freshness (a set while fresh jumps); on one at rest it returns the value
     unchanged, so calling it once per block makes every later set glide. */
  if (frames && !dap_smooth2_moving(&st.glide_output)) (void)dap_smooth2_next(&st.glide_output);
  if (frames && !dap_smooth2_moving(&st.glide_mix)) (void)dap_smooth2_next(&st.glide_mix);
  for (uint32_t i = 0; i < frames; i++) {
    float level = 0.0f;
    for (uint32_t c = 0; c < channels; c++) {
      float v = fabsf(in[c][i]);
      level = v > level ? v : level; /* NaN counts as 0 */
    }
    level = level < DAP_DYN_CEILING ? level : DAP_DYN_CEILING;
    float output = st.output, mix = st.mix, dry = st.dry;
    if (gliding) { /* at their targets the glides give the targets' own values, so dry is st.dry bit for bit */
      output = dap_smooth2_next(&st.glide_output);
      mix = dap_smooth2_next(&st.glide_mix);
      dry = (1.0f - mix) * dap_dyn_gain(output);
      gliding = dap_smooth2_moving(&st.glide_output) | dap_smooth2_moving(&st.glide_mix);
    }
    /* (1 - mix) out + mix gain: exactly the shaped gain at mix 1, since 0 + 1 x gain = gain */
    float gain = dry + mix * dap_dyn_gain(dap_transient_shaper_tick(&st, level) + output);
    for (uint32_t c = 0; c < channels; c++) out[c][i] = in[c][i] * gain;
  }
  *t = st;
}

#endif
