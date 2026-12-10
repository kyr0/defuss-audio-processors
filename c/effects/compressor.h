/* Multiband compressor, ported from Vital (vendor/vital/src/synthesis/effects/compressor.cpp, MultibandCompressor and
   Compressor, Copyright 2013-2019 Matt Tytel, GPL-3.0-or-later). Three Linkwitz-Riley crossovers (filters/
   linkwitz_riley_filter) split the signal into a low, a band and a high band: one at the low crossover on the input,
   one at the high crossover on its high output, which gives the band and the high band, and one at the high crossover
   on its low output, whose two outputs are summed again, so the low band passes the same allpass as the other two and
   stays in phase with them. Vital fixes the crossovers at 120 and 2500 Hz (compressor.cpp:167); here they are the
   parameters lowCrossover and highCrossover, with those defaults. Vital does this with two four-lane filters: its
   2500 Hz filter runs the 120 Hz filter's low and high outputs in separate lanes
   (MultibandCompressor::packFilterOutput), and packLowBandCompressor sums the low lanes' outputs. Each band has its
   own compressor, and the compressed bands are summed. Per band:

   - Two envelopes follow the squared input, env = (x^2 + env N) / (N + 1), with N the attack length in samples while
     x^2 rises above the envelope and the release length otherwise. The upper envelope is held at or above the upper
     threshold, the lower one at or below the lower threshold (both as squared magnitudes).
   - gain = (T_up / A_up)^r_up * (T_low / A_low)^r_low, clamped to [0, 32], with T a threshold and A the envelope as
     magnitudes, and r the ratio parameter. Above the upper threshold the output level in dB is
     T + (1 - r_up) (level - T): r_up 0 leaves the signal alone, 0.5 is a 2:1 compressor, 1 a limiter. Below the lower
     threshold it is T + (1 - r_low) (level - T): a positive r_low lifts quiet signals toward the threshold (upward
     compression), a negative one pushes them down (expansion). Between the thresholds the gain is 1.
   - The output is mix (gain out_gain x) + (1 - mix) x, with x the band's input and out_gain from its gain in dB.

   Why this design: a multiband compressor needs bands that add back to the input, which the Linkwitz-Riley split
   gives (the bands sum to an allpass), and compressing each band on its own keeps a loud bass from ducking the highs,
   which a single-band compressor cannot avoid. The envelopes average the squared signal, so one sample moves an
   envelope by at most 1 / (N + 1) of its square (N >= 5): the gain follows loudness, where a peak detector would
   jump on single peaks. The two thresholds per band make one curve do compression, upward compression and
   expansion, where a classic design would chain a compressor and an expander.

   Parameters (Vital's MultibandCompressor inputs, in its order; ranges are the clamps compressor.cpp applies,
   defaults are Vital's preset defaults from vendor/vital/src/common/synth_parameters.cpp):
   - lowUpperRatio, bandUpperRatio, highUpperRatio: r_up in [0, 1]; defaults 0.9, 0.857, 1.
   - lowLowerRatio, bandLowerRatio, highLowerRatio: r_low in [-1, 1]; defaults 0.8 each.
   - lowUpperThreshold, bandUpperThreshold, highUpperThreshold: dB in [-100, 12]; defaults -28, -25, -30.
   - lowLowerThreshold, bandLowerThreshold, highLowerThreshold: dB in [-100, 12]; defaults -35, -36, -35.
     (Vital's interface limits all six thresholds to [-80, 0] dB.)
   - lowGain, bandGain, highGain: output gain in dB in [-30, 30]; defaults 16.3, 11.7, 16.3.
   - attack, release: Vital's 0 to 1 knobs, shared by the bands. A band's attack length is
     max(5, base_ms x e^(8 attack - 4) x sample_rate / 1000) samples, with base 2.8, 1.4 and 0.7 ms (low, band, high);
     release likewise with base 40, 28 and 15 ms. 0.5 gives the base times; each end scales them by e^4 (54.6).
     Defaults 0.5.
   - enabledBands: 0 multiband (three bands), 1 low band (the low crossover only: low settings below, band settings
     above), 2 high band (the high crossover only: band settings below, high settings above), 3 single band (no
     crossover, band settings). Default 0. Changing it resets the filters and envelopes, as in Vital.
   - mix: 0 (dry) to 1 (compressed), shared by the bands; default 1. Each band mixes its own filtered input, so with
     more than one band, mix 0 gives the input through the crossovers' allpass, not the input itself.
   VERIFIED: compared on 2026-12-04 with the compressor_* entries of vendor/vital/src/common/synth_parameters.cpp, all
   linear or indexed, which CompressorModule passes on unscaled: every default above is the parameter's default, and
   every range the parameter's range (ratios 0 to 1 and -1 to 1, gains -30 to 30 dB, attack, release and mix 0 to 1,
   compressor_enabled_bands 0 to 3) except the thresholds, which stay at compressor.cpp's kMinThreshold and
   kMaxThreshold, explicitly: the recordings drive them to 0 and 12 dB, and the processor takes them.
   This port adds two parameters after Vital's, so Vital's keep their indices:
   - lowCrossover: Hz in [40, 1000]; default 120. highCrossover: Hz in [1000, 16000]; default 2500. The defaults are
     Vital's fixed crossovers. The high crossover applied is max(highCrossover, 2 lowCrossover), so the band spans at
     least an octave; highCrossover keeps the value set. Both then pass the crossover filter's own clamp ([20, 20000]
     Hz, at most 0.49 of the sample rate). The rule holds in every layout, so switching enabledBands never moves a
     crossover. A change applies at the next 64-sample boundary, with the other parameters: the coefficients are
     recomputed with the crossover's own formula (Vital's, warp = 1 / tanf(pi f / rate)) and the filter states carry
     over, as in filters/linkwitz_riley_filter's cutoff change. Nothing ramps and nothing resets, so a change sounds as
     the filters' own coefficient change and no more.
   Why: a musician sets where the bands split to fit the material, such as the low crossover under a kick's body or
   the high one under a vocal's sibilance; Vital's fixed 120 and 2500 Hz suit one kind of mix. Why the octave: with
   |L| = 1 / (1 + W^4) per Linkwitz-Riley slope (the formula the sine levels below confirm), crossovers an octave
   apart pass the band's centre at about 0.8 x 0.8 (-3.9 dB) and equal ones at 0.5 x 0.5 (-12 dB), so a narrower band
   would hardly be a band of its own. Raising the applied high crossover, rather than rejecting the setting, keeps
   every pair of knob positions valid.

   Vital reads its inputs once per process() call and ramps the output gain and the mix linearly across the call; the
   port does that every 64 samples counted from the stream start, ramping over those 64 samples, and moves the
   crossovers at the same boundaries (above).
   Glides. Vital smooths none of these controls (CompressorModule::init, vendor/vital/src/synthesis/modules/
   compressor_module.cpp:39-61, creates them plain, the thresholds and ratios as base controls), so a change reached
   the gain computer as a step: tests/click.ts scored jumps to 25% and 75% of the range at up to 1348.1
   (highCrossover), 1185.8 (lowLowerThreshold), 1030.1 (bandLowerThreshold), 720.7 (lowCrossover), 651.1
   (bandUpperRatio), 574.5 (bandUpperThreshold), 490.3 (lowUpperThreshold), 11.3 (highLowerRatio), 9.6 (bandGain) and
   8.5 (lowGain). The port glides every continuous parameter (all but enabledBands) through c/lib/smooth.h's glide,
   one dap_smooth2 per parameter in each channel's core (the channels get the same settings, so their glides agree),
   stepped once per 64-sample block with the glide's coefficient at the block rate: in dB for thresholds and gains, in
   octaves for the crossovers (at rest the value applied is the one set, not 2 to the power of its logarithm),
   linearly for the rest. Within a block every glided value then moves linearly to the block's point of the glide,
   sample by sample: the gain and mix through Vital's own ramps; the thresholds (as squared magnitudes) and ratios
   through ramps of this port, which also start from the last block's points; the crossovers' eight biquad
   coefficients likewise, so the filters stay a Linkwitz-Riley pair at every point of the glide and their state
   carries on. Without a moving glide nothing ramps and every value is the one set, so a constant setting computes
   what it computed before. Time constants: 10 ms (DAP_SMOOTH_SECONDS) for the ratios, attack, release and mix; 30 ms
   for thresholds, gains and crossovers, whose ranges span 112 dB, 60 dB and 8.6 octaves. Measured reasons: with 10
   ms, a gain jump from 16.3 to -15 dB scored 3.75 (2.55 at 20 ms, 2.07 at 30 ms), an upper threshold from -25 to -72
   dB 3.84 (2.90, 2.41), and both crossovers swept from 900 to 60 Hz and 12 to 1.5 kHz moved a 200 Hz sine's level per
   period by up to 3.1 dB (1.6 dB at 30 ms; the same sweep as steps, +9.6 dB, and +23.5 dB at 1 kHz). Extremes: a gain
   to -30 dB scores 2.65, an upper threshold from -25 to -100 dB 3.00. Those measurements were of one-pole glides
   (tests/click.ts' clickScore, the jump at a zero crossing of a 220 Hz sine). The glides now take two stages
   (dap_smooth2: two one-poles in series, each with half the time, so a glide starts flat), and the thresholds 60 ms
   (DAP_COMPRESSOR_THRESHOLD_GLIDE). Why: a one-pole starts at its steepest slope, and where the lower threshold's
   lift leaves its clamp at 32 a fast threshold turns that clamp into a corner. VERIFIED (2026-12-06, tests/click.ts'
   jumpScores, a 220 Hz sine at 0.5 changed at its crest, scored against a 100 ms turn and the turn against the
   settings held; worst of 16 phases of the sine, the change moved 0 to 210 frames past the crest in 14-frame steps):
   the one-poles scored lowLowerThreshold 7.89 / 1.16 (jump / turn, 12 to -100 dB; peaks at the block boundaries after
   the change and where the clamp lets go), bandUpperThreshold 4.92 / 1.03 and bandLowerThreshold 3.95 / 1.00; two
   stages over 30 ms scored lowLowerThreshold 3.38 (4.05 at the worst phase), over 60 ms 1.00 / 1.29 (2.60 at the
   worst phase). Every continuous parameter now scores below 3, at most 1.68 (attack) for the jump and 2.28
   (lowCrossover) for the turn. A value set before the first sample, or right after a reset, applies at once; a reset
   ends the glides at their targets, and a band layout change (which clears the filters and envelopes, as in Vital)
   does not.
   VERIFIED: tests/effects/multiband_compressor.test.ts measures click scores below 3 for every continuous parameter
   to 25% and 75% of its range (at most 2.41), the gain's glide within 1e-5 of the model of two-stage points in dB
   (two one-pole steps per block, a = exp(-64 / (0.015 s fs)) each) joined by each block's linear ramp, jumpScores
   below 3 for the three thresholds that clicked and lowGain (3d87fea's build fails both), and that crossover sweep
   within 2 dB (steps: above 8 dB); and that without events the module equals the build without glides bit for bit.
   Vital's recordings feed the compressor unsmoothed, so the fixture tests replay them through a build with the glides
   set to 0 (DAP_COMPRESSOR_GLIDE, DAP_COMPRESSOR_LONG_GLIDE), where a change steps at the next boundary as before;
   the cases without events also run through the shipped module; and the crossovers' equality with the
   linkwitz_riley_filter module at neutral settings holds for that build.
   tests/effects/multiband_compressor_simd.test.ts renders the ramps through the vector and the scalar path: equal bit
   for bit.
   VERIFIED (2026-12-06): this build renders bit for bit what 5c848f2 renders at the defaults and with each parameter
   held at 25% and 75% of its range (enabledBands at 0 to 3), stereo noise at 0.7 with a 0.25 s tail, 5,400,000
   samples, through 5c848f2's wasm/effects/multiband_compressor.wasm (render() with the spec's wasm overridden).
   VERIFIED (scripts/ab.mjs against 5c848f2's build, 2026-12-06, Apple M5 Max under other agents' load (load average 8
   to 13), 20 rounds of 1 s after 20 s of warm-up, median ns per sample, stereo noise, no events, Node 26.13.1 / Bun
   1.4.3): 24.91 -> 25.67 / 24.25 -> 27.56 (x1.03 / x1.14). Once every glide rests the blocks skip
   them, and the per-sample loop of a block without ramps is the one before the glides, yet Bun runs it 13% to 18%
   slower in every build of the glides tried (ramp setup out of line, the ramping loop or the block step in noinline
   functions, the state processed in place). JSC's code for this loop depends on its surroundings: 5c848f2's own
   code with the plain loop moved into a noinline function ran x1.15 in Bun too. UNKNOWN: which property of the
   compiled function JSC is sensitive to.
   VERIFIED (2026-12-06): without events the two-stage build renders bit for bit what 3d87fea renders (compiled into
   tmp/): 44.1, 48 and 96 kHz; 1, 2 and 5 channels of noise and kick-like bursts with NaN, infinities, a subnormal and
   -0; the defaults, every parameter held at 0, 25, 75 and 100% of its range (enabledBands at each value) and two
   combinations; with and without a reset (4,032 output channels, compared with Object.is). scripts/ab.mjs against
   3d87fea's build (same machine and load average 8 to 10, two runs of 20 and 30 rounds of 1 s, stereo noise, Node /
   Bun, identical output): 31.27 -> 31.52 and 24.27 -> 24.94 / 31.73 -> 31.79 and 26.75 -> 26.91 (x1.01 and x1.03 /
   x1.00 and x1.01).

   Readings: dap_compressor_process leaves each band's smallest and largest detector gain clamp(upper_mult
   lower_mult, 0, 32) of the call's samples in least and most (1 for a band the layout leaves out), which the module
   reports as each band's largest cut and lift in dB (c/effects/ARCH.md, Gain reduction readings). Tracking them changes
   no output sample.

   A stream starts dry and ramps in over the first block, as Vital's does (its gain and mix ramps start at 0), and so
   does the block after a change of enabledBands. A reset clears the filters and envelopes, keeps the crossovers'
   coefficients, and makes the output dry until the next boundary, from which it ramps in again. Vital's meter outputs
   (the input and output mean squares per band) are not ported: nothing in its audio path reads them. The envelopes go
   through dap_flush, which Vital does not do; that changes the gain only where the input has stayed below -200 dBFS.
   Channels are independent in Vital (each lane has its own envelopes), so the module runs one core per channel. With
   SIMD128 a core computes its three bands in vector lanes, with the same bits (see the SIMD section below).
   VERIFIED: per tests/effects/multiband_compressor.test.ts, the port equals Vital's output bit for bit on noise,
   sweeps, a sine and a step across the four band layouts, with attack, release, gain, mix and layout changes; on an
   impulse it differs by at most 8.0e-18, where the crossovers' flushed tails meet the lifting of the lower
   thresholds. For the low, band and high settings, a steady level from -80 to +6 dB lands on the static curve above
   within 0.0013 dB (Vital's exp2 and log2 polynomials). With the band settings, the output follows the envelope model
   above within 1.8e-4 for attack and release knobs from 0 to 1, where lengths 1% off measure 3.8e-3 or more.
   VERIFIED (2026-12-06): at the default crossovers this build renders what the build before the crossovers (commit
   413b400) renders, bit for bit. Method: 413b400's c/ and wasm/ from git archive, compiled with make wasm's clang
   line with and without -msimd128, rendered against this build's two variants through the eight Vital fixture cases
   and the program of tests/effects/multiband_compressor_simd.test.ts without its crossover events (1 to 5 channels,
   random block splits, every layout, resets): 6,611,072 samples, all bits equal; setting lowCrossover to 121 Hz makes
   the comparison differ from frame 0. scripts/ab.mjs (Node 26.13.1, 20 rounds, stereo noise) reported identical
   output at 24.59 -> 24.56 ns per sample (x0.999).
   VERIFIED: per tests/effects/multiband_compressor.test.ts, at neutral band settings (ratios 0, gains 0 dB) the
   multiband output equals the three splits rendered by the linkwitz_riley_filter module with the same cutoff events,
   summed in this core's order, bit for bit, and a change first shows at the boundary after its event (frame 3008 for
   3000).
   The bands sum to an allpass at any crossovers: |H| - 1 from 20 Hz to 20 kHz measures at most 3.69e-3 (0.032 dB,
   at 20 Hz) with the low crossover at 40 Hz, where the float32 direct form loses accuracy, 1.12e-3 at 120 Hz, 8.2e-5
   at 300 Hz. A sine's level is the in-phase sum of the bands' |L| and |H| times their gains within 0.0011 dB: 300 Hz
   with the band at -20 dB measures -18.23 dB at the defaults and -0.95 dB with the low crossover at 500 Hz (it moves
   into the low band); 4 kHz with the high band at -20 dB measures -13.42 dB at the defaults and -0.35 dB with the
   high crossover at 8 kHz; 1200 Hz with crossovers set to 800 and 1000 Hz measures -3.78 dB, the level predicted for
   1600 Hz (-10.62 dB for 1000 Hz). */
