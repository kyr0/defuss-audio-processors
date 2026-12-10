/* Dynamic equalizer with one band: a bell, low shelf or high shelf whose gain is a static gain plus a dynamic gain
   that a detector band drives. One output per input channel; the detection is linked, so every channel gets the same
   band gain. With a negative range on a bell or high shelf at 6 to 8 kHz it is this library's de-esser: the band cuts
   only while sibilance is loud and leaves the rest of the voice alone.

   Band: a linear trapezoidal state-variable filter (A. Simper, "Linear Trapezoidal Integrated SVF", Cytomic 2013,
   https://cytomic.com/files/dsp/SvfLinearTrapOptimised2.pdf; the topology of c/filters/trapezoidal_svf.h) with
   g = tan(pi frequency / fs), k = 1 / q and A = 10^(G / 40) for the band gain G in dB, per type:
     bell:       k = 1 / (q A), out = x + k (A^2 - 1) v1
     lowShelf:   g = g / sqrt A, out = x + k (A - 1) v1 + (A^2 - 1) v2
     highShelf:  g = g sqrt A, out = A^2 x + k (1 - A) A v1 + (1 - A^2) v2
   the bilinear transforms of the analog prototypes (s^2 + s k A + 1) / (s^2 + s k / A + 1) for the bell and the
   RBJ Audio EQ Cookbook's shelves, prewarped at `frequency`. G can change on every sample, so the coefficients are
   computed per sample, A through futils' fast exp2 (c/lib/dynamics.h); a sample whose G equals the previous sample's
   reuses its coefficients, which are the same bits, so a steady gain (below the threshold, or a cut held at the
   range) skips the exp2, the divisions and the square root.

   Detector: each channel passes an SVF bandpass with 0 dB peak gain (k v1) at `detectorFrequency` (below 20 Hz, so
   0: the band's frequency) with `detectorQ`; the level is the larger |bandpass| in dB (floor -120 dB). The gain
   computer of Giannoulis, Massberg and Reiss ("Digital Dynamic Range Compressor Design - A Tutorial and Analysis",
   JAES 60(6), 2012) with a hard knee gives the reduction r = (1 - 1/ratio) (level - threshold) above the threshold,
   0 below; their smooth branching detector follows r in dB with `attack` and `release` (a = exp(-1 / (t fs))). The
   dynamic gain is -min(r, -range) for a negative range (a cut above the threshold, at most |range|), +min(r, range)
   for a positive one (a boost above the threshold), and G = gain + dynamic gain. `listen` outputs the detector's
   bandpass instead, to tune detectorFrequency and detectorQ by ear.

   Mode (plans/01-existing-processors-20261210-bfd26955.md A5): split (0) moves the band by the dynamic gain, as above;
   wideband (1) keeps the band at the static gain and multiplies the whole output by 10^(dynamic gain / 20), so a
   de-esser turns the whole voice down during an "s" instead of only its top. A dynamic gain of exactly 0 multiplies
   by exactly 1, so between bursts the output is the band's, bit for bit. Wideband blocks run in a function of their
   own, out of line, so split mode's loops stay as they were. VERIFIED (2026-12-10): split mode renders bit for bit what
   the build without `mode` rendered (50 renders of dynamic_eq on 1, 2, 4 and 6 channels and of sidechain_eq, with
   glides, a range change and listen) at the same speed (scripts/ab.mjs: 8.08 against 8.0 to 8.8 ns per channel sample
   under Node 26, 6.6 to 6.7 under Bun); tests/effects/dynamic_eq.test.ts: with a 7 kHz burst over a 200 Hz tone,
   wideband passes the tone bit for bit before the burst and cuts it by the 12 dB range during it, where split mode
   keeps it within 0.1 dB. sidechain_eq takes the mode as its parameter 13, after its `source`, so saved indices hold.

   Why this design: a dynamic bell changes only the region it detects, where a split-band de-esser, which compresses
   everything above a crossover, dulls the whole top end on every "s". The detector band is separate from the band
   it moves, so a narrow detector can catch a sibilant peak while a wider bell or a shelf cuts. Following the
   reduction in dB after the gain computer is the placement the paper recommends. The state-variable band takes a new
   gain on every sample without the transients a direct-form biquad's coefficient jumps cause. No lookahead and no
   latency: the cut starts with the first loud sample in the detector band and covers 1 - 1/e of its depth in
   `attack`.

   Parameters: type (0 bell, 1 lowShelf, 2 highShelf; default 0), frequency (Hz, 20 to 20000, default 7000, at most
   0.49 fs), q (0.1 to 10, default 1), gain (dB, -24 to 24, default 0: the static band gain), threshold (dB, -60 to 0,
   default -30), ratio (1 to 20, default 4), range (dB, -24 to 24, default -12), attack (s, 0 to 0.5, default 0.002),
   release (s, 0 to 2, default 0.08), detectorFrequency (Hz, 0 to 20000, default 0; below 20 Hz the band's
   frequency), detectorQ (0.1 to 10, default 2), listen (0 off, 1 on; default 0), mode (0 split, 1 wideband; default
   0; below). Changes apply from the next sample
   and keep the filter states, so a type change clicks; every other continuous parameter glides (below). Those set
   before the first sample or right after a reset apply at once. A reset clears both filters and the follower and ends
   every glide at its target.

   Glides: gain and threshold glide in dB, frequency and q in octaves (log2), ratio as its slope 1 - 1/ratio (the
   share of the overshoot removed, so the reduction glides linearly), each through c/lib/smooth.h's two-stage glide
   (dap_smooth2), over 10 ms (DAP_SMOOTH_SECONDS), threshold and ratio over 30 ms (DAP_DYNAMIC_EQ_CURVE_GLIDE), shared
   by all channels. While frequency or q glides, the band's g = tan(pi f / fs) and k = 1 / q are computed per sample
   (a tan in double and an exp2), and the band's coefficients with them; at their targets the band takes the targets'
   own g and k again. The detector's frequency and q glide in octaves over 10 ms the same way, its coefficients
   computed per sample while they move; a detector that follows the band (detectorFrequency below 20 Hz) takes a new
   band frequency at once, and a switch between following and a detectorFrequency of its own glides. Attack and
   release glide their coefficients (c/lib/dynamics.h, dap_dyn_glide_init). A range change applies at once, and the
   band gain glides from its value onto the new range's curve: on the sample of the change the old curve's dynamic
   gain at the follower's value y minus the new one's goes into an offset in dB, added to G, which falls to 0 over 10
   ms through the same two-stage glide. Why: gain and range move G directly, so a jump stepped the band's output (a
   range jump steps it wherever the cut is held at the range); frequency and q step the band's coefficients; threshold
   and ratio step the gain computer, whose step the 2 ms attack follower turns into a ramp with a corner, still a
   click on a held tone; a one-pole glide starts at its steepest slope, itself a corner (the HYPOTHESIS below, now
   VERIFIED); detectorQ stepped the detector's level, which the attack turned into such a corner, and attack or
   release stepped to 0 snapped the follower. Why an offset for range rather than its glide: the dynamic gain is
   capped at |range|, and a gliding range carries that cap across y at the glide's speed. Why the detector takes a
   band frequency at once: gliding with the band, it swept across a loud tone on the way and engaged the cut there.
   Why 30 ms for threshold and ratio: on each crest of a tone the follower's attack starts at its steepest slope
   toward the reduction the threshold has moved to since the last crest, and a faster glide makes those steps larger.
   Measurements below.
   Why the glides run in a loop of their own: a block that starts with every glide at rest takes the loop of the
   build before, without glide code; the first build, with the glide inside the one loop, cost x1.89 in Node and x1.49
   in Bun at the defaults (the A/B below, 12 rounds), which the split brought back to the noise. Each band type's lane
   loop now exists twice, which grew the Wasm module from 24.1 to 38.3 KB. With the detector and coefficient glides
   the blocks that start with a glide moving run in one function out of line (dap_dynamic_eq_run4_gliding,
   dap_dynamic_eq_run_gliding) that reads the band type at run time. Inlined for each type and key, the glide code
   grew the module to 66.7 KB; with only the glide step out of line (53.8 KB) V8 ran the defaults' stereo loop x1.08
   to x1.14 slower (scripts/ab.mjs, Node, three runs of 40 rounds of 2 s, 2026-12-06), though that loop calls nothing.
   With whole gliding blocks out of line the module is 42.9 KB (sidechain_eq 35.4 KB, from 35.9) at no cost.
   VERIFIED (tests/click.ts's probe, a 220 Hz sine at 0.5, a jump from the default to 25% / 75% of the range,
   2026-12-06): at the defaults, where the band at 7 kHz does not touch the tone, gain scored 48.9 / 61.2 before and
   0.99 / 1.00 after, every other parameter 1.00; with the band and the detector on the tone (frequency 220, a 12 dB
   cut held), frequency 211.4 / 310.0 -> 0.16 / 0.22, q 62.6 / 89.3 -> 1.17 / 1.37, gain 147.9 / 26.0 -> 0.77 / 0.33,
   range 1.00 / 13.2 -> 1.00 / 0.11, the others at most 1.00. The probe jumps where the tone crosses zero; moved to
   its worst phase (0 to 217 frames later, 7-frame steps) with the band on the tone, frequency scored 216 / 432 before
   and 0.29 / 0.40 after, gain 5596 / 904 -> 9.48 / 1.88, range 1.00 / 458 -> 1.00 / 1.01, q 2224 / 3129 -> 5.86 /
   13.6; with a cut that does not reach the range (range -24, threshold -20) threshold 49.6 / 0.68 -> 1.09 / 0.68 and
   ratio 3.63 / 7.55 -> 1.01 / 1.02. VERIFIED (2026-12-06, the same probe at the worst phase, rerun on 3d87fea's build
   and this one): what stayed of gain and q was the one-pole's corner (its slope starts at once, 12 dB or 2.9 octaves
   per 10 ms) under a tone cut by 12 dB: with the two-stage glides gain scores 1.07 / 0.27 (9.48 / 1.88 before), q
   1.05 / 1.11 (5.86 / 13.62), frequency 0.25 / 0.25 and range 1.00 / 0.07.
   VERIFIED (2026-12-06, tests/click.ts' jumpScores, which changes a parameter at the sine's crest and scores the jump
   against a 100 ms turn and the turn against the settings held; sidechain_eq, whose band at 100 Hz and detector hear
   the tone; worst of 16 phases of the sine, the change moved 0 to 210 frames past the crest in 14-frame steps):
   before, q scored 6.31 / 1.00 (jump / turn), gain 3.90 / 1.02, attack 1.52 / 93.59, release 47.15 / 3.65, detectorQ
   8.32 / 1.00, range 2.66 / 1.02 (4.21 at the worst phase). Every continuous parameter of both modules now scores
   below 3: q 1.06 / 1.00, gain 1.06 / 1.00, attack 1.02 / 1.00, release 1.00 / 1.00, detectorQ 2.33 / 1.10 (2.82 at
   the worst phase, the cap of the cut crossed as the detector's level rises), range 1.02 / 1.00; threshold 2.46 /
   1.17 and frequency 2.22 / 1.04 (2.48 and 2.31 before). Alternatives measured on the way: range gliding through the
   two-stage glide scored 3.86 (5.61 at the worst phase); a detector gliding with the band frequency scored frequency
   20 kHz -> 20 Hz 1.54 / 2.83 (3.67 / 4.43 at the worst phase, 1.04 / 1.00 before); threshold -30 -> -60 dB over 10
   ms 3.97 at the worst phase, over 30 ms 2.37.
   VERIFIED (scripts/ab.mjs against the build without the glides, 2026-12-06, Apple M5 Max, load average 11 to 15, 30
   rounds of 1 s after 20 s of warm-up, median ns per sample, two runs, Node 26.13.1 / Bun 1.4.3, identical output):
   stereo noise at the defaults 5.02 -> 5.25 and 7.19 -> 7.06 / 6.05 -> 5.32 and 5.10 -> 5.95 (x1.05 and x0.98 /
   x0.88 and x1.17); a gain that moves on every sample (range -24, threshold -40, ratio 2) x0.81 and x0.84 / x0.98 and
   x0.99; six channels (the scalar loop, which checks the glides per sample) x1.02 and x1.01 / x1.08 and x0.96: no
   cost above the noise. Why Node runs the moving gain faster is UNKNOWN.
   VERIFIED (2026-12-06): with no parameter event this build renders bit for bit what 5c848f2 renders (compiled into
   tmp/): 44.1, 48 and 96 kHz; 1, 2, 4 and 6 channels (the lanes and the scalar loop); noise and kick-like input with
   NaN, infinities, a subnormal and -0; the defaults, every continuous parameter held at four values across its range,
   type and listen at their other values and two combinations; with and without a reset (3,588 output channels, NaN
   compared as NaN). Parameter events now glide, so renders with them differ by design.
   VERIFIED: tests/effects/dynamic_eq.test.ts, glides (2026-12-06): the model of tests/effects/dynamic_eq_reference.ts
   now glides as above (two stages; the detector, the coefficients and the range's offset included), and five jump
   cases, among them detectorFrequency and detectorQ jumps, attack and release jumps (to 0 and from 0) and a range
   jump from -12 to 6 dB as the detector switches to following the band, follow it within 3e-5 of the peak on noise
   and tone bursts.
   3d87fea's build fails this test, and tests/effects/sidechain_eq.test.ts' jumps of q, gain, attack, release,
   detectorQ and range, which score below 3 here.
   VERIFIED (2026-12-06): without events this build renders bit for bit what 3d87fea renders (compiled into tmp/):
   44.1, 48 and 96 kHz; 1, 2, 4 and 6 channels; noise and kick-like bursts with NaN, infinities, a subnormal and -0;
   the defaults, every parameter held at 0, 25, 75 and 100% of its range (type and listen at each value) and two
   combinations; with and without a reset (3,432 output channels, compared with Object.is); sidechain_eq likewise (540
   output channels).
   VERIFIED (scripts/ab.mjs against 3d87fea's build in tmp/, 2026-12-06, Apple M5 Max under other agents' load (load
   average 8 to 10), two runs of 40 rounds of 2 s after 20 s of warm-up, noise at the defaults, median ns per sample,
   Node 26.13.1 / Bun 1.4.3, identical output): stereo 5.64 -> 6.16 and 5.84 -> 5.92 / 4.88 -> 4.84 and 5.3 -> 5.37
   (x1.09 and x1.01 / x0.99 and x1.01; three more Node runs x1.00, x1.01 and x0.97); six channels 7.21 -> 7.1 and 7.23
   -> 7.1 / 7.58 -> 7.6 and 7.63 -> 7.53 (x0.98 and x0.98 / x1.00 and x0.99); sidechain_eq, four inputs, 5.06 -> 5.14
   and 5.48 -> 5.75 / 5.74 -> 5.45 and 5.98 -> 5.65 (x1.02 and x1.05 / x0.95 and x0.94): no cost above the noise.

   Key input: dap_dynamic_eq_process_keyed runs the lane loop with the detector lanes on key[c] instead of in[c], for
   up to four channels; everything else is this module's. effects/sidechain_eq (c/effects/sidechain_eq.h) is that
   loop behind a fixed stereo layout with a key, so this module keeps its one output per input channel.

   Neutral setting: with gain 0 and range 0, G is exactly 0 dB on every sample, and wherever G is exactly 0 the module
   outputs x itself rather than the filter's sum, so the input passes bit for bit.

   VERIFIED: per tests/effects/nonfinite.test.ts, one NaN and one infinite input sample leave the output finite again
   from the next process block on, at the clean render's level (fix of the 2026-12-05 review).
   VERIFIED: tests/effects/dynamic_eq.test.ts at 48 kHz: below the threshold, the impulse responses of a bell at 7 kHz
   (q 1, +-9 dB) and 300 Hz (q 4, +6 dB), a low shelf at 200 Hz (q 0.707 +6 dB, q 2 -12 dB) and a high shelf at 6 kHz
   (q 0.707 -6 dB, q 2 +12 dB) are within 0.001 dB of their analog prototypes at the prewarped frequency from 20 Hz
   to 20 kHz (1e-4 dB measured); a steady 1 kHz tone at the band and detector frequency (attack 0, release 1 s) comes
   out with the band gain gain + dynamic gain within 0.005 dB (7e-4 dB measured) at -40, -20 and -6 dB, ratios 2 and
   4, ranges -12, -6 and +6 dB and gains 0 and 3 dB; a -20 dB tone at 1 kHz with threshold -25 dB passes bit for bit
   when the detector sits at 2 kHz (its bandpass reads -30 dB) and is cut when it sits at 1 kHz; noise and tone
   bursts under four settings, listen among them, follow a double-precision model of this header within 3e-5 of the
   peak (8e-6 measured); gain 0 with range 0 passes noise and a 7 kHz tone bit for bit for every type; a reset at
   frame n gives a fresh instance's output from n on (tests/runtime.test.ts too). Swapping the sign of range, or the
   attack and release coefficients, fails these tests (checked by mutation, 2026-12-05).
   Lanes: up to four channels run in the lanes of f32x4 vectors (detector and band; the linked level is the larger
   lane), more channels in a scalar loop; each lane computes the scalar loop's operations, bit for bit.
   VERIFIED (scripts/ab.mjs against the build that recomputed every sample in scalar code, 2026-12-05, Apple M5 Max,
   load average 8 to 14, 12 rounds of 1 s after 20 s of warm-up, median ns per sample, stereo noise, Node 26.13.1 /
   Bun 1.4.3, identical output): defaults (a cut held at the range most of the time) 11.6 -> 6.0 / 11.9 -> 6.6
   (x0.52 / x0.55); threshold 0 dB (no cut) x0.42 / x0.57; a gain that moves on every sample (range -24, threshold
   -40, ratio 2) 14.9 -> 14.3 / 10.7 -> 10.7 (x0.96 / x1.00). Lanes without the reuse gave x1.01 / x1.10 at the
   defaults; the reuse without lanes x1.00 / x1.16 on the moving gain. */
