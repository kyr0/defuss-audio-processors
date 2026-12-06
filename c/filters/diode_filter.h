/* Vital's diode ladder filter, ported from Vital (vendor/vital/src/synthesis/filters/diode_filter.cpp and
   diode_filter.h, DiodeFilter, Copyright 2013-2019 Matt Tytel, GPL-3.0-or-later). A 24 dB diode ladder in the TB-303
   manner: four trapezoidal one-pole stages (c/lib/one_pole.h) coupled to their neighbours by averaging, the first
   saturated by Vital's rational tanh and the last clipped to +-1, resonant feedback from the last stage through tanh,
   a 20 Hz one-pole highpass inside the feedback path, and a 12 dB highpass in front whose cutoff follows the filter's.

   Parameters (units of the spec, src/filters/diode_filter.ts):
   - cutoff, Hz [12.978, 21096.16], default 261.63. Vital takes a MIDI note and computes Hz = 8.1757989156 *
     2^(note / 12); the one-pole gain tan(w / (w + 1)), w = pi min(Hz / sample rate, 1), comes from SynthFilter's
     2,048-point table (c/lib/filter_state.h). The port takes the Hz itself, so Hz values Vital computes from a note
     give Vital's frequency ratio bit for bit.
   - resonance, [0, 1]: feedback 0.7 + 16.3 resonance^3.
   - drive, dB [0, 36]: input gain 2^(dB / 6.02) times (1 + feedback / 2); the output is divided by the square root of
     the drive gain.
   - blend, [0, 2]: the input highpass. Style 0: a highpass at half the cutoff, mixed in by (blend / 2)^2. Style 1:
     always on, its cutoff the filter's times 2^(4 blend - 9), from 1/512 to 1/2 of it.
   - style, [0, 1] (integer part): the two highpass modes above (Vital's k12Db and any other style).
   VERIFIED: the ranges and defaults are Vital's filter parameters in vendor/vital/src/common/synth_parameters.cpp
   (filter_parameter_list; all linear, so FilterModule passes the stored values on unscaled): filter_N_cutoff 8 to 136
   notes, default 60 (12.978, 21096.16 and 261.63 Hz, utils::midiNoteToFrequency in float), filter_N_resonance 0 to 1,
   default 0.5, filter_N_blend 0 to 2, default 0, filter_N_style default 0 (0 to 9 for all models; this model tells 0
   from the rest). The drive range stays wider than filter_N_drive's 0 to 20 dB (default 0), explicitly: SynthFilter's
   FilterState::loadSettings clamps the drive to [0, 36] dB (kMinDriveGain, kMaxDriveGain) and scales it over that span,
   and modulation adds to the stored value unclamped (cr::VariableAdd).

   Control rate, resets and the design choice are those of svf_filter (c/filters/svf_filter.h): resonance, drive and
   blend behind a two-stage glide of 10 ms (the blend 20 ms) stepped once per block, which deviates from Vital during a
   change to remove its click (c/lib/vital_filter.h), Vital's glide of resonance, drive, output gain and the highpass
   ratio and amount across each 64-sample block counted from the stream start, from one point of that glide to the next,
   the cutoff gliding from the boundary as Vital's FilterModule smooths it (5 Hz in MIDI notes, the coefficient per
   sample; c/lib/vital_filter.h), a reset that clears the state at its sample and makes the next boundary jump to the
   parameters, and the `oversampling` parameter (1x, 2x default, 4x: the core between IIR halfbands, its glides over the
   same audio time). The state a reset clears is all of it: the input highpass, the four stages and the 20 Hz feedback
   highpass. The glides' targets, the coefficients and the 64-sample grid are control state and stay, as in Vital. A
   deliberate deviation from Vital: DiodeFilter::reset skips the feedback highpass, whose state holds a lowpass of the
   past signal, so Vital's filter goes on sounding on silence after a reset (a new instance starts it at 0); here a
   reset erases all past input, so after it silence gives a fresh instance's silence.

   VERIFIED: per tests/filters/diode_filter.test.ts, with Vital's recorded coefficient table written into a test build,
   the port equals Vital's output bit for bit on both styles, blend changes, parameter glides and a self-oscillating
   impulse response, and on a reset with Vital's feedback highpass cleared too (modulation_cleared, recorded by
   tools/vital-oracle/cases/resets.cpp); the modulation recording, where Vital keeps it, up to its reset. The shipped
   table, filled with musl's tanf, differs from Apple's (the recording's) by 1 ULP on 258 of 2,052 entries; a cutoff
   that leans on one of them gave 3.3e-8 at worst, the other cases 0.
   VERIFIED: per the same test (reset_silence), after Vital's reset at the end of a noise burst its filter goes on
   sounding on the silence, up to 8.4e-3, where the port gives exact zeros; per tests/runtime.test.ts, after a reset
   silence gives a fresh instance's output bit for bit.
   VERIFIED: per the same test, the lowpass falls 24 dB per octave within 1 dB from 2 to 4 kHz at a 500 Hz cutoff, and
   style 0 at blend 2 adds a 12 dB highpass at half the cutoff (24 +- 2 dB more loss two octaves below it).
   VERIFIED (2026-12-06): at oversampling 1x the module renders bit for bit what 5c848f2 renders: the defaults and every
   parameter held at four non-default values (each style), 1, 2 and 5 channels, 6,000 frames of noise, no events
   (Object.is per sample, 60 renders). The default is 2x (plan decision 2), which changes the output; the recorded tests
   run at 1x.
   VERIFIED (2026-12-06, tests/click.ts' jumpScores, the worst jump and turn of tests/clicks.test.ts' six changes at the
   defaults (2x); 3d87fea -> now): drive 14.29, 1.34 -> 1.61, 1.10; resonance 1.04, 1.00 -> 1.00, 1.00; blend 1.03, 1.00
   -> 1.00, 1.00; the cutoff 1.11, 1.47 as before. tests/filters/diode_filter.test.ts holds every change of every
   parameter below 3, jump and turn (the cutoff's jumps), at 1x, 2x and 4x.
   VERIFIED (2026-12-06): with no events the module renders bit for bit what 3d87fea renders: the defaults, every
   parameter held at four non-default values and at each style and factor, and the continuous ones at 60% of their range
   together at each factor in styles 0 and 1, 1, 2 and 5 channels, 6,000 frames of noise (Object.is per sample, 78
   renders).
   VERIFIED (2026-12-06, the plan's aliasing figure: a 5000.2 / 999.8 Hz sine at 0.5, cutoff 18 kHz, power outside the
   harmonics over the fundamental, 1x (= 5c848f2), 2x, 4x): drive 18 dB -20.1 / -70.7, -38.4 / -105.5, -81.1 / -121.4;
   drive 0 -52.1 / -136.1, -93.2 / -135.1, -117.9 / -134.8.
   VERIFIED (2026-12-06, scripts/ab.mjs against 5c848f2's build, Apple M5 Max, 30 to 40 interleaved rounds of 1 s,
   median ns per sample, Node 26.13.1 / Bun 1.4.3): at 1x, stereo 16.62 -> 16.44 / 18.32 -> 15.82, mono 31.16 -> 35.08 /
   31.89 -> 32.48 (40 rounds); stereo 2x 32.91 / 35.18, 4x 65.38 / 69.07 (30 rounds, against 14.8 / 17.9 for 5c848f2 in
   the same runs). A cutoff that keeps gliding (a jump every 50 ms) costs 17.7 / 17.2 against 15.3 / 15.3 held at 1x.
   VERIFIED (2026-12-06, the same A/B against 3d87fea's build under other agents' load, 40 rounds, stereo at 2x, two
   runs): 37.76 -> 38.03 and 37.40 -> 37.30 / 35.44 -> 34.83 and 37.28 -> 38.55 (x0.98 to x1.03, a copy of 3d87fea's
   build x0.99 to x1.02): the control glides cost nothing measurable at rest (c/lib/vital_filter.h). */
