/* Vital's ladder filter, ported from Vital (vendor/vital/src/synthesis/filters/ladder_filter.cpp and ladder_filter.h,
   LadderFilter, Copyright 2013-2019 Matt Tytel, GPL-3.0-or-later). A Moog-style ladder: four trapezoidal one-pole
   stages (c/lib/one_pole.h) whose states saturate with Vital's algebraic curve, global feedback of the predicted
   stage states through Vital's rational tanh, and an output that mixes the input and the four stage outputs with
   per-style weights (Vital's stage scales), so one ladder gives low, band and high passes of 12 and 24 dB and notches.

   Parameters (units of the spec, src/filters/ladder_filter.ts):
   - cutoff, Hz [12.978, 21096.16], default 261.63 (above 20 kHz LadderFilter's kMaxCutoff applies). Vital takes a MIDI
     note and computes Hz = 8.1757989156 * 2^(note / 12); the one-pole gain tan(w / (w + 1)), w = pi min(Hz, 20000) /
     sample rate, comes from SynthFilter's 2,048-point table (c/lib/filter_state.h). The port takes the Hz itself, so
     Hz values Vital computes from a note give Vital's frequency ratio bit for bit.
   - resonance, [0, 1]: feedback 0.001 to 4.1 (linear in style 0, along sin(resonance pi / 2) otherwise), plus
     5 resonance (drive dB / 36).
   - drive, dB [0, 36]: input gain 2^(dB / 6.02), times 1 + resonance (1 + sin(resonance) outside style 0) for the
     lowpass part of the blend; the output is divided by sqrt((drive gain - 1) / 2 + 1) (/ 4 for 24 dB).
   - blend, [0, 2]: Vital's pass blend, 0 lowpass, 1 bandpass, 2 highpass.
   - style, [0, 4] (integer part): 12 dB, 24 dB, notch swap, dual notch band, band peak notch. Vital's ladder has no
     shelving style.
   VERIFIED: the ranges and defaults are Vital's filter parameters in vendor/vital/src/common/synth_parameters.cpp
   (filter_parameter_list; all linear, so FilterModule passes the stored values on unscaled): filter_N_cutoff 8 to 136
   notes, default 60 (12.978, 21096.16 and 261.63 Hz, utils::midiNoteToFrequency in float), filter_N_resonance 0 to 1,
   default 0.5, filter_N_blend 0 to 2, default 0, filter_N_style default 0 (0 to 9 for all models; this model reads 0 to
   4). The drive range stays wider than filter_N_drive's 0 to 20 dB (default 0), explicitly: SynthFilter's
   FilterState::loadSettings clamps the drive to [0, 36] dB (kMinDriveGain, kMaxDriveGain) and scales it over that span,
   and modulation adds to the stored value unclamped (cr::VariableAdd).

   Control rate, resets and the design choice are those of svf_filter (c/filters/svf_filter.h): resonance, drive and
   blend behind a two-stage glide of 10 ms (the blend 20 ms) stepped once per block, which deviates from Vital during a
   change to remove its click (c/lib/vital_filter.h), Vital's glide of resonance, drive, output gain and the five stage
   weights across each 64-sample block counted from the stream start, from one point of that glide to the next, the
   cutoff gliding from the boundary as Vital's FilterModule smooths it (5 Hz in MIDI notes, the coefficient per sample;
   c/lib/vital_filter.h), a reset that clears the state at its sample and makes the next boundary jump to the
   parameters, and the `oversampling` parameter (1x, 2x default, 4x: the core between IIR halfbands, its glides over the
   same audio time).

   VERIFIED: per tests/filters/ladder_filter.test.ts, with Vital's recorded coefficient table written into a test
   build, the port equals Vital's output bit for bit on all five styles, parameter glides, a reset and a
   self-oscillating impulse response. The shipped table, filled with musl's tanf, differs from Apple's (the
   recording's) by 1 ULP on 258 of 2,052 entries; a cutoff that leans on one of them gave 1.7e-7 at worst, the other
   cases 0. Styles other than 0 also call sinf, where musl and Apple agreed on the recorded resonances.
   VERIFIED: per the same test, at low level the 12 and 24 dB lowpasses match the transfer function of the linearized
   ladder (stage outputs 2 and 4, feedback of the predicted stage states) within 1e-4.
   VERIFIED (2026-12-06): at oversampling 1x the module renders bit for bit what 5c848f2 renders: the defaults and every
   parameter held at four non-default values (each style), 1, 2 and 5 channels, 6,000 frames of noise, no events
   (Object.is per sample, 69 renders). The default is 2x (plan decision 2), which changes the output; the recorded tests
   run at 1x.
   VERIFIED (2026-12-06, tests/click.ts' jumpScores, the worst jump and turn of tests/clicks.test.ts' six changes at the
   defaults (2x); 3d87fea -> now): blend 10.32, 1.25 -> 1.00, 1.25; drive 8.40, 1.23 -> 1.12, 1.13; resonance 1.00, 1.00
   as before; the cutoff 1.19, 8.57 as before (a resonant sweep across the test tone, c/lib/vital_filter.h).
   tests/filters/ladder_filter.test.ts holds every change of resonance, drive and blend below 3, jump and turn, and the
   cutoff's jumps, at 1x, 2x and 4x. At 1x the cutoff's turn scores 857 and in styles 1 and 2 its jump 7.65: the
   linearized ladder's pole outside the unit circle above 10 kHz (below), as in Vital.
   VERIFIED (2026-12-06): with no events the module renders bit for bit what 3d87fea renders: the defaults, every
   parameter held at four non-default values and at each style and factor, and the continuous ones at 60% of their range
   together at each factor in styles 0 and 1, 1, 2 and 5 channels, 6,000 frames of noise (Object.is per sample, 87
   renders).
   VERIFIED (2026-12-06, the plan's aliasing figure: a 5000.2 / 999.8 Hz sine at 0.5, cutoff 18 kHz, power outside the
   harmonics over the fundamental, 1x (= 5c848f2), 2x, 4x): drive 18 dB -3.2 / -4.3, -51.8 / -128.3, -83.9 / -107.8;
   drive 0 -21.3 / -63.5, -126.4 / -128.5, -125.3 / -130.8.
   VERIFIED (2026-12-06, scripts/ab.mjs against 5c848f2's build, Apple M5 Max, 30 to 40 interleaved rounds of 1 s,
   median ns per sample, Node 26.13.1 / Bun 1.4.3): stereo 17.97 / 20.42 at 5c848f2; 1x 18.00 / 18.80, 2x 40.69 / 41.93,
   4x 76.86 / 80.61; mono at 1x 34.80 -> 34.92 / 38.76 -> 35.24. A cutoff that keeps gliding costs about nothing more
   (18.1 / 18.5 against 17.7 / 18.2 held at 1x): one table lookup per sample beside four saturating stages.
   VERIFIED (2026-12-06, the same A/B against 3d87fea's build under other agents' load, 40 rounds, stereo at 2x, two
   runs): 40.83 -> 41.40 and 43.77 -> 43.69 / 41.77 -> 42.08 and 43.45 -> 44.63 (x1.00 to x1.03, a copy of 3d87fea's
   build x0.98 to x1.01): the control glides cost nothing measurable at rest, stepped in a function of their own
   (c/lib/vital_filter.h).

   The ladder at drive 18 (the anomaly of the plan's aliasing table: -3.2 / -4.3 dB at 1x). VERIFIED (2026-12-06,
   tmp/wt-archive/q-filters/probe/ladder_*.ts and vprobe.cpp (the q-filters worktree's scratch), Vital's LadderFilter linked from the oracle's
   objects): it is Vital's behaviour, not the port's: on the 999.76 Hz sine at drive 18, resonance 0 and 0.5, cutoffs 2
   to 18 kHz, the port equals Vital within 7.1e-27 (subnormal leftovers). The cause: the linearized ladder (the model of
   tests/filters/ladder_filter.test.ts) has a pole outside the unit circle, at Nyquist, once the cutoff passes 10 to 11
   kHz at drive 18 (feedback 3.30 at resonance 0.5: |z| 1.20 at 11 kHz, 8.08 at 18 kHz) or 12 to 14 kHz at drive 0
   (feedback 2.05: |z| 1.97 at 14 kHz). The saturators bound the growth, and the output carries a near-Nyquist
   oscillation that intermodulates with the input: at 1x, drive 18 and cutoff 16 kHz, lines off the harmonics at -6.4 dB
   against the sine, and a change of 1e-6 in one input sample changes the output by an rms 0.1 for the rest of the
   second (chaotic); at 12 kHz the filter keeps oscillating on silence after the sine (rms 1.3e-2). At 96 kHz every pole
   of the linearized ladder stays inside (|z| <= 0.9975 up to 18 kHz), and Vital's own ladder at 2x (lines off the
   harmonics -136 dB at 16 kHz) and the port at 2x (-130 dB) show none of it, and both fall silent after the sine. Vital
   renders at 2x by default, as the port now does; at 1x the ladder above 10 kHz is unstable at these settings, as in
   Vital, and the port keeps it. No defect to fix, so no regression test; tests/filters/vital_oversampling.test.ts
   bounds the aliasing at each factor. */