#ifndef DAP_COMPRESSOR_H
#define DAP_COMPRESSOR_H

#include "../filters/linkwitz_riley_filter.h"
#include "../lib/futils.h"
#include "../lib/smooth.h"

enum {
  DAP_COMPRESSOR_LOW_UPPER_RATIO = 0,
  DAP_COMPRESSOR_BAND_UPPER_RATIO = 1,
  DAP_COMPRESSOR_HIGH_UPPER_RATIO = 2,
  DAP_COMPRESSOR_LOW_LOWER_RATIO = 3,
  DAP_COMPRESSOR_BAND_LOWER_RATIO = 4,
  DAP_COMPRESSOR_HIGH_LOWER_RATIO = 5,
  DAP_COMPRESSOR_LOW_UPPER_THRESHOLD = 6,
  DAP_COMPRESSOR_BAND_UPPER_THRESHOLD = 7,
  DAP_COMPRESSOR_HIGH_UPPER_THRESHOLD = 8,
  DAP_COMPRESSOR_LOW_LOWER_THRESHOLD = 9,
  DAP_COMPRESSOR_BAND_LOWER_THRESHOLD = 10,
  DAP_COMPRESSOR_HIGH_LOWER_THRESHOLD = 11,
  DAP_COMPRESSOR_LOW_GAIN = 12,
  DAP_COMPRESSOR_BAND_GAIN = 13,
  DAP_COMPRESSOR_HIGH_GAIN = 14,
  DAP_COMPRESSOR_ATTACK = 15,
  DAP_COMPRESSOR_RELEASE = 16,
  DAP_COMPRESSOR_ENABLED_BANDS = 17,
  DAP_COMPRESSOR_MIX = 18,
  DAP_COMPRESSOR_LOW_CROSSOVER = 19,
  DAP_COMPRESSOR_HIGH_CROSSOVER = 20,
  DAP_COMPRESSOR_PARAMS = 21
};
/* enabledBands values (Vital's MultibandCompressor::BandOptions) and the bands (low, band, high). */
enum { DAP_COMPRESSOR_MULTIBAND, DAP_COMPRESSOR_LOW_BAND, DAP_COMPRESSOR_HIGH_BAND, DAP_COMPRESSOR_SINGLE_BAND };
enum { DAP_COMPRESSOR_LOW, DAP_COMPRESSOR_BAND, DAP_COMPRESSOR_HIGH };
#define DAP_COMPRESSOR_BLOCK 64u
/* The glides of the continuous parameters in seconds: c/lib/smooth.h's default for ratios, attack, release and mix,
   three times that for the gains and crossovers, six times for the thresholds (see the header). Test builds set the
   first two to 0, which makes every change a jump at the next block, to replay Vital's recordings, whose steps reach
   the compressor unsmoothed. */