#ifndef DAP_DIODE_FILTER_H
#define DAP_DIODE_FILTER_H

#include "../lib/filter_state.h"
#include "../lib/one_pole.h"
#include "../lib/vital_filter.h"

enum {
  DAP_DIODE_FILTER_CUTOFF = 0,
  DAP_DIODE_FILTER_RESONANCE = 1,
  DAP_DIODE_FILTER_DRIVE = 2,
  DAP_DIODE_FILTER_BLEND = 3,
  DAP_DIODE_FILTER_STYLE = 4,
  DAP_DIODE_FILTER_OVERSAMPLING = 5, /* the module's (wasm/filters/diode_filter.c); the core ignores it */
  DAP_DIODE_FILTER_PARAMS = 6
};
#define DAP_DIODE_FILTER_BLOCK 64u
#define DAP_DIODE_FILTER_INCREMENT (1.0f / 64.0f)

typedef struct {
  float cutoff, style;
} dap_diode_filter_params;

enum { DAP_DIODE_RESONANCE, DAP_DIODE_DRIVE, DAP_DIODE_POST, DAP_DIODE_HP_RATIO, DAP_DIODE_HP_AMOUNT, DAP_DIODE_VALUES };

typedef struct {
  dap_lib_lookup lookup; /* SynthFilter's coefficient table, shared */
  float inv_sample_rate;
  dap_diode_filter_params next;
  dap_vital_controls *controls; /* resonance, drive and blend behind their two-stage glide; the module's */
  float target[DAP_DIODE_VALUES], cur[DAP_DIODE_VALUES], delta[DAP_DIODE_VALUES];
  float coefficient, high_pass_feedback_coefficient; /* coefficient: the block's, or the gliding cutoff's */
  float base_ratio;  /* the block's cutoff / rate */
  dap_vital_cutoff cutoff;
  uint32_t block;    /* 64 << stages samples at the core's rate */
  float increment;   /* 1 / block: Vital's 1 / num_samples */
  dap_lib_one_pole high_pass_1, high_pass_2, high_pass_feedback, stage1, stage2, stage3, stage4;
  uint32_t phase, reset;
} dap_diode_filter;