#ifndef DAP_LADDER_FILTER_H
#define DAP_LADDER_FILTER_H

#include "../lib/filter_state.h"
#include "../lib/one_pole.h"
#include "../lib/vital_filter.h"

enum {
  DAP_LADDER_FILTER_CUTOFF = 0,
  DAP_LADDER_FILTER_RESONANCE = 1,
  DAP_LADDER_FILTER_DRIVE = 2,
  DAP_LADDER_FILTER_BLEND = 3,
  DAP_LADDER_FILTER_STYLE = 4,
  DAP_LADDER_FILTER_OVERSAMPLING = 5, /* the module's (wasm/filters/ladder_filter.c); the core ignores it */
  DAP_LADDER_FILTER_PARAMS = 6
};
#define DAP_LADDER_FILTER_BLOCK 64u
#define DAP_LADDER_FILTER_INCREMENT (1.0f / 64.0f)
#define DAP_LADDER_FILTER_STAGES 4

typedef struct {
  float cutoff, style;
} dap_ladder_filter_params;

/* Gliding values: resonance, drive, post multiply, then the five stage scales. */
enum { DAP_LADDER_RESONANCE, DAP_LADDER_DRIVE, DAP_LADDER_POST, DAP_LADDER_SCALES, DAP_LADDER_VALUES = DAP_LADDER_SCALES + 5 };