#ifndef DAP_COMPRESSOR_GLIDE
#define DAP_COMPRESSOR_GLIDE DAP_SMOOTH_SECONDS
#endif
#ifndef DAP_COMPRESSOR_LONG_GLIDE
#define DAP_COMPRESSOR_LONG_GLIDE (3.0f * DAP_SMOOTH_SECONDS)
#endif
#define DAP_COMPRESSOR_THRESHOLD_GLIDE (2.0f * DAP_COMPRESSOR_LONG_GLIDE) /* 60 ms; 0 in the test build */

/* One band: Vital's Compressor for one lane. */
typedef struct {
  float base_attack_ms, base_release_ms;
  float high_env, low_env;  /* high_ and low_enveloped_mean_squared_ */
  float output_mult, mix;   /* the values the last block ramped to (output_mult_, mix_) */
  /* the current block's settings */
  float attack_samples, release_samples, attack_scale, release_scale;
  float upper_threshold, lower_threshold, upper_ratio, lower_ratio; /* thresholds squared, ratios halved */
  float current_output_mult, delta_output_mult, current_mix, delta_mix;
  /* while a threshold or ratio glides: this block's targets and the per-sample steps toward them */
  float end_upper_threshold, end_lower_threshold, end_upper_ratio, end_lower_ratio;
  float delta_upper_threshold, delta_lower_threshold, delta_upper_ratio, delta_lower_ratio;
  float least, most; /* the smallest and largest detector gain since dap_compressor_process began (1 before a sample) */
} dap_compressor_band;

/* A crossover's coefficients while its cutoff glides: this block's targets and the per-sample steps toward them, in
   the order low_in_0, low_in_1, low_in_2, high_in_0, high_in_1, high_in_2, out_1, out_2. */
typedef struct {
  float end[8], delta[8];
  int active;
} dap_compressor_ramp;

typedef struct {
  float sample_rate;
  float params[DAP_COMPRESSOR_PARAMS]; /* clamped values, applied at the next boundary */
  dap_smooth2 glide[DAP_COMPRESSOR_PARAMS]; /* every continuous parameter (crossovers in log2 Hz), one step per block */
  dap_linkwitz_riley_filter low_split;  /* the low crossover on the input */
  dap_linkwitz_riley_filter high_split; /* the high crossover on the low output of low_split, or on the input */
  dap_linkwitz_riley_filter band_split; /* the high crossover on the high output of low_split (multiband) */
  dap_compressor_band bands[3];
  dap_compressor_ramp ramps[3]; /* low_split, high_split, band_split */
  int ramp;                     /* this block ramps thresholds, ratios and crossover coefficients per sample */
  int quiet;                    /* every glide at rest and nothing set since: the values are the ones set */
  int32_t enabled_bands;
  int was_low_enabled, was_high_enabled;
  uint32_t phase; /* samples into the current 64-sample block */
} dap_compressor;

DAP_INLINE void dap_compressor_band_reset(dap_compressor_band *b) {
  b->high_env = b->low_env = 0.0f;
  b->output_mult = b->mix = 0.0f;
  b->current_output_mult = b->delta_output_mult = b->current_mix = b->delta_mix = 0.0f;
  b->least = b->most = 1.0f;
}

