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

   Parameters (Vital's MultibandCompressor inputs, in its order; ranges are the clamps compressor.cpp applies, defaults
   are Vital's preset defaults from vendor/vital/src/common/synth_parameters.cpp):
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
   Why: a musician sets where the bands split to fit the material, such as the low crossover under a kick's body or the
   high one under a vocal's sibilance; Vital's fixed 120 and 2500 Hz suit one kind of mix. Why the octave: with
   |L| = 1 / (1 + W^4) per Linkwitz-Riley slope (the formula the sine levels below confirm), crossovers an octave
   apart pass the band's centre at about 0.8 x 0.8 (-3.9 dB) and equal ones at 0.5 x 0.5 (-12 dB), so a narrower
   band would hardly be a band of its own. Raising the applied high crossover, rather than rejecting the setting,
   keeps every pair of knob positions valid.

   Vital reads its inputs once per process() call and ramps the output gain and the mix linearly across the call; the
   port does that every 64 samples counted from the stream start, ramping over those 64 samples, and moves the
   crossovers at the same boundaries (above). A stream starts dry and ramps in over the first block, as Vital's does
   (its gain and mix ramps start at 0), and so does the block after a change of enabledBands. A reset clears the
   filters and envelopes, keeps the crossovers' coefficients, and makes the output dry until the next boundary, from
   which it ramps in again. Vital's meter outputs (the input and output mean squares per band) are
   not ported: nothing in its audio path reads them. The envelopes go through dap_flush, which Vital does not do;
   that changes the gain only where the input has stayed below -200 dBFS.
   Channels are independent in Vital (each lane has its own envelopes), so the module runs one core per channel. With
   SIMD128 a core computes its three bands in vector lanes, with the same bits (see the SIMD section below).
   VERIFIED: per tests/effects/multiband_compressor.test.ts, the port equals Vital's output bit for bit on noise, sweeps, a sine
   and a step across the four band layouts, with attack, release, gain, mix and layout changes; on an impulse it
   differs by at most 8.0e-18, where the crossovers' flushed tails meet the lifting of the lower thresholds. For the
   low, band and high settings, a steady level from -80 to +6 dB lands on the static curve above within 0.0013 dB
   (Vital's exp2 and log2 polynomials). With the band settings, the output follows the envelope model above within
   1.8e-4 for attack and release knobs from 0 to 1, where lengths 1% off measure 3.8e-3 or more.
   VERIFIED (2026-12-06): at the default crossovers this build renders what the build before the crossovers (commit
   413b400) renders, bit for bit. Method: 413b400's c/ and wasm/ from git archive, compiled with make wasm's clang
   line with and without -msimd128, rendered against this build's two variants through the eight Vital fixture cases
   and the program of tests/effects/multiband_compressor_simd.test.ts without its crossover events (1 to 5 channels, random
   block splits, every layout, resets): 6,611,072 samples, all bits equal; setting lowCrossover to 121 Hz makes the
   comparison differ from frame 0. scripts/ab.mjs (Node 26.13.1, 20 rounds, stereo noise) reported identical output
   at 24.59 -> 24.56 ns per sample (x0.999).
   VERIFIED: per tests/effects/multiband_compressor.test.ts, at neutral band settings (ratios 0, gains 0 dB) the multiband
   output equals the three splits rendered by the linkwitz_riley_filter module with the same cutoff events, summed in
   this core's order, bit for bit, and a change first shows at the boundary after its event (frame 3008 for 3000).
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

/* One band: Vital's Compressor for one lane. */
typedef struct {
  float base_attack_ms, base_release_ms;
  float high_env, low_env;  /* high_ and low_enveloped_mean_squared_ */
  float output_mult, mix;   /* the values the last block ramped to (output_mult_, mix_) */
  /* the current block's settings */
  float attack_samples, release_samples, attack_scale, release_scale;
  float upper_threshold, lower_threshold, upper_ratio, lower_ratio; /* thresholds squared, ratios halved */
  float current_output_mult, delta_output_mult, current_mix, delta_mix;
} dap_compressor_band;

typedef struct {
  float sample_rate;
  float params[DAP_COMPRESSOR_PARAMS]; /* clamped values, applied at the next boundary */
  dap_linkwitz_riley_filter low_split;  /* the low crossover on the input */
  dap_linkwitz_riley_filter high_split; /* the high crossover on the low output of low_split, or on the input */
  dap_linkwitz_riley_filter band_split; /* the high crossover on the high output of low_split (multiband) */
  dap_compressor_band bands[3];
  int32_t enabled_bands;
  int was_low_enabled, was_high_enabled;
  uint32_t phase; /* samples into the current 64-sample block */
} dap_compressor;

DAP_INLINE void dap_compressor_band_reset(dap_compressor_band *b) {
  b->high_env = b->low_env = 0.0f;
  b->output_mult = b->mix = 0.0f;
  b->current_output_mult = b->delta_output_mult = b->current_mix = b->delta_mix = 0.0f;
}

/* The start of Compressor::processRms and Compressor::scaleOutput for one 64-sample block. */
DAP_INLINE void dap_compressor_band_block(dap_compressor_band *b, float sample_rate, float attack, float release,
                                          float upper_threshold, float lower_threshold, float upper_ratio,
                                          float lower_ratio, float gain, float mix) {
  float samples_per_ms = (1.0f * sample_rate) / 1000.0f;
  float attack_mult = b->base_attack_ms * samples_per_ms;
  float release_mult = b->base_release_ms * samples_per_ms;
  float attack_exponent = dap_lib_clamp(attack, 0.0f, 1.0f) * 8.0f - 4.0f;
  float release_exponent = dap_lib_clamp(release, 0.0f, 1.0f) * 8.0f - 4.0f;
  b->attack_samples = dap_lib_max(dap_lib_f_exp(attack_exponent) * attack_mult, 5.0f);
  b->release_samples = dap_lib_max(dap_lib_f_exp(release_exponent) * release_mult, 5.0f);
  b->attack_scale = 1.0f / (b->attack_samples + 1.0f);
  b->release_scale = 1.0f / (b->release_samples + 1.0f);

  b->upper_threshold = dap_lib_f_db_to_magnitude(dap_lib_clamp(upper_threshold, -100.0f, 12.0f));
  b->upper_threshold *= b->upper_threshold;
  b->lower_threshold = dap_lib_f_db_to_magnitude(dap_lib_clamp(lower_threshold, -100.0f, 12.0f));
  b->lower_threshold *= b->lower_threshold;
  b->upper_ratio = dap_lib_clamp(upper_ratio, 0.0f, 1.0f) * 0.5f;
  b->lower_ratio = dap_lib_clamp(lower_ratio, -1.0f, 1.0f) * 0.5f;

  const float per_sample = 1.0f / (float)DAP_COMPRESSOR_BLOCK;
  b->current_output_mult = b->output_mult;
  b->output_mult = dap_lib_f_db_to_magnitude(dap_lib_clamp(gain, -30.0f, 30.0f));
  b->delta_output_mult = (b->output_mult - b->current_output_mult) * per_sample;
  b->current_mix = b->mix;
  b->mix = dap_lib_clamp(mix, 0.0f, 1.0f);
  b->delta_mix = (b->mix - b->current_mix) * per_sample;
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
  float compressed = dap_lib_clamp(upper_mult * lower_mult, 0.0f, 32.0f) * sample;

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
}

DAP_INLINE void dap_compressor_reset(dap_compressor *c) {
  dap_linkwitz_riley_filter_reset(&c->low_split);
  dap_linkwitz_riley_filter_reset(&c->high_split);
  dap_linkwitz_riley_filter_reset(&c->band_split);
  for (int k = 0; k < 3; k++) dap_compressor_band_reset(&c->bands[k]);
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

/* The start of MultibandCompressor::processWithInput for one 64-sample block: the crossovers (this port's), the band
   layout, the reset when it changes, and the settings of the bands it uses. */
DAP_INLINE void dap_compressor_block(dap_compressor *c) {
  const float *p = c->params;
  float low_crossover = p[DAP_COMPRESSOR_LOW_CROSSOVER];
  float high_crossover = dap_lib_max(p[DAP_COMPRESSOR_HIGH_CROSSOVER], 2.0f * low_crossover);
  dap_compressor_crossover(&c->low_split, dap_hz(low_crossover, 20.0f, 20000.0f, c->sample_rate));
  dap_compressor_crossover(&c->high_split, dap_hz(high_crossover, 20.0f, 20000.0f, c->sample_rate));
  dap_compressor_crossover(&c->band_split, dap_hz(high_crossover, 20.0f, 20000.0f, c->sample_rate));
  int32_t enabled = (int32_t)p[DAP_COMPRESSOR_ENABLED_BANDS];
  int low_enabled = enabled == DAP_COMPRESSOR_MULTIBAND || enabled == DAP_COMPRESSOR_LOW_BAND;
  int high_enabled = enabled == DAP_COMPRESSOR_MULTIBAND || enabled == DAP_COMPRESSOR_HIGH_BAND;
  if (low_enabled != c->was_low_enabled || high_enabled != c->was_high_enabled) {
    dap_compressor_reset(c);
    c->was_low_enabled = low_enabled;
    c->was_high_enabled = high_enabled;
  }
  c->enabled_bands = enabled;
  for (int k = 0; k < 3; k++) {
    if ((k == DAP_COMPRESSOR_LOW && !low_enabled) || (k == DAP_COMPRESSOR_HIGH && !high_enabled)) continue;
    dap_compressor_band_block(&c->bands[k], c->sample_rate, p[DAP_COMPRESSOR_ATTACK], p[DAP_COMPRESSOR_RELEASE],
                              p[DAP_COMPRESSOR_LOW_UPPER_THRESHOLD + k], p[DAP_COMPRESSOR_LOW_LOWER_THRESHOLD + k],
                              p[DAP_COMPRESSOR_LOW_UPPER_RATIO + k], p[DAP_COMPRESSOR_LOW_LOWER_RATIO + k],
                              p[DAP_COMPRESSOR_LOW_GAIN + k], p[DAP_COMPRESSOR_MIX]);
  }
}

/* One sample: Vital's band routing, with the sums in Vital's order. */
DAP_INLINE float dap_compressor_tick(dap_compressor *c, float x) {
  if (c->phase == 0) dap_compressor_block(c);
  c->phase = (c->phase + 1u) % DAP_COMPRESSOR_BLOCK;
  dap_compressor_band *b = c->bands;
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
} dap_compressor_bands4;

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
  };
#undef DAP_COMPRESSOR_LANES
}

/* The state that the ticks change, back into the bands the layout uses. */
DAP_INLINE void dap_compressor_bands4_store(const dap_compressor_bands4 *v, dap_compressor *c) {
  float high_env[4], low_env[4], output_mult[4], mix[4];
  dap_lib4_store(high_env, v->high_env);
  dap_lib4_store(low_env, v->low_env);
  dap_lib4_store(output_mult, v->current_output_mult);
  dap_lib4_store(mix, v->current_mix);
  for (int k = 0; k < 3; k++) {
    if ((k == DAP_COMPRESSOR_LOW && !dap_compressor_low_enabled(c->enabled_bands)) ||
        (k == DAP_COMPRESSOR_HIGH && !dap_compressor_high_enabled(c->enabled_bands)))
      continue;
    c->bands[k].high_env = high_env[k];
    c->bands[k].low_env = low_env[k];
    c->bands[k].current_output_mult = output_mult[k];
    c->bands[k].current_mix = mix[k];
  }
}

/* dap_compressor_band_tick in every lane, operation for operation (c/lib/simd.h). */
DAP_INLINE dap_f32x4 dap_compressor_bands4_tick(dap_compressor_bands4 *b, dap_f32x4 sample) {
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
  dap_f32x4 compressed =
      dap_lib4_clamp(upper_mult * lower_mult, dap_lib4_splat(0.0f), dap_lib4_splat(32.0f)) * sample;

  b->current_output_mult += b->delta_output_mult;
  b->current_mix += b->delta_mix;
  return dap_lib4_interpolate(sample, compressed * b->current_output_mult, b->current_mix);
}

/* Up to 64 - phase samples of one band layout: dap_compressor_tick's routing with the crossovers' biquads and the bands
   in lanes. The low split runs its low and high stages in lanes 0 and 1 (2 and 3 repeat them); in the multiband
   layout the two high splits then run on its low (lanes 0, 1) and high (lanes 2, 3) output, as Vital's
   band_high_filter_ does. The sums take the scalar tick's operands in its order. */
DAP_INLINE void dap_compressor4_run(dap_compressor *c, const float *in, float *out, uint32_t frames) {
  dap_compressor_bands4 b;
  dap_linkwitz_riley_filter4 first, second;
  dap_compressor_bands4_load(&b, c);
  switch (c->enabled_bands) {
    case DAP_COMPRESSOR_MULTIBAND:
      dap_linkwitz_riley_filter4_load(&first, &c->low_split, &c->low_split);
      dap_linkwitz_riley_filter4_load(&second, &c->high_split, &c->band_split);
      for (uint32_t i = 0; i < frames; i++) {
        dap_f32x4 split = dap_linkwitz_riley_filter4_split(&first, dap_lib4_splat(in[i]));
        /* (low_low, low_high, band, band_high) */
        dap_f32x4 bands = dap_linkwitz_riley_filter4_split(&second, __builtin_shufflevector(split, split, 0, 0, 1, 1));
        dap_f32x4 low = bands + __builtin_shufflevector(bands, bands, 1, 1, 1, 1);
        dap_f32x4 y = dap_compressor_bands4_tick(&b, __builtin_shufflevector(low, bands, 0, 6, 7, 7));
        out[i] = (dap_lib4_lane(y, 0) + dap_lib4_lane(y, 1)) + dap_lib4_lane(y, 2);
      }
      dap_linkwitz_riley_filter4_store(&first, &c->low_split, NULL);
      dap_linkwitz_riley_filter4_store(&second, &c->high_split, &c->band_split);
      break;
    case DAP_COMPRESSOR_LOW_BAND:
      dap_linkwitz_riley_filter4_load(&first, &c->low_split, &c->low_split);
      for (uint32_t i = 0; i < frames; i++) {
        dap_f32x4 y = dap_compressor_bands4_tick(&b, dap_linkwitz_riley_filter4_split(&first, dap_lib4_splat(in[i])));
        out[i] = dap_lib4_lane(y, 0) + dap_lib4_lane(y, 1);
      }
      dap_linkwitz_riley_filter4_store(&first, &c->low_split, NULL);
      break;
    case DAP_COMPRESSOR_HIGH_BAND:
      dap_linkwitz_riley_filter4_load(&first, &c->high_split, &c->high_split);
      for (uint32_t i = 0; i < frames; i++) {
        dap_f32x4 split = dap_linkwitz_riley_filter4_split(&first, dap_lib4_splat(in[i]));
        dap_f32x4 y = dap_compressor_bands4_tick(&b, __builtin_shufflevector(split, split, 0, 0, 1, 1));
        out[i] = dap_lib4_lane(y, 1) + dap_lib4_lane(y, 2);
      }
      dap_linkwitz_riley_filter4_store(&first, &c->high_split, NULL);
      break;
    default:
      for (uint32_t i = 0; i < frames; i++)
        out[i] = dap_lib4_lane(dap_compressor_bands4_tick(&b, dap_lib4_splat(in[i])), 1);
      break;
  }
  dap_compressor_bands4_store(&b, c);
}
#endif

DAP_INLINE void dap_compressor_process(dap_compressor *c, const float *in, float *out, uint32_t frames) {
  dap_compressor s = *c;
#ifdef __wasm_simd128__
  for (uint32_t i = 0; i < frames;) {
    if (s.phase == 0) dap_compressor_block(&s);
    uint32_t n = DAP_COMPRESSOR_BLOCK - s.phase < frames - i ? DAP_COMPRESSOR_BLOCK - s.phase : frames - i;
    dap_compressor4_run(&s, in + i, out + i, n);
    s.phase = (s.phase + n) % DAP_COMPRESSOR_BLOCK;
    i += n;
  }
#else
  for (uint32_t i = 0; i < frames; i++) out[i] = dap_compressor_tick(&s, in[i]);
#endif
  *c = s;
}

#endif
