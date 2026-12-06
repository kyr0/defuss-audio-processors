/* Vital's digital state-variable filter, ported from Vital (vendor/vital/src/synthesis/filters/digital_svf.cpp and
   digital_svf.h, DigitalSvf, Copyright 2013-2019 Matt Tytel, GPL-3.0-or-later). A trapezoidal (Simper/Zavalishin)
   SVF whose low, band and high outputs are mixed by Vital's pass blend, in six styles: 12 dB, 24 dB (two cascaded
   stages, the first one unresonant), notch/pass swap, dual notch/band, band/peak/notch and shelving. The 12 dB, 24 dB
   and dual styles saturate their output with Vital's hard tanh (linear within +-0.66); shelving does not.

   Parameters (units of the spec, src/filters/svf_filter.ts):
   - cutoff, Hz [12.978, 21096.16], default 261.63. Vital takes a MIDI note; it computes Hz = 8.1757989156 *
     2^(note / 12) and reads the integrator gain tan(pi * min(Hz / sample rate, 1)) (capped at tan(0.499 pi)) from a
     2,048-point Catmull-Rom table. The port takes the Hz itself, so Hz values that Vital computes from a note give
     Vital's frequency ratio bit for bit, and any other value is exact too.
   - resonance, [0, 1]: Q = 0.5 + 15.5 resonance^3 (the damping is 1 / Q).
   - drive, dB [0, 36]: input gain 2^(dB / 6.02) (Vital's fast dbToMagnitude), divided by 1 + 2 resonance^3, with the
     output divided by the square root of the drive gain. Shelving ignores drive.
   - blend, [0, 2]: Vital's pass blend; for 12 and 24 dB 0 is lowpass, 1 bandpass, 2 highpass (equal-power).
   - style, [0, 5] (integer part): 12 dB, 24 dB, notch swap, dual notch band, band peak notch, shelving.
   - gain, dB [-15, 15]: output gain 10^(dB / 20); for shelving the shelf or bell gain.
   Vital's shelving style also moves the cutoff it displays (midi_cutoff_), which its audio path never reads; the port
   leaves it out.
   VERIFIED: the ranges and defaults are Vital's filter parameters in vendor/vital/src/common/synth_parameters.cpp
   (filter_parameter_list; all linear, so FilterModule passes the stored values on unscaled): filter_N_cutoff 8 to 136
   notes, default 60 (12.978, 21096.16 and 261.63 Hz, utils::midiNoteToFrequency in float), filter_N_resonance 0 to 1,
   default 0.5, filter_N_blend 0 to 2, default 0, filter_N_style default 0 (0 to 9 for all models; DigitalSvf reads 0 to
   5). The drive range stays wider than filter_N_drive's 0 to 20 dB (default 0), explicitly: SynthFilter's
   FilterState::loadSettings clamps the drive to [0, 36] dB (kMinDriveGain, kMaxDriveGain) and scales it over that span,
   and modulation adds to the stored value unclamped (cr::VariableAdd). The gain range is DigitalSvf::kMinGain to
   kMaxGain, which the equalizer's eq_*_gain parameters use (default 0); the filter module leaves the input unplugged,
   so a Vital filter runs at 0 dB.

   Control rate. Vital applies a parameter change over one process() call: resonance, drive, output gain and the blend
   weights glide linearly from their old to their new value across the call. The port does the same in 64-sample blocks
   counted from the stream start (Vital's oracle runs 64-sample calls), so the output does not depend on how the host
   splits process() calls; a change lands at the next 64-sample boundary. The cutoff glides from that boundary as
   Vital's FilterModule smooths it, a 5 Hz one-pole in MIDI notes, and the integrator gain follows per sample while it
   moves, as DigitalSvf reads its audio-rate cutoff (c/lib/vital_filter.h has the reading of Vital). Resonance, drive,
   blend and gain, which Vital creates unsmoothed (filter_module.cpp:67-69; the equalizer's gains, the only plugged
   gain input, equalizer_module.cpp:73-75), keep the per-call glides behind a two-stage glide of 10 ms (20 ms for the
   blend) in their own units, dB for drive and gain, stepped once per block (c/lib/vital_filter.h, dap_vital_controls):
   each block's per-call glide runs from one point of it to the next. This deviates from Vital during a change: Vital
   reaches the new value within the block; the port moves 59% of the way in 10 ms and 99.9% in 46 ms (the blend in 20
   and 92 ms), because Vital's glide alone bends by the whole jump at both ends of its block, which clicked (below). A
   held setting renders as before, and Vital's recordings, which step their controls between calls, run through a
   test build without the two-stage glide (DAP_TEST_UNSMOOTHED_CONTROLS). A reset clears the filter state at its sample,
   and the next boundary applies the parameters without a glide, the cutoff included, as Vital does on a voice's
   note-on; a new instance starts that way too.

   Oversampling (`oversampling` 1x, 2x, 4x, default 2x as Vital's engine; wasm/filters/svf_filter.c): the module runs
   the core at 2 or 4 times the rate between the IIR halfbands of c/lib/halfband.h, with a block of 128 or 256 samples
   there and per-call steps of 1/128 or 1/256, so changes still land on the base rate's 64-sample grid and every glide
   spans the same audio time (c/lib/vital_filter.h verifies that against Vital's own models). It costs a delay of 3.114
   samples (2x) or 4.356 (4x) at low frequencies and no level (tests/filters/vital_oversampling.test.ts); an
   oversampling change applies at the next 64-sample boundary with the halfbands cleared.
   VERIFIED (2026-12-06): at oversampling 1x the module renders bit for bit what 5c848f2 renders: the defaults and every
   parameter held at four non-default values (each style), 1, 2 and 5 channels, 6,000 frames of noise, no events
   (Object.is per sample, 84 renders). The default is 2x (plan decision 2), which changes the output; the recorded tests
   run at 1x.
   VERIFIED (2026-12-06, tests/click.ts' jumpScores, the worst jump and turn of tests/clicks.test.ts' six changes at the
   defaults (2x); 3d87fea -> now): blend 9.38, 1.94 -> 1.47, 1.05; gain 7.98, 1.21 -> 1.75, 1.00; drive 6.54, 1.00 ->
   1.13, 1.00; resonance 1.35, 2.55 -> 1.41, 2.54; the cutoff 1.26, 4.18 as before (a resonant sweep across the test
   tone, c/lib/vital_filter.h). tests/filters/svf_filter.test.ts holds every change of resonance, drive, blend and gain
   below 3, jump and turn, and the cutoff's jumps, at 1x, 2x and 4x, and a gain jump within 1.4e-5 of the two-stage
   glide's points joined linearly per block, which Vital's own glide misses by 2.94. In the other styles the slow turns
   of resonance and drive score up to 5.0, their jumps below 1.9: they pass settings whose held output has larger second
   differences than either end's (drive 12 dB in the 24 dB style: 6.5e-3 against 1.1e-3 and 2.0e-3 at 0 and 36 dB;
   resonance 0.7 in the band peak notch style: 3.0e-3 against 3.9e-4 and 8.5e-4 at 0 and 1).
   VERIFIED (2026-12-06): with no events the module renders bit for bit what 3d87fea renders: the defaults, every
   parameter held at four non-default values and at each style and factor, and the continuous ones at 60% of their range
   together at each factor in styles 0 and 1, 1, 2 and 5 channels, 6,000 frames of noise (Object.is per sample, 102
   renders).
   VERIFIED (2026-12-06, aliasing as the plan measures it: a 5000.2 / 999.8 Hz sine at 0.5, cutoff 18 kHz, power outside
   the harmonics over the fundamental): drive 18 dB: 1x -17.4 / -52.1 dB, 2x -38.3 / -88.3, 4x -65.0 / -109.1; drive 0:
   -135.7 / -136.4, -133.2 / -134.5, -132.6 / -133.9 (the halfbands' own floor).
   VERIFIED (2026-12-06, scripts/ab.mjs against 5c848f2's build, Apple M5 Max, 30 to 40 interleaved rounds of 1 s,
   median ns per sample, Node 26.13.1 / Bun 1.4.3): stereo 2.78 / 2.65 at 5c848f2; 1x 2.75 / 2.71, 2x 9.55 / 9.25, 4x
   17.09 / 17.32; mono at 1x 4.79 -> 4.97 / 5.21 -> 5.28. The halfbands cost more than this cheap filter, hence x3.5 at
   2x. A cutoff that keeps gliding (a jump every 50 ms) costs 7.9 / 7.6 ns per channel-sample at 1x against 2.8 / 2.7
   held: the table lookup per sample, as in Vital.
   VERIFIED (2026-12-06, the same A/B against 3d87fea's build under other agents' load, 40 rounds, stereo at 2x, two
   runs): 9.30 -> 9.55 and 11.42 -> 11.41 / 10.32 -> 10.35 and 11.58 -> 11.51 (x0.99 to x1.03, a copy of 3d87fea's
   build x0.98 to x1.01): the control glides cost nothing measurable at rest (c/lib/vital_filter.h).

   Why this design: the cores keep Vital's arithmetic (operation order, its fast approximations, its coefficient
   table) instead of computing tan() per block, because then a port can be tested against the original sample by
   sample and sounds the same; the trapezoidal_svf module next to it is the exact bilinear SVF with RBJ semantics.
   dap_digital_svf below is the reusable filter voice; formant_filter drives four of them.

   VERIFIED: per tests/filters/svf_filter.test.ts, with Vital's recorded coefficient table written into a test build,
   the port equals Vital's output bit for bit on all six styles, parameter glides, a reset, the shelving gains and a
   full-resonance impulse response. The shipped table, filled with musl's tanf, differs from Apple's (the recording's)
   by 1 ULP on 188 of 2,052 entries; a cutoff that leans on one of them gave 7.0e-7 at worst, the other cases 0.
   VERIFIED: per the same test, the 12 dB low, band and high passes at low level match the bilinear-transform SVF
   prototype (RBJ cookbook biquads) and the 24 dB lowpass a Q 1 stage times the resonant one, within 1e-4 of the complex
   response (measured 1.3e-6 lowpass, 8.1e-6 bandpass), once the cutoff is taken 0.85 cent sharp: Vital's table lookup
   evaluates its function at ratio * 2048 / 2047 (lookup_table.h). */