/* The start of Compressor::processRms and Compressor::scaleOutput for one 64-sample block. */
DAP_INLINE void dap_compressor_band_block(dap_compressor_band *b, float sample_rate, float attack, float release,
                                          float upper_threshold, float lower_threshold, float upper_ratio,
                                          float lower_ratio, float gain, float mix, int ramp) {
  float samples_per_ms = (1.0f * sample_rate) / 1000.0f;
  float attack_mult = b->base_attack_ms * samples_per_ms;
  float release_mult = b->base_release_ms * samples_per_ms;
  float attack_exponent = dap_lib_clamp(attack, 0.0f, 1.0f) * 8.0f - 4.0f;
  float release_exponent = dap_lib_clamp(release, 0.0f, 1.0f) * 8.0f - 4.0f;
  b->attack_samples = dap_lib_max(dap_lib_f_exp(attack_exponent) * attack_mult, 5.0f);
  b->release_samples = dap_lib_max(dap_lib_f_exp(release_exponent) * release_mult, 5.0f);
  b->attack_scale = 1.0f / (b->attack_samples + 1.0f);
  b->release_scale = 1.0f / (b->release_samples + 1.0f);

  const float per_sample = 1.0f / (float)DAP_COMPRESSOR_BLOCK;
  float ut = dap_lib_f_db_to_magnitude(dap_lib_clamp(upper_threshold, -100.0f, 12.0f));
  ut *= ut;
  float lt = dap_lib_f_db_to_magnitude(dap_lib_clamp(lower_threshold, -100.0f, 12.0f));
  lt *= lt;
  float ur = dap_lib_clamp(upper_ratio, 0.0f, 1.0f) * 0.5f;
  float lr = dap_lib_clamp(lower_ratio, -1.0f, 1.0f) * 0.5f;
  if (ramp) { /* from the last block's targets to this one's, as the gain and mix ramp */
    b->upper_threshold = b->end_upper_threshold;
    b->lower_threshold = b->end_lower_threshold;
    b->upper_ratio = b->end_upper_ratio;
    b->lower_ratio = b->end_lower_ratio;
    b->delta_upper_threshold = (ut - b->upper_threshold) * per_sample;
    b->delta_lower_threshold = (lt - b->lower_threshold) * per_sample;
    b->delta_upper_ratio = (ur - b->upper_ratio) * per_sample;
    b->delta_lower_ratio = (lr - b->lower_ratio) * per_sample;
  } else {
    b->upper_threshold = ut;
    b->lower_threshold = lt;
    b->upper_ratio = ur;
    b->lower_ratio = lr;
    b->delta_upper_threshold = b->delta_lower_threshold = b->delta_upper_ratio = b->delta_lower_ratio = 0.0f;
  }
  b->end_upper_threshold = ut;
  b->end_lower_threshold = lt;
  b->end_upper_ratio = ur;
  b->end_lower_ratio = lr;

  b->current_output_mult = b->output_mult;
  b->output_mult = dap_lib_f_db_to_magnitude(dap_lib_clamp(gain, -30.0f, 30.0f));
  b->delta_output_mult = (b->output_mult - b->current_output_mult) * per_sample;
  b->current_mix = b->mix;
  b->mix = dap_lib_clamp(mix, 0.0f, 1.0f);
  b->delta_mix = (b->mix - b->current_mix) * per_sample;
}

/* A ramping block's per-sample step of the thresholds and ratios, before each sample. */
DAP_INLINE void dap_compressor_band_step(dap_compressor_band *b) {
  b->upper_threshold += b->delta_upper_threshold;
  b->lower_threshold += b->delta_lower_threshold;
  b->upper_ratio += b->delta_upper_ratio;
  b->lower_ratio += b->delta_lower_ratio;
}

/* One sample of Compressor::processRms followed by Compressor::scaleOutput. */
DAP_INLINE float dap_compressor_band_tick(dap_compressor_band *b, float sample) {
  float sample_squared = sample * sample;

  int high_attack = sample_squared > b->high_env;
  float high_samples = dap_lib_mask_load(b->release_samples, b->attack_samples, high_attack);
  float high_scale = dap_lib_mask_load(b->release_scale, b->attack_scale, high_attack);
  float high_env = (sample_squared + b->high_env * high_samples) * high_scale;
  high_env = dap_lib_max(high_env, b->upper_threshold);
  float upper_mult = dap_lib_f_pow(b->upper_threshold / high_env, b->upper_ratio);

  int low_attack = sample_squared > b->low_env;
  float low_samples = dap_lib_mask_load(b->release_samples, b->attack_samples, low_attack);
  float low_scale = dap_lib_mask_load(b->release_scale, b->attack_scale, low_attack);
  float low_env = (sample_squared + b->low_env * low_samples) * low_scale;
  low_env = dap_lib_min(low_env, b->lower_threshold);
  float lower_mult = dap_lib_f_pow(b->lower_threshold / low_env, b->lower_ratio);

  b->high_env = dap_flush(high_env);
  b->low_env = dap_flush(low_env);
  float gain = dap_lib_clamp(upper_mult * lower_mult, 0.0f, 32.0f);
  b->least = dap_lib_min(b->least, gain);
  b->most = dap_lib_max(b->most, gain);
  float compressed = gain * sample;

  b->current_output_mult += b->delta_output_mult;
  b->current_mix += b->delta_mix;
  return dap_lib_interpolate(sample, compressed * b->current_output_mult, b->current_mix);
}

DAP_INLINE void dap_compressor_set(dap_compressor *c, uint32_t param, float value) {
  float lo = 0.0f, hi = 1.0f;
  if (param >= DAP_COMPRESSOR_PARAMS) return;
  if (param >= DAP_COMPRESSOR_LOW_LOWER_RATIO && param <= DAP_COMPRESSOR_HIGH_LOWER_RATIO) lo = -1.0f;
  else if (param >= DAP_COMPRESSOR_LOW_UPPER_THRESHOLD && param <= DAP_COMPRESSOR_HIGH_LOWER_THRESHOLD)
    lo = -100.0f, hi = 12.0f;
  else if (param >= DAP_COMPRESSOR_LOW_GAIN && param <= DAP_COMPRESSOR_HIGH_GAIN) lo = -30.0f, hi = 30.0f;
  else if (param == DAP_COMPRESSOR_ENABLED_BANDS) hi = 3.0f;
  else if (param == DAP_COMPRESSOR_LOW_CROSSOVER) lo = 40.0f, hi = 1000.0f;
  else if (param == DAP_COMPRESSOR_HIGH_CROSSOVER) lo = 1000.0f, hi = 16000.0f;
  c->params[param] = dap_clamp(value, lo, hi);
  c->quiet = 0;
}

/* The filters and envelopes; the glides go on (dap_compressor_reset ends them too). A band layout change clears this. */
DAP_INLINE void dap_compressor_clear(dap_compressor *c) {
  dap_linkwitz_riley_filter_reset(&c->low_split);
  dap_linkwitz_riley_filter_reset(&c->high_split);
  dap_linkwitz_riley_filter_reset(&c->band_split);
  for (int k = 0; k < 3; k++) dap_compressor_band_reset(&c->bands[k]);
}

DAP_INLINE void dap_compressor_reset(dap_compressor *c) {
  dap_compressor_clear(c);
  for (uint32_t k = 0; k < DAP_COMPRESSOR_PARAMS; k++) dap_smooth2_reset(&c->glide[k]);
  c->quiet = 0;
}

/* The glide's domain: the crossovers glide in octaves. */
DAP_INLINE float dap_compressor_glide_value(uint32_t k, float value) {
  return k >= DAP_COMPRESSOR_LOW_CROSSOVER ? log2f(value) : value;
}

