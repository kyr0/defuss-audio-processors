/* Vital's "analog" filter, ported from Vital (vendor/vital/src/synthesis/filters/sallen_key_filter.cpp and
   sallen_key_filter.h, SallenKeyFilter, Copyright 2013-2019 Matt Tytel, GPL-3.0-or-later). A Sallen-Key topology of two
   trapezoidal one-pole lowpasses (c/vital/one_pole.h) with resonant feedback, whose input passes Vital's rational
   tanh, so drive and resonance saturate. The 24 dB, notch and dual styles put an unresonant copy of the two stages
   in front, mixed by the same low, band and high weights.

   Parameters (units of the spec, src/filters/sallen_key_filter.ts):
   - cutoff, Hz [12.978, 21096.16], default 261.63. Vital takes a MIDI note and computes Hz = 8.1757989156 *
     2^(note / 12); the one-pole gain tan(w / (w + 1)), w = pi min(Hz / sample rate, 1), comes from SynthFilter's
     2,048-point table (c/vital/filter_state.h). The port takes the Hz itself, so Hz values Vital computes from a note
     give Vital's frequency ratio bit for bit.
   - resonance, [0, 1]: feedback 2.15 sqrt(resonance), plus 1.1 resonance (drive dB / 36), tuned down near Nyquist.
   - drive, dB [0, 36]: input gain 2^(dB / 6.02), divided by 1 + 2 resonance; the output is divided by the square root
     of that scale times the drive.
   - blend, [0, 2]: Vital's pass blend, 0 lowpass, 1 bandpass, 2 highpass (equal-power) for 12 and 24 dB.
   - style, [0, 4] (integer part): 12 dB, 24 dB, notch swap, dual notch band, band peak notch. Vital's shelving style
     belongs to its digital SVF; this model would run it as 24 dB.
   VERIFIED: the ranges and defaults are Vital's filter parameters in vendor/vital/src/common/synth_parameters.cpp
   (filter_parameter_list; all linear, so FilterModule passes the stored values on unscaled): filter_N_cutoff 8 to 136
   notes, default 60 (12.978, 21096.16 and 261.63 Hz, utils::midiNoteToFrequency in float), filter_N_resonance 0 to 1,
   default 0.5, filter_N_blend 0 to 2, default 0, filter_N_style default 0 (0 to 9 for all models; this model reads 0 to
   4). The drive range stays wider than filter_N_drive's 0 to 20 dB (default 0), explicitly: SynthFilter's
   FilterState::loadSettings clamps the drive to [0, 36] dB (kMinDriveGain, kMaxDriveGain) and scales it over that span,
   and modulation adds to the stored value unclamped (cr::VariableAdd).

   Control rate, resets and the design choice are those of svf_filter (c/filters/svf_filter.h): Vital's glide of
   resonance, drive, output gain and the blend weights across each 64-sample block counted from the stream start, a
   stepped cutoff, a reset that clears the state at its sample and makes the next boundary jump to the parameters.

   VERIFIED: per tests/filters/sallen_key_filter.test.ts, with Vital's recorded coefficient table written into a test
   build, the port equals Vital's output bit for bit on all five styles, parameter glides, a reset and a
   self-oscillating impulse response. The shipped table, filled with musl's tanf, differs from Apple's (the
   recording's) by 1 ULP on 258 of 2,052 entries; a cutoff that leans on one of them gave 2.7e-7 at worst, the other
   cases 0.
   VERIFIED: per the same test, at low level the 12 dB lowpass is the transfer function of the linearized Sallen-Key
   pair (each one-pole stage the bilinear transform of 1 / (1 + s) with gain c / (1 - c), the feedback resolved without
   delay, the input tanh's slope 1.0043 inside the loop) within 1e-5, and the 24 dB lowpass a k = 1 pair times the
   resonant one within 1e-4. */
#ifndef DAP_SALLEN_KEY_FILTER_H
#define DAP_SALLEN_KEY_FILTER_H

#include "../vital/filter_state.h"
#include "../vital/one_pole.h"

enum {
  DAP_SALLEN_KEY_FILTER_CUTOFF = 0,
  DAP_SALLEN_KEY_FILTER_RESONANCE = 1,
  DAP_SALLEN_KEY_FILTER_DRIVE = 2,
  DAP_SALLEN_KEY_FILTER_BLEND = 3,
  DAP_SALLEN_KEY_FILTER_STYLE = 4,
  DAP_SALLEN_KEY_FILTER_PARAMS = 5
};
#define DAP_SALLEN_KEY_FILTER_BLOCK 64u
#define DAP_SALLEN_KEY_FILTER_INCREMENT (1.0f / 64.0f)