/* The saturations of stage 1 (futils::tanh) and stage 4 (a clamp to +-1). */
DAP_INLINE float dap_diode_filter_clip(float value) { return dap_lib_clamp(value, -1.0f, 1.0f); }

DAP_INLINE void dap_diode_filter_set(dap_diode_filter *s, uint32_t param, float value) {
  dap_diode_filter_params *n = &s->next;
  switch (param) {
    case DAP_DIODE_FILTER_CUTOFF:
      n->cutoff = dap_clamp(value, 12.978272438049316f, 21096.16015625f); /* Vital's notes 8 and 136 */
      break;
    case DAP_DIODE_FILTER_RESONANCE: dap_smooth2_set(&s->controls->resonance, dap_clamp(value, 0.0f, 1.0f)); break;
    case DAP_DIODE_FILTER_DRIVE: dap_smooth2_set(&s->controls->drive, dap_clamp(value, 0.0f, 36.0f)); break;
    case DAP_DIODE_FILTER_BLEND: dap_smooth2_set(&s->controls->blend, dap_clamp(value, 0.0f, 2.0f)); break;
    case DAP_DIODE_FILTER_STYLE: n->style = dap_clamp(value, 0.0f, 1.0f); break;
    default: break;
  }
}

/* DiodeFilter::reset, and the feedback highpass, which Vital's leaves. */
DAP_INLINE void dap_diode_filter_reset(dap_diode_filter *s) {
  dap_lib_one_pole_reset(&s->high_pass_1);
  dap_lib_one_pole_reset(&s->high_pass_feedback);
  dap_lib_one_pole_reset(&s->high_pass_2);
  dap_lib_one_pole_reset(&s->stage1);
  dap_lib_one_pole_reset(&s->stage2);
  dap_lib_one_pole_reset(&s->stage3);
  dap_lib_one_pole_reset(&s->stage4);
  dap_vital_controls_reset(s->controls);
  s->reset = 1;
}

