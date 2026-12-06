/* Vital's "dirty" filter, ported from Vital (vendor/vital/src/synthesis/filters/dirty_filter.cpp and dirty_filter.h,
   DirtyFilter, Copyright 2013-2019 Matt Tytel, GPL-3.0-or-later). Two trapezoidal one-pole stages
   (c/lib/one_pole.h) give low, band and high outputs that Vital's pass blend mixes; the mix drives a resonant loop
   of two more one-poles whose states saturate with Vital's quick tanh, and the loop input itself passes Vital's
   rational tanh. Resonance raises the loop gain and, through a normalizer, lowers the level into the filter, so the
   filter distorts more as it resonates. The 24 dB, notch and dual styles put two unresonant stages in front.

   Parameters (units of the spec, src/filters/dirty_filter.ts):
   - cutoff, Hz [12.978, 21096.16], default 261.63. Vital takes a MIDI note and computes Hz = 8.1757989156 *
     2^(note / 12); the one-pole gain tan(w / (w + 1)), w = pi min(Hz / sample rate, 1), comes from SynthFilter's
     2,048-point table (c/lib/filter_state.h). The port takes the Hz itself, so Hz values Vital computes from a note
     give Vital's frequency ratio bit for bit.
   - resonance, [0, 1]: loop feedback 0.1 to 2.15 along sqrt(resonance) (tuned down near Nyquist), plus
     0.05 drive dB / 36.
   - drive, dB [0, 36]: with drive gain d = 2^(dB / 6.02), the loop is driven by 2 d - 1, scaled down by
     1 + feedback^2 / 2 where the style asks for it. The output is the loop input over 1.4, without other gain.
   - blend, [0, 2]: Vital's pass blend, 0 lowpass, 1 bandpass, 2 highpass for 12 and 24 dB.
   - style, [0, 4] (integer part): 12 dB, 24 dB, notch swap, dual notch band, band peak notch.
   VERIFIED: the ranges and defaults are Vital's filter parameters in vendor/vital/src/common/synth_parameters.cpp
   (filter_parameter_list; all linear, so FilterModule passes the stored values on unscaled): filter_N_cutoff 8 to 136
   notes, default 60 (12.978, 21096.16 and 261.63 Hz, utils::midiNoteToFrequency in float), filter_N_resonance 0 to 1,
   default 0.5, filter_N_blend 0 to 2, default 0, filter_N_style default 0 (0 to 9 for all models; this model reads 0 to
   4). The drive range stays wider than filter_N_drive's 0 to 20 dB (default 0), explicitly: SynthFilter's
   FilterState::loadSettings clamps the drive to [0, 36] dB (kMinDriveGain, kMaxDriveGain) and scales it over that span,
   and modulation adds to the stored value unclamped (cr::VariableAdd).

   Control rate, resets and the design choice are those of svf_filter (c/filters/svf_filter.h): resonance, drive and
   blend behind a two-stage glide of 10 ms (the blend 20 ms) stepped once per block, which deviates from Vital during a
   change to remove its click (c/lib/vital_filter.h), Vital's glide of resonance, drive, drive boost, drive blend and
   the pass amounts across each 64-sample block counted from the stream start, from one point of that glide to the next,
   the cutoff gliding from the boundary as Vital's FilterModule smooths it (5 Hz in MIDI notes, the coefficient per
   sample; c/lib/vital_filter.h), a reset that clears the state at its sample and makes the next boundary jump to the
   parameters, and the `oversampling` parameter (1x, 2x default, 4x: the core between IIR halfbands, its glides over the
   same audio time). Two of Vital's quirks are kept: the dual style's drive multiplier does not glide (Vital never steps
   it), and the unresonant front stages run without feedback (they read a saturated state their tickBasic never writes).

   VERIFIED: per tests/filters/dirty_filter.test.ts, with Vital's recorded coefficient table written into a test build,
   the port equals Vital's output bit for bit on all five styles, parameter glides, a reset and a self-oscillating
   impulse response. The shipped table, filled with musl's tanf, differs from Apple's (the recording's) by 1 ULP on 258
   of 2,052 entries; a cutoff that leans on one of them gave 1.7e-6 at worst (the saturating loop amplifies it), the
   other cases 0.
   VERIFIED: per the same test, the 12 and 24 dB lowpasses fall 12 and 24 dB per octave within 1 dB from 2 to 4 kHz at
   a 500 Hz cutoff.
   VERIFIED (2026-12-06): at oversampling 1x the module renders bit for bit what 5c848f2 renders: the defaults and every
   parameter held at four non-default values (each style), 1, 2 and 5 channels, 6,000 frames of noise, no events
   (Object.is per sample, 69 renders). The default is 2x (plan decision 2), which changes the output; the recorded tests
   run at 1x.
   VERIFIED (2026-12-06, tests/click.ts' jumpScores, the worst jump and turn of tests/clicks.test.ts' six changes at the
   defaults (2x); 3d87fea -> now): resonance 5.74, 1.02 -> 1.07, 1.00; blend 4.94, 1.18 -> 1.12, 1.04; drive 1.02, 1.00
   -> 1.00, 1.00; the cutoff 1.22, 3.22 as before (a resonant sweep across the test tone, c/lib/vital_filter.h).
   tests/filters/dirty_filter.test.ts holds every change of resonance, drive and blend below 3, jump and turn, and the
   cutoff's jumps, at 1x, 2x and 4x.
   VERIFIED (2026-12-06): with no events the module renders bit for bit what 3d87fea renders: the defaults, every
   parameter held at four non-default values and at each style and factor, and the continuous ones at 60% of their range
   together at each factor in styles 0 and 1, 1, 2 and 5 channels, 6,000 frames of noise (Object.is per sample, 87
   renders).
   VERIFIED (2026-12-06, the plan's aliasing figure: a 5000.2 / 999.8 Hz sine at 0.5, cutoff 18 kHz, power outside the
   harmonics over the fundamental, 1x (= 5c848f2), 2x, 4x): drive 18 dB -21.0 / -47.2, -56.5 / -126.5, -84.3 / -133.5;
   drive 0 -40.8 / -131.7, -107.7 / -132.8, -112.2 / -132.4.
   VERIFIED (2026-12-06, scripts/ab.mjs against 5c848f2's build, Apple M5 Max, 30 to 40 interleaved rounds of 1 s,
   median ns per sample, Node 26.13.1 / Bun 1.4.3): at 1x, stereo 14.41 -> 14.78 / 15.92 -> 14.73, mono 27.32 -> 28.24 /
   28.72 -> 29.49 (40 rounds); stereo 2x 32.08 / 37.80, 4x 61.24 / 75.23 (30 rounds, against 13.5 / 15.7 for 5c848f2 in
   the same runs). A cutoff that keeps gliding (a jump every 50 ms) costs 16.3 / 14.9 against 13.8 / 13.6 held at 1x.
   VERIFIED (2026-12-06, the same A/B against 3d87fea's build under other agents' load, 40 rounds, stereo at 2x, two
   runs): 32.37 -> 32.16 and 34.24 -> 34.38 / 33.17 -> 33.84 and 33.73 -> 34.79 (x0.99 to x1.03, a copy of 3d87fea's
   build x1.00 to x1.01): the control glides cost nothing measurable at rest (c/lib/vital_filter.h). */