typedef struct {
  float cutoff, resonance, drive, blend, style;
} dap_sallen_key_filter_params;

/* The values that glide across a block: Vital's resonance_, drive_, post_multiply_ and the three pass amounts. */
enum { DAP_SK_RESONANCE, DAP_SK_DRIVE, DAP_SK_POST, DAP_SK_LOW, DAP_SK_BAND, DAP_SK_HIGH, DAP_SK_VALUES };

typedef struct {
  dap_vital_lookup lookup; /* SynthFilter's coefficient table, shared */
  float inv_sample_rate;
  dap_sallen_key_filter_params next;
  float target[DAP_SK_VALUES], cur[DAP_SK_VALUES], delta[DAP_SK_VALUES];
  int32_t style;
  float coefficient;
  float stage1_input;
  dap_vital_one_pole pre_stage1, pre_stage2, stage1, stage2;
  uint32_t phase, reset;
} dap_sallen_key_filter;

DAP_INLINE void dap_sallen_key_filter_set(dap_sallen_key_filter *s, uint32_t param, float value) {
  dap_sallen_key_filter_params *n = &s->next;
  switch (param) {
    case DAP_SALLEN_KEY_FILTER_CUTOFF:
      n->cutoff = dap_clamp(value, 12.978272438049316f, 21096.16015625f); /* Vital's notes 8 and 136 */
      break;
    case DAP_SALLEN_KEY_FILTER_RESONANCE: n->resonance = dap_clamp(value, 0.0f, 1.0f); break;
    case DAP_SALLEN_KEY_FILTER_DRIVE: n->drive = dap_clamp(value, 0.0f, 36.0f); break;
    case DAP_SALLEN_KEY_FILTER_BLEND: n->blend = dap_clamp(value, 0.0f, 2.0f); break;
    case DAP_SALLEN_KEY_FILTER_STYLE: n->style = dap_clamp(value, 0.0f, 4.0f); break;
    default: break;
  }
}

DAP_INLINE void dap_sallen_key_filter_reset(dap_sallen_key_filter *s) {
  s->stage1_input = 0.0f;
  dap_vital_one_pole_reset(&s->pre_stage1);
  dap_vital_one_pole_reset(&s->pre_stage2);
  dap_vital_one_pole_reset(&s->stage1);
  dap_vital_one_pole_reset(&s->stage2);
  s->reset = 1;
}

/* lookup: filled by dap_vital_coefficient_lookup_init; its table must outlive the core. */
DAP_INLINE void dap_sallen_key_filter_init(dap_sallen_key_filter *s, float sample_rate, const dap_vital_lookup *lookup) {
  *s = (dap_sallen_key_filter){ .lookup = *lookup, .inv_sample_rate = 1.0f / sample_rate };
  s->next = (dap_sallen_key_filter_params){ .cutoff = 261.62557983398438f, .resonance = 0.5f }; /* note 60 */
  dap_sallen_key_filter_reset(s);
}