typedef struct {
  dap_lib_lookup lookup; /* SynthFilter's coefficient table, shared */
  float inv_sample_rate, max_frequency;
  dap_ladder_filter_params next;
  dap_vital_controls *controls; /* resonance, drive and blend behind their two-stage glide; the module's */
  float target[DAP_LADDER_VALUES], cur[DAP_LADDER_VALUES], delta[DAP_LADDER_VALUES];
  float coefficient; /* this sample's: the block's, or the gliding cutoff's */
  float base_ratio;  /* the block's cutoff / rate */
  dap_vital_cutoff cutoff;
  uint32_t block;    /* 64 << stages samples at the core's rate */
  float increment;   /* 1 / block: Vital's 1 / num_samples */
  float filter_input;
  dap_lib_one_pole stages[DAP_LADDER_FILTER_STAGES];
  uint32_t phase, reset;
} dap_ladder_filter;

DAP_INLINE void dap_ladder_filter_set(dap_ladder_filter *s, uint32_t param, float value) {
  dap_ladder_filter_params *n = &s->next;
  switch (param) {
    case DAP_LADDER_FILTER_CUTOFF:
      n->cutoff = dap_clamp(value, 12.978272438049316f, 21096.16015625f); /* Vital's notes 8 and 136 */
      break;
    case DAP_LADDER_FILTER_RESONANCE: dap_smooth2_set(&s->controls->resonance, dap_clamp(value, 0.0f, 1.0f)); break;
    case DAP_LADDER_FILTER_DRIVE: dap_smooth2_set(&s->controls->drive, dap_clamp(value, 0.0f, 36.0f)); break;
    case DAP_LADDER_FILTER_BLEND: dap_smooth2_set(&s->controls->blend, dap_clamp(value, 0.0f, 2.0f)); break;
    case DAP_LADDER_FILTER_STYLE: n->style = dap_clamp(value, 0.0f, 4.0f); break;
    default: break;
  }
}