#ifndef DAP_SVF_FILTER_H
#define DAP_SVF_FILTER_H

#include "../lib/filter_state.h"
#include "../lib/vital_filter.h"

enum {
  DAP_SVF_FILTER_CUTOFF = 0,
  DAP_SVF_FILTER_RESONANCE = 1,
  DAP_SVF_FILTER_DRIVE = 2,
  DAP_SVF_FILTER_BLEND = 3,
  DAP_SVF_FILTER_STYLE = 4,
  DAP_SVF_FILTER_GAIN = 5,
  DAP_SVF_FILTER_OVERSAMPLING = 6, /* the module's (wasm/filters/svf_filter.c); the core ignores it */
  DAP_SVF_FILTER_PARAMS = 7
};
#define DAP_SVF_FILTER_BLOCK 64u
#define DAP_SVF_FILTER_INCREMENT (1.0f / 64.0f) /* Vital's 1 / num_samples */
/* Vital's filter cutoff range, MIDI notes 8 to 136, and its default, note 60, in Hz as utils::midiNoteToFrequency
   computes them (float); the filter models svf, sallen_key, ladder, diode and dirty share them. */
#define DAP_SVF_FILTER_MIN_CUTOFF 12.978272438049316f
#define DAP_SVF_FILTER_MAX_CUTOFF 21096.16015625f
#define DAP_SVF_FILTER_DEFAULT_CUTOFF 261.62557983398438f