#ifndef DAP_DYNAMIC_EQ_H
#define DAP_DYNAMIC_EQ_H

#include "../lib/dynamics.h"
#include "../lib/smooth.h"

enum {
  DAP_DYNAMIC_EQ_TYPE = 0,
  DAP_DYNAMIC_EQ_FREQUENCY = 1,
  DAP_DYNAMIC_EQ_Q = 2,
  DAP_DYNAMIC_EQ_GAIN = 3,
  DAP_DYNAMIC_EQ_THRESHOLD = 4,
  DAP_DYNAMIC_EQ_RATIO = 5,
  DAP_DYNAMIC_EQ_RANGE = 6,
  DAP_DYNAMIC_EQ_ATTACK = 7,
  DAP_DYNAMIC_EQ_RELEASE = 8,
  DAP_DYNAMIC_EQ_DETECTOR_FREQUENCY = 9,
  DAP_DYNAMIC_EQ_DETECTOR_Q = 10,
  DAP_DYNAMIC_EQ_LISTEN = 11,
  /* The parameters sidechain_eq shares; it puts its own `source` at this index and maps its `mode` onto MODE. */
  DAP_DYNAMIC_EQ_SHARED = 12,
  DAP_DYNAMIC_EQ_MODE = 12,
  DAP_DYNAMIC_EQ_PARAMS = 13
};
enum { DAP_DYNAMIC_EQ_BELL = 0, DAP_DYNAMIC_EQ_LOW_SHELF = 1, DAP_DYNAMIC_EQ_HIGH_SHELF = 2 };