DAP_INLINE void dap_compressor_init(dap_compressor *c, float sample_rate) {
  static const float defaults[DAP_COMPRESSOR_PARAMS] = {
    0.9f, 0.857f, 1.0f, 0.8f, 0.8f, 0.8f, -28.0f, -25.0f, -30.0f, -35.0f, -36.0f, -35.0f,
    16.3f, 11.7f, 16.3f, 0.5f, 0.5f, 0.0f, 1.0f, 120.0f, 2500.0f,
  };
  static const float base_ms[3][2] = { { 2.8f, 40.0f }, { 1.4f, 28.0f }, { 0.7f, 15.0f } };
  c->sample_rate = sample_rate;
  for (uint32_t k = 0; k < DAP_COMPRESSOR_PARAMS; k++) c->params[k] = defaults[k];
  dap_linkwitz_riley_filter_init(&c->low_split, sample_rate, defaults[DAP_COMPRESSOR_LOW_CROSSOVER]);
  dap_linkwitz_riley_filter_init(&c->high_split, sample_rate, defaults[DAP_COMPRESSOR_HIGH_CROSSOVER]);
  dap_linkwitz_riley_filter_init(&c->band_split, sample_rate, defaults[DAP_COMPRESSOR_HIGH_CROSSOVER]);
  for (int k = 0; k < 3; k++) {
    c->bands[k].base_attack_ms = base_ms[k][0];
    c->bands[k].base_release_ms = base_ms[k][1];
  }
  c->enabled_bands = DAP_COMPRESSOR_MULTIBAND;
  c->was_low_enabled = c->was_high_enabled = 0;
  c->phase = 0;
  c->ramp = 0;
  c->quiet = 0;
  for (int k = 0; k < 3; k++) c->ramps[k].active = 0;
  float block = dap_smooth_coefficient2(DAP_COMPRESSOR_GLIDE, sample_rate / (float)DAP_COMPRESSOR_BLOCK);
  float slow_block = dap_smooth_coefficient2(DAP_COMPRESSOR_LONG_GLIDE, sample_rate / (float)DAP_COMPRESSOR_BLOCK);
  float threshold_block =
      dap_smooth_coefficient2(DAP_COMPRESSOR_THRESHOLD_GLIDE, sample_rate / (float)DAP_COMPRESSOR_BLOCK);
  for (uint32_t k = 0; k < DAP_COMPRESSOR_PARAMS; k++) {
    int threshold = k >= DAP_COMPRESSOR_LOW_UPPER_THRESHOLD && k <= DAP_COMPRESSOR_HIGH_LOWER_THRESHOLD;
    int slow = (k >= DAP_COMPRESSOR_LOW_GAIN && k <= DAP_COMPRESSOR_HIGH_GAIN) || k >= DAP_COMPRESSOR_LOW_CROSSOVER;
    dap_smooth2_init(&c->glide[k], dap_compressor_glide_value(k, defaults[k]),
                     threshold ? threshold_block : slow ? slow_block : block, 1e-6f);
  }
  dap_compressor_reset(c);
}

/* A crossover moved to `cutoff` (already clamped as dap_linkwitz_riley_filter_init clamps): the coefficients
   recomputed as the filter's init and control step compute them, its state kept. An unchanged cutoff computes
   nothing, so at the defaults the filters keep the coefficients dap_compressor_init gave them. */
DAP_INLINE void dap_compressor_crossover(dap_linkwitz_riley_filter *f, float cutoff) {
  if (cutoff == f->cutoff) return;
  f->cutoff = f->next_cutoff = cutoff;
  dap_linkwitz_riley_filter_coefficients(f);
}

DAP_INLINE void dap_compressor_coefficients_get(const dap_linkwitz_riley_filter *f, float k[8]) {
  k[0] = f->low_in_0, k[1] = f->low_in_1, k[2] = f->low_in_2, k[3] = f->high_in_0, k[4] = f->high_in_1;
  k[5] = f->high_in_2, k[6] = f->out_1, k[7] = f->out_2;
}

DAP_INLINE void dap_compressor_coefficients_put(dap_linkwitz_riley_filter *f, const float k[8]) {
  f->low_in_0 = k[0], f->low_in_1 = k[1], f->low_in_2 = k[2], f->high_in_0 = k[3], f->high_in_1 = k[4];
  f->high_in_2 = k[5], f->out_1 = k[6], f->out_2 = k[7];
}

/* A crossover at a block's start. Without a ramp it moves as dap_compressor_crossover moves it; with one, its
   coefficients start from the last block's targets and step per sample toward those of `cutoff`, which they hold
   exactly from the next block's start. */
DAP_INLINE void dap_compressor_crossover_block(dap_linkwitz_riley_filter *f, dap_compressor_ramp *r, float cutoff,
                                               int ramp) {
  if (r->active) dap_compressor_coefficients_put(f, r->end);
  r->active = ramp;
  if (!ramp) {
    dap_compressor_crossover(f, cutoff);
    return;
  }
  float start[8];
  dap_compressor_coefficients_get(f, start);
  f->cutoff = f->next_cutoff = cutoff;
  dap_linkwitz_riley_filter_coefficients(f);
  dap_compressor_coefficients_get(f, r->end);
  for (int k = 0; k < 8; k++) r->delta[k] = (r->end[k] - start[k]) * (1.0f / (float)DAP_COMPRESSOR_BLOCK);
  dap_compressor_coefficients_put(f, start);
}

/* A ramping block's per-sample step of a crossover's coefficients, before each sample. */
DAP_INLINE void dap_compressor_crossover_step(dap_linkwitz_riley_filter *f, const dap_compressor_ramp *r) {
  const float *d = r->delta;
  f->low_in_0 += d[0], f->low_in_1 += d[1], f->low_in_2 += d[2], f->high_in_0 += d[3], f->high_in_1 += d[4];
  f->high_in_2 += d[5], f->out_1 += d[6], f->out_2 += d[7];
}

/* The start of MultibandCompressor::processWithInput for one 64-sample block: the crossovers (this port's), the band
   layout, the reset when it changes, and the settings of the bands it uses. */