/* DigitalSvf::computeSvfOnePoleFilterCoefficient: the SVF's own table function, tan(pi min(ratio, 0.499)). */
DAP_INLINE float dap_svf_filter_coefficient(float frequency_ratio) {
  return dap_lib_tan(dap_lib_min(0.499f, frequency_ratio) * DAP_LIB_PI);
}

/* table: dap_lib_lookup_floats(DAP_LIB_COEFFICIENT_RESOLUTION) floats, shared by every SVF of a module. */
DAP_INLINE void dap_svf_filter_lookup_init(dap_lib_lookup *l, float *table) {
  dap_lib_lookup_fill(table, DAP_LIB_COEFFICIENT_RESOLUTION, 1.0f, dap_svf_filter_coefficient);
  dap_lib_lookup_init(l, table, DAP_LIB_COEFFICIENT_RESOLUTION, 1.0f);
}

/* ---- dap_digital_svf: one DigitalSvf voice, driven block by block ---- */

typedef struct {
  float v0, v1, v2; /* weights of the input, the band output and the low output */
} dap_digital_svf_blends;

typedef struct {
  float min_resonance, max_resonance; /* Q at resonance 0 and 1 */
  /* Targets of the current block (Vital's member values), the gliding values and their per-sample steps. */
  float resonance, drive, post_multiply;
  dap_digital_svf_blends blends1, blends2;
  float cur_resonance, cur_drive, cur_post_multiply;
  dap_digital_svf_blends cur1, cur2;
  float d_resonance, d_drive, d_post_multiply;
  dap_digital_svf_blends d1, d2;
  int32_t style;
  float ic1eq_pre, ic2eq_pre, ic1eq, ic2eq;
} dap_digital_svf;

DAP_INLINE void dap_digital_svf_reset(dap_digital_svf *s) { s->ic1eq_pre = s->ic2eq_pre = s->ic1eq = s->ic2eq = 0.0f; }

DAP_INLINE void dap_digital_svf_init(dap_digital_svf *s, float min_resonance, float max_resonance) {
  *s = (dap_digital_svf){ .min_resonance = min_resonance, .max_resonance = max_resonance, .resonance = 1.0f };
  s->cur_resonance = 1.0f;
}

/* DigitalSvf::setupFilter: the block's targets from the filter state. */
DAP_INLINE void dap_digital_svf_setup(dap_digital_svf *s, const dap_lib_filter_state *fs) {
  float gain_decibels = dap_lib_clamp(fs->gain, -15.0f, 15.0f);
  float gain_amplitude = dap_lib_db_to_magnitude(gain_decibels);
  float resonance_percent = dap_lib_clamp(fs->resonance_percent, 0.0f, 1.0f);
  float resonance_adjust = resonance_percent * resonance_percent * resonance_percent;
  float resonance = dap_lib_interpolate(s->min_resonance, s->max_resonance, resonance_adjust);
  s->drive = fs->drive / (resonance_adjust * 2.0f + 1.0f); /* drive compensation, on by default */
  s->post_multiply = gain_amplitude / dap_lib_sqrt(fs->drive);
  s->resonance = 1.0f / resonance;
  s->style = fs->style;

  float blend = dap_lib_clamp(fs->pass_blend - 1.0f, -1.0f, 1.0f);
  float low, band, high;
  if (fs->style == DAP_LIB_FILTER_DUAL_NOTCH_BAND) {
    float t = blend * 0.5f + 0.5f;
    float drive_t = dap_lib_min(-blend + 1.0f, 1.0f);
    float drive_mult = -t + 2.0f;
    s->drive = dap_lib_interpolate(fs->drive, s->drive * drive_mult, drive_t);
    low = t, band = 0.0f, high = 1.0f;
  } else if (fs->style == DAP_LIB_FILTER_NOTCH_PASS_SWAP) {
    float drive_t = fabsf(blend);
    s->drive = dap_lib_interpolate(fs->drive, s->drive, drive_t);
    low = dap_lib_min(-blend + 1.0f, 1.0f), band = 0.0f, high = dap_lib_min(blend + 1.0f, 1.0f);
  } else if (fs->style == DAP_LIB_FILTER_BAND_PEAK_NOTCH) {
    float drive_t = dap_lib_min(-blend + 1.0f, 1.0f);
    s->drive = dap_lib_interpolate(fs->drive, s->drive, drive_t);
    float drive_inv_t = -drive_t + 1.0f;
    float mult = dap_lib_sqrt((drive_inv_t * drive_inv_t) * 0.5f + 0.5f);
    float peak_band_value = -dap_lib_max(-blend, 0.0f);
    low = mult * (peak_band_value + 1.0f);
    band = mult * (peak_band_value - blend + 1.0f) * 2.0f;
    high = low;
  } else if (fs->style == DAP_LIB_FILTER_SHELVING) {
    s->drive = 1.0f;
    s->post_multiply = 1.0f;
    float low_bell_t = dap_lib_clamp(blend + 1.0f, 0.0f, 1.0f);
    float bell_high_t = dap_lib_clamp(blend, 0.0f, 1.0f);
    float band_t = 1.0f - blend * blend;
    float amplitude_sqrt = dap_lib_sqrt(gain_amplitude);
    low = dap_lib_interpolate(gain_amplitude, 1.0f, low_bell_t);
    high = dap_lib_interpolate(1.0f, gain_amplitude, bell_high_t);
    band = s->resonance * amplitude_sqrt * dap_lib_interpolate(1.0f, amplitude_sqrt, band_t);
  } else {
    band = dap_lib_sqrt(-blend * blend + 1.0f);
    low = blend < 0.0f ? -blend : 0.0f; /* Vital's (-blend) & mask, blend & ~mask */
    high = blend < 0.0f ? 0.0f : blend;
  }
  s->blends1 = (dap_digital_svf_blends){ 0.0f + high, band + -s->resonance * high, low + -high };
  s->blends2 = (dap_digital_svf_blends){ 0.0f + low, band + -s->resonance * low, high + -low };
}