#define DAP_DYNAMIC_EQ_CHANNELS 32u

/* The glides, each toward its parameter's target: gain in dB, frequency and q in octaves (log2), threshold in dB and
   the slope 1 - 1/ratio; the detector's frequency (detectorFrequency, or the band's at 0) and q in octaves; the
   follower's attack and release coefficients (c/lib/dynamics.h). The offset is the band gain's distance in dB to the
   range's curve after a range change, gliding to 0. */
enum {
  DAP_DYNAMIC_EQ_GLIDE_GAIN, DAP_DYNAMIC_EQ_GLIDE_OFFSET, DAP_DYNAMIC_EQ_GLIDE_FREQUENCY, DAP_DYNAMIC_EQ_GLIDE_Q,
  DAP_DYNAMIC_EQ_GLIDE_THRESHOLD, DAP_DYNAMIC_EQ_GLIDE_SLOPE, DAP_DYNAMIC_EQ_GLIDE_DETECTOR_FREQUENCY,
  DAP_DYNAMIC_EQ_GLIDE_DETECTOR_Q, DAP_DYNAMIC_EQ_GLIDE_ATTACK, DAP_DYNAMIC_EQ_GLIDE_RELEASE, DAP_DYNAMIC_EQ_GLIDES
};
#define DAP_DYNAMIC_EQ_SNAP_DB 1e-4f     /* gain, the offset and threshold take their targets this close, in dB */
#define DAP_DYNAMIC_EQ_SNAP_OCTAVE 1e-5f /* frequency and q, in octaves */
#define DAP_DYNAMIC_EQ_SNAP_SLOPE 1e-6f
#define DAP_DYNAMIC_EQ_CURVE_GLIDE (3.0f * DAP_SMOOTH_SECONDS) /* s: threshold and ratio (see the header) */