/* SallenKeyFilter::setupFilter: the targets of the block. */
DAP_INLINE void dap_sallen_key_filter_setup(dap_sallen_key_filter *s, const dap_vital_filter_state *fs) {
  float *t = s->target;
  float resonance_percent = dap_vital_clamp(fs->resonance_percent, 0.0f, 1.0f);
  resonance_percent = dap_vital_sqrt(resonance_percent);
  float resonance = dap_vital_interpolate(0.0f, 2.15f, resonance_percent);
  resonance += fs->drive_percent * fs->resonance_percent * 1.1f; /* kDriveResonanceBoost */
  float blend = dap_vital_clamp(fs->pass_blend - 1.0f, -1.0f, 1.0f);
  float resonance_scale = resonance_percent * resonance_percent * 2.0f + 1.0f;
  float drive = fs->drive / resonance_scale;
  float low, band, high;
  if (fs->style == DAP_VITAL_FILTER_DUAL_NOTCH_BAND) {
    float t2 = blend * 0.5f + 0.5f;
    float drive_t = dap_vital_min(-blend + 1.0f, 1.0f);
    float drive_mult = -t2 + 2.0f;
    drive = dap_vital_interpolate(fs->drive, drive * drive_mult, drive_t);
    low = t2, band = 0.0f, high = 1.0f;
  } else if (fs->style == DAP_VITAL_FILTER_NOTCH_PASS_SWAP) {
    float drive_t = fabsf(blend);
    drive = dap_vital_interpolate(fs->drive, drive, drive_t);
    low = dap_vital_min(-blend + 1.0f, 1.0f), band = 0.0f, high = dap_vital_min(blend + 1.0f, 1.0f);
  } else if (fs->style == DAP_VITAL_FILTER_BAND_PEAK_NOTCH) {
    float drive_t = dap_vital_min(-blend + 1.0f, 1.0f);
    drive = dap_vital_interpolate(fs->drive, drive, drive_t);
    float drive_inv_t = -drive_t + 1.0f;
    float mult = dap_vital_sqrt((drive_inv_t * drive_inv_t) * 0.5f + 0.5f);
    float peak_band_value = -dap_vital_max(-blend, 0.0f);
    low = mult * (peak_band_value + 1.0f);
    band = mult * (peak_band_value - blend + 1.0f) * 2.0f;
    high = low;
  } else {
    band = dap_vital_sqrt(-blend * blend + 1.0f);
    low = blend < 0.0f ? -blend : 0.0f;
    high = blend < 0.0f ? 0.0f : blend;
  }
  t[DAP_SK_RESONANCE] = resonance, t[DAP_SK_DRIVE] = drive;
  t[DAP_SK_POST] = 1.0f / dap_vital_sqrt(resonance_scale * drive);
  t[DAP_SK_LOW] = low, t[DAP_SK_BAND] = band, t[DAP_SK_HIGH] = high;
  s->style = fs->style;
}

/* The next 64-sample block's targets, glides and coefficient. */
DAP_INLINE void dap_sallen_key_filter_control(dap_sallen_key_filter *s) {
  const dap_sallen_key_filter_params *p = &s->next;
  dap_vital_filter_state fs;
  dap_vital_filter_state_init(&fs);
  dap_vital_filter_state_load(&fs, 0.0f, 0, p->resonance, p->drive, 0.0f, p->style, p->blend, 0.5f, 0.5f, 0.0f);
  for (int i = 0; i < DAP_SK_VALUES; i++) s->cur[i] = s->target[i];
  dap_sallen_key_filter_setup(s, &fs);
  for (int i = 0; i < DAP_SK_VALUES; i++) {
    if (s->reset) s->cur[i] = s->target[i];
    s->delta[i] = (s->target[i] - s->cur[i]) * DAP_SALLEN_KEY_FILTER_INCREMENT;
  }
  s->reset = 0;
  s->coefficient = dap_vital_coefficient_lookup(&s->lookup, dap_vital_min(p->cutoff * s->inv_sample_rate, 1.0f));
}

DAP_INLINE void dap_sallen_key_filter_block(dap_sallen_key_filter *s) {
  dap_sallen_key_filter_control(s);
  s->stage1_input = dap_flush(s->stage1_input);
  dap_vital_one_pole_flush(&s->pre_stage1);
  dap_vital_one_pole_flush(&s->pre_stage2);
  dap_vital_one_pole_flush(&s->stage1);
  dap_vital_one_pole_flush(&s->stage2);
}

/* The gains of one sample, shared by every channel of a module. pre_normalizer belongs to the pre-stages (not in style
   12 dB); band is 0 in the dual style. */
typedef struct {
  float coefficient, resonance, stage1_feedback_mult, drive, normalizer, pre_normalizer, low, band, high, post;
} dap_sallen_key_filter_gains;