DAP_INLINE dap_digital_svf_blends dap_digital_svf_delta(dap_digital_svf_blends from, dap_digital_svf_blends to) {
  return (dap_digital_svf_blends){ (to.v0 - from.v0) * DAP_SVF_FILTER_INCREMENT, (to.v1 - from.v1) * DAP_SVF_FILTER_INCREMENT,
                                   (to.v2 - from.v2) * DAP_SVF_FILTER_INCREMENT };
}

/* A block boundary: the glides restart from the last targets toward new ones (or jump there after a reset), and the
   state is flushed of values below 1e-20. */
DAP_INLINE void dap_digital_svf_begin(dap_digital_svf *s, const dap_lib_filter_state *fs, int reset) {
  s->cur_resonance = s->resonance, s->cur_drive = s->drive, s->cur_post_multiply = s->post_multiply;
  s->cur1 = s->blends1, s->cur2 = s->blends2;
  dap_digital_svf_setup(s, fs);
  if (reset) {
    s->cur_resonance = s->resonance, s->cur_drive = s->drive, s->cur_post_multiply = s->post_multiply;
    s->cur1 = s->blends1, s->cur2 = s->blends2;
  }
  s->d_resonance = (s->resonance - s->cur_resonance) * DAP_SVF_FILTER_INCREMENT;
  s->d_drive = (s->drive - s->cur_drive) * DAP_SVF_FILTER_INCREMENT;
  s->d_post_multiply = (s->post_multiply - s->cur_post_multiply) * DAP_SVF_FILTER_INCREMENT;
  s->d1 = dap_digital_svf_delta(s->cur1, s->blends1);
  s->d2 = dap_digital_svf_delta(s->cur2, s->blends2);
  s->ic1eq_pre = dap_flush(s->ic1eq_pre), s->ic2eq_pre = dap_flush(s->ic2eq_pre);
  s->ic1eq = dap_flush(s->ic1eq), s->ic2eq = dap_flush(s->ic2eq);
}

DAP_INLINE void dap_digital_svf_step(dap_digital_svf *s, int dual) {
  s->cur1.v0 += s->d1.v0, s->cur1.v1 += s->d1.v1, s->cur1.v2 += s->d1.v2;
  if (dual) s->cur2.v0 += s->d2.v0, s->cur2.v1 += s->d2.v1, s->cur2.v2 += s->d2.v2;
  s->cur_resonance += s->d_resonance;
  s->cur_drive += s->d_drive;
  s->cur_post_multiply += s->d_post_multiply;
}

/* One trapezoidal SVF step on (ic1, ic2) with integrator gain g and damping k: v1 band, v2 low. */
#define DAP_DIGITAL_SVF_STAGE(ic1, ic2, g, g_squared, k, in, v1, v2)                       \
  float v1, v2;                                                                             \
  {                                                                                         \
    float c0 = 1.0f / (g_squared + g * (k) + 1.0f), c1 = c0 * g, c2 = c0 * g_squared;       \
    float v3 = (in) - ic2;                                                                  \
    v1 = dap_lib_mul_add(c0 * ic1, c1, v3);                                               \
    v2 = dap_lib_mul_add(dap_lib_mul_add(ic2, c1, ic1), c2, v3);                        \
    ic1 = v1 * 2.0f - ic1;                                                                  \
    ic2 = v2 * 2.0f - ic2;                                                                  \
  }

/* DigitalSvf::tickBasic (shelving, and the second stage of the others before their hard tanh). */
DAP_INLINE float dap_digital_svf_tick_basic(dap_digital_svf *s, float audio_in, float g, float k, float drive,
                                            const dap_digital_svf_blends *b) {
  float g_squared = g * g, in = drive * audio_in;
  DAP_DIGITAL_SVF_STAGE(s->ic1eq, s->ic2eq, g, g_squared, k, in, v1, v2)
  return dap_lib_mul_add(dap_lib_mul_add(b->v0 * in, b->v1, v1), b->v2, v2);
}

/* The unresonant first stage of the 24 dB and dual styles, mixed with blends1. */
DAP_INLINE float dap_digital_svf_pre(dap_digital_svf *s, float in, float g, float g_squared) {
  DAP_DIGITAL_SVF_STAGE(s->ic1eq_pre, s->ic2eq_pre, g, g_squared, 1.0f, in, v1, v2)
  return dap_lib_mul_add(dap_lib_mul_add(s->cur1.v0 * in, s->cur1.v1, v1), s->cur1.v2, v2);
}

/* One output sample of the style given at the last boundary, after the glides step (Vital's process12, 24, Dual and
   Basic12 loop bodies), times the output gain. */
DAP_INLINE float dap_digital_svf_tick_style(dap_digital_svf *s, float audio_in, float g, int32_t style) {
  if (style == DAP_LIB_FILTER_SHELVING) {
    dap_digital_svf_step(s, 0);
    return dap_digital_svf_tick_basic(s, audio_in, g, s->cur_resonance, s->cur_drive, &s->cur1) * s->cur_post_multiply;
  }
  if (style == DAP_LIB_FILTER_12DB) {
    dap_digital_svf_step(s, 0);
    float y = dap_digital_svf_tick_basic(s, audio_in, g, s->cur_resonance, s->cur_drive, &s->cur1);
    return dap_lib_f_hard_tanh(y) * s->cur_post_multiply;
  }
  int dual = style == DAP_LIB_FILTER_DUAL_NOTCH_BAND;
  dap_digital_svf_step(s, dual);
  float g_squared = g * g, in = s->cur_drive * audio_in;
  float distort = dap_lib_f_hard_tanh(dap_digital_svf_pre(s, in, g, g_squared));
  /* 24 dB: tick(distort, drive 1) with blends1; dual: the same stage mixed with blends2. */
  float y = dap_digital_svf_tick_basic(s, distort, g, s->cur_resonance, 1.0f, dual ? &s->cur2 : &s->cur1);
  return dap_lib_f_hard_tanh(y) * s->cur_post_multiply;
}