#ifndef DAP_DIRTY_FILTER_H
#define DAP_DIRTY_FILTER_H

#include "../lib/filter_state.h"
#include "../lib/one_pole.h"
#include "../lib/vital_filter.h"

enum {
  DAP_DIRTY_FILTER_CUTOFF = 0,
  DAP_DIRTY_FILTER_RESONANCE = 1,
  DAP_DIRTY_FILTER_DRIVE = 2,
  DAP_DIRTY_FILTER_BLEND = 3,
  DAP_DIRTY_FILTER_STYLE = 4,
  DAP_DIRTY_FILTER_OVERSAMPLING = 5, /* the module's (wasm/filters/dirty_filter.c); the core ignores it */
  DAP_DIRTY_FILTER_PARAMS = 6
};
#define DAP_DIRTY_FILTER_BLOCK 64u
#define DAP_DIRTY_FILTER_INCREMENT (1.0f / 64.0f)
#define DAP_DIRTY_FILTER_SATURATION_BOOST 1.4f

typedef struct {
  float cutoff, style;
} dap_dirty_filter_params;

enum {
  DAP_DIRTY_RESONANCE, DAP_DIRTY_DRIVE, DAP_DIRTY_DRIVE_BOOST, DAP_DIRTY_DRIVE_BLEND, DAP_DIRTY_DRIVE_MULT,
  DAP_DIRTY_LOW, DAP_DIRTY_BAND, DAP_DIRTY_HIGH, DAP_DIRTY_VALUES
};