DAP_INLINE void dap_compressor_block(dap_compressor *c) {
  /* Each glide takes one step toward the parameter's latched value; at rest it gives the value itself (a crossover's
     too: the glide runs in octaves, the value applied at rest is the one set). */
  float glided[DAP_COMPRESSOR_PARAMS];
  const float *p = c->params;
  int bands_glide = 0, crossovers_glide = 0;
  if (!c->quiet) { /* the glides; once all rest with nothing set, later blocks skip them */
    int rest = 1;
    for (uint32_t k = 0; k < DAP_COMPRESSOR_PARAMS; k++) {
      dap_smooth2 *g = &c->glide[k];
      if (k == DAP_COMPRESSOR_ENABLED_BANDS) {
        glided[k] = c->params[k];
        continue;
      }
      dap_smooth2_set(g, dap_compressor_glide_value(k, c->params[k]));
      int moving = dap_smooth2_moving(g) && g->a > 0.0f; /* a glide of 0 s (test builds) steps as before */
      if (k <= DAP_COMPRESSOR_HIGH_LOWER_THRESHOLD) bands_glide |= moving;
      if (k >= DAP_COMPRESSOR_LOW_CROSSOVER) crossovers_glide |= moving;
      float v = dap_smooth2_next(g);
      glided[k] = v == g->target ? c->params[k] : k >= DAP_COMPRESSOR_LOW_CROSSOVER ? exp2f(v) : v;
      rest &= !dap_smooth2_moving(g);
    }
    p = glided;
    c->quiet = rest;
  }
  c->ramp = bands_glide || crossovers_glide;
  float low_crossover = p[DAP_COMPRESSOR_LOW_CROSSOVER];
  float high_crossover = dap_lib_max(p[DAP_COMPRESSOR_HIGH_CROSSOVER], 2.0f * low_crossover);
  float low_hz = dap_hz(low_crossover, 20.0f, 20000.0f, c->sample_rate);
  float high_hz = dap_hz(high_crossover, 20.0f, 20000.0f, c->sample_rate);
  dap_compressor_crossover_block(&c->low_split, &c->ramps[0], low_hz, crossovers_glide);
  dap_compressor_crossover_block(&c->high_split, &c->ramps[1], high_hz, crossovers_glide);
  dap_compressor_crossover_block(&c->band_split, &c->ramps[2], high_hz, crossovers_glide);
  int32_t enabled = (int32_t)p[DAP_COMPRESSOR_ENABLED_BANDS];
  int low_enabled = enabled == DAP_COMPRESSOR_MULTIBAND || enabled == DAP_COMPRESSOR_LOW_BAND;
  int high_enabled = enabled == DAP_COMPRESSOR_MULTIBAND || enabled == DAP_COMPRESSOR_HIGH_BAND;
  if (low_enabled != c->was_low_enabled || high_enabled != c->was_high_enabled) {
    dap_compressor_clear(c);
    c->was_low_enabled = low_enabled;
    c->was_high_enabled = high_enabled;
  }
  c->enabled_bands = enabled;
  for (int k = 0; k < 3; k++) {
    if ((k == DAP_COMPRESSOR_LOW && !low_enabled) || (k == DAP_COMPRESSOR_HIGH && !high_enabled)) continue;
    dap_compressor_band_block(&c->bands[k], c->sample_rate, p[DAP_COMPRESSOR_ATTACK], p[DAP_COMPRESSOR_RELEASE],
                              p[DAP_COMPRESSOR_LOW_UPPER_THRESHOLD + k], p[DAP_COMPRESSOR_LOW_LOWER_THRESHOLD + k],
                              p[DAP_COMPRESSOR_LOW_UPPER_RATIO + k], p[DAP_COMPRESSOR_LOW_LOWER_RATIO + k],
                              p[DAP_COMPRESSOR_LOW_GAIN + k], p[DAP_COMPRESSOR_MIX], bands_glide);
  }
}

/* One sample: Vital's band routing, with the sums in Vital's order. */
DAP_INLINE float dap_compressor_tick(dap_compressor *c, float x) {
  if (c->phase == 0) dap_compressor_block(c);
  c->phase = (c->phase + 1u) % DAP_COMPRESSOR_BLOCK;
  dap_compressor_band *b = c->bands;
  if (c->ramp) {
    dap_compressor_crossover_step(&c->low_split, &c->ramps[0]);
    dap_compressor_crossover_step(&c->high_split, &c->ramps[1]);
    dap_compressor_crossover_step(&c->band_split, &c->ramps[2]);
    for (int k = 0; k < 3; k++) dap_compressor_band_step(&b[k]);
  }
  float low, high, low_low, low_high, band, band_high;
  switch (c->enabled_bands) {
    case DAP_COMPRESSOR_MULTIBAND:
      dap_linkwitz_riley_filter_split(&c->low_split, x, &low, &high);
      dap_linkwitz_riley_filter_split(&c->high_split, low, &low_low, &low_high);
      dap_linkwitz_riley_filter_split(&c->band_split, high, &band, &band_high);
      low = dap_compressor_band_tick(&b[DAP_COMPRESSOR_LOW], low_low + low_high);
      band = dap_compressor_band_tick(&b[DAP_COMPRESSOR_BAND], band);
      return (low + band) + dap_compressor_band_tick(&b[DAP_COMPRESSOR_HIGH], band_high);
    case DAP_COMPRESSOR_LOW_BAND:
      dap_linkwitz_riley_filter_split(&c->low_split, x, &low, &high);
      low = dap_compressor_band_tick(&b[DAP_COMPRESSOR_LOW], low);
      return low + dap_compressor_band_tick(&b[DAP_COMPRESSOR_BAND], high);
    case DAP_COMPRESSOR_HIGH_BAND:
      dap_linkwitz_riley_filter_split(&c->high_split, x, &low, &high);
      band = dap_compressor_band_tick(&b[DAP_COMPRESSOR_BAND], low);
      return band + dap_compressor_band_tick(&b[DAP_COMPRESSOR_HIGH], high);
    default:
      return dap_compressor_band_tick(&b[DAP_COMPRESSOR_BAND], x);
  }
}

#ifdef __wasm_simd128__
#include "../lib/simd.h"

/* The SIMD128 path: one channel's three bands in the lanes of f32x4s, lane 0 low, 1 band, 2 high, much as Vital's
   two four-lane Compressors hold a stereo pair's bands, and the crossovers' biquads in lanes as well
   (dap_linkwitz_riley_filter4). dap_compressor_process loads the state into vectors for each stretch up to the next
   64-sample boundary and stores it back, so dap_compressor keeps its layout and dap_compressor_tick its scalar path,
   which builds without SIMD128 take. Lane 3, and the lane of a band the layout leaves out, repeat the band lane's
   settings and state: they compute numbers that nothing reads and that are never stored back.
   Why this layout: on main's scalar build the bands dominate, and within them the two f_pow calls per band, which
   alone took 42% / 37% of the time (scripts/ab.mjs on stereo builds with parts removed, 2026-12-04, Node / Bun, ns
   per sample: all 74.9 / 83.8, without the f_pow calls 43.2 / 52.4, the bands without crossovers 37.4 / 32.3, the
   crossovers without bands 22.1 / 21.1; the parts do not add up, as they overlap in the pipeline). Bands in lanes
   turn three band ticks into one and twelve biquad ticks into four for every channel count. The alternative, channels
   in lanes as in ladder_filter, fills all four lanes only with four channels: a prototype measured, against main in
   the same runs, x0.39 / x0.41 for stereo, x0.76 / x0.80 for mono and x0.20 / x0.21 for four channels (Node / Bun),
   where this layout gives x0.31 / x0.33 for each.
   VERIFIED: tests/effects/multiband_compressor_simd.test.ts renders 1 to 5 channels through every band layout, every parameter,
   resets, a quiet passage, a burst at 30 times full scale and a tail through the flush threshold, in random block
   splits, through this path and through the scalar one (the module built without -msimd128): equal bit for bit. The
   fixture tests of tests/effects/multiband_compressor.test.ts run this path and keep their tolerances.
   VERIFIED (scripts/ab.mjs against main's scalar build, 2026-12-04, Apple M5 Max, 40 rounds of 1 s after 20 s of
   warm-up, median ns per sample, Node 26.13.1 / Bun 1.4.3, identical output): stereo 77.9 -> 24.3 / 79.5 -> 26.1
   (x0.31 / x0.33), mono 78.4 -> 24.4 / 79.9 -> 26.3 (x0.31 / x0.33), four channels 75.8 -> 23.6 / 79.4 -> 26.1
   (x0.31 / x0.33). */
typedef struct {
  dap_f32x4 high_env, low_env, current_output_mult, delta_output_mult, current_mix, delta_mix;
  dap_f32x4 attack_samples, release_samples, attack_scale, release_scale;
  dap_f32x4 upper_threshold, lower_threshold, upper_ratio, lower_ratio;
  dap_f32x4 least, most; /* dap_compressor_band's least and most */
} dap_compressor_bands4;

/* A ramping block's steps of the thresholds and ratios, apart from dap_compressor_bands4 so that the loops without
   ramps keep its size. */
typedef struct {
  dap_f32x4 upper_threshold, lower_threshold, upper_ratio, lower_ratio;
} dap_compressor_steps4;