DAP_INLINE void dap_ladder_filter_reset(dap_ladder_filter *s) {
  s->filter_input = 0.0f;
  for (int i = 0; i < DAP_LADDER_FILTER_STAGES; i++) dap_lib_one_pole_reset(&s->stages[i]);
  dap_vital_controls_reset(s->controls);
  s->reset = 1;
}

/* lookup: filled by dap_lib_coefficient_lookup_init; its table must outlive the core. */
DAP_INLINE void dap_ladder_filter_init(dap_ladder_filter *s, float sample_rate, const dap_lib_lookup *lookup,
                                       dap_vital_controls *controls) {
  *s = (dap_ladder_filter){ .lookup = *lookup, .inv_sample_rate = 1.0f / sample_rate };
  s->max_frequency = 20000.0f / sample_rate; /* kMaxCutoff / getSampleRate() */
  s->next = (dap_ladder_filter_params){ .cutoff = 261.62557983398438f }; /* note 60 */
  s->controls = controls;
  dap_vital_controls_init(controls, sample_rate, 0.5f);
  dap_vital_cutoff_init(&s->cutoff, 60.0f, sample_rate);
  s->block = DAP_LADDER_FILTER_BLOCK;
  s->increment = DAP_LADDER_FILTER_INCREMENT;
  dap_ladder_filter_reset(s);
}

/* The core's rate: sample_rate times 2^stages, with a block of 64 << stages samples there (Vital's getSampleRate()
   and num_samples at that oversampling). Call at a block boundary. */
DAP_INLINE void dap_ladder_filter_rate(dap_ladder_filter *s, float sample_rate, uint32_t stages) {
  float rate = sample_rate * (float)(1u << stages);
  s->inv_sample_rate = 1.0f / rate;
  s->max_frequency = 20000.0f / rate; /* kMaxCutoff / getSampleRate() */
  dap_vital_cutoff_rate(&s->cutoff, rate);
  s->block = DAP_LADDER_FILTER_BLOCK << stages;
  s->increment = 1.0f / (float)s->block;
}