DAP_INLINE float dap_digital_svf_tick(dap_digital_svf *s, float audio_in, float g) {
  return dap_digital_svf_tick_style(s, audio_in, g, s->style);
}

/* ---- the svf_filter module core: one DigitalSvf per channel ---- */

typedef struct {
  float cutoff, style;
} dap_svf_filter_params;

typedef struct {
  dap_lib_lookup lookup; /* the SVF table, shared */
  float inv_sample_rate;
  dap_svf_filter_params next; /* set since the last boundary */
  dap_vital_controls *controls; /* resonance, drive, blend and gain behind their two-stage glide; the module's */
  dap_digital_svf svf;
  float coefficient; /* this sample's integrator gain: the block's, or the gliding cutoff's */
  float base_ratio;  /* the block's cutoff / rate */
  dap_vital_cutoff cutoff;
  uint32_t block;    /* 64 << stages samples at the core's rate */
  float glide_scale; /* 1 / (1 << stages): Vital's per-call steps over the longer block */
  uint32_t phase, reset;
} dap_svf_filter;

DAP_INLINE void dap_svf_filter_set(dap_svf_filter *s, uint32_t param, float value) {
  dap_svf_filter_params *n = &s->next;
  switch (param) {
    case DAP_SVF_FILTER_CUTOFF: n->cutoff = dap_clamp(value, DAP_SVF_FILTER_MIN_CUTOFF, DAP_SVF_FILTER_MAX_CUTOFF); break;
    case DAP_SVF_FILTER_RESONANCE: dap_smooth2_set(&s->controls->resonance, dap_clamp(value, 0.0f, 1.0f)); break;
    case DAP_SVF_FILTER_DRIVE: dap_smooth2_set(&s->controls->drive, dap_clamp(value, 0.0f, 36.0f)); break;
    case DAP_SVF_FILTER_BLEND: dap_smooth2_set(&s->controls->blend, dap_clamp(value, 0.0f, 2.0f)); break;
    case DAP_SVF_FILTER_STYLE: n->style = dap_clamp(value, 0.0f, 5.0f); break;
    case DAP_SVF_FILTER_GAIN: dap_smooth2_set(&s->controls->gain, dap_clamp(value, -15.0f, 15.0f)); break;
    default: break;
  }
}

DAP_INLINE void dap_svf_filter_reset(dap_svf_filter *s) {
  dap_digital_svf_reset(&s->svf);
  dap_vital_controls_reset(s->controls);
  s->reset = 1;
}

/* lookup: filled by dap_svf_filter_lookup_init; its table must outlive the core. */
DAP_INLINE void dap_svf_filter_init(dap_svf_filter *s, float sample_rate, const dap_lib_lookup *lookup,
                                    dap_vital_controls *controls) {
  s->lookup = *lookup;
  s->inv_sample_rate = 1.0f / sample_rate;
  s->next = (dap_svf_filter_params){ .cutoff = DAP_SVF_FILTER_DEFAULT_CUTOFF };
  s->controls = controls;
  dap_vital_controls_init(controls, sample_rate, 0.5f);
  dap_digital_svf_init(&s->svf, 0.5f, 16.0f); /* DigitalSvf::kDefaultMinResonance, kDefaultMaxResonance */
  s->coefficient = s->base_ratio = 0.0f;
  dap_vital_cutoff_init(&s->cutoff, 60.0f, sample_rate);
  s->block = DAP_SVF_FILTER_BLOCK;
  s->glide_scale = 1.0f;
  s->phase = 0;
  dap_svf_filter_reset(s);
}

/* The core's rate: sample_rate times 2^stages, with a block of 64 << stages samples there. Call at a block boundary. */
DAP_INLINE void dap_svf_filter_rate(dap_svf_filter *s, float sample_rate, uint32_t stages) {
  float rate = sample_rate * (float)(1u << stages);
  s->inv_sample_rate = 1.0f / rate;
  dap_vital_cutoff_rate(&s->cutoff, rate);
  s->block = DAP_SVF_FILTER_BLOCK << stages;
  s->glide_scale = 1.0f / (float)(1u << stages);
}

DAP_INLINE void dap_svf_filter_block(dap_svf_filter *s) {
  const dap_svf_filter_params *p = &s->next;
  dap_vital_controls *c = s->controls;
  dap_vital_controls_next(c);
  dap_lib_filter_state fs;
  dap_lib_filter_state_init(&fs);
  dap_lib_filter_state_load(&fs, 0.0f, 0, c->resonance.value, c->drive.value, c->gain.value, p->style,
                            c->blend.value, 0.5f, 0.5f, 0.0f);
  dap_digital_svf_begin(&s->svf, &fs, (int)s->reset);
  if (s->glide_scale != 1.0f) { /* exact: a power of two */
    dap_digital_svf *v = &s->svf;
    float k = s->glide_scale;
    v->d_resonance *= k, v->d_drive *= k, v->d_post_multiply *= k;
    v->d1.v0 *= k, v->d1.v1 *= k, v->d1.v2 *= k, v->d2.v0 *= k, v->d2.v1 *= k, v->d2.v2 *= k;
  }
  s->base_ratio = p->cutoff * s->inv_sample_rate;
  s->coefficient = dap_lib_lookup_cubic(&s->lookup, dap_lib_min(s->base_ratio, 1.0f));
  dap_vital_cutoff_begin_hz(&s->cutoff, p->cutoff, (int)s->reset);
  s->reset = 0;
}

/* One sample of a gliding cutoff: the integrator gain of the smoothed note, as Vital's process loops compute it. */
DAP_INLINE void dap_svf_filter_glide(dap_svf_filter *s) {
  float ratio = dap_vital_cutoff_ratio(&s->cutoff, s->base_ratio);
  s->coefficient = dap_lib_lookup_cubic(&s->lookup, dap_lib_min(ratio, 1.0f));
}