DAP_INLINE int dap_compressor_low_enabled(int32_t enabled) {
  return enabled == DAP_COMPRESSOR_MULTIBAND || enabled == DAP_COMPRESSOR_LOW_BAND;
}
DAP_INLINE int dap_compressor_high_enabled(int32_t enabled) {
  return enabled == DAP_COMPRESSOR_MULTIBAND || enabled == DAP_COMPRESSOR_HIGH_BAND;
}

DAP_INLINE void dap_compressor_bands4_load(dap_compressor_bands4 *v, const dap_compressor *c) {
  const dap_compressor_band *b = c->bands;
  const dap_compressor_band *l = dap_compressor_low_enabled(c->enabled_bands) ? &b[DAP_COMPRESSOR_LOW] : &b[1];
  const dap_compressor_band *h = dap_compressor_high_enabled(c->enabled_bands) ? &b[DAP_COMPRESSOR_HIGH] : &b[1];
#define DAP_COMPRESSOR_LANES(field) dap_lib4_make(l->field, b[1].field, h->field, b[1].field)
  *v = (dap_compressor_bands4){
    DAP_COMPRESSOR_LANES(high_env),        DAP_COMPRESSOR_LANES(low_env),
    DAP_COMPRESSOR_LANES(current_output_mult), DAP_COMPRESSOR_LANES(delta_output_mult),
    DAP_COMPRESSOR_LANES(current_mix),     DAP_COMPRESSOR_LANES(delta_mix),
    DAP_COMPRESSOR_LANES(attack_samples),  DAP_COMPRESSOR_LANES(release_samples),
    DAP_COMPRESSOR_LANES(attack_scale),    DAP_COMPRESSOR_LANES(release_scale),
    DAP_COMPRESSOR_LANES(upper_threshold), DAP_COMPRESSOR_LANES(lower_threshold),
    DAP_COMPRESSOR_LANES(upper_ratio),     DAP_COMPRESSOR_LANES(lower_ratio),
    DAP_COMPRESSOR_LANES(least),           DAP_COMPRESSOR_LANES(most),
  };
#undef DAP_COMPRESSOR_LANES
}

DAP_INLINE void dap_compressor_steps4_load(dap_compressor_steps4 *v, const dap_compressor *c) {
  const dap_compressor_band *b = c->bands;
  const dap_compressor_band *l = dap_compressor_low_enabled(c->enabled_bands) ? &b[DAP_COMPRESSOR_LOW] : &b[1];
  const dap_compressor_band *h = dap_compressor_high_enabled(c->enabled_bands) ? &b[DAP_COMPRESSOR_HIGH] : &b[1];
#define DAP_COMPRESSOR_LANES(field) dap_lib4_make(l->field, b[1].field, h->field, b[1].field)
  *v = (dap_compressor_steps4){
    DAP_COMPRESSOR_LANES(delta_upper_threshold), DAP_COMPRESSOR_LANES(delta_lower_threshold),
    DAP_COMPRESSOR_LANES(delta_upper_ratio), DAP_COMPRESSOR_LANES(delta_lower_ratio),
  };
#undef DAP_COMPRESSOR_LANES
}

/* The state that the ticks change, back into the bands the layout uses; the ramped thresholds and ratios too. */
DAP_INLINE void dap_compressor_bands4_store(const dap_compressor_bands4 *v, dap_compressor *c, int ramp) {
  float high_env[4], low_env[4], output_mult[4], mix[4], ut[4], lt[4], ur[4], lr[4], least[4], most[4];
  dap_lib4_store(high_env, v->high_env);
  dap_lib4_store(low_env, v->low_env);
  dap_lib4_store(output_mult, v->current_output_mult);
  dap_lib4_store(mix, v->current_mix);
  dap_lib4_store(ut, v->upper_threshold);
  dap_lib4_store(lt, v->lower_threshold);
  dap_lib4_store(ur, v->upper_ratio);
  dap_lib4_store(lr, v->lower_ratio);
  dap_lib4_store(least, v->least);
  dap_lib4_store(most, v->most);
  for (int k = 0; k < 3; k++) {
    if ((k == DAP_COMPRESSOR_LOW && !dap_compressor_low_enabled(c->enabled_bands)) ||
        (k == DAP_COMPRESSOR_HIGH && !dap_compressor_high_enabled(c->enabled_bands)))
      continue;
    dap_compressor_band *b = &c->bands[k];
    b->high_env = high_env[k];
    b->low_env = low_env[k];
    b->current_output_mult = output_mult[k];
    b->current_mix = mix[k];
    b->least = least[k], b->most = most[k];
    if (ramp) b->upper_threshold = ut[k], b->lower_threshold = lt[k], b->upper_ratio = ur[k], b->lower_ratio = lr[k];
  }
}

/* dap_compressor_band_tick in every lane, operation for operation (c/lib/simd.h), after dap_compressor_band_step in a
   ramping block. */
DAP_INLINE dap_f32x4 dap_compressor_bands4_tick(dap_compressor_bands4 *b, dap_f32x4 sample,
                                               const dap_compressor_steps4 *steps) {
  if (steps) {
    b->upper_threshold += steps->upper_threshold;
    b->lower_threshold += steps->lower_threshold;
    b->upper_ratio += steps->upper_ratio;
    b->lower_ratio += steps->lower_ratio;
  }
  dap_f32x4 sample_squared = sample * sample;

  v128_t high_attack = wasm_f32x4_gt(DAP_V(sample_squared), DAP_V(b->high_env));
  dap_f32x4 high_samples = dap_lib4_mask_load(b->release_samples, b->attack_samples, high_attack);
  dap_f32x4 high_scale = dap_lib4_mask_load(b->release_scale, b->attack_scale, high_attack);
  dap_f32x4 high_env = (sample_squared + b->high_env * high_samples) * high_scale;
  high_env = dap_lib4_max(high_env, b->upper_threshold);
  dap_f32x4 upper_mult = dap_lib4_f_pow(b->upper_threshold / high_env, b->upper_ratio);

  v128_t low_attack = wasm_f32x4_gt(DAP_V(sample_squared), DAP_V(b->low_env));
  dap_f32x4 low_samples = dap_lib4_mask_load(b->release_samples, b->attack_samples, low_attack);
  dap_f32x4 low_scale = dap_lib4_mask_load(b->release_scale, b->attack_scale, low_attack);
  dap_f32x4 low_env = (sample_squared + b->low_env * low_samples) * low_scale;
  low_env = dap_lib4_min(low_env, b->lower_threshold);
  dap_f32x4 lower_mult = dap_lib4_f_pow(b->lower_threshold / low_env, b->lower_ratio);

  b->high_env = dap_lib4_flush(high_env);
  b->low_env = dap_lib4_flush(low_env);
  dap_f32x4 gain = dap_lib4_clamp(upper_mult * lower_mult, dap_lib4_splat(0.0f), dap_lib4_splat(32.0f));
  b->least = dap_lib4_min(b->least, gain);
  b->most = dap_lib4_max(b->most, gain);
  dap_f32x4 compressed = gain * sample;

  b->current_output_mult += b->delta_output_mult;
  b->current_mix += b->delta_mix;
  return dap_lib4_interpolate(sample, compressed * b->current_output_mult, b->current_mix);
}

/* Crossover ramps in lanes: the steps of f0's coefficients in lanes 0 and 1, f1's in 2 and 3, as
   dap_linkwitz_riley_filter4_coefficients lays out the coefficients. */
DAP_INLINE void dap_compressor4_deltas(dap_linkwitz_riley_filter4 *d, const dap_compressor_ramp *r0,
                                       const dap_compressor_ramp *r1) {
  const float *a = r0->delta, *b = r1->delta;
  d->in_0 = dap_lib4_make(a[0], a[3], b[0], b[3]);
  d->in_1 = dap_lib4_make(a[1], a[4], b[1], b[4]);
  d->in_2 = dap_lib4_make(a[2], a[5], b[2], b[5]);
  d->out_1 = dap_lib4_make(a[6], a[6], b[6], b[6]);
  d->out_2 = dap_lib4_make(a[7], a[7], b[7], b[7]);
}

