/* Vital's ladder filter, ported from Vital (vendor/vital/src/synthesis/filters/ladder_filter.cpp and ladder_filter.h,
   LadderFilter, Copyright 2013-2019 Matt Tytel, GPL-3.0-or-later). A Moog-style ladder: four trapezoidal one-pole
   stages (c/vital/one_pole.h) whose states saturate with Vital's algebraic curve, global feedback of the predicted
   stage states through Vital's rational tanh, and an output that mixes the input and the four stage outputs with
   per-style weights (Vital's stage scales), so one ladder gives low, band and high passes of 12 and 24 dB and notches.

   Parameters (units of the spec, src/filters/ladder_filter.ts):
   - cutoff, Hz [12.978, 21096.16], default 261.63 (above 20 kHz LadderFilter's kMaxCutoff applies). Vital takes a MIDI
     note and computes Hz = 8.1757989156 * 2^(note / 12); the one-pole gain tan(w / (w + 1)), w = pi min(Hz, 20000) /
     sample rate, comes from SynthFilter's 2,048-point table (c/vital/filter_state.h). The port takes the Hz itself, so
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

   Control rate, resets and the design choice are those of svf_filter (c/filters/svf_filter.h): Vital's glide of
   resonance, drive, output gain and the five stage weights across each 64-sample block counted from the stream start,
   a stepped cutoff, a reset that clears the state at its sample and makes the next boundary jump to the parameters.

   VERIFIED: per tests/filters/ladder_filter.test.ts, with Vital's recorded coefficient table written into a test
   build, the port equals Vital's output bit for bit on all five styles, parameter glides, a reset and a
   self-oscillating impulse response. The shipped table, filled with musl's tanf, differs from Apple's (the
   recording's) by 1 ULP on 258 of 2,052 entries; a cutoff that leans on one of them gave 1.7e-7 at worst, the other
   cases 0. Styles other than 0 also call sinf, where musl and Apple agreed on the recorded resonances.
   VERIFIED: per the same test, at low level the 12 and 24 dB lowpasses match the transfer function of the linearized
   ladder (stage outputs 2 and 4, feedback of the predicted stage states) within 1e-4. */
#ifndef DAP_LADDER_FILTER_H
#define DAP_LADDER_FILTER_H

#include "../vital/filter_state.h"
#include "../vital/one_pole.h"

enum {
  DAP_LADDER_FILTER_CUTOFF = 0,
  DAP_LADDER_FILTER_RESONANCE = 1,
  DAP_LADDER_FILTER_DRIVE = 2,
  DAP_LADDER_FILTER_BLEND = 3,
  DAP_LADDER_FILTER_STYLE = 4,
  DAP_LADDER_FILTER_PARAMS = 5
};
#define DAP_LADDER_FILTER_BLOCK 64u
#define DAP_LADDER_FILTER_INCREMENT (1.0f / 64.0f)
#define DAP_LADDER_FILTER_STAGES 4

typedef struct {
  float cutoff, resonance, drive, blend, style;
} dap_ladder_filter_params;

/* Gliding values: resonance, drive, post multiply, then the five stage scales. */
enum { DAP_LADDER_RESONANCE, DAP_LADDER_DRIVE, DAP_LADDER_POST, DAP_LADDER_SCALES, DAP_LADDER_VALUES = DAP_LADDER_SCALES + 5 };

typedef struct {
  dap_vital_lookup lookup; /* SynthFilter's coefficient table, shared */
  float inv_sample_rate, max_frequency;
  dap_ladder_filter_params next;
  float target[DAP_LADDER_VALUES], cur[DAP_LADDER_VALUES], delta[DAP_LADDER_VALUES];
  float coefficient;
  float filter_input;
  dap_vital_one_pole stages[DAP_LADDER_FILTER_STAGES];
  uint32_t phase, reset;
} dap_ladder_filter;

DAP_INLINE void dap_ladder_filter_set(dap_ladder_filter *s, uint32_t param, float value) {
  dap_ladder_filter_params *n = &s->next;
  switch (param) {
    case DAP_LADDER_FILTER_CUTOFF:
      n->cutoff = dap_clamp(value, 12.978272438049316f, 21096.16015625f); /* Vital's notes 8 and 136 */
      break;
    case DAP_LADDER_FILTER_RESONANCE: n->resonance = dap_clamp(value, 0.0f, 1.0f); break;
    case DAP_LADDER_FILTER_DRIVE: n->drive = dap_clamp(value, 0.0f, 36.0f); break;
    case DAP_LADDER_FILTER_BLEND: n->blend = dap_clamp(value, 0.0f, 2.0f); break;
    case DAP_LADDER_FILTER_STYLE: n->style = dap_clamp(value, 0.0f, 4.0f); break;
    default: break;
  }
}