/* lookup: filled by dap_lib_coefficient_lookup_init; its table must outlive the core. */
DAP_INLINE void dap_diode_filter_init(dap_diode_filter *s, float sample_rate, const dap_lib_lookup *lookup,
                                      dap_vital_controls *controls) {
  *s = (dap_diode_filter){ .lookup = *lookup, .inv_sample_rate = 1.0f / sample_rate };
  s->next = (dap_diode_filter_params){ .cutoff = 261.62557983398438f }; /* note 60 */
  s->controls = controls;
  dap_vital_controls_init(controls, sample_rate, 0.5f);
  dap_vital_cutoff_init(&s->cutoff, 60.0f, sample_rate);
  s->block = DAP_DIODE_FILTER_BLOCK;
  s->increment = DAP_DIODE_FILTER_INCREMENT;
  dap_diode_filter_reset(s);
}

/* The core's rate: sample_rate times 2^stages, with a block of 64 << stages samples there. At a block boundary. */
DAP_INLINE void dap_diode_filter_rate(dap_diode_filter *s, float sample_rate, uint32_t stages) {
  float rate = sample_rate * (float)(1u << stages);
  s->inv_sample_rate = 1.0f / rate;
  dap_vital_cutoff_rate(&s->cutoff, rate);
  s->block = DAP_DIODE_FILTER_BLOCK << stages;
  s->increment = 1.0f / (float)s->block;
}

/* DiodeFilter::setupFilter: the targets of the block. */
DAP_INLINE void dap_diode_filter_setup(dap_diode_filter *s, const dap_lib_filter_state *fs) {
  float *t = s->target;
  float resonance_percent = dap_lib_clamp(fs->resonance_percent, 0.0f, 1.0f);
  resonance_percent *= resonance_percent * resonance_percent;
  float resonance = dap_lib_interpolate(0.7f, 17.0f, resonance_percent);
  t[DAP_DIODE_RESONANCE] = resonance;
  t[DAP_DIODE_DRIVE] = (resonance * 0.5f + 1.0f) * fs->drive;
  t[DAP_DIODE_POST] = 1.0f / dap_lib_sqrt(fs->drive);
  float blend_amount = fs->pass_blend * 0.5f;
  if (fs->style == DAP_LIB_FILTER_12DB) {
    t[DAP_DIODE_HP_RATIO] = dap_lib_f_exp2(-1.0f);
    t[DAP_DIODE_HP_AMOUNT] = blend_amount * blend_amount;
  } else {
    t[DAP_DIODE_HP_RATIO] = dap_lib_f_exp2(blend_amount * 8.0f + -9.0f); /* kHighPassRange, kHighPassStart */
    t[DAP_DIODE_HP_AMOUNT] = 1.0f;
  }
}