typedef struct {
  dap_lib_lookup lookup; /* SynthFilter's coefficient table, shared */
  float inv_sample_rate;
  dap_dirty_filter_params next;
  dap_vital_controls *controls; /* resonance, drive and blend behind their two-stage glide; the module's */
  float target[DAP_DIRTY_VALUES], cur[DAP_DIRTY_VALUES], delta[DAP_DIRTY_VALUES];
  int32_t style;
  float coefficient; /* this sample's: the block's, or the gliding cutoff's */
  float base_ratio;  /* the block's cutoff / rate */
  dap_vital_cutoff cutoff;
  uint32_t block;    /* 64 << stages samples at the core's rate */
  float increment;   /* 1 / block: Vital's 1 / num_samples */
  dap_lib_one_pole pre_stage1, pre_stage2, stage1, stage2, stage3, stage4;
  uint32_t phase, reset;
} dap_dirty_filter;

DAP_INLINE void dap_dirty_filter_set(dap_dirty_filter *s, uint32_t param, float value) {
  dap_dirty_filter_params *n = &s->next;
  switch (param) {
    case DAP_DIRTY_FILTER_CUTOFF:
      n->cutoff = dap_clamp(value, 12.978272438049316f, 21096.16015625f); /* Vital's notes 8 and 136 */
      break;
    case DAP_DIRTY_FILTER_RESONANCE: dap_smooth2_set(&s->controls->resonance, dap_clamp(value, 0.0f, 1.0f)); break;
    case DAP_DIRTY_FILTER_DRIVE: dap_smooth2_set(&s->controls->drive, dap_clamp(value, 0.0f, 36.0f)); break;
    case DAP_DIRTY_FILTER_BLEND: dap_smooth2_set(&s->controls->blend, dap_clamp(value, 0.0f, 2.0f)); break;
    case DAP_DIRTY_FILTER_STYLE: n->style = dap_clamp(value, 0.0f, 4.0f); break;
    default: break;
  }
}

DAP_INLINE void dap_dirty_filter_reset(dap_dirty_filter *s) {
  dap_lib_one_pole_reset(&s->pre_stage1);
  dap_lib_one_pole_reset(&s->pre_stage2);
  dap_lib_one_pole_reset(&s->stage1);
  dap_lib_one_pole_reset(&s->stage2);
  dap_lib_one_pole_reset(&s->stage3);
  dap_lib_one_pole_reset(&s->stage4);
  dap_vital_controls_reset(s->controls);
  s->reset = 1;
}

/* lookup: filled by dap_lib_coefficient_lookup_init; its table must outlive the core. */
DAP_INLINE void dap_dirty_filter_init(dap_dirty_filter *s, float sample_rate, const dap_lib_lookup *lookup,
                                      dap_vital_controls *controls) {
  *s = (dap_dirty_filter){ .lookup = *lookup, .inv_sample_rate = 1.0f / sample_rate };
  s->next = (dap_dirty_filter_params){ .cutoff = 261.62557983398438f }; /* note 60 */
  s->controls = controls;
  dap_vital_controls_init(controls, sample_rate, 0.5f);
  dap_vital_cutoff_init(&s->cutoff, 60.0f, sample_rate);
  s->block = DAP_DIRTY_FILTER_BLOCK;
  s->increment = DAP_DIRTY_FILTER_INCREMENT;
  dap_dirty_filter_reset(s);
}

/* The core's rate: sample_rate times 2^stages, with a block of 64 << stages samples there. At a block boundary. */
DAP_INLINE void dap_dirty_filter_rate(dap_dirty_filter *s, float sample_rate, uint32_t stages) {
  float rate = sample_rate * (float)(1u << stages);
  s->inv_sample_rate = 1.0f / rate;
  dap_vital_cutoff_rate(&s->cutoff, rate);
  s->block = DAP_DIRTY_FILTER_BLOCK << stages;
  s->increment = 1.0f / (float)s->block;
}