typedef struct {
  float sample_rate;
  uint32_t type, listen;
  uint32_t wide;            /* mode 1: the dynamic gain multiplies the whole program; the band keeps the static gain */
  float frequency, q, gain, threshold, ratio, range, detector_frequency, detector_q;
  dap_dyn_curve curve;
  float attack, release;    /* follower coefficients */
  float g, k;               /* the band's tan(pi f / fs) and 1 / q */
  float sign, depth;        /* range = sign * depth */
  float sign_now, depth_now; /* the range the band gain follows as of the last sample */
  dap_dyn_svf detector;
  dap_smooth2 glide[DAP_DYNAMIC_EQ_GLIDES];
  dap_dyn_follower reduction; /* the followed reduction, dB */
  float band[DAP_DYNAMIC_EQ_CHANNELS][2], detect[DAP_DYNAMIC_EQ_CHANNELS][2];
} dap_dynamic_eq;

DAP_INLINE void dap_dynamic_eq_update(dap_dynamic_eq *e) {
  float f = dap_hz(e->frequency, 20.0f, 20000.0f, e->sample_rate);
  e->g = (float)dap_prewarp(f, e->sample_rate);
  e->k = (float)(1.0 / (double)e->q);
  float df = e->detector_frequency >= 20.0f ? e->detector_frequency : f;
  dap_dyn_svf_set(&e->detector, df, e->detector_q, e->sample_rate);
  dap_smooth2_set(&e->glide[DAP_DYNAMIC_EQ_GLIDE_DETECTOR_FREQUENCY], log2f(df));
  dap_smooth2_set(&e->glide[DAP_DYNAMIC_EQ_GLIDE_DETECTOR_Q], log2f(e->detector_q));
  dap_dyn_curve_set(&e->curve, e->threshold, e->ratio, 0.0f);
  e->sign = e->range < 0.0f ? -1.0f : 1.0f;
  e->depth = fabsf(e->range);
  if (e->glide[DAP_DYNAMIC_EQ_GLIDE_OFFSET].fresh) e->sign_now = e->sign, e->depth_now = e->depth;
  dap_smooth2_set(&e->glide[DAP_DYNAMIC_EQ_GLIDE_FREQUENCY], log2f(f));
  dap_smooth2_set(&e->glide[DAP_DYNAMIC_EQ_GLIDE_Q], log2f(e->q));
  dap_smooth2_set(&e->glide[DAP_DYNAMIC_EQ_GLIDE_THRESHOLD], e->curve.threshold);
  dap_smooth2_set(&e->glide[DAP_DYNAMIC_EQ_GLIDE_SLOPE], e->curve.slope);
}

DAP_INLINE void dap_dynamic_eq_set(dap_dynamic_eq *e, uint32_t param, float value) {
  switch (param) {
    case DAP_DYNAMIC_EQ_TYPE: e->type = (uint32_t)dap_clamp(value + 0.5f, 0.0f, 2.0f); return;
    case DAP_DYNAMIC_EQ_FREQUENCY: e->frequency = dap_clamp(value, 20.0f, 20000.0f); break;
    case DAP_DYNAMIC_EQ_Q: e->q = dap_clamp(value, 0.1f, 10.0f); break;
    case DAP_DYNAMIC_EQ_GAIN:
      e->gain = dap_clamp(value, -24.0f, 24.0f);
      dap_smooth2_set(&e->glide[DAP_DYNAMIC_EQ_GLIDE_GAIN], e->gain);
      return;
    case DAP_DYNAMIC_EQ_THRESHOLD: e->threshold = dap_clamp(value, -60.0f, 0.0f); break;
    case DAP_DYNAMIC_EQ_RATIO: e->ratio = dap_clamp(value, 1.0f, 20.0f); break;
    case DAP_DYNAMIC_EQ_RANGE: e->range = dap_clamp(value, -24.0f, 24.0f); break;
    case DAP_DYNAMIC_EQ_ATTACK:
      e->attack = dap_dyn_coefficient(dap_clamp(value, 0.0f, 0.5f), e->sample_rate);
      dap_smooth2_set(&e->glide[DAP_DYNAMIC_EQ_GLIDE_ATTACK], e->attack);
      return;
    case DAP_DYNAMIC_EQ_RELEASE:
      e->release = dap_dyn_coefficient(dap_clamp(value, 0.0f, 2.0f), e->sample_rate);
      dap_smooth2_set(&e->glide[DAP_DYNAMIC_EQ_GLIDE_RELEASE], e->release);
      return;
    case DAP_DYNAMIC_EQ_DETECTOR_FREQUENCY: e->detector_frequency = dap_clamp(value, 0.0f, 20000.0f); break;
    case DAP_DYNAMIC_EQ_DETECTOR_Q: e->detector_q = dap_clamp(value, 0.1f, 10.0f); break;
    case DAP_DYNAMIC_EQ_LISTEN: e->listen = (uint32_t)dap_clamp(value + 0.5f, 0.0f, 1.0f); return;
    case DAP_DYNAMIC_EQ_MODE: e->wide = (uint32_t)dap_clamp(value + 0.5f, 0.0f, 1.0f); return;
    default: return;
  }
  dap_dynamic_eq_update(e);
  if (param == DAP_DYNAMIC_EQ_FREQUENCY && e->detector_frequency < 20.0f) { /* the detector follows the band at once */
    dap_smooth2 *d = &e->glide[DAP_DYNAMIC_EQ_GLIDE_DETECTOR_FREQUENCY];
    d->value = d->mid = d->target;
  }
}