DAP_INLINE void dap_ladder_filter_reset(dap_ladder_filter *s) {
  s->filter_input = 0.0f;
  for (int i = 0; i < DAP_LADDER_FILTER_STAGES; i++) dap_vital_one_pole_reset(&s->stages[i]);
  s->reset = 1;
}

/* lookup: filled by dap_vital_coefficient_lookup_init; its table must outlive the core. */
DAP_INLINE void dap_ladder_filter_init(dap_ladder_filter *s, float sample_rate, const dap_vital_lookup *lookup) {
  *s = (dap_ladder_filter){ .lookup = *lookup, .inv_sample_rate = 1.0f / sample_rate };
  s->max_frequency = 20000.0f / sample_rate; /* kMaxCutoff / getSampleRate() */
  s->next = (dap_ladder_filter_params){ .cutoff = 261.62557983398438f, .resonance = 0.5f }; /* note 60 */
  dap_ladder_filter_reset(s);
}

/* LadderFilter::setupFilter and setStageScales: the targets of the block. */
DAP_INLINE void dap_ladder_filter_setup(dap_ladder_filter *s, const dap_vital_filter_state *fs) {
  static const float low_pass24[5] = { 0.0f, 0.0f, 0.0f, 0.0f, 1.0f };
  static const float band_pass24[5] = { 0.0f, 0.0f, -1.0f, 2.0f, -1.0f };
  static const float high_pass24[5] = { 1.0f, -4.0f, 6.0f, -4.0f, 1.0f };
  static const float low_pass12[5] = { 0.0f, 0.0f, 1.0f, 0.0f, 0.0f };
  static const float band_pass12[5] = { 0.0f, 1.0f, -1.0f, 0.0f, 0.0f };
  static const float high_pass12[5] = { 1.0f, -2.0f, 1.0f, 0.0f, 0.0f };
  float *t = s->target, *scales = t + DAP_LADDER_SCALES;
  int32_t style = fs->style;

  float resonance_percent = dap_vital_clamp(fs->resonance_percent, 0.0f, 1.0f);
  float resonance_adjust = resonance_percent;
  if (style) resonance_adjust = dap_vital_sin(resonance_percent * (0.5f * DAP_VITAL_PI));
  float resonance = dap_vital_interpolate(0.001f, 4.1f, resonance_adjust);
  resonance += fs->drive_percent * fs->resonance_percent * 5.0f; /* kDriveResonanceBoost */
  t[DAP_LADDER_RESONANCE] = resonance;

  float blend = dap_vital_clamp(fs->pass_blend - 1.0f, -1.0f, 1.0f);
  float band_pass = dap_vital_sqrt(-blend * blend + 1.0f);
  float low_pass = blend < 0.0f ? -blend : 0.0f;
  float high_pass = blend < 0.0f ? 0.0f : blend;
  float drive_mult = resonance_percent + 1.0f;
  if (style) drive_mult = dap_vital_sin(resonance_percent) + 1.0f;
  float resonance_scale = dap_vital_interpolate(drive_mult, 1.0f, high_pass);
  float drive = fs->drive * resonance_scale;
  float post = 1.0f / dap_vital_sqrt((fs->drive - 1.0f) * 0.5f + 1.0f);

  if (style == DAP_VITAL_FILTER_12DB) {
    for (int i = 0; i < 5; i++)
      scales[i] = low_pass * low_pass12[i] + band_pass * band_pass12[i] + high_pass * high_pass12[i];
  } else if (style == DAP_VITAL_FILTER_24DB) {
    band_pass = -fabsf(blend) + 1.0f;
    post = 1.0f / dap_vital_sqrt((fs->drive - 1.0f) * 0.25f + 1.0f);
    for (int i = 0; i < 5; i++)
      scales[i] = low_pass * low_pass24[i] + band_pass * band_pass24[i] + high_pass * high_pass24[i];
  } else if (style == DAP_VITAL_FILTER_DUAL_NOTCH_BAND) {
    drive = fs->drive;
    float low_pass_fade = dap_vital_min(blend + 1.0f, 1.0f);
    float high_pass_fade = dap_vital_min(-blend + 1.0f, 1.0f);
    scales[0] = low_pass_fade;
    scales[1] = low_pass_fade * -4.0f;
    scales[2] = high_pass_fade * 4.0f + low_pass_fade * 8.0f;
    scales[3] = high_pass_fade * -8.0f - low_pass_fade * 8.0f;
    scales[4] = high_pass_fade * 4.0f + low_pass_fade * 4.0f;
  } else if (style == DAP_VITAL_FILTER_NOTCH_PASS_SWAP) {
    post = 1.0f / dap_vital_sqrt((fs->drive - 1.0f) * 0.5f + 1.0f);
    float low_pass_fade = dap_vital_min(blend + 1.0f, 1.0f);
    float low_pass_fade2 = low_pass_fade * low_pass_fade;
    float high_pass_fade = dap_vital_min(-blend + 1.0f, 1.0f);
    float high_pass_fade2 = high_pass_fade * high_pass_fade;
    float low_high_pass_fade = low_pass_fade * high_pass_fade;
    scales[0] = low_pass_fade2;
    scales[1] = low_pass_fade2 * -4.0f;
    scales[2] = low_pass_fade2 * 6.0f + low_high_pass_fade * 2.0f;
    scales[3] = low_pass_fade2 * -4.0f - low_high_pass_fade * 4.0f;
    scales[4] = low_pass_fade2 + high_pass_fade2 + low_high_pass_fade * 2.0f;
  } else if (style == DAP_VITAL_FILTER_BAND_PEAK_NOTCH) {
    float drive_t = dap_vital_min(-blend + 1.0f, 1.0f);
    drive = dap_vital_interpolate(fs->drive, drive, drive_t);
    float drive_inv_t = -drive_t + 1.0f;
    float mult = dap_vital_sqrt((drive_inv_t * drive_inv_t) * 0.5f + 0.5f);
    float peak_band_value = -dap_vital_max(-blend, 0.0f);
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
  dap_vital_filter_state fs;
  dap_vital_filter_state_init(&fs);
  dap_vital_filter_state_load(&fs, 0.0f, 0, p->resonance, p->drive, 0.0f, p->style, p->blend, 0.5f, 0.5f, 0.0f);
  for (int i = 0; i < DAP_LADDER_VALUES; i++) s->cur[i] = s->target[i];
  dap_ladder_filter_setup(s, &fs);
  for (int i = 0; i < DAP_LADDER_VALUES; i++) {
    if (s->reset) s->cur[i] = s->target[i];
    s->delta[i] = (s->target[i] - s->cur[i]) * DAP_LADDER_FILTER_INCREMENT;
  }
  s->reset = 0;
  float frequency = dap_vital_min(p->cutoff * s->inv_sample_rate, s->max_frequency);
  s->coefficient = dap_vital_coefficient_lookup(&s->lookup, frequency);
}

DAP_INLINE void dap_ladder_filter_block(dap_ladder_filter *s) {
  dap_ladder_filter_control(s);
  s->filter_input = dap_flush(s->filter_input);
  for (int i = 0; i < DAP_LADDER_FILTER_STAGES; i++) dap_vital_one_pole_flush(&s->stages[i]);
}

/* One sample of LadderFilter::process: the glides step, LadderFilter::tick, then the weighted sum. */
DAP_INLINE float dap_ladder_filter_sample(dap_ladder_filter *s, float audio_in) {
  float *c = s->cur;
  for (int i = 0; i < DAP_LADDER_VALUES; i++) c[i] += s->delta[i];
  float coefficient = s->coefficient;
  dap_vital_one_pole *st = s->stages;
  float g1 = coefficient * 1.66f; /* kResonanceTuning */
  float g2 = g1 * g1;
  float g3 = g1 * g2;
  float filter_state1 = dap_vital_mul_add(st[3].sat_filter_state, g1, st[2].sat_filter_state);
  float filter_state2 = dap_vital_mul_add(filter_state1, g2, st[1].sat_filter_state);
  float filter_state = dap_vital_mul_add(filter_state2, g3, st[0].sat_filter_state);
  float filter_input = audio_in * c[DAP_LADDER_DRIVE] - c[DAP_LADDER_RESONANCE] * filter_state;
  s->filter_input = dap_vital_f_tanh(filter_input);
  float stage_out = dap_vital_one_pole_tick(&st[0], s->filter_input, coefficient, dap_vital_f_algebraic_sat);
  stage_out = dap_vital_one_pole_tick(&st[1], stage_out, coefficient, dap_vital_f_algebraic_sat);
  stage_out = dap_vital_one_pole_tick(&st[2], stage_out, coefficient, dap_vital_f_algebraic_sat);
  dap_vital_one_pole_tick(&st[3], stage_out, coefficient, dap_vital_f_algebraic_sat);
  const float *scales = c + DAP_LADDER_SCALES;
  float total = scales[0] * s->filter_input;
  for (int i = 0; i < DAP_LADDER_FILTER_STAGES; i++) total += scales[i + 1] * st[i].current_state;
  return total * c[DAP_LADDER_POST];
}

DAP_INLINE float dap_ladder_filter_tick(dap_ladder_filter *s, float x) {
  if (s->phase == 0) dap_ladder_filter_block(s);
  s->phase = (s->phase + 1u) & (DAP_LADDER_FILTER_BLOCK - 1u);
  return dap_ladder_filter_sample(s, x);
}

DAP_INLINE void dap_ladder_filter_process(dap_ladder_filter *s, const float *in, float *out, uint32_t frames) {
  dap_ladder_filter st = *s;
  for (uint32_t i = 0; i < frames; i++) out[i] = dap_ladder_filter_tick(&st, in[i]);
  *s = st;
}

#ifdef __wasm_simd128__
#include "../vital/simd.h"

/* Up to four channels in the four lanes of one f32x4, Vital's own layout (voices x stereo in a poly_float). A module
   sets all its channels alike, so the lanes share one scalar core for the glides and the coefficient, stepped once per
   sample and splatted; only the audio state is per lane. Lane c computes what dap_ladder_filter_sample computes for
   channel c, operation for operation (c/vital/simd.h). The four stages cannot share one vector instead: each stage
   needs the previous stage's output of the same sample, and the feedback needs all four of the previous sample.
   VERIFIED: tests/vital/simd.test.ts renders 1 to 5 channels with every parameter and a reset through this path and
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
  dap_vital4_one_pole stages[DAP_LADDER_FILTER_STAGES];
} dap_ladder_filter4;

DAP_INLINE void dap_ladder_filter4_reset(dap_ladder_filter4 *v) {
  dap_ladder_filter_reset(&v->s);
  v->filter_input = dap_vital4_splat(0.0f);
  for (int i = 0; i < DAP_LADDER_FILTER_STAGES; i++) dap_vital4_one_pole_reset(&v->stages[i]);
}

DAP_INLINE void dap_ladder_filter4_init(dap_ladder_filter4 *v, float sample_rate, const dap_vital_lookup *lookup) {
  dap_ladder_filter_init(&v->s, sample_rate, lookup);
  dap_ladder_filter4_reset(v);
}

DAP_INLINE dap_f32x4 dap_ladder_filter4_sample(dap_ladder_filter4 *v, dap_f32x4 audio_in) {
  dap_ladder_filter *s = &v->s;
  float *c = s->cur;
  for (int i = 0; i < DAP_LADDER_VALUES; i++) c[i] += s->delta[i];
  float coefficient = s->coefficient;
  dap_vital4_one_pole *st = v->stages;
  float g1 = coefficient * 1.66f; /* kResonanceTuning */
  float g2 = g1 * g1;
  float g3 = g1 * g2;
  dap_f32x4 filter_state1 = dap_vital4_mul_add(st[3].sat_filter_state, dap_vital4_splat(g1), st[2].sat_filter_state);
  dap_f32x4 filter_state2 = dap_vital4_mul_add(filter_state1, dap_vital4_splat(g2), st[1].sat_filter_state);
  dap_f32x4 filter_state = dap_vital4_mul_add(filter_state2, dap_vital4_splat(g3), st[0].sat_filter_state);
  dap_f32x4 filter_input = audio_in * c[DAP_LADDER_DRIVE] - c[DAP_LADDER_RESONANCE] * filter_state;
  v->filter_input = dap_vital4_f_tanh(filter_input);
  dap_f32x4 coefficients = dap_vital4_splat(coefficient);
  dap_f32x4 stage_out = dap_vital4_one_pole_tick(&st[0], v->filter_input, coefficients, dap_vital4_f_algebraic_sat);
  stage_out = dap_vital4_one_pole_tick(&st[1], stage_out, coefficients, dap_vital4_f_algebraic_sat);
  stage_out = dap_vital4_one_pole_tick(&st[2], stage_out, coefficients, dap_vital4_f_algebraic_sat);
  dap_vital4_one_pole_tick(&st[3], stage_out, coefficients, dap_vital4_f_algebraic_sat);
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
      st.filter_input = dap_vital4_flush(st.filter_input);
      for (int k = 0; k < DAP_LADDER_FILTER_STAGES; k++) dap_vital4_one_pole_flush(&st.stages[k]);
    }
    st.s.phase = (st.s.phase + 1u) & (DAP_LADDER_FILTER_BLOCK - 1u);
    dap_f32x4 x = dap_vital4_make(in[0][i], lanes > 1 ? in[1][i] : 0.0f, lanes > 2 ? in[2][i] : 0.0f,
                                  lanes > 3 ? in[3][i] : 0.0f);
    dap_f32x4 y = dap_ladder_filter4_sample(&st, x);
    out[0][i] = dap_vital4_lane(y, 0);
    if (lanes > 1) out[1][i] = dap_vital4_lane(y, 1);
    if (lanes > 2) out[2][i] = dap_vital4_lane(y, 2);
    if (lanes > 3) out[3][i] = dap_vital4_lane(y, 3);
  }
  *v = st;
}
#endif

#endif