/* The next 64-sample block's targets, glides and coefficients. */
DAP_INLINE void dap_diode_filter_control(dap_diode_filter *s) {
  const dap_diode_filter_params *p = &s->next;
  dap_vital_controls_next(s->controls);
  dap_lib_filter_state fs;
  dap_lib_filter_state_init(&fs);
  const dap_vital_controls *c = s->controls;
  dap_lib_filter_state_load(&fs, 0.0f, 0, c->resonance.value, c->drive.value, 0.0f, p->style, c->blend.value, 0.5f,
                            0.5f, 0.0f);
  for (int i = 0; i < DAP_DIODE_VALUES; i++) s->cur[i] = s->target[i];
  dap_diode_filter_setup(s, &fs);
  for (int i = 0; i < DAP_DIODE_VALUES; i++) {
    if (s->reset) s->cur[i] = s->target[i];
    s->delta[i] = (s->target[i] - s->cur[i]) * s->increment;
  }
  s->base_ratio = p->cutoff * s->inv_sample_rate;
  s->coefficient = dap_lib_coefficient_lookup(&s->lookup, dap_lib_min(s->base_ratio, 1.0f));
  dap_vital_cutoff_begin_hz(&s->cutoff, p->cutoff, (int)s->reset);
  s->reset = 0;
  /* kHighPassFrequency * (1 / sample rate): the feedback highpass at 20 Hz, looked up per block as in Vital. */
  s->high_pass_feedback_coefficient = dap_lib_coefficient_lookup(&s->lookup, 20.0f * s->inv_sample_rate);
}

/* One sample of a gliding cutoff: the coefficient of the smoothed note, as DiodeFilter::process computes it. In a
   function of its own: JavaScriptCore ran the settled per-sample loop x1.07 (Bun 1.4.3, 1x, mono; 2026-12-06) with
   it inlined, x1.01 in a function of its own; the call costs only while the cutoff moves. */
static inline __attribute__((noinline)) void dap_diode_filter_glide(dap_diode_filter *s) {
  float frequency = dap_lib_min(dap_vital_cutoff_ratio(&s->cutoff, s->base_ratio), 1.0f);
  s->coefficient = dap_lib_coefficient_lookup(&s->lookup, frequency);
}

DAP_INLINE void dap_diode_filter_block(dap_diode_filter *s) {
  dap_diode_filter_control(s);
  dap_lib_one_pole_flush(&s->high_pass_1);
  dap_lib_one_pole_flush(&s->high_pass_2);
  dap_lib_one_pole_flush(&s->high_pass_feedback);
  dap_lib_one_pole_flush(&s->stage1);
  dap_lib_one_pole_flush(&s->stage2);
  dap_lib_one_pole_flush(&s->stage3);
  dap_lib_one_pole_flush(&s->stage4);
}

/* The gains of one sample, shared by every channel of a module. */
typedef struct {
  float coefficient, high_pass_coefficient, high_pass_feedback_mult, high_pass_normalizer, high_pass_mult_stage2;
  float high_pass_amount, drive, resonance, post;
} dap_diode_filter_gains;

/* The glides step one sample; the input highpass's gains follow from its coefficient. */
DAP_INLINE void dap_diode_filter_step(dap_diode_filter *s, dap_diode_filter_gains *g) {
  if (dap_vital_cutoff_moving(&s->cutoff)) dap_diode_filter_glide(s);
  float *c = s->cur;
  for (int i = 0; i < DAP_DIODE_VALUES; i++) c[i] += s->delta[i];
  float coefficient = s->coefficient;
  float high_pass_coefficient = coefficient * c[DAP_DIODE_HP_RATIO];
  float high_pass_coefficient2 = high_pass_coefficient * 2.0f;
  float high_pass_coefficient_squared = high_pass_coefficient * high_pass_coefficient;
  float high_pass_coefficient_diff = high_pass_coefficient_squared - high_pass_coefficient;
  g->coefficient = coefficient;
  g->high_pass_coefficient = high_pass_coefficient;
  g->high_pass_feedback_mult = high_pass_coefficient2 - high_pass_coefficient_squared - 1.0f;
  g->high_pass_normalizer = 1.0f / (high_pass_coefficient_diff + 1.0f);
  g->high_pass_mult_stage2 = -high_pass_coefficient + 1.0f;
  g->high_pass_amount = c[DAP_DIODE_HP_AMOUNT];
  g->drive = c[DAP_DIODE_DRIVE];
  g->resonance = c[DAP_DIODE_RESONANCE];
  g->post = c[DAP_DIODE_POST];
}