DAP_INLINE void dap_dynamic_eq_reset(dap_dynamic_eq *e) {
  for (uint32_t c = 0; c < DAP_DYNAMIC_EQ_CHANNELS; c++)
    e->band[c][0] = e->band[c][1] = e->detect[c][0] = e->detect[c][1] = 0.0f;
  e->reduction.input = e->reduction.distance = 0.0f;
  for (uint32_t k = 0; k < DAP_DYNAMIC_EQ_GLIDES; k++) dap_smooth2_reset(&e->glide[k]);
  e->sign_now = e->sign, e->depth_now = e->depth;
}

DAP_INLINE void dap_dynamic_eq_init(dap_dynamic_eq *e, float sample_rate) {
  e->sample_rate = sample_rate;
  e->type = DAP_DYNAMIC_EQ_BELL;
  e->listen = 0;
  e->wide = 0;
  e->frequency = 7000.0f;
  e->q = 1.0f;
  e->gain = 0.0f;
  e->threshold = -30.0f;
  e->ratio = 4.0f;
  e->range = -12.0f;
  e->detector_frequency = 0.0f;
  e->detector_q = 2.0f;
  float a = dap_smooth_coefficient2(DAP_SMOOTH_SECONDS, sample_rate);
  static const float snap[DAP_DYNAMIC_EQ_GLIDES] = {DAP_DYNAMIC_EQ_SNAP_DB, DAP_DYNAMIC_EQ_SNAP_DB,
    DAP_DYNAMIC_EQ_SNAP_OCTAVE, DAP_DYNAMIC_EQ_SNAP_OCTAVE, DAP_DYNAMIC_EQ_SNAP_DB, DAP_DYNAMIC_EQ_SNAP_SLOPE,
    DAP_DYNAMIC_EQ_SNAP_OCTAVE, DAP_DYNAMIC_EQ_SNAP_OCTAVE, DAP_DYN_SNAP_COEFFICIENT, DAP_DYN_SNAP_COEFFICIENT};
  float slow = dap_smooth_coefficient2(DAP_DYNAMIC_EQ_CURVE_GLIDE, sample_rate);
  for (uint32_t k = 0; k < DAP_DYNAMIC_EQ_GLIDES; k++) {
    int curve = k == DAP_DYNAMIC_EQ_GLIDE_THRESHOLD || k == DAP_DYNAMIC_EQ_GLIDE_SLOPE;
    dap_smooth2_init(&e->glide[k], 0.0f, curve ? slow : a, snap[k]);
  }
  dap_smooth2_set(&e->glide[DAP_DYNAMIC_EQ_GLIDE_GAIN], e->gain);
  dap_dynamic_eq_set(e, DAP_DYNAMIC_EQ_ATTACK, 0.002f);
  dap_dynamic_eq_set(e, DAP_DYNAMIC_EQ_RELEASE, 0.08f);
  dap_dynamic_eq_update(e);
  dap_dynamic_eq_reset(e);
}

/* What the glides set on each sample: the static gain, the band gain's offset, the band's g and k, the gain computer,
   the detector and the follower's coefficients. At their targets these are the values dap_dynamic_eq_update and
   dap_dynamic_eq_set computed from the targets, bit for bit, and the offset is 0. */
typedef struct {
  float gain, offset, g, k, attack, release;
  dap_dyn_curve curve;
  dap_dyn_svf detector;
} dap_dynamic_eq_now;

DAP_INLINE dap_dynamic_eq_now dap_dynamic_eq_targets(const dap_dynamic_eq *e) {
  dap_dynamic_eq_now now = {e->gain, 0.0f, e->g, e->k, e->attack, e->release, e->curve, e->detector};
  return now;
}

/* A range changed since the last sample: the band gain keeps its value at the follower's y and glides onto the new
   range's curve. Returns the offset added, old curve minus new curve at y. */
DAP_INLINE float dap_dynamic_eq_range_change(dap_dynamic_eq *e, dap_smooth2 *glide, float y) {
  float d = e->sign_now * (y < e->depth_now ? y : e->depth_now) - e->sign * (y < e->depth ? y : e->depth);
  dap_smooth2 *o = &glide[DAP_DYNAMIC_EQ_GLIDE_OFFSET];
  o->value += d, o->mid += d;
  e->sign_now = e->sign, e->depth_now = e->depth;
  return d;
}

/* One sample of every glide into `now`; returns whether any still moves. Frequency and q cost a tan and an exp2 per
   sample, and only while they glide: at their targets the band takes the targets' own g and k. */