/* DirtyFilter::setupFilter: the targets of the block (its coefficient_ only feeds Vital's display). */
DAP_INLINE void dap_dirty_filter_setup(dap_dirty_filter *s, const dap_lib_filter_state *fs) {
  float *t = s->target;
  t[DAP_DIRTY_RESONANCE] = dap_lib_sqrt(dap_lib_clamp(fs->resonance_percent, 0.0f, 1.0f));
  t[DAP_DIRTY_DRIVE] = (fs->drive - 1.0f) * 2.0f + 1.0f;
  t[DAP_DIRTY_DRIVE_BOOST] = fs->drive_percent * 0.05f; /* kDriveResonanceBoost */
  float drive_blend = 1.0f, drive_mult = 1.0f, low, band, high;
  float blend = dap_lib_clamp(fs->pass_blend - 1.0f, -1.0f, 1.0f);
  if (fs->style == DAP_LIB_FILTER_DUAL_NOTCH_BAND) {
    float t2 = blend * 0.5f + 0.5f;
    drive_blend = dap_lib_min(-blend + 1.0f, 1.0f);
    drive_mult = -t2 + 2.0f;
    low = t2, band = 0.0f, high = 1.0f;
  } else if (fs->style == DAP_LIB_FILTER_NOTCH_PASS_SWAP) {
    drive_blend = fabsf(blend);
    low = dap_lib_min(-blend + 1.0f, 1.0f), band = 0.0f, high = dap_lib_min(blend + 1.0f, 1.0f);
  } else if (fs->style == DAP_LIB_FILTER_BAND_PEAK_NOTCH) {
    drive_blend = dap_lib_min(-blend + 1.0f, 1.0f);
    float drive_inv_t = -drive_blend + 1.0f;
    float mult = dap_lib_sqrt((drive_inv_t * drive_inv_t) * 0.5f + 0.5f);
    float peak_band_value = -dap_lib_max(-blend, 0.0f);
    low = mult * (peak_band_value + 1.0f);
    band = mult * (peak_band_value - blend + 1.0f) * 2.0f;
    high = low;
  } else {
    band = dap_lib_sqrt(-blend * blend + 1.0f);
    low = blend < 0.0f ? -blend : 0.0f;
    high = blend < 0.0f ? 0.0f : blend;
  }
  t[DAP_DIRTY_DRIVE_BLEND] = drive_blend, t[DAP_DIRTY_DRIVE_MULT] = drive_mult;
  t[DAP_DIRTY_LOW] = low, t[DAP_DIRTY_BAND] = band, t[DAP_DIRTY_HIGH] = high;
  s->style = fs->style;
}

/* The next 64-sample block's targets, glides and coefficient. */
DAP_INLINE void dap_dirty_filter_control(dap_dirty_filter *s) {
  const dap_dirty_filter_params *p = &s->next;
  dap_vital_controls_next(s->controls);
  dap_lib_filter_state fs;
  dap_lib_filter_state_init(&fs);
  const dap_vital_controls *c = s->controls;
  dap_lib_filter_state_load(&fs, 0.0f, 0, c->resonance.value, c->drive.value, 0.0f, p->style, c->blend.value, 0.5f,
                            0.5f, 0.0f);
  for (int i = 0; i < DAP_DIRTY_VALUES; i++) s->cur[i] = s->target[i];
  dap_dirty_filter_setup(s, &fs);
  for (int i = 0; i < DAP_DIRTY_VALUES; i++) {
    if (s->reset) s->cur[i] = s->target[i];
    s->delta[i] = (s->target[i] - s->cur[i]) * s->increment;
  }
  s->base_ratio = p->cutoff * s->inv_sample_rate;
  s->coefficient = dap_lib_coefficient_lookup(&s->lookup, dap_lib_min(s->base_ratio, 1.0f));
  dap_vital_cutoff_begin_hz(&s->cutoff, p->cutoff, (int)s->reset);
  s->reset = 0;
}

/* One sample of a gliding cutoff: the coefficient of the smoothed note, as DirtyFilter's process loops compute it.
   In a function of its own: JavaScriptCore ran the settled per-sample loop x1.09 to x1.12 (Bun 1.4.3, 1x, mono and
   stereo; 2026-12-06) with it inlined, x0.98 to x0.95 in a function of its own; the call costs only while the
   cutoff moves. */
static inline __attribute__((noinline)) void dap_dirty_filter_glide(dap_dirty_filter *s) {
  float frequency = dap_lib_min(dap_vital_cutoff_ratio(&s->cutoff, s->base_ratio), 1.0f);
  s->coefficient = dap_lib_coefficient_lookup(&s->lookup, frequency);
}