/* One sample of DiodeFilter::process: the glides step, then DiodeFilter::tick; the output is stage 4. */
DAP_INLINE float dap_diode_filter_sample(dap_diode_filter *s, float audio_in) {
  dap_diode_filter_gains g;
  dap_diode_filter_step(s, &g);
  float high_pass_feedback = g.high_pass_feedback_mult * s->high_pass_1.filter_state +
                             g.high_pass_mult_stage2 * s->high_pass_2.filter_state;
  float high_pass_input = (audio_in - high_pass_feedback) * g.high_pass_normalizer;
  float high_pass_1_out = dap_lib_one_pole_tick_basic(&s->high_pass_1, high_pass_input, g.high_pass_coefficient);
  float high_pass_2_out = dap_lib_one_pole_tick_basic(&s->high_pass_2, high_pass_1_out, g.high_pass_coefficient);
  float high_pass_out = high_pass_input - high_pass_1_out * 2.0f + high_pass_2_out;
  high_pass_out = dap_lib_interpolate(audio_in, high_pass_out, g.high_pass_amount);

  float filter_state = s->stage4.sat_filter_state;
  float filter_input = (g.drive * high_pass_out - g.resonance * filter_state) * 0.5f;
  float sat_input = dap_lib_f_tanh(filter_input);
  float feedback_input = sat_input + s->stage2.sat_filter_state;
  float feedback =
      dap_lib_one_pole_tick_basic(&s->high_pass_feedback, feedback_input, s->high_pass_feedback_coefficient);
  dap_lib_one_pole_tick(&s->stage1, feedback_input - feedback, g.coefficient, dap_lib_f_tanh);
  dap_lib_one_pole_tick(&s->stage2, (s->stage1.current_state + s->stage3.sat_filter_state) * 0.5f, g.coefficient,
                          dap_lib_pass);
  dap_lib_one_pole_tick(&s->stage3, (s->stage2.current_state + s->stage4.sat_filter_state) * 0.5f, g.coefficient,
                          dap_lib_pass);
  dap_lib_one_pole_tick(&s->stage4, s->stage3.current_state, g.coefficient, dap_diode_filter_clip);
  return s->stage4.current_state * g.post;
}

DAP_INLINE float dap_diode_filter_tick(dap_diode_filter *s, float x) {
  if (s->phase == 0) dap_diode_filter_block(s);
  s->phase = (s->phase + 1u) & (s->block - 1u);
  return dap_diode_filter_sample(s, x);
}

DAP_INLINE void dap_diode_filter_process(dap_diode_filter *s, const float *in, float *out, uint32_t frames) {
  dap_diode_filter st = *s;
  for (uint32_t i = 0; i < frames; i++) out[i] = dap_diode_filter_tick(&st, in[i]);
  *s = st;
}

#ifdef __wasm_simd128__
#include "../lib/simd.h"