DAP_INLINE float dap_svf_filter_tick(dap_svf_filter *s, float x) {
  if (s->phase == 0) dap_svf_filter_block(s);
  s->phase = (s->phase + 1u) & (s->block - 1u);
  if (dap_vital_cutoff_moving(&s->cutoff)) dap_svf_filter_glide(s);
  return dap_digital_svf_tick(&s->svf, x, s->coefficient);
}

#define DAP_SVF_FILTER_RUN(st, in, out, from, to, style) \
  for (uint32_t j = (from); j < (to); j++) out[j] = dap_digital_svf_tick_style(&st.svf, in[j], st.coefficient, style);

/* Frames [from, to) of one block while the cutoff glides: a coefficient per sample, the style read per sample. In a
   function of its own, so the per-style loops of dap_svf_filter_process stay as lean as before the glide existed:
   inlined there, the glide made JavaScriptCore run the settled mono loop x2.4 slower (Bun 1.4.3, 2026-12-06, 4.43 ->
   10.8 ns per sample; V8 unchanged). */
static inline __attribute__((noinline)) void dap_svf_filter_glide_run(dap_svf_filter *s, const float *in, float *out,
                                                                      uint32_t from, uint32_t to) {
  dap_svf_filter st = *s;
  for (uint32_t j = from; j < to; j++) {
    if (dap_vital_cutoff_moving(&st.cutoff)) dap_svf_filter_glide(&st);
    out[j] = dap_digital_svf_tick_style(&st.svf, in[j], st.coefficient, st.svf.style);
  }
  *s = st;
}

/* The style changes only at a block boundary, so each run of frames up to the next one gets a loop of its own style
   instead of one loop that branches on the style every sample (the 24 dB, notch swap and band peak notch styles share
   one tick; their blends differ). VERIFIED (scripts/ab.mjs against main's build, 2026-12-04, Apple M5 Max, mono, 30
   rounds, median ns per sample): Node 26.13.1 6.50 -> 4.49 (x0.69); Bun 1.4.3 4.74 -> 4.59 (x0.97, inside the A/B's
   self-noise of x0.96 to x0.99). Output identical. */
DAP_INLINE void dap_svf_filter_process(dap_svf_filter *s, const float *in, float *out, uint32_t frames) {
  dap_svf_filter st = *s;
  for (uint32_t i = 0; i < frames;) {
    if (st.phase == 0) dap_svf_filter_block(&st);
    uint32_t n = st.block - st.phase;
    if (n > frames - i) n = frames - i;
    st.phase = (st.phase + n) & (st.block - 1u);
    if (dap_vital_cutoff_moving(&st.cutoff)) { /* through *s: st's address stays private, so st stays in locals */
      *s = st;
      dap_svf_filter_glide_run(s, in, out, i, i + n);
      st = *s;
      i += n;
      continue;
    }
    switch (st.svf.style) {
      case DAP_LIB_FILTER_12DB: DAP_SVF_FILTER_RUN(st, in, out, i, i + n, DAP_LIB_FILTER_12DB) break;
      case DAP_LIB_FILTER_SHELVING: DAP_SVF_FILTER_RUN(st, in, out, i, i + n, DAP_LIB_FILTER_SHELVING) break;
      case DAP_LIB_FILTER_DUAL_NOTCH_BAND:
        DAP_SVF_FILTER_RUN(st, in, out, i, i + n, DAP_LIB_FILTER_DUAL_NOTCH_BAND) break;
      default: DAP_SVF_FILTER_RUN(st, in, out, i, i + n, DAP_LIB_FILTER_24DB) break;
    }
    i += n;
  }
  *s = st;
}
#undef DAP_SVF_FILTER_RUN

#ifdef __wasm_simd128__
#include "../lib/simd.h"

/* ---- dap_digital_svf4: four 12 dB dap_digital_svf voices in the four lanes of f32x4s ----
   Each lane is one voice with its own glides and integrator gain, all in the 12 dB style (formant_filter's four
   formants; the other styles have no vector user). The control path stays scalar: dap_digital_svf_begin runs per voice
   at each block boundary and dap_digital_svf4_begin takes its glides over as lanes; the audio state lives only here.
   Lane l computes what dap_digital_svf_tick computes for voice l in that style, operation for operation
   (c/lib/simd.h), so a core that switches to it keeps its output bit for bit. VERIFIED through formant_filter's
   SIMD-vs-scalar renders (tests/filters/formant_simd.test.ts). */
typedef struct {
  dap_f32x4 v0, v1, v2;
} dap_digital_svf4_blends;

typedef struct {
  dap_f32x4 cur_resonance, cur_drive, cur_post_multiply;
  dap_digital_svf4_blends cur1;
  dap_f32x4 d_resonance, d_drive, d_post_multiply;
  dap_digital_svf4_blends d1;
  dap_f32x4 ic1eq, ic2eq;
} dap_digital_svf4;

DAP_INLINE void dap_digital_svf4_reset(dap_digital_svf4 *s) { s->ic1eq = s->ic2eq = dap_lib4_splat(0.0f); }

#define DAP_DIGITAL_SVF4_LANES(field) dap_lib4_make(a->field, b->field, c->field, d->field)
#define DAP_DIGITAL_SVF4_BLENDS(field)                                                                   \
  (dap_digital_svf4_blends) {                                                                            \
    DAP_DIGITAL_SVF4_LANES(field.v0), DAP_DIGITAL_SVF4_LANES(field.v1), DAP_DIGITAL_SVF4_LANES(field.v2) \
  }
/* A block boundary, after dap_digital_svf_begin of the four voices: their glides become the lanes' and the audio state
   is flushed as dap_digital_svf_begin flushes it. */