DAP_INLINE void dap_dirty_filter_block(dap_dirty_filter *s) {
  dap_dirty_filter_control(s);
  dap_lib_one_pole_flush(&s->pre_stage1);
  dap_lib_one_pole_flush(&s->pre_stage2);
  dap_lib_one_pole_flush(&s->stage1);
  dap_lib_one_pole_flush(&s->stage2);
  dap_lib_one_pole_flush(&s->stage3);
  dap_lib_one_pole_flush(&s->stage4);
}

/* The gains of one sample, shared by every channel of a module. pre_feedback and pre_normalizer belong to the front
   stages (not in style 12 dB); band is 0 in the dual style. */
typedef struct {
  float coefficient, resonance, drive, feed_mult, normalizer, pre_feedback, pre_normalizer, low, band, high;
} dap_dirty_filter_gains;

/* The glides step one sample and the gains of Vital's process12, process24 or processDual loop body follow. */
DAP_INLINE void dap_dirty_filter_step(dap_dirty_filter *s, dap_dirty_filter_gains *g) {
  if (dap_vital_cutoff_moving(&s->cutoff)) dap_dirty_filter_glide(s);
  float *c = s->cur;
  const float *d = s->delta;
  int32_t style = s->style;
  c[DAP_DIRTY_DRIVE_BOOST] += d[DAP_DIRTY_DRIVE_BOOST];
  c[DAP_DIRTY_RESONANCE] += d[DAP_DIRTY_RESONANCE];
  float coefficient = s->coefficient;
  float coefficient_squared = coefficient * coefficient;
  float coefficient2 = coefficient * 2.0f;
  /* tuneResonance(resonance, coefficient2) */
  float tuned = c[DAP_DIRTY_RESONANCE] / dap_lib_max(1.0f, coefficient2 * 0.25f + 0.97f);
  float resonance_in = dap_lib_clamp(tuned, 0.0f, 1.0f);
  float resonance = dap_lib_interpolate(0.1f, 2.15f, resonance_in) + c[DAP_DIRTY_DRIVE_BOOST];
  float resonance_squared = resonance * resonance;
  g->coefficient = coefficient;
  g->resonance = resonance;
  g->normalizer = DAP_DIRTY_FILTER_SATURATION_BOOST / (resonance_squared + 1.0f);
  c[DAP_DIRTY_DRIVE] += d[DAP_DIRTY_DRIVE];
  c[DAP_DIRTY_DRIVE_BLEND] += d[DAP_DIRTY_DRIVE_BLEND];
  float scaled_drive = dap_lib_max(0.1f, c[DAP_DIRTY_DRIVE]) / (resonance_squared * 0.5f + 1.0f); /* kMinDrive */
  c[DAP_DIRTY_LOW] += d[DAP_DIRTY_LOW];
  c[DAP_DIRTY_HIGH] += d[DAP_DIRTY_HIGH];
  g->low = c[DAP_DIRTY_LOW], g->high = c[DAP_DIRTY_HIGH];
  if (style == DAP_LIB_FILTER_12DB) {
    float compute = -resonance * (coefficient - coefficient_squared) + 1.0f;
    g->feed_mult = 1.0f / (compute * (coefficient + 1.0f));
    g->drive = dap_lib_interpolate(c[DAP_DIRTY_DRIVE], scaled_drive, c[DAP_DIRTY_DRIVE_BLEND]);
    c[DAP_DIRTY_BAND] += d[DAP_DIRTY_BAND];
    g->band = c[DAP_DIRTY_BAND];
    g->pre_feedback = g->pre_normalizer = 0.0f;
    return;
  }
  float coefficient_diff = coefficient_squared - coefficient;
  float compute = resonance * coefficient_diff + 1.0f;
  g->feed_mult = 1.0f / (compute * (coefficient + 1.0f));
  g->pre_feedback = coefficient2 - coefficient_squared - 1.0f;
  g->pre_normalizer = 1.0f / (coefficient_diff * 1.0f + 1.0f); /* kFlatResonance */
  if (style == DAP_LIB_FILTER_DUAL_NOTCH_BAND) {
    /* Vital never steps current_drive_mult: it stays at the previous block's target. */
    g->drive = dap_lib_interpolate(c[DAP_DIRTY_DRIVE], scaled_drive * c[DAP_DIRTY_DRIVE_MULT],
                                     c[DAP_DIRTY_DRIVE_BLEND]);
    g->band = 0.0f;
    return;
  }
  g->drive = dap_lib_interpolate(c[DAP_DIRTY_DRIVE], scaled_drive, c[DAP_DIRTY_DRIVE_BLEND]);
  c[DAP_DIRTY_BAND] += d[DAP_DIRTY_BAND];
  g->band = c[DAP_DIRTY_BAND];
}