/* Up to four channels in the four lanes of one f32x4, as in dap_ladder_filter4 (c/filters/ladder_filter.h): the lanes
   share one scalar core for the glides and coefficients, stepped once per sample (dap_diode_filter_step) and splatted;
   only the audio state is per lane. Lane c computes what dap_diode_filter_sample computes for channel c, operation for
   operation (c/lib/simd.h). The seven one-poles cannot share vectors instead: each needs an output of the one before
   it from the same sample. A group of one lane runs the scalar core s instead (wasm/filters/diode_filter.c).
   VERIFIED: tests/filters/models_simd.test.ts renders 1 to 5 channels with every parameter and style, resets, random
   block splits and a tail through the flush threshold through this path and through the scalar one (the module built
   without -msimd128): equal bit for bit. The recorded-table check of tests/filters/diode_filter.test.ts runs this
   path, two lanes.
   VERIFIED: per scripts/ab.mjs against main's scalar build, 2026-12-04, Apple M5 Max, 40 rounds of 4 s after 20 s of
   warm-up, median ns per sample, Node 26.13.1 / Bun 1.4.3, outputs identical, stereo 28.5 -> 14.5 / 28.9 -> 17.0
   (x0.51 / x0.59), four channels 28.7 -> 7.4 / 29.2 -> 8.6 (x0.26 / x0.29), mono on the scalar core 28.9 -> 28.9 /
   29.2 -> 32.6 (x1.00 / x1.12); mono on one vector lane measured x1.07 to x1.09 in both runtimes (20 to 60 rounds).
   The mono loss under Bun came with where the scalar loop sits, not with its code. VERIFIED: per scripts/ab.mjs, Bun
   1.4.3, mono, 20 rounds, 2026-12-04, against the build without -msimd128, mono inlined into module_process beside
   the inlined vector loops x1.09 to x1.12; mono in a noinline function of its own x1.10, with the vector loops inline
   in module_process or in a noinline function of their own; the same noinline mono function in a module without any
   v128 code x0.99; mono inlined into module_process with the vector code only in a function the run never calls x1.02,
   or in a noinline function x1.00. wasm/filters/diode_filter.c ships the last layout: against the previous one, Bun
   mono 33.6 -> 30.2 (x0.90), four channels 8.52 -> 7.93 (x0.93), stereo x1.01; Node mono x0.99, stereo x1.00, four
   channels x1.02; the module grows from 22.1 to 22.3 KB. UNKNOWN: the mechanism inside JavaScriptCore. HYPOTHESIS:
   JavaScriptCore compiles a function that holds v128 values, and a called function of a module that has any, with
   costs a scalar loop pays (a frame or calling convention for vector registers); falsifier: a profile of the
   generated code of the slow and fast layouts showing the same loop. */
typedef struct {
  dap_diode_filter s; /* parameters, glides and coefficients; its audio state serves a group of one lane */
  dap_lib4_one_pole high_pass_1, high_pass_2, high_pass_feedback, stage1, stage2, stage3, stage4;
} dap_diode_filter4;

/* Lane-wise dap_lib_pass and dap_diode_filter_clip. */
DAP_INLINE dap_f32x4 dap_diode_filter4_pass(dap_f32x4 value) { return value; }
DAP_INLINE dap_f32x4 dap_diode_filter4_clip(dap_f32x4 value) {
  return dap_lib4_clamp(value, dap_lib4_splat(-1.0f), dap_lib4_splat(1.0f));
}

/* As dap_diode_filter_reset. */
DAP_INLINE void dap_diode_filter4_reset(dap_diode_filter4 *v) {
  dap_diode_filter_reset(&v->s);
  dap_lib4_one_pole_reset(&v->high_pass_1);
  dap_lib4_one_pole_reset(&v->high_pass_feedback);
  dap_lib4_one_pole_reset(&v->high_pass_2);
  dap_lib4_one_pole_reset(&v->stage1);
  dap_lib4_one_pole_reset(&v->stage2);
  dap_lib4_one_pole_reset(&v->stage3);
  dap_lib4_one_pole_reset(&v->stage4);
}

DAP_INLINE void dap_diode_filter4_init(dap_diode_filter4 *v, float sample_rate, const dap_lib_lookup *lookup,
                                       dap_vital_controls *controls) {
  dap_diode_filter_init(&v->s, sample_rate, lookup, controls);
  dap_diode_filter4_reset(v);
}

DAP_INLINE void dap_diode_filter4_block(dap_diode_filter4 *v) {
  dap_diode_filter_control(&v->s);
  dap_lib4_one_pole_flush(&v->high_pass_1);
  dap_lib4_one_pole_flush(&v->high_pass_2);
  dap_lib4_one_pole_flush(&v->high_pass_feedback);
  dap_lib4_one_pole_flush(&v->stage1);
  dap_lib4_one_pole_flush(&v->stage2);
  dap_lib4_one_pole_flush(&v->stage3);
  dap_lib4_one_pole_flush(&v->stage4);
}