DAP_INLINE int dap_dynamic_eq_glide(const dap_dynamic_eq *e, dap_smooth2 *glide, dap_dynamic_eq_now *now) {
  now->gain = dap_smooth2_next(&glide[DAP_DYNAMIC_EQ_GLIDE_GAIN]);
  now->offset = dap_smooth2_next(&glide[DAP_DYNAMIC_EQ_GLIDE_OFFSET]);
  float octave = dap_smooth2_next(&glide[DAP_DYNAMIC_EQ_GLIDE_FREQUENCY]);
  now->g = dap_smooth2_moving(&glide[DAP_DYNAMIC_EQ_GLIDE_FREQUENCY]) ? (float)dap_prewarp(exp2f(octave), e->sample_rate)
                                                                    : e->g;
  float q = dap_smooth2_next(&glide[DAP_DYNAMIC_EQ_GLIDE_Q]);
  now->k = dap_smooth2_moving(&glide[DAP_DYNAMIC_EQ_GLIDE_Q]) ? exp2f(-q) : e->k;
  now->curve.threshold = dap_smooth2_next(&glide[DAP_DYNAMIC_EQ_GLIDE_THRESHOLD]);
  now->curve.slope = dap_smooth2_next(&glide[DAP_DYNAMIC_EQ_GLIDE_SLOPE]);
  float df = dap_smooth2_next(&glide[DAP_DYNAMIC_EQ_GLIDE_DETECTOR_FREQUENCY]);
  float dq = dap_smooth2_next(&glide[DAP_DYNAMIC_EQ_GLIDE_DETECTOR_Q]);
  if (dap_smooth2_moving(&glide[DAP_DYNAMIC_EQ_GLIDE_DETECTOR_FREQUENCY]) |
      dap_smooth2_moving(&glide[DAP_DYNAMIC_EQ_GLIDE_DETECTOR_Q]))
    dap_dyn_svf_set(&now->detector, exp2f(df), exp2f(dq), e->sample_rate);
  else
    now->detector = e->detector;
  now->attack = dap_smooth2_next(&glide[DAP_DYNAMIC_EQ_GLIDE_ATTACK]);
  now->release = dap_smooth2_next(&glide[DAP_DYNAMIC_EQ_GLIDE_RELEASE]);
  int moving = 0;
  for (uint32_t k = 0; k < DAP_DYNAMIC_EQ_GLIDES; k++) moving |= dap_smooth2_moving(&glide[k]);
  return moving;
}

/* The glides at the start of a block: whether any moves. Only dap_smooth_next ends a smoother's freshness (a set
   while fresh jumps); on one at rest it returns the value unchanged, so calling it once per block makes every later
   set glide. */
DAP_INLINE int dap_dynamic_eq_gliding(dap_smooth2 *glide, uint32_t frames) {
  int moving = 0;
  for (uint32_t k = 0; k < DAP_DYNAMIC_EQ_GLIDES; k++) {
    if (dap_smooth2_moving(&glide[k])) moving = 1;
    else if (frames) (void)dap_smooth2_next(&glide[k]);
  }
  return moving;
}

/* `type` is a constant at each call site, so each type compiles to its own loop. */
DAP_INLINE void dap_dynamic_eq_run(dap_dynamic_eq *e, const float *const *in, float *const *out, uint32_t channels,
                                   uint32_t frames, uint32_t type, int glides, int wide) {
  dap_dynamic_eq_now now = dap_dynamic_eq_targets(e);
  dap_smooth2 glide[DAP_DYNAMIC_EQ_GLIDES];
  for (uint32_t k = 0; k < DAP_DYNAMIC_EQ_GLIDES; k++) glide[k] = e->glide[k];
  int gliding = dap_dynamic_eq_gliding(glide, frames);
  int ranged = glides && (e->sign_now != e->sign || e->depth_now != e->depth); /* applied on the first sample */
  const float sign = e->sign, depth = e->depth;
  gliding |= ranged;
  const uint32_t listen = e->listen;
  dap_dyn_follower follower = e->reduction;
  float bp[DAP_DYNAMIC_EQ_CHANNELS];
  for (uint32_t i = 0; i < frames; i++) {
    if (glides && gliding) gliding = dap_dynamic_eq_glide(e, glide, &now);
    const dap_dyn_svf det = now.detector;
    const float attack = now.attack, release = now.release;
    const dap_dyn_curve curve = now.curve;
    const float g0 = now.g, k0 = now.k, gain = now.gain;
    float level = 0.0f;
    for (uint32_t c = 0; c < channels; c++) {
      float low;
      float b = det.k * dap_dyn_svf_tick(&det, e->detect[c], dap_dyn_sane(in[c][i]), &low);
      float v = fabsf(b);
      level = v > level ? v : level; /* NaN counts as 0 */
      bp[c] = b;
    }
    float y = dap_dyn_follow(&follower, dap_dyn_reduction(&curve, dap_dyn_db(level)), attack, release);
    if (glides && ranged) now.offset += dap_dynamic_eq_range_change(e, glide, y), ranged = 0, gliding = 1;
    float db = gain + sign * (y < depth ? y : depth);
    if (glides) db += now.offset; /* 0 at rest */
    float wg = 1.0f; /* wideband: the program's gain */
    if (wide) {
      float dyn = sign * (y < depth ? y : depth);
      if (glides) dyn += now.offset;
      wg = dyn != 0.0f ? dap_dyn_gain(dyn) : 1.0f;
      db = gain;
    }
    float a = dap_dyn_gain(0.5f * db), a2 = a * a; /* A = 10^(db / 40) */
    dap_dyn_svf band;
    float m0 = 1.0f, m1, m2 = 0.0f, g = g0, k = k0;
    if (type == DAP_DYNAMIC_EQ_BELL) {
      k = k0 / a;
      m1 = k * (a2 - 1.0f);
    } else if (type == DAP_DYNAMIC_EQ_LOW_SHELF) {
      g = g0 / sqrtf(a);
      m1 = k * (a - 1.0f);
      m2 = a2 - 1.0f;
    } else {
      g = g0 * sqrtf(a);
      m0 = a2;
      m1 = k * (1.0f - a) * a;
      m2 = 1.0f - a2;
    }
    band.k = k;
    band.a1 = 1.0f / (1.0f + g * (g + k));
    band.a2 = g * band.a1;
    band.a3 = g * band.a2;
    for (uint32_t c = 0; c < channels; c++) {
      float x = in[c][i], v2, v1 = dap_dyn_svf_tick(&band, e->band[c], x, &v2);
      float eq = db != 0.0f ? m0 * x + m1 * v1 + m2 * v2 : x;
      if (wide) eq *= wg;
      out[c][i] = listen ? bp[c] : eq;
    }
  }
  for (uint32_t k = 0; k < DAP_DYNAMIC_EQ_GLIDES; k++) e->glide[k] = glide[k];
  e->reduction = follower;
  for (uint32_t c = 0; c < channels; c++) {
    e->band[c][0] = dap_dyn_flush(e->band[c][0]), e->band[c][1] = dap_dyn_flush(e->band[c][1]);
    e->detect[c][0] = dap_dyn_flush(e->detect[c][0]), e->detect[c][1] = dap_dyn_flush(e->detect[c][1]);
  }
}