/* The glides step one sample and the gains of Vital's process12, process24 or processDual loop body follow. */
DAP_INLINE void dap_sallen_key_filter_step(dap_sallen_key_filter *s, dap_sallen_key_filter_gains *g) {
  float *c = s->cur;
  const float *d = s->delta;
  int dual = s->style == DAP_VITAL_FILTER_DUAL_NOTCH_BAND;
  float coefficient = s->coefficient;
  float coefficient_squared = coefficient * coefficient;
  float coefficient2 = coefficient * 2.0f;
  c[DAP_SK_RESONANCE] += d[DAP_SK_RESONANCE];
  c[DAP_SK_DRIVE] += d[DAP_SK_DRIVE];
  c[DAP_SK_POST] += d[DAP_SK_POST];
  c[DAP_SK_LOW] += d[DAP_SK_LOW];
  if (!dual) c[DAP_SK_BAND] += d[DAP_SK_BAND];
  c[DAP_SK_HIGH] += d[DAP_SK_HIGH];
  /* tuneResonance(resonance, coefficient2) */
  float resonance = c[DAP_SK_RESONANCE] / dap_vital_max(1.0f, coefficient2 * 0.09f + 0.97f);
  g->coefficient = coefficient;
  g->resonance = resonance;
  g->normalizer = 1.0f / (resonance * (coefficient_squared - coefficient) + 1.0f);
  if (s->style == DAP_VITAL_FILTER_12DB) {
    g->stage1_feedback_mult = coefficient2 - coefficient * coefficient - 1.0f;
    g->pre_normalizer = 0.0f;
  } else {
    g->stage1_feedback_mult = coefficient2 - coefficient_squared - 1.0f;
    g->pre_normalizer = 1.0f / ((coefficient_squared - coefficient) + 1.0f);
  }
  g->drive = c[DAP_SK_DRIVE], g->post = c[DAP_SK_POST];
  g->low = c[DAP_SK_LOW], g->band = dual ? 0.0f : c[DAP_SK_BAND], g->high = c[DAP_SK_HIGH];
}

/* SallenKeyFilter::tick: the resonant stages. */
DAP_INLINE void dap_sallen_key_filter_stages(dap_sallen_key_filter *s, float audio_in,
                                             const dap_sallen_key_filter_gains *g) {
  float coefficient = g->coefficient;
  float mult_stage2 = -coefficient + 1.0f;
  float feedback =
      dap_vital_mul_add(g->stage1_feedback_mult * s->stage1.filter_state, mult_stage2, s->stage2.filter_state);
  s->stage1_input = dap_vital_f_tanh((g->drive * audio_in - g->resonance * feedback) * g->normalizer);
  float stage1_out = dap_vital_one_pole_tick_basic(&s->stage1, s->stage1_input, coefficient);
  dap_vital_one_pole_tick_basic(&s->stage2, stage1_out, coefficient);
}

/* SallenKeyFilter::tick24: the unresonant pre-stages mixed by low, band and high, then the resonant stages. */
DAP_INLINE void dap_sallen_key_filter_stages24(dap_sallen_key_filter *s, float audio_in,
                                               const dap_sallen_key_filter_gains *g) {
  float coefficient = g->coefficient;
  float mult_stage2 = -coefficient + 1.0f;
  float feedback =
      dap_vital_mul_add(g->stage1_feedback_mult * s->pre_stage1.filter_state, mult_stage2, s->pre_stage2.filter_state);
  float stage1_input = (audio_in - feedback) * g->pre_normalizer;
  float stage1_out = dap_vital_one_pole_tick_basic(&s->pre_stage1, stage1_input, coefficient);
  float stage2_out = dap_vital_one_pole_tick_basic(&s->pre_stage2, stage1_out, coefficient);
  float band_pass_out = stage1_out - stage2_out;
  float high_pass_out = stage1_input - stage1_out - band_pass_out;
  float low_out = g->low * stage2_out;
  float band_low_out = dap_vital_mul_add(low_out, g->band, band_pass_out);
  float audio_out = dap_vital_mul_add(band_low_out, g->high, high_pass_out);
  dap_sallen_key_filter_stages(s, audio_out, g);
}

/* One sample of Vital's process12, process24 or processDual loop body. */
DAP_INLINE float dap_sallen_key_filter_sample(dap_sallen_key_filter *s, float x) {
  dap_sallen_key_filter_gains g;
  dap_sallen_key_filter_step(s, &g);
  if (s->style == DAP_VITAL_FILTER_12DB) dap_sallen_key_filter_stages(s, x, &g);
  else dap_sallen_key_filter_stages24(s, x, &g);
  float stage2_input = s->stage1.current_state;
  float low_pass = s->stage2.current_state;
  if (s->style == DAP_VITAL_FILTER_DUAL_NOTCH_BAND) {
    float high_pass = s->stage1_input - stage2_input - stage2_input + low_pass;
    float low = g.high * low_pass;
    return dap_vital_mul_add(low, g.low, high_pass) * g.post;
  }
  float band_pass = stage2_input - low_pass;
  float high_pass = s->stage1_input - stage2_input - band_pass;
  float low = g.low * low_pass;
  float band_low = dap_vital_mul_add(low, g.band, band_pass);
  return dap_vital_mul_add(band_low, g.high, high_pass) * g.post;
}