DAP_INLINE dap_f32x4 dap_diode_filter4_sample(dap_diode_filter4 *v, dap_f32x4 audio_in) {
  dap_diode_filter_gains g;
  dap_diode_filter_step(&v->s, &g);
  dap_f32x4 high_pass_coefficient = dap_lib4_splat(g.high_pass_coefficient);
  dap_f32x4 high_pass_feedback = g.high_pass_feedback_mult * v->high_pass_1.filter_state +
                                 g.high_pass_mult_stage2 * v->high_pass_2.filter_state;
  dap_f32x4 high_pass_input = (audio_in - high_pass_feedback) * g.high_pass_normalizer;
  dap_f32x4 high_pass_1_out = dap_lib4_one_pole_tick_basic(&v->high_pass_1, high_pass_input, high_pass_coefficient);
  dap_f32x4 high_pass_2_out = dap_lib4_one_pole_tick_basic(&v->high_pass_2, high_pass_1_out, high_pass_coefficient);
  dap_f32x4 high_pass_out = high_pass_input - high_pass_1_out * 2.0f + high_pass_2_out;
  high_pass_out = dap_lib4_interpolate(audio_in, high_pass_out, dap_lib4_splat(g.high_pass_amount));

  dap_f32x4 filter_state = v->stage4.sat_filter_state;
  dap_f32x4 filter_input = (g.drive * high_pass_out - g.resonance * filter_state) * 0.5f;
  dap_f32x4 sat_input = dap_lib4_f_tanh(filter_input);
  dap_f32x4 feedback_input = sat_input + v->stage2.sat_filter_state;
  dap_f32x4 feedback = dap_lib4_one_pole_tick_basic(&v->high_pass_feedback, feedback_input,
                                                      dap_lib4_splat(v->s.high_pass_feedback_coefficient));
  dap_f32x4 coefficient = dap_lib4_splat(g.coefficient);
  dap_lib4_one_pole_tick(&v->stage1, feedback_input - feedback, coefficient, dap_lib4_f_tanh);
  dap_lib4_one_pole_tick(&v->stage2, (v->stage1.current_state + v->stage3.sat_filter_state) * 0.5f, coefficient,
                           dap_diode_filter4_pass);
  dap_lib4_one_pole_tick(&v->stage3, (v->stage2.current_state + v->stage4.sat_filter_state) * 0.5f, coefficient,
                           dap_diode_filter4_pass);
  dap_lib4_one_pole_tick(&v->stage4, v->stage3.current_state, coefficient, dap_diode_filter4_clip);
  return v->stage4.current_state * g.post;
}

/* Channel c < lanes reads in[c] and writes out[c]; the lanes above run on silence and stay 0. Callers pass lanes as a
   constant, so the per-sample lane selection folds away. */
DAP_INLINE void dap_diode_filter4_process(dap_diode_filter4 *v, const float *const *in, float *const *out,
                                          uint32_t lanes, uint32_t frames) {
  dap_diode_filter4 st = *v;
  for (uint32_t i = 0; i < frames; i++) {
    if (st.s.phase == 0) dap_diode_filter4_block(&st);
    st.s.phase = (st.s.phase + 1u) & (st.s.block - 1u);
    dap_f32x4 x = dap_lib4_make(in[0][i], lanes > 1 ? in[1][i] : 0.0f, lanes > 2 ? in[2][i] : 0.0f,
                                  lanes > 3 ? in[3][i] : 0.0f);
    dap_f32x4 y = dap_diode_filter4_sample(&st, x);
    out[0][i] = dap_lib4_lane(y, 0);
    if (lanes > 1) out[1][i] = dap_lib4_lane(y, 1);
    if (lanes > 2) out[2][i] = dap_lib4_lane(y, 2);
    if (lanes > 3) out[3][i] = dap_lib4_lane(y, 3);
  }
  *v = st;
}
#endif

#endif