DAP_INLINE void dap_digital_svf4_begin(dap_digital_svf4 *v, const dap_digital_svf *a, const dap_digital_svf *b,
                                       const dap_digital_svf *c, const dap_digital_svf *d) {
  v->cur_resonance = DAP_DIGITAL_SVF4_LANES(cur_resonance);
  v->cur_drive = DAP_DIGITAL_SVF4_LANES(cur_drive);
  v->cur_post_multiply = DAP_DIGITAL_SVF4_LANES(cur_post_multiply);
  v->cur1 = DAP_DIGITAL_SVF4_BLENDS(cur1);
  v->d_resonance = DAP_DIGITAL_SVF4_LANES(d_resonance);
  v->d_drive = DAP_DIGITAL_SVF4_LANES(d_drive);
  v->d_post_multiply = DAP_DIGITAL_SVF4_LANES(d_post_multiply);
  v->d1 = DAP_DIGITAL_SVF4_BLENDS(d1);
  v->ic1eq = dap_lib4_flush(v->ic1eq), v->ic2eq = dap_lib4_flush(v->ic2eq);
}
#undef DAP_DIGITAL_SVF4_BLENDS
#undef DAP_DIGITAL_SVF4_LANES

/* dap_digital_svf_tick in the 12 dB style, lane by lane: audio_in and g hold each voice's input and integrator gain. */
DAP_INLINE dap_f32x4 dap_digital_svf4_tick_12db(dap_digital_svf4 *s, dap_f32x4 audio_in, dap_f32x4 g) {
  s->cur1.v0 += s->d1.v0, s->cur1.v1 += s->d1.v1, s->cur1.v2 += s->d1.v2;
  s->cur_resonance += s->d_resonance;
  s->cur_drive += s->d_drive;
  s->cur_post_multiply += s->d_post_multiply;
  dap_f32x4 g_squared = g * g, in = s->cur_drive * audio_in;
  dap_f32x4 c0 = 1.0f / (g_squared + g * s->cur_resonance + 1.0f), c1 = c0 * g, c2 = c0 * g_squared;
  dap_f32x4 v3 = in - s->ic2eq;
  dap_f32x4 v1 = dap_lib4_mul_add(c0 * s->ic1eq, c1, v3);
  dap_f32x4 v2 = dap_lib4_mul_add(dap_lib4_mul_add(s->ic2eq, c1, s->ic1eq), c2, v3);
  s->ic1eq = v1 * 2.0f - s->ic1eq;
  s->ic2eq = v2 * 2.0f - s->ic2eq;
  const dap_digital_svf4_blends *b = &s->cur1;
  dap_f32x4 y = dap_lib4_mul_add(dap_lib4_mul_add(b->v0 * in, b->v1, v1), b->v2, v2);
  return dap_lib4_f_hard_tanh(y) * s->cur_post_multiply;
}

/* ---- dap_svf_filter4: two to four channels in four lanes ----
   A module sets all its channels alike, so the lanes share one scalar core for the parameters, the glides and the
   coefficient, stepped once per sample, and the stage coefficients c0, c1, c2 (one division per sample for all
   lanes); only the audio state is per lane. Lane c computes what dap_digital_svf_tick computes for channel c, operation
   for operation (c/lib/simd.h). A single channel runs the scalar core (wasm/filters/svf_filter.c): with one busy lane
   this path cost more than the scalar loop in JavaScriptCore (x1.14, 20 rounds).
   Why this layout: the A/B rejected two others (Node, 20 rounds, 2026-12-04). Four dap_digital_svf4-style voices with
   splatted glides ran stereo at x0.89 and mono at x1.76; shared scalar glides with the style branch inside the sample
   loop x0.84 and x1.34. Hoisting the style branch out of the sample loop, as dap_svf_filter_process does, made the
   difference in V8 (stereo x0.42).
   VERIFIED: tests/filters/formant_simd.test.ts renders 1 to 5 channels with all six styles, glides of every parameter
   and a reset in random block splits through this path and the scalar build (no -msimd128): equal bit for bit. The
   recorded-table checks of tests/filters/svf_filter.test.ts run this path, two lanes.
   VERIFIED (scripts/ab.mjs against main's scalar build, 2026-12-04, Apple M5 Max, 30 rounds of 1 s, median ns per
   sample, Node 26.13.1 / Bun 1.4.3): stereo 6.58 -> 2.76 / 4.83 -> 2.75 (x0.42 / x0.57), four channels 6.70 -> 1.54 /
   4.74 -> 1.56 (x0.23 / x0.33), stereo 24 dB (style 1) 11.0 -> 5.08 / 9.10 -> 5.04 (x0.46 / x0.55). Output identical.
   The module grew from 13,178 to 30,777 bytes (a loop per style and lane count); its memory stays 64 KiB. */
typedef struct {
  dap_svf_filter s; /* parameters, glides and coefficient; its audio state stays unused */
  dap_f32x4 ic1eq_pre, ic2eq_pre, ic1eq, ic2eq;
} dap_svf_filter4;

DAP_INLINE void dap_svf_filter4_reset(dap_svf_filter4 *v) {
  dap_svf_filter_reset(&v->s);
  v->ic1eq_pre = v->ic2eq_pre = v->ic1eq = v->ic2eq = dap_lib4_splat(0.0f);
}

DAP_INLINE void dap_svf_filter4_init(dap_svf_filter4 *v, float sample_rate, const dap_lib_lookup *lookup,
                                     dap_vital_controls *controls) {
  dap_svf_filter_init(&v->s, sample_rate, lookup, controls);
  dap_svf_filter4_reset(v);
}

/* dap_digital_svf_tick_basic with scalar glides and per-lane state (the pre stage is the same with k and drive 1). */
DAP_INLINE dap_f32x4 dap_svf_filter4_basic(dap_f32x4 *ic1, dap_f32x4 *ic2, dap_f32x4 audio_in, float g, float k,
                                           float drive, const dap_digital_svf_blends *b) {
  float g_squared = g * g;
  dap_f32x4 in = drive * audio_in;
  float c0 = 1.0f / (g_squared + g * k + 1.0f), c1 = c0 * g, c2 = c0 * g_squared;
  dap_f32x4 v3 = in - *ic2;
  dap_f32x4 v1 = c0 * *ic1 + c1 * v3;
  dap_f32x4 v2 = (*ic2 + c1 * *ic1) + c2 * v3;
  *ic1 = v1 * 2.0f - *ic1;
  *ic2 = v2 * 2.0f - *ic2;
  return (b->v0 * in + b->v1 * v1) + b->v2 * v2;
}