/* DirtyFilter::tick: the pass mix and the saturating resonant loop. */
DAP_INLINE float dap_dirty_filter_loop(dap_dirty_filter *s, float audio_in, const dap_dirty_filter_gains *g) {
  float coefficient = g->coefficient;
  float stage1_in = g->normalizer * audio_in;
  float stage1_out = dap_lib_one_pole_tick_basic(&s->stage1, stage1_in, coefficient);
  float stage2_out = dap_lib_one_pole_tick_basic(&s->stage2, stage1_out, coefficient);
  float band_pass = stage1_out - stage2_out;
  float high_pass = stage1_in - stage1_out - band_pass;
  float pass_output = dap_lib_mul_add(dap_lib_mul_add(g->low * stage2_out, g->band, band_pass), g->high, high_pass);
  float feedback = s->stage4.sat_filter_state +
                   dap_lib_mul_add(pass_output, coefficient, pass_output - s->stage3.sat_filter_state);
  float loop_input = dap_lib_f_tanh(dap_lib_mul_add(g->drive * pass_output, g->resonance, g->feed_mult * feedback));
  float stage3_out = dap_lib_one_pole_tick(&s->stage3, loop_input, coefficient, dap_lib_f_quick_tanh);
  float stage4_in = loop_input - stage3_out;
  dap_lib_one_pole_tick(&s->stage4, stage4_in, coefficient, dap_lib_f_quick_tanh);
  return loop_input * (1.0f / DAP_DIRTY_FILTER_SATURATION_BOOST);
}

/* The unresonant front stages of tick24 and tickDual. Their feedback reads the saturated states, which tickBasic
   leaves at 0, as in Vital. Returns the stage-2 output and sets the band and high outputs. */
DAP_INLINE float dap_dirty_filter_front(dap_dirty_filter *s, float audio_in, const dap_dirty_filter_gains *g,
                                        float *band_pass, float *high_pass) {
  float coefficient = g->coefficient;
  float mult_stage2 = -coefficient + 1.0f;
  float feedback = g->pre_feedback * s->pre_stage1.sat_filter_state + mult_stage2 * s->pre_stage2.sat_filter_state;
  feedback *= 1.0f; /* kFlatResonance */
  float stage1_input = (audio_in - feedback) * g->pre_normalizer;
  float stage1_out = dap_lib_one_pole_tick_basic(&s->pre_stage1, stage1_input, coefficient);
  float stage2_out = dap_lib_one_pole_tick_basic(&s->pre_stage2, stage1_out, coefficient);
  *band_pass = stage1_out - stage2_out;
  *high_pass = stage1_input - stage1_out - *band_pass;
  return stage2_out;
}

/* One sample of Vital's process12, process24 or processDual loop body. */
DAP_INLINE float dap_dirty_filter_sample(dap_dirty_filter *s, float audio_in) {
  dap_dirty_filter_gains g;
  dap_dirty_filter_step(s, &g);
  if (s->style == DAP_LIB_FILTER_12DB) return dap_dirty_filter_loop(s, audio_in, &g);
  float band_pass, high_pass;
  float stage2_out = dap_dirty_filter_front(s, audio_in, &g, &band_pass, &high_pass);
  float pre_out = s->style == DAP_LIB_FILTER_DUAL_NOTCH_BAND
                      ? g.low * high_pass + g.high * stage2_out
                      : g.band * band_pass + g.high * high_pass + g.low * stage2_out;
  return dap_dirty_filter_loop(s, pre_out, &g);
}

DAP_INLINE float dap_dirty_filter_tick(dap_dirty_filter *s, float x) {
  if (s->phase == 0) dap_dirty_filter_block(s);
  s->phase = (s->phase + 1u) & (s->block - 1u);
  return dap_dirty_filter_sample(s, x);
}