#ifndef DAP_V4
#define DAP_V4
/* Four float lanes; lane l of every operation computes what the scalar code computes for that lane. */
typedef float dap_v4 __attribute__((__vector_size__(16), __aligned__(16)));
typedef int32_t dap_v4i __attribute__((__vector_size__(16), __aligned__(16)));
/* dap_flush per lane: magnitudes below 1e-20 become +0, and so does anything not finite (NaN fails every compare), so
   one NaN or infinite input sample cannot leave a recursive state broken for good; finite states keep their bits. */
DAP_INLINE dap_v4 dap_v4_flush(dap_v4 v) {
  dap_v4i keep = ((v >= 1e-20f) & (v <= 3.40282347e38f)) | ((v <= -1e-20f) & (v >= -3.40282347e38f));
  return (dap_v4)((dap_v4i)v & keep);
}
#endif

/* dap_dyn_svf_tick on four lanes with shared coefficients; returns v1 and stores v2 in *low. */
DAP_INLINE dap_v4 dap_dynamic_eq_tick4(const dap_dyn_svf *f, dap_v4 *ic1, dap_v4 *ic2, dap_v4 x, dap_v4 *low) {
  dap_v4 v3 = x - *ic2;
  dap_v4 v1 = f->a1 * *ic1 + f->a2 * v3;
  dap_v4 v2 = *ic2 + f->a2 * *ic1 + f->a3 * v3;
  *ic1 = 2.0f * v1 - *ic1;
  *ic2 = 2.0f * v2 - *ic2;
  *low = v2;
  return v1;
}

/* dap_dynamic_eq_run for up to four channels, one per lane, with the filter states in locals. Every lane computes
   what the scalar loop computes for its channel, so the output is the same bit for bit. With `keyed` the detector
   lanes hear key[c] instead of in[c]; `glides` runs the glides, for a block that starts with one moving. Both are
   constants at each call site, so the loop of a block without a glide carries no glide code. */
DAP_INLINE void dap_dynamic_eq_run4(dap_dynamic_eq *e, const float *const *in, const float *const *key,
                                    float *const *out, uint32_t channels, uint32_t frames, uint32_t type, int keyed,
                                    int glides, int wide) {
  dap_dynamic_eq_now now = dap_dynamic_eq_targets(e);
  dap_smooth2 glide[DAP_DYNAMIC_EQ_GLIDES];
  for (uint32_t k = 0; k < DAP_DYNAMIC_EQ_GLIDES; k++) glide[k] = e->glide[k];
  int gliding = dap_dynamic_eq_gliding(glide, frames);
  int ranged = glides && (e->sign_now != e->sign || e->depth_now != e->depth); /* applied on the first sample */
  const float sign = e->sign, depth = e->depth;
  gliding |= ranged;
  const uint32_t listen = e->listen;
  dap_dyn_follower follower = e->reduction;
  dap_dyn_svf band = { 0.0f, 0.0f, 0.0f, 0.0f };
  float m0 = 1.0f, m1 = 0.0f, m2 = 0.0f, last = 0.0f;
  int fresh = 1; /* the coefficients of the last gain, recomputed only when the gain changes */
  dap_v4 d1 = { 0.0f, 0.0f, 0.0f, 0.0f }, d2 = d1, b1 = d1, b2 = d1; /* idle lanes stay 0 */
  for (uint32_t c = 0; c < channels; c++) {
    d1[c] = e->detect[c][0], d2[c] = e->detect[c][1];
    b1[c] = e->band[c][0], b2[c] = e->band[c][1];
  }
  for (uint32_t i = 0; i < frames; i++) {
    int moved = glides && gliding; /* this sample's glides change the gain computer and the band */
    if (moved) gliding = dap_dynamic_eq_glide(e, glide, &now);
    const dap_dyn_svf det = now.detector;
    const float attack = now.attack, release = now.release;
    const dap_dyn_curve curve = now.curve;
    const float g0 = now.g, k0 = now.k, gain = now.gain;
    dap_v4 x = { 0.0f, 0.0f, 0.0f, 0.0f }, xd = x;
    for (uint32_t c = 0; c < channels; c++) x[c] = in[c][i];
    if (keyed)
      for (uint32_t c = 0; c < channels; c++) xd[c] = key[c][i];
    else
      xd = x;
    dap_v4 sane = (dap_v4)((dap_v4i)xd & ((xd <= DAP_DYN_CEILING) & (xd >= -DAP_DYN_CEILING))); /* dap_dyn_sane per lane */
    dap_v4 low, bp = det.k * dap_dynamic_eq_tick4(&det, &d1, &d2, sane, &low);
    dap_v4 v = (dap_v4)((dap_v4i)bp & 0x7fffffff);
    v = (dap_v4)((dap_v4i)v & (v > 0.0f)); /* NaN counts as 0 */
    float m01 = v[1] > v[0] ? v[1] : v[0], m23 = v[3] > v[2] ? v[3] : v[2];
    float level = m23 > m01 ? m23 : m01;
    float y = dap_dyn_follow(&follower, dap_dyn_reduction(&curve, dap_dyn_db(level)), attack, release);
    if (glides && ranged) now.offset += dap_dynamic_eq_range_change(e, glide, y), ranged = 0, gliding = moved = 1;
    float db = gain + sign * (y < depth ? y : depth);
    if (glides) db += now.offset; /* 0 at rest */
    float wg = 1.0f; /* wideband: the program's gain */
    if (wide) {
      float dyn = sign * (y < depth ? y : depth);
      if (glides) dyn += now.offset;
      wg = dyn != 0.0f ? dap_dyn_gain(dyn) : 1.0f;
      db = gain;
    }
    if (fresh || db != last || moved) { /* the same gain gives the same coefficients: skip the divisions and the exp2 */
      fresh = 0;
      last = db;
      float a = dap_dyn_gain(0.5f * db), a2 = a * a; /* A = 10^(db / 40) */
      float g = g0, k = k0;
      m0 = 1.0f, m2 = 0.0f;
      if (type == DAP_DYNAMIC_EQ_BELL) {
        k = k0 / a;
        m1 = k * (a2 - 1.0f);
      } else if (type == DAP_DYNAMIC_EQ_LOW_SHELF) {
        g = g0 / sqrtf(a);
        m1 = k * (a - 1.0f);
        m2 = a2 - 1.0f;
      } else {
        g = g0 * sqrtf(a);
        m0 = a2;
        m1 = k * (1.0f - a) * a;
        m2 = 1.0f - a2;
      }
      band.k = k;
      band.a1 = 1.0f / (1.0f + g * (g + k));
      band.a2 = g * band.a1;
      band.a3 = g * band.a2;
    }
    dap_v4 v2, v1 = dap_dynamic_eq_tick4(&band, &b1, &b2, x, &v2);
    dap_v4 y4 = listen ? bp : db != 0.0f ? m0 * x + m1 * v1 + m2 * v2 : x;
    if (wide && !listen) y4 = y4 * wg;
    for (uint32_t c = 0; c < channels; c++) out[c][i] = y4[c];
  }
  for (uint32_t k = 0; k < DAP_DYNAMIC_EQ_GLIDES; k++) e->glide[k] = glide[k];
  e->reduction = follower;
  d1 = dap_v4_flush(d1), d2 = dap_v4_flush(d2), b1 = dap_v4_flush(b1), b2 = dap_v4_flush(b2);
  for (uint32_t c = 0; c < channels; c++) {
    e->detect[c][0] = d1[c], e->detect[c][1] = d2[c];
    e->band[c][0] = b1[c], e->band[c][1] = b2[c];
  }
}