/* dap_compressor_crossover_step in every lane. */
DAP_INLINE void dap_compressor4_step(dap_linkwitz_riley_filter4 *v, const dap_linkwitz_riley_filter4 *d) {
  v->in_0 += d->in_0;
  v->in_1 += d->in_1;
  v->in_2 += d->in_2;
  v->out_1 += d->out_1;
  v->out_2 += d->out_2;
}

/* The stepped coefficients back: lanes 0 and 1 into f0, lanes 2 and 3 into f1 (unless NULL). */
DAP_INLINE void dap_compressor4_coefficients_store(const dap_linkwitz_riley_filter4 *v, dap_linkwitz_riley_filter *f0,
                                                   dap_linkwitz_riley_filter *f1) {
  float in_0[4], in_1[4], in_2[4], out_1[4], out_2[4];
  dap_lib4_store(in_0, v->in_0);
  dap_lib4_store(in_1, v->in_1);
  dap_lib4_store(in_2, v->in_2);
  dap_lib4_store(out_1, v->out_1);
  dap_lib4_store(out_2, v->out_2);
  for (int f = 0; f < 2; f++) {
    dap_linkwitz_riley_filter *t = f ? f1 : f0;
    if (!t) continue;
    int l = 2 * f;
    float k[8] = { in_0[l], in_1[l], in_2[l], in_0[l + 1], in_1[l + 1], in_2[l + 1], out_1[l], out_2[l] };
    dap_compressor_coefficients_put(t, k);
  }
}

/* Up to 64 - phase samples of one band layout: dap_compressor_tick's routing with the crossovers' biquads and the bands
   in lanes. The low split runs its low and high stages in lanes 0 and 1 (2 and 3 repeat them); in the multiband
   layout the two high splits then run on its low (lanes 0, 1) and high (lanes 2, 3) output, as Vital's
   band_high_filter_ does. The sums take the scalar tick's operands in its order. `ramp` (a constant per call site)
   steps the thresholds, ratios and crossover coefficients before each sample, as the scalar tick does. */
DAP_INLINE void dap_compressor4_run(dap_compressor *c, const float *in, float *out, uint32_t frames, int ramp) {
  dap_compressor_bands4 b;
  dap_compressor_steps4 steps_v;
  const dap_compressor_steps4 *steps = ramp ? &steps_v : NULL;
  dap_linkwitz_riley_filter4 first, second, d_first, d_second;
  dap_compressor_bands4_load(&b, c);
  if (ramp) dap_compressor_steps4_load(&steps_v, c);
  switch (c->enabled_bands) {
    case DAP_COMPRESSOR_MULTIBAND:
      dap_linkwitz_riley_filter4_load(&first, &c->low_split, &c->low_split);
      dap_linkwitz_riley_filter4_load(&second, &c->high_split, &c->band_split);
      if (ramp) {
        dap_compressor4_deltas(&d_first, &c->ramps[0], &c->ramps[0]);
        dap_compressor4_deltas(&d_second, &c->ramps[1], &c->ramps[2]);
      }
      for (uint32_t i = 0; i < frames; i++) {
        if (ramp) dap_compressor4_step(&first, &d_first), dap_compressor4_step(&second, &d_second);
        dap_f32x4 split = dap_linkwitz_riley_filter4_split(&first, dap_lib4_splat(in[i]));
        /* (low_low, low_high, band, band_high) */
        dap_f32x4 bands = dap_linkwitz_riley_filter4_split(&second, __builtin_shufflevector(split, split, 0, 0, 1, 1));
        dap_f32x4 low = bands + __builtin_shufflevector(bands, bands, 1, 1, 1, 1);
        dap_f32x4 y = dap_compressor_bands4_tick(&b, __builtin_shufflevector(low, bands, 0, 6, 7, 7), steps);
        out[i] = (dap_lib4_lane(y, 0) + dap_lib4_lane(y, 1)) + dap_lib4_lane(y, 2);
      }
      dap_linkwitz_riley_filter4_store(&first, &c->low_split, NULL);
      dap_linkwitz_riley_filter4_store(&second, &c->high_split, &c->band_split);
      if (ramp) {
        dap_compressor4_coefficients_store(&first, &c->low_split, NULL);
        dap_compressor4_coefficients_store(&second, &c->high_split, &c->band_split);
      }
      break;
    case DAP_COMPRESSOR_LOW_BAND:
      dap_linkwitz_riley_filter4_load(&first, &c->low_split, &c->low_split);
      if (ramp) dap_compressor4_deltas(&d_first, &c->ramps[0], &c->ramps[0]);
      for (uint32_t i = 0; i < frames; i++) {
        if (ramp) dap_compressor4_step(&first, &d_first);
        dap_f32x4 y = dap_compressor_bands4_tick(&b, dap_linkwitz_riley_filter4_split(&first, dap_lib4_splat(in[i])),
                                                 steps);
        out[i] = dap_lib4_lane(y, 0) + dap_lib4_lane(y, 1);
      }
      dap_linkwitz_riley_filter4_store(&first, &c->low_split, NULL);
      if (ramp) dap_compressor4_coefficients_store(&first, &c->low_split, NULL);
      break;
    case DAP_COMPRESSOR_HIGH_BAND:
      dap_linkwitz_riley_filter4_load(&first, &c->high_split, &c->high_split);
      if (ramp) dap_compressor4_deltas(&d_first, &c->ramps[1], &c->ramps[1]);
      for (uint32_t i = 0; i < frames; i++) {
        if (ramp) dap_compressor4_step(&first, &d_first);
        dap_f32x4 split = dap_linkwitz_riley_filter4_split(&first, dap_lib4_splat(in[i]));
        dap_f32x4 y = dap_compressor_bands4_tick(&b, __builtin_shufflevector(split, split, 0, 0, 1, 1), steps);
        out[i] = dap_lib4_lane(y, 1) + dap_lib4_lane(y, 2);
      }
      dap_linkwitz_riley_filter4_store(&first, &c->high_split, NULL);
      if (ramp) dap_compressor4_coefficients_store(&first, &c->high_split, NULL);
      break;
    default:
      for (uint32_t i = 0; i < frames; i++)
        out[i] = dap_lib4_lane(dap_compressor_bands4_tick(&b, dap_lib4_splat(in[i]), steps), 1);
      break;
  }
  dap_compressor_bands4_store(&b, c, ramp);
}
#endif

/* After it, each band's least and most hold the smallest and largest detector gain of this call's samples (1 for a band
   the layout leaves out): the gain clamp(upper_mult lower_mult, 0, 32), before the output gain and the mix. */
DAP_INLINE void dap_compressor_process(dap_compressor *c, const float *in, float *out, uint32_t frames) {
  dap_compressor s = *c;
  for (int k = 0; k < 3; k++) s.bands[k].least = s.bands[k].most = 1.0f;
#ifdef __wasm_simd128__
  for (uint32_t i = 0; i < frames;) {
    if (s.phase == 0) dap_compressor_block(&s);
    uint32_t n = DAP_COMPRESSOR_BLOCK - s.phase < frames - i ? DAP_COMPRESSOR_BLOCK - s.phase : frames - i;
    if (s.ramp) dap_compressor4_run(&s, in + i, out + i, n, 1);
    else dap_compressor4_run(&s, in + i, out + i, n, 0);
    s.phase = (s.phase + n) % DAP_COMPRESSOR_BLOCK;
    i += n;
  }
#else
  for (uint32_t i = 0; i < frames; i++) out[i] = dap_compressor_tick(&s, in[i]);
#endif
  *c = s;
}

#endif