/* LadderFilter::setupFilter and setStageScales: the targets of the block. */
DAP_INLINE void dap_ladder_filter_setup(dap_ladder_filter *s, const dap_lib_filter_state *fs) {
  static const float low_pass24[5] = { 0.0f, 0.0f, 0.0f, 0.0f, 1.0f };
  static const float band_pass24[5] = { 0.0f, 0.0f, -1.0f, 2.0f, -1.0f };
  static const float high_pass24[5] = { 1.0f, -4.0f, 6.0f, -4.0f, 1.0f };
  static const float low_pass12[5] = { 0.0f, 0.0f, 1.0f, 0.0f, 0.0f };
  static const float band_pass12[5] = { 0.0f, 1.0f, -1.0f, 0.0f, 0.0f };
  static const float high_pass12[5] = { 1.0f, -2.0f, 1.0f, 0.0f, 0.0f };
  float *t = s->target, *scales = t + DAP_LADDER_SCALES;
  int32_t style = fs->style;

  float resonance_percent = dap_lib_clamp(fs->resonance_percent, 0.0f, 1.0f);
  float resonance_adjust = resonance_percent;
  if (style) resonance_adjust = dap_lib_sin(resonance_percent * (0.5f * DAP_LIB_PI));
  float resonance = dap_lib_interpolate(0.001f, 4.1f, resonance_adjust);
  resonance += fs->drive_percent * fs->resonance_percent * 5.0f; /* kDriveResonanceBoost */
  t[DAP_LADDER_RESONANCE] = resonance;

  float blend = dap_lib_clamp(fs->pass_blend - 1.0f, -1.0f, 1.0f);
  float band_pass = dap_lib_sqrt(-blend * blend + 1.0f);
  float low_pass = blend < 0.0f ? -blend : 0.0f;
  float high_pass = blend < 0.0f ? 0.0f : blend;
  float drive_mult = resonance_percent + 1.0f;
  if (style) drive_mult = dap_lib_sin(resonance_percent) + 1.0f;
  float resonance_scale = dap_lib_interpolate(drive_mult, 1.0f, high_pass);
  float drive = fs->drive * resonance_scale;
  float post = 1.0f / dap_lib_sqrt((fs->drive - 1.0f) * 0.5f + 1.0f);

  if (style == DAP_LIB_FILTER_12DB) {
    for (int i = 0; i < 5; i++)
      scales[i] = low_pass * low_pass12[i] + band_pass * band_pass12[i] + high_pass * high_pass12[i];
  } else if (style == DAP_LIB_FILTER_24DB) {
    band_pass = -fabsf(blend) + 1.0f;
    post = 1.0f / dap_lib_sqrt((fs->drive - 1.0f) * 0.25f + 1.0f);
    for (int i = 0; i < 5; i++)
      scales[i] = low_pass * low_pass24[i] + band_pass * band_pass24[i] + high_pass * high_pass24[i];
  } else if (style == DAP_LIB_FILTER_DUAL_NOTCH_BAND) {
    drive = fs->drive;
    float low_pass_fade = dap_lib_min(blend + 1.0f, 1.0f);
    float high_pass_fade = dap_lib_min(-blend + 1.0f, 1.0f);
    scales[0] = low_pass_fade;
    scales[1] = low_pass_fade * -4.0f;
    scales[2] = high_pass_fade * 4.0f + low_pass_fade * 8.0f;
    scales[3] = high_pass_fade * -8.0f - low_pass_fade * 8.0f;
    scales[4] = high_pass_fade * 4.0f + low_pass_fade * 4.0f;
  } else if (style == DAP_LIB_FILTER_NOTCH_PASS_SWAP) {
    post = 1.0f / dap_lib_sqrt((fs->drive - 1.0f) * 0.5f + 1.0f);
    float low_pass_fade = dap_lib_min(blend + 1.0f, 1.0f);
    float low_pass_fade2 = low_pass_fade * low_pass_fade;
    float high_pass_fade = dap_lib_min(-blend + 1.0f, 1.0f);
    float high_pass_fade2 = high_pass_fade * high_pass_fade;
    float low_high_pass_fade = low_pass_fade * high_pass_fade;
    scales[0] = low_pass_fade2;
    scales[1] = low_pass_fade2 * -4.0f;
    scales[2] = low_pass_fade2 * 6.0f + low_high_pass_fade * 2.0f;
    scales[3] = low_pass_fade2 * -4.0f - low_high_pass_fade * 4.0f;
    scales[4] = low_pass_fade2 + high_pass_fade2 + low_high_pass_fade * 2.0f;
  } else if (style == DAP_LIB_FILTER_BAND_PEAK_NOTCH) {
    float drive_t = dap_lib_min(-blend + 1.0f, 1.0f);
    drive = dap_lib_interpolate(fs->drive, drive, drive_t);
    float drive_inv_t = -drive_t + 1.0f;
    float mult = dap_lib_sqrt((drive_inv_t * drive_inv_t) * 0.5f + 0.5f);
    float peak_band_value = -dap_lib_max(-blend, 0.0f);
    float low_high = mult * (peak_band_value + 1.0f);
    float band = mult * (peak_band_value - blend + 1.0f) * 2.0f;
    for (int i = 0; i < 5; i++)
      scales[i] = low_high * low_pass12[i] + band * band_pass12[i] + low_high * high_pass12[i];
  }
  t[DAP_LADDER_DRIVE] = drive;
  t[DAP_LADDER_POST] = post;
}