/* dap_digital_svf_tick for the lanes, with the voice's style passed in (callers pass a constant). */
DAP_INLINE dap_f32x4 dap_svf_filter4_sample(dap_svf_filter4 *v, dap_f32x4 audio_in, int32_t style) {
  dap_digital_svf *s = &v->s.svf;
  float g = v->s.coefficient;
  if (style == DAP_LIB_FILTER_SHELVING || style == DAP_LIB_FILTER_12DB) {
    dap_digital_svf_step(s, 0);
    dap_f32x4 y = dap_svf_filter4_basic(&v->ic1eq, &v->ic2eq, audio_in, g, s->cur_resonance, s->cur_drive, &s->cur1);
    if (style == DAP_LIB_FILTER_12DB) y = dap_lib4_f_hard_tanh(y);
    return y * s->cur_post_multiply;
  }
  int dual = style == DAP_LIB_FILTER_DUAL_NOTCH_BAND;
  dap_digital_svf_step(s, dual);
  dap_f32x4 in = s->cur_drive * audio_in;
  dap_f32x4 pre = dap_svf_filter4_basic(&v->ic1eq_pre, &v->ic2eq_pre, in, g, 1.0f, 1.0f, &s->cur1);
  dap_f32x4 distort = dap_lib4_f_hard_tanh(pre);
  /* 24 dB: the second stage at drive 1 with blends1; dual: mixed with blends2. */
  const dap_digital_svf_blends *b = dual ? &s->cur2 : &s->cur1;
  dap_f32x4 y = dap_svf_filter4_basic(&v->ic1eq, &v->ic2eq, distort, g, s->cur_resonance, 1.0f, b);
  return dap_lib4_f_hard_tanh(y) * s->cur_post_multiply;
}

/* Frames [from, to) of one block in one style; channel c < lanes reads in[c] and writes out[c], the lanes above run on
   silence. */
#define DAP_SVF_FILTER4_RUN(st, in, out, lanes, from, to, style)                                              \
  for (uint32_t j = (from); j < (to); j++) {                                                                 \
    dap_f32x4 x = dap_lib4_make(in[0][j], lanes > 1 ? in[1][j] : 0.0f, lanes > 2 ? in[2][j] : 0.0f,        \
                                  lanes > 3 ? in[3][j] : 0.0f);                                              \
    dap_f32x4 y = dap_svf_filter4_sample(&st, x, style);                                                     \
    out[0][j] = dap_lib4_lane(y, 0);                                                                       \
    if (lanes > 1) out[1][j] = dap_lib4_lane(y, 1);                                                        \
    if (lanes > 2) out[2][j] = dap_lib4_lane(y, 2);                                                        \
    if (lanes > 3) out[3][j] = dap_lib4_lane(y, 3);                                                        \
  }

/* The style can change only at a block boundary, so each run of frames up to the next one gets a loop of its style.
   Callers pass lanes as a constant. */
DAP_INLINE void dap_svf_filter4_process(dap_svf_filter4 *v, const float *const *in, float *const *out, uint32_t lanes,
                                        uint32_t frames) {
  dap_svf_filter4 st = *v;
  for (uint32_t i = 0; i < frames;) {
    if (st.s.phase == 0) {
      dap_svf_filter_block(&st.s);
      st.ic1eq_pre = dap_lib4_flush(st.ic1eq_pre), st.ic2eq_pre = dap_lib4_flush(st.ic2eq_pre);
      st.ic1eq = dap_lib4_flush(st.ic1eq), st.ic2eq = dap_lib4_flush(st.ic2eq);
    }
    uint32_t n = st.s.block - st.s.phase;
    if (n > frames - i) n = frames - i;
    st.s.phase = (st.s.phase + n) & (st.s.block - 1u);
    if (dap_vital_cutoff_moving(&st.s.cutoff)) {
      for (uint32_t j = i; j < i + n; j++) {
        if (dap_vital_cutoff_moving(&st.s.cutoff)) dap_svf_filter_glide(&st.s);
        dap_f32x4 x = dap_lib4_make(in[0][j], lanes > 1 ? in[1][j] : 0.0f, lanes > 2 ? in[2][j] : 0.0f,
                                    lanes > 3 ? in[3][j] : 0.0f);
        dap_f32x4 y = dap_svf_filter4_sample(&st, x, st.s.svf.style);
        out[0][j] = dap_lib4_lane(y, 0);
        if (lanes > 1) out[1][j] = dap_lib4_lane(y, 1);
        if (lanes > 2) out[2][j] = dap_lib4_lane(y, 2);
        if (lanes > 3) out[3][j] = dap_lib4_lane(y, 3);
      }
      i += n;
      continue;
    }
    switch (st.s.svf.style) {
      case DAP_LIB_FILTER_12DB: DAP_SVF_FILTER4_RUN(st, in, out, lanes, i, i + n, DAP_LIB_FILTER_12DB) break;
      case DAP_LIB_FILTER_SHELVING:
        DAP_SVF_FILTER4_RUN(st, in, out, lanes, i, i + n, DAP_LIB_FILTER_SHELVING) break;
      case DAP_LIB_FILTER_DUAL_NOTCH_BAND:
        DAP_SVF_FILTER4_RUN(st, in, out, lanes, i, i + n, DAP_LIB_FILTER_DUAL_NOTCH_BAND) break;
      default: DAP_SVF_FILTER4_RUN(st, in, out, lanes, i, i + n, DAP_LIB_FILTER_24DB) break;
    }
    i += n;
  }
  *v = st;
}
#undef DAP_SVF_FILTER4_RUN
#endif

#endif