/* Whether a glide moves or a range change waits: the block then runs the glides. */
DAP_INLINE int dap_dynamic_eq_moving(const dap_dynamic_eq *e) {
  int g = e->sign_now != e->sign || e->depth_now != e->depth;
  for (uint32_t k = 0; k < DAP_DYNAMIC_EQ_GLIDES; k++) g |= dap_smooth2_moving(&e->glide[k]);
  return g;
}

/* The blocks with a glide, out of line and with the band type and the key read at run time: they run only while a
   glide moves, and the loops of a block at rest then keep the surroundings of the build before (see the header). */
static __attribute__((noinline)) void dap_dynamic_eq_run4_gliding(dap_dynamic_eq *e, const float *const *in,
                                                                  const float *const *key, float *const *out,
                                                                  uint32_t channels, uint32_t frames, int keyed) {
  dap_dynamic_eq_run4(e, in, key, out, channels, frames, e->type, keyed, 1, e->wide);
}
/* Wideband blocks, out of line with the band type read at run time, so split mode's loops stay as they were. */
static __attribute__((noinline)) void dap_dynamic_eq_run4_wide(dap_dynamic_eq *e, const float *const *in,
                                                               const float *const *key, float *const *out,
                                                               uint32_t channels, uint32_t frames, int keyed) {
  dap_dynamic_eq_run4(e, in, key, out, channels, frames, e->type, keyed, 0, 1);
}
static __attribute__((noinline)) void dap_dynamic_eq_run_gliding(dap_dynamic_eq *e, const float *const *in,
                                                                 float *const *out, uint32_t channels,
                                                                 uint32_t frames) {
  dap_dynamic_eq_run(e, in, out, channels, frames, e->type, 1, e->wide);
}
static __attribute__((noinline)) void dap_dynamic_eq_run_wide(dap_dynamic_eq *e, const float *const *in,
                                                              float *const *out, uint32_t channels, uint32_t frames) {
  dap_dynamic_eq_run(e, in, out, channels, frames, e->type, 0, 1);
}

/* dap_dynamic_eq_run4 for the band type, with the glides only in a block that starts with one moving. */
DAP_INLINE void dap_dynamic_eq_lanes(dap_dynamic_eq *e, const float *const *in, const float *const *key,
                                     float *const *out, uint32_t channels, uint32_t frames, int keyed) {
  if (dap_dynamic_eq_moving(e)) {
    dap_dynamic_eq_run4_gliding(e, in, key, out, channels, frames, keyed);
    return;
  }
  if (e->wide) {
    dap_dynamic_eq_run4_wide(e, in, key, out, channels, frames, keyed);
    return;
  }
  switch (e->type) {
    case DAP_DYNAMIC_EQ_BELL:
      dap_dynamic_eq_run4(e, in, key, out, channels, frames, DAP_DYNAMIC_EQ_BELL, keyed, 0, 0);
      break;
    case DAP_DYNAMIC_EQ_LOW_SHELF:
      dap_dynamic_eq_run4(e, in, key, out, channels, frames, DAP_DYNAMIC_EQ_LOW_SHELF, keyed, 0, 0);
      break;
    default: dap_dynamic_eq_run4(e, in, key, out, channels, frames, DAP_DYNAMIC_EQ_HIGH_SHELF, keyed, 0, 0); break;
  }
}

/* in[c] and out[c] for c < channels (at most DAP_DYNAMIC_EQ_CHANNELS); out may alias in. Up to four channels run in
   the lanes of f32x4 vectors, more in the scalar loop. */
DAP_INLINE void dap_dynamic_eq_process(dap_dynamic_eq *e, const float *const *in, float *const *out,
                                       uint32_t channels, uint32_t frames) {
  if (channels > DAP_DYNAMIC_EQ_CHANNELS) channels = DAP_DYNAMIC_EQ_CHANNELS;
  if (channels <= 4) {
    dap_dynamic_eq_lanes(e, in, in, out, channels, frames, 0);
    return;
  }
  if (dap_dynamic_eq_moving(e)) {
    dap_dynamic_eq_run_gliding(e, in, out, channels, frames);
    return;
  }
  if (e->wide) {
    dap_dynamic_eq_run_wide(e, in, out, channels, frames);
    return;
  }
  switch (e->type) {
    case DAP_DYNAMIC_EQ_BELL: dap_dynamic_eq_run(e, in, out, channels, frames, DAP_DYNAMIC_EQ_BELL, 0, 0); break;
    case DAP_DYNAMIC_EQ_LOW_SHELF: dap_dynamic_eq_run(e, in, out, channels, frames, DAP_DYNAMIC_EQ_LOW_SHELF, 0, 0); break;
    default: dap_dynamic_eq_run(e, in, out, channels, frames, DAP_DYNAMIC_EQ_HIGH_SHELF, 0, 0); break;
  }
}

/* The band hears in[c], the detector key[c], for c < channels (at most four); out may alias in. */
DAP_INLINE void dap_dynamic_eq_process_keyed(dap_dynamic_eq *e, const float *const *in, const float *const *key,
                                             float *const *out, uint32_t channels, uint32_t frames) {
  dap_dynamic_eq_lanes(e, in, key, out, channels > 4 ? 4 : channels, frames, 1);
}

#endif