/* The next 64-sample block's targets, glides and coefficient. */
DAP_INLINE void dap_ladder_filter_control(dap_ladder_filter *s) {
  const dap_ladder_filter_params *p = &s->next;
  dap_vital_controls_next_call(s->controls);
  dap_lib_filter_state fs;
  dap_lib_filter_state_init(&fs);
  const dap_vital_controls *c = s->controls;
  dap_lib_filter_state_load(&fs, 0.0f, 0, c->resonance.value, c->drive.value, 0.0f, p->style, c->blend.value, 0.5f,
                            0.5f, 0.0f);
  for (int i = 0; i < DAP_LADDER_VALUES; i++) s->cur[i] = s->target[i];
  dap_ladder_filter_setup(s, &fs);
  for (int i = 0; i < DAP_LADDER_VALUES; i++) {
    if (s->reset) s->cur[i] = s->target[i];
    s->delta[i] = (s->target[i] - s->cur[i]) * s->increment;
  }
  s->base_ratio = p->cutoff * s->inv_sample_rate;
  float frequency = dap_lib_min(s->base_ratio, s->max_frequency);
  s->coefficient = dap_lib_coefficient_lookup(&s->lookup, frequency);
  dap_vital_cutoff_begin_hz(&s->cutoff, p->cutoff, (int)s->reset);
  s->reset = 0;
}

/* One sample of a gliding cutoff: the coefficient of the smoothed note, as LadderFilter::process computes it. */
DAP_INLINE void dap_ladder_filter_glide(dap_ladder_filter *s) {
  float frequency = dap_lib_min(dap_vital_cutoff_ratio(&s->cutoff, s->base_ratio), s->max_frequency);
  s->coefficient = dap_lib_coefficient_lookup(&s->lookup, frequency);
}

DAP_INLINE void dap_ladder_filter_block(dap_ladder_filter *s) {
  dap_ladder_filter_control(s);
  s->filter_input = dap_flush(s->filter_input);
  for (int i = 0; i < DAP_LADDER_FILTER_STAGES; i++) dap_lib_one_pole_flush(&s->stages[i]);
}

/* One sample of LadderFilter::process: the glides step, LadderFilter::tick, then the weighted sum. */
DAP_INLINE float dap_ladder_filter_sample(dap_ladder_filter *s, float audio_in) {
  if (dap_vital_cutoff_moving(&s->cutoff)) dap_ladder_filter_glide(s);
  float *c = s->cur;
  for (int i = 0; i < DAP_LADDER_VALUES; i++) c[i] += s->delta[i];
  float coefficient = s->coefficient;
  dap_lib_one_pole *st = s->stages;
  float g1 = coefficient * 1.66f; /* kResonanceTuning */
  float g2 = g1 * g1;
  float g3 = g1 * g2;
  float filter_state1 = dap_lib_mul_add(st[3].sat_filter_state, g1, st[2].sat_filter_state);
  float filter_state2 = dap_lib_mul_add(filter_state1, g2, st[1].sat_filter_state);
  float filter_state = dap_lib_mul_add(filter_state2, g3, st[0].sat_filter_state);
  float filter_input = audio_in * c[DAP_LADDER_DRIVE] - c[DAP_LADDER_RESONANCE] * filter_state;
  s->filter_input = dap_lib_f_tanh(filter_input);
  float stage_out = dap_lib_one_pole_tick(&st[0], s->filter_input, coefficient, dap_lib_f_algebraic_sat);
  stage_out = dap_lib_one_pole_tick(&st[1], stage_out, coefficient, dap_lib_f_algebraic_sat);
  stage_out = dap_lib_one_pole_tick(&st[2], stage_out, coefficient, dap_lib_f_algebraic_sat);
  dap_lib_one_pole_tick(&st[3], stage_out, coefficient, dap_lib_f_algebraic_sat);
  const float *scales = c + DAP_LADDER_SCALES;
  float total = scales[0] * s->filter_input;
  for (int i = 0; i < DAP_LADDER_FILTER_STAGES; i++) total += scales[i + 1] * st[i].current_state;
  return total * c[DAP_LADDER_POST];
}