DAP_INLINE float dap_sallen_key_filter_tick(dap_sallen_key_filter *s, float x) {
  if (s->phase == 0) dap_sallen_key_filter_block(s);
  s->phase = (s->phase + 1u) & (DAP_SALLEN_KEY_FILTER_BLOCK - 1u);
  return dap_sallen_key_filter_sample(s, x);
}

DAP_INLINE void dap_sallen_key_filter_process(dap_sallen_key_filter *s, const float *in, float *out, uint32_t frames) {
  dap_sallen_key_filter st = *s;
  for (uint32_t i = 0; i < frames; i++) out[i] = dap_sallen_key_filter_tick(&st, in[i]);
  *s = st;
}

#ifdef __wasm_simd128__
#include "../vital/simd.h"

/* Up to four channels in the four lanes of one f32x4, as in dap_ladder_filter4 (c/filters/ladder_filter.h): the lanes
   share one scalar core for the glides, the style and the coefficient, stepped once per sample
   (dap_sallen_key_filter_step) and splatted; only the audio state is per lane. Lane c computes what
   dap_sallen_key_filter_sample computes for channel c, operation for operation (c/vital/simd.h). The four one-poles
   cannot share vectors instead: each needs an output of the one before it from the same sample. A group of one lane
   runs the scalar core s instead (wasm/filters/sallen_key_filter.c).
   VERIFIED: tests/filters/models_simd.test.ts renders 1 to 5 channels with every parameter and style, resets, random
   block splits and a tail through the flush threshold through this path and through the scalar one (the module built
   without -msimd128): equal bit for bit. The recorded-table check of tests/filters/sallen_key_filter.test.ts runs this
   path, two lanes.
   VERIFIED (scripts/ab.mjs against main's scalar build, 2026-12-04, Apple M5 Max, 40 rounds of 4 s after 20 s of
   warm-up, median ns per sample, Node 26.13.1 / Bun 1.4.3, outputs identical): stereo 13.8 -> 7.2 / 14.0 -> 7.2
   (x0.52 / x0.52), four channels 13.8 -> 3.6 / 14.0 -> 3.7 (x0.26 / x0.26), mono on the scalar core 13.9 -> 14.2 /
   14.2 -> 14.3 (x1.02 / x1.01); mono on one vector lane measured x1.01 to x1.03 / x1.02 (20 to 60 rounds). */
typedef struct {
  dap_sallen_key_filter s; /* parameters, glides, style and coefficient; its audio state serves a group of one lane */
  dap_f32x4 stage1_input;
  dap_vital4_one_pole pre_stage1, pre_stage2, stage1, stage2;
} dap_sallen_key_filter4;

DAP_INLINE void dap_sallen_key_filter4_reset(dap_sallen_key_filter4 *v) {
  dap_sallen_key_filter_reset(&v->s);
  v->stage1_input = dap_vital4_splat(0.0f);
  dap_vital4_one_pole_reset(&v->pre_stage1);
  dap_vital4_one_pole_reset(&v->pre_stage2);
  dap_vital4_one_pole_reset(&v->stage1);
  dap_vital4_one_pole_reset(&v->stage2);
}

DAP_INLINE void dap_sallen_key_filter4_init(dap_sallen_key_filter4 *v, float sample_rate,
                                            const dap_vital_lookup *lookup) {
  dap_sallen_key_filter_init(&v->s, sample_rate, lookup);
  dap_sallen_key_filter4_reset(v);
}

DAP_INLINE void dap_sallen_key_filter4_block(dap_sallen_key_filter4 *v) {
  dap_sallen_key_filter_control(&v->s);
  v->stage1_input = dap_vital4_flush(v->stage1_input);
  dap_vital4_one_pole_flush(&v->pre_stage1);
  dap_vital4_one_pole_flush(&v->pre_stage2);
  dap_vital4_one_pole_flush(&v->stage1);
  dap_vital4_one_pole_flush(&v->stage2);
}

DAP_INLINE void dap_sallen_key_filter4_stages(dap_sallen_key_filter4 *v, dap_f32x4 audio_in,
                                              const dap_sallen_key_filter_gains *g) {
  dap_f32x4 coefficient = dap_vital4_splat(g->coefficient);
  float mult_stage2 = -g->coefficient + 1.0f;
  dap_f32x4 feedback = dap_vital4_mul_add(g->stage1_feedback_mult * v->stage1.filter_state,
                                          dap_vital4_splat(mult_stage2), v->stage2.filter_state);
  v->stage1_input = dap_vital4_f_tanh((g->drive * audio_in - g->resonance * feedback) * g->normalizer);
  dap_f32x4 stage1_out = dap_vital4_one_pole_tick_basic(&v->stage1, v->stage1_input, coefficient);
  dap_vital4_one_pole_tick_basic(&v->stage2, stage1_out, coefficient);
}