DAP_INLINE void dap_dirty_filter_process(dap_dirty_filter *s, const float *in, float *out, uint32_t frames) {
  dap_dirty_filter st = *s;
  for (uint32_t i = 0; i < frames; i++) out[i] = dap_dirty_filter_tick(&st, in[i]);
  *s = st;
}

#ifdef __wasm_simd128__
#include "../lib/simd.h"

/* Up to four channels in the four lanes of one f32x4, as in dap_ladder_filter4 (c/filters/ladder_filter.h): the lanes
   share one scalar core for the glides, the style and the coefficient, stepped once per sample (dap_dirty_filter_step)
   and splatted; only the audio state is per lane. Lane c computes what dap_dirty_filter_sample computes for channel c,
   operation for operation (c/lib/simd.h). The six one-poles cannot share vectors instead: each needs an output of
   the one before it from the same sample. A group of one lane runs the scalar core s instead
   (wasm/filters/dirty_filter.c).
   VERIFIED: tests/filters/models_simd.test.ts renders 1 to 5 channels with every parameter and style, resets, random
   block splits and a tail through the flush threshold through this path and through the scalar one (the module built
   without -msimd128): equal bit for bit. The recorded-table check of tests/filters/dirty_filter.test.ts runs this
   path, two lanes.
   VERIFIED (scripts/ab.mjs against main's scalar build, 2026-12-04, Apple M5 Max, 40 rounds of 4 s after 20 s of
   warm-up, median ns per sample, Node 26.13.1 / Bun 1.4.3, outputs identical): stereo 26.6 -> 13.1 / 26.4 -> 14.9
   (x0.49 / x0.56), four channels 26.6 -> 6.6 / 26.4 -> 6.9 (x0.25 / x0.26), mono on the scalar core 26.8 -> 26.3 /
   26.4 -> 26.1 (x0.98 / x0.99); mono on one vector lane measured x0.98 to x1.00 / x1.09 to x1.11 (20 to 60
   rounds). */
typedef struct {
  dap_dirty_filter s; /* parameters, glides, style and coefficient; its audio state serves a group of one lane */
  dap_lib4_one_pole pre_stage1, pre_stage2, stage1, stage2, stage3, stage4;
} dap_dirty_filter4;

DAP_INLINE void dap_dirty_filter4_reset(dap_dirty_filter4 *v) {
  dap_dirty_filter_reset(&v->s);
  dap_lib4_one_pole_reset(&v->pre_stage1);
  dap_lib4_one_pole_reset(&v->pre_stage2);
  dap_lib4_one_pole_reset(&v->stage1);
  dap_lib4_one_pole_reset(&v->stage2);
  dap_lib4_one_pole_reset(&v->stage3);
  dap_lib4_one_pole_reset(&v->stage4);
}

DAP_INLINE void dap_dirty_filter4_init(dap_dirty_filter4 *v, float sample_rate, const dap_lib_lookup *lookup,
                                       dap_vital_controls *controls) {
  dap_dirty_filter_init(&v->s, sample_rate, lookup, controls);
  dap_dirty_filter4_reset(v);
}

DAP_INLINE void dap_dirty_filter4_block(dap_dirty_filter4 *v) {
  dap_dirty_filter_control(&v->s);
  dap_lib4_one_pole_flush(&v->pre_stage1);
  dap_lib4_one_pole_flush(&v->pre_stage2);
  dap_lib4_one_pole_flush(&v->stage1);
  dap_lib4_one_pole_flush(&v->stage2);
  dap_lib4_one_pole_flush(&v->stage3);
  dap_lib4_one_pole_flush(&v->stage4);
}