DAP_INLINE float dap_ladder_filter_tick(dap_ladder_filter *s, float x) {
  if (s->phase == 0) dap_ladder_filter_block(s);
  s->phase = (s->phase + 1u) & (s->block - 1u);
  return dap_ladder_filter_sample(s, x);
}

DAP_INLINE void dap_ladder_filter_process(dap_ladder_filter *s, const float *in, float *out, uint32_t frames) {
  dap_ladder_filter st = *s;
  for (uint32_t i = 0; i < frames; i++) out[i] = dap_ladder_filter_tick(&st, in[i]);
  *s = st;
}

#ifdef __wasm_simd128__
#include "../lib/simd.h"

/* Up to four channels in the four lanes of one f32x4, Vital's own layout (voices x stereo in a poly_float). A module
   sets all its channels alike, so the lanes share one scalar core for the glides and the coefficient, stepped once per
   sample and splatted; only the audio state is per lane. Lane c computes what dap_ladder_filter_sample computes for
   channel c, operation for operation (c/lib/simd.h). The four stages cannot share one vector instead: each stage
   needs the previous stage's output of the same sample, and the feedback needs all four of the previous sample.
   VERIFIED: tests/lib/simd.test.ts renders 1 to 5 channels with every parameter and a reset through this path and
   through the scalar one (the module built without -msimd128): equal bit for bit. The recorded-table check of
   tests/filters/ladder_filter.test.ts runs this path, two lanes.
   VERIFIED (scripts/ab.mjs against main's scalar build, 2026-12-04, Apple M5 Max, 40 rounds of 1 s after 20 s of
   warm-up, median ns per sample, Node 26.13.1 / Bun 1.4.3): stereo 34.4 -> 17.3 / 37.1 -> 18.9 (x0.50 / x0.51), four
   channels 34.2 -> 8.7 / 37.3 -> 9.8 (x0.26), mono 34.8 -> 34.8 / 37.5 -> 38.1 (x1.00 / x1.01, inside the A/B's
   spread of a build against itself, x0.96 to x0.99). One lane costs what the scalar core costs, so mono needs no
   scalar fallback. */
typedef struct {
  dap_ladder_filter s; /* parameters, glides and coefficient; its audio state stays unused */
  dap_f32x4 filter_input;
  dap_lib4_one_pole stages[DAP_LADDER_FILTER_STAGES];
} dap_ladder_filter4;

DAP_INLINE void dap_ladder_filter4_reset(dap_ladder_filter4 *v) {
  dap_ladder_filter_reset(&v->s);
  v->filter_input = dap_lib4_splat(0.0f);
  for (int i = 0; i < DAP_LADDER_FILTER_STAGES; i++) dap_lib4_one_pole_reset(&v->stages[i]);
}

DAP_INLINE void dap_ladder_filter4_init(dap_ladder_filter4 *v, float sample_rate, const dap_lib_lookup *lookup,
                                        dap_vital_controls *controls) {
  dap_ladder_filter_init(&v->s, sample_rate, lookup, controls);
  dap_ladder_filter4_reset(v);
}