DAP_INLINE void dap_sallen_key_filter4_stages24(dap_sallen_key_filter4 *v, dap_f32x4 audio_in,
                                                const dap_sallen_key_filter_gains *g) {
  dap_f32x4 coefficient = dap_vital4_splat(g->coefficient);
  float mult_stage2 = -g->coefficient + 1.0f;
  dap_f32x4 feedback = dap_vital4_mul_add(g->stage1_feedback_mult * v->pre_stage1.filter_state,
                                          dap_vital4_splat(mult_stage2), v->pre_stage2.filter_state);
  dap_f32x4 stage1_input = (audio_in - feedback) * g->pre_normalizer;
  dap_f32x4 stage1_out = dap_vital4_one_pole_tick_basic(&v->pre_stage1, stage1_input, coefficient);
  dap_f32x4 stage2_out = dap_vital4_one_pole_tick_basic(&v->pre_stage2, stage1_out, coefficient);
  dap_f32x4 band_pass_out = stage1_out - stage2_out;
  dap_f32x4 high_pass_out = stage1_input - stage1_out - band_pass_out;
  dap_f32x4 low_out = g->low * stage2_out;
  dap_f32x4 band_low_out = dap_vital4_mul_add(low_out, dap_vital4_splat(g->band), band_pass_out);
  dap_f32x4 audio_out = dap_vital4_mul_add(band_low_out, dap_vital4_splat(g->high), high_pass_out);
  dap_sallen_key_filter4_stages(v, audio_out, g);
}

DAP_INLINE dap_f32x4 dap_sallen_key_filter4_sample(dap_sallen_key_filter4 *v, dap_f32x4 x) {
  dap_sallen_key_filter_gains g;
  dap_sallen_key_filter_step(&v->s, &g);
  if (v->s.style == DAP_VITAL_FILTER_12DB) dap_sallen_key_filter4_stages(v, x, &g);
  else dap_sallen_key_filter4_stages24(v, x, &g);
  dap_f32x4 stage2_input = v->stage1.current_state;
  dap_f32x4 low_pass = v->stage2.current_state;
  if (v->s.style == DAP_VITAL_FILTER_DUAL_NOTCH_BAND) {
    dap_f32x4 high_pass = v->stage1_input - stage2_input - stage2_input + low_pass;
    dap_f32x4 low = g.high * low_pass;
    return dap_vital4_mul_add(low, dap_vital4_splat(g.low), high_pass) * g.post;
  }
  dap_f32x4 band_pass = stage2_input - low_pass;
  dap_f32x4 high_pass = v->stage1_input - stage2_input - band_pass;
  dap_f32x4 low = g.low * low_pass;
  dap_f32x4 band_low = dap_vital4_mul_add(low, dap_vital4_splat(g.band), band_pass);
  return dap_vital4_mul_add(band_low, dap_vital4_splat(g.high), high_pass) * g.post;
}

/* Channel c < lanes reads in[c] and writes out[c]; the lanes above run on silence and stay 0. Callers pass lanes as a
   constant, so the per-sample lane selection folds away. */
DAP_INLINE void dap_sallen_key_filter4_process(dap_sallen_key_filter4 *v, const float *const *in, float *const *out,
                                               uint32_t lanes, uint32_t frames) {
  dap_sallen_key_filter4 st = *v;
  for (uint32_t i = 0; i < frames; i++) {
    if (st.s.phase == 0) dap_sallen_key_filter4_block(&st);
    st.s.phase = (st.s.phase + 1u) & (DAP_SALLEN_KEY_FILTER_BLOCK - 1u);
    dap_f32x4 x = dap_vital4_make(in[0][i], lanes > 1 ? in[1][i] : 0.0f, lanes > 2 ? in[2][i] : 0.0f,
                                  lanes > 3 ? in[3][i] : 0.0f);
    dap_f32x4 y = dap_sallen_key_filter4_sample(&st, x);
    out[0][i] = dap_vital4_lane(y, 0);
    if (lanes > 1) out[1][i] = dap_vital4_lane(y, 1);
    if (lanes > 2) out[2][i] = dap_vital4_lane(y, 2);
    if (lanes > 3) out[3][i] = dap_vital4_lane(y, 3);
  }
  *v = st;
}
#endif

#endif