DAP_INLINE dap_f32x4 dap_dirty_filter4_loop(dap_dirty_filter4 *v, dap_f32x4 audio_in, const dap_dirty_filter_gains *g) {
  dap_f32x4 coefficient = dap_lib4_splat(g->coefficient);
  dap_f32x4 stage1_in = g->normalizer * audio_in;
  dap_f32x4 stage1_out = dap_lib4_one_pole_tick_basic(&v->stage1, stage1_in, coefficient);
  dap_f32x4 stage2_out = dap_lib4_one_pole_tick_basic(&v->stage2, stage1_out, coefficient);
  dap_f32x4 band_pass = stage1_out - stage2_out;
  dap_f32x4 high_pass = stage1_in - stage1_out - band_pass;
  dap_f32x4 band_low = dap_lib4_mul_add(g->low * stage2_out, dap_lib4_splat(g->band), band_pass);
  dap_f32x4 pass_output = dap_lib4_mul_add(band_low, dap_lib4_splat(g->high), high_pass);
  dap_f32x4 feedback = v->stage4.sat_filter_state +
                       dap_lib4_mul_add(pass_output, coefficient, pass_output - v->stage3.sat_filter_state);
  dap_f32x4 loop_input = dap_lib4_f_tanh(
      dap_lib4_mul_add(g->drive * pass_output, dap_lib4_splat(g->resonance), g->feed_mult * feedback));
  dap_f32x4 stage3_out = dap_lib4_one_pole_tick(&v->stage3, loop_input, coefficient, dap_lib4_f_quick_tanh);
  dap_f32x4 stage4_in = loop_input - stage3_out;
  dap_lib4_one_pole_tick(&v->stage4, stage4_in, coefficient, dap_lib4_f_quick_tanh);
  return loop_input * (1.0f / DAP_DIRTY_FILTER_SATURATION_BOOST);
}

DAP_INLINE dap_f32x4 dap_dirty_filter4_front(dap_dirty_filter4 *v, dap_f32x4 audio_in, const dap_dirty_filter_gains *g,
                                             dap_f32x4 *band_pass, dap_f32x4 *high_pass) {
  dap_f32x4 coefficient = dap_lib4_splat(g->coefficient);
  float mult_stage2 = -g->coefficient + 1.0f;
  dap_f32x4 feedback = g->pre_feedback * v->pre_stage1.sat_filter_state + mult_stage2 * v->pre_stage2.sat_filter_state;
  feedback *= 1.0f; /* kFlatResonance */
  dap_f32x4 stage1_input = (audio_in - feedback) * g->pre_normalizer;
  dap_f32x4 stage1_out = dap_lib4_one_pole_tick_basic(&v->pre_stage1, stage1_input, coefficient);
  dap_f32x4 stage2_out = dap_lib4_one_pole_tick_basic(&v->pre_stage2, stage1_out, coefficient);
  *band_pass = stage1_out - stage2_out;
  *high_pass = stage1_input - stage1_out - *band_pass;
  return stage2_out;
}

DAP_INLINE dap_f32x4 dap_dirty_filter4_sample(dap_dirty_filter4 *v, dap_f32x4 audio_in) {
  dap_dirty_filter_gains g;
  dap_dirty_filter_step(&v->s, &g);
  if (v->s.style == DAP_LIB_FILTER_12DB) return dap_dirty_filter4_loop(v, audio_in, &g);
  dap_f32x4 band_pass, high_pass;
  dap_f32x4 stage2_out = dap_dirty_filter4_front(v, audio_in, &g, &band_pass, &high_pass);
  dap_f32x4 pre_out = v->s.style == DAP_LIB_FILTER_DUAL_NOTCH_BAND
                          ? g.low * high_pass + g.high * stage2_out
                          : g.band * band_pass + g.high * high_pass + g.low * stage2_out;
  return dap_dirty_filter4_loop(v, pre_out, &g);
}

/* Channel c < lanes reads in[c] and writes out[c]; the lanes above run on silence and stay 0. Callers pass lanes as a
   constant, so the per-sample lane selection folds away. */
DAP_INLINE void dap_dirty_filter4_process(dap_dirty_filter4 *v, const float *const *in, float *const *out,
                                          uint32_t lanes, uint32_t frames) {
  dap_dirty_filter4 st = *v;
  for (uint32_t i = 0; i < frames; i++) {
    if (st.s.phase == 0) dap_dirty_filter4_block(&st);
    st.s.phase = (st.s.phase + 1u) & (st.s.block - 1u);
    dap_f32x4 x = dap_lib4_make(in[0][i], lanes > 1 ? in[1][i] : 0.0f, lanes > 2 ? in[2][i] : 0.0f,
                                  lanes > 3 ? in[3][i] : 0.0f);
    dap_f32x4 y = dap_dirty_filter4_sample(&st, x);
    out[0][i] = dap_lib4_lane(y, 0);
    if (lanes > 1) out[1][i] = dap_lib4_lane(y, 1);
    if (lanes > 2) out[2][i] = dap_lib4_lane(y, 2);
    if (lanes > 3) out[3][i] = dap_lib4_lane(y, 3);
  }
  *v = st;
}
#endif

#endif