DAP_INLINE dap_f32x4 dap_ladder_filter4_sample(dap_ladder_filter4 *v, dap_f32x4 audio_in) {
  dap_ladder_filter *s = &v->s;
  if (dap_vital_cutoff_moving(&s->cutoff)) dap_ladder_filter_glide(s);
  float *c = s->cur;
  for (int i = 0; i < DAP_LADDER_VALUES; i++) c[i] += s->delta[i];
  float coefficient = s->coefficient;
  dap_lib4_one_pole *st = v->stages;
  float g1 = coefficient * 1.66f; /* kResonanceTuning */
  float g2 = g1 * g1;
  float g3 = g1 * g2;
  dap_f32x4 filter_state1 = dap_lib4_mul_add(st[3].sat_filter_state, dap_lib4_splat(g1), st[2].sat_filter_state);
  dap_f32x4 filter_state2 = dap_lib4_mul_add(filter_state1, dap_lib4_splat(g2), st[1].sat_filter_state);
  dap_f32x4 filter_state = dap_lib4_mul_add(filter_state2, dap_lib4_splat(g3), st[0].sat_filter_state);
  dap_f32x4 filter_input = audio_in * c[DAP_LADDER_DRIVE] - c[DAP_LADDER_RESONANCE] * filter_state;
  v->filter_input = dap_lib4_f_tanh(filter_input);
  dap_f32x4 coefficients = dap_lib4_splat(coefficient);
  dap_f32x4 stage_out = dap_lib4_one_pole_tick(&st[0], v->filter_input, coefficients, dap_lib4_f_algebraic_sat);
  stage_out = dap_lib4_one_pole_tick(&st[1], stage_out, coefficients, dap_lib4_f_algebraic_sat);
  stage_out = dap_lib4_one_pole_tick(&st[2], stage_out, coefficients, dap_lib4_f_algebraic_sat);
  dap_lib4_one_pole_tick(&st[3], stage_out, coefficients, dap_lib4_f_algebraic_sat);
  const float *scales = c + DAP_LADDER_SCALES;
  dap_f32x4 total = scales[0] * v->filter_input;
  for (int i = 0; i < DAP_LADDER_FILTER_STAGES; i++) total += scales[i + 1] * st[i].current_state;
  return total * c[DAP_LADDER_POST];
}

/* Channel c < lanes reads in[c] and writes out[c]; the lanes above run on silence and stay 0. Callers pass lanes as a
   constant, so the per-sample lane selection folds away. */
DAP_INLINE void dap_ladder_filter4_process(dap_ladder_filter4 *v, const float *const *in, float *const *out,
                                           uint32_t lanes, uint32_t frames) {
  dap_ladder_filter4 st = *v;
  for (uint32_t i = 0; i < frames; i++) {
    if (st.s.phase == 0) {
      dap_ladder_filter_control(&st.s);
      st.filter_input = dap_lib4_flush(st.filter_input);
      for (int k = 0; k < DAP_LADDER_FILTER_STAGES; k++) dap_lib4_one_pole_flush(&st.stages[k]);
    }
    st.s.phase = (st.s.phase + 1u) & (st.s.block - 1u);
    dap_f32x4 x = dap_lib4_make(in[0][i], lanes > 1 ? in[1][i] : 0.0f, lanes > 2 ? in[2][i] : 0.0f,
                                  lanes > 3 ? in[3][i] : 0.0f);
    dap_f32x4 y = dap_ladder_filter4_sample(&st, x);
    out[0][i] = dap_lib4_lane(y, 0);
    if (lanes > 1) out[1][i] = dap_lib4_lane(y, 1);
    if (lanes > 2) out[2][i] = dap_lib4_lane(y, 2);
    if (lanes > 3) out[3][i] = dap_lib4_lane(y, 3);
  }
  *v = st;
}
#endif

#endif
