/* Vital's "dirty" filter, ported from Vital (vendor/vital/src/synthesis/filters/dirty_filter.cpp and dirty_filter.h,
   DirtyFilter, Copyright 2013-2019 Matt Tytel, GPL-3.0-or-later). Two trapezoidal one-pole stages
   (c/vital/one_pole.h) give low, band and high outputs that Vital's pass blend mixes; the mix drives a resonant loop
   of two more one-poles whose states saturate with Vital's quick tanh, and the loop input itself passes Vital's
   rational tanh. Resonance raises the loop gain and, through a normalizer, lowers the level into the filter, so the
   filter distorts more as it resonates. The 24 dB, notch and dual styles put two unresonant stages in front.

   Parameters (units of the spec, src/filters/dirty_filter.ts):
   - cutoff, Hz [12.978, 21096.16], default 261.63. Vital takes a MIDI note and computes Hz = 8.1757989156 *
     2^(note / 12); the one-pole gain tan(w / (w + 1)), w = pi min(Hz / sample rate, 1), comes from SynthFilter's
     2,048-point table (c/vital/filter_state.h). The port takes the Hz itself, so Hz values Vital computes from a note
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

   Control rate, resets and the design choice are those of svf_filter (c/filters/svf_filter.h): Vital's glide of
   resonance, drive, drive boost, drive blend and the pass amounts across each 64-sample block counted from the stream
   start, a stepped cutoff, a reset that clears the state at its sample and makes the next boundary jump to the
   parameters. Two of Vital's quirks are kept: the dual style's drive multiplier does not glide (Vital never steps it),
   and the unresonant front stages run without feedback (they read a saturated state their tickBasic never writes).

   VERIFIED: per tests/filters/dirty_filter.test.ts, with Vital's recorded coefficient table written into a test build,
   the port equals Vital's output bit for bit on all five styles, parameter glides, a reset and a self-oscillating
   impulse response. The shipped table, filled with musl's tanf, differs from Apple's (the recording's) by 1 ULP on 258
   of 2,052 entries; a cutoff that leans on one of them gave 1.7e-6 at worst (the saturating loop amplifies it), the
   other cases 0.
   VERIFIED: per the same test, the 12 and 24 dB lowpasses fall 12 and 24 dB per octave within 1 dB from 2 to 4 kHz at
   a 500 Hz cutoff. */
#ifndef DAP_DIRTY_FILTER_H
#define DAP_DIRTY_FILTER_H

#include "../vital/filter_state.h"
#include "../vital/one_pole.h"

enum {
  DAP_DIRTY_FILTER_CUTOFF = 0,
  DAP_DIRTY_FILTER_RESONANCE = 1,
  DAP_DIRTY_FILTER_DRIVE = 2,
  DAP_DIRTY_FILTER_BLEND = 3,
  DAP_DIRTY_FILTER_STYLE = 4,
  DAP_DIRTY_FILTER_PARAMS = 5
};
#define DAP_DIRTY_FILTER_BLOCK 64u
#define DAP_DIRTY_FILTER_INCREMENT (1.0f / 64.0f)
#define DAP_DIRTY_FILTER_SATURATION_BOOST 1.4f

typedef struct {
  float cutoff, resonance, drive, blend, style;
} dap_dirty_filter_params;

enum {
  DAP_DIRTY_RESONANCE, DAP_DIRTY_DRIVE, DAP_DIRTY_DRIVE_BOOST, DAP_DIRTY_DRIVE_BLEND, DAP_DIRTY_DRIVE_MULT,
  DAP_DIRTY_LOW, DAP_DIRTY_BAND, DAP_DIRTY_HIGH, DAP_DIRTY_VALUES
};

typedef struct {
  dap_vital_lookup lookup; /* SynthFilter's coefficient table, shared */
  float inv_sample_rate;
  dap_dirty_filter_params next;
  float target[DAP_DIRTY_VALUES], cur[DAP_DIRTY_VALUES], delta[DAP_DIRTY_VALUES];
  int32_t style;
  float coefficient;
  dap_vital_one_pole pre_stage1, pre_stage2, stage1, stage2, stage3, stage4;
  uint32_t phase, reset;
} dap_dirty_filter;

DAP_INLINE void dap_dirty_filter_set(dap_dirty_filter *s, uint32_t param, float value) {
  dap_dirty_filter_params *n = &s->next;
  switch (param) {
    case DAP_DIRTY_FILTER_CUTOFF:
      n->cutoff = dap_clamp(value, 12.978272438049316f, 21096.16015625f); /* Vital's notes 8 and 136 */
      break;
    case DAP_DIRTY_FILTER_RESONANCE: n->resonance = dap_clamp(value, 0.0f, 1.0f); break;
    case DAP_DIRTY_FILTER_DRIVE: n->drive = dap_clamp(value, 0.0f, 36.0f); break;
    case DAP_DIRTY_FILTER_BLEND: n->blend = dap_clamp(value, 0.0f, 2.0f); break;
    case DAP_DIRTY_FILTER_STYLE: n->style = dap_clamp(value, 0.0f, 4.0f); break;
    default: break;
  }
}

DAP_INLINE void dap_dirty_filter_reset(dap_dirty_filter *s) {
  dap_vital_one_pole_reset(&s->pre_stage1);
  dap_vital_one_pole_reset(&s->pre_stage2);
  dap_vital_one_pole_reset(&s->stage1);
  dap_vital_one_pole_reset(&s->stage2);
  dap_vital_one_pole_reset(&s->stage3);
  dap_vital_one_pole_reset(&s->stage4);
  s->reset = 1;
}

/* lookup: filled by dap_vital_coefficient_lookup_init; its table must outlive the core. */
DAP_INLINE void dap_dirty_filter_init(dap_dirty_filter *s, float sample_rate, const dap_vital_lookup *lookup) {
  *s = (dap_dirty_filter){ .lookup = *lookup, .inv_sample_rate = 1.0f / sample_rate };
  s->next = (dap_dirty_filter_params){ .cutoff = 261.62557983398438f, .resonance = 0.5f }; /* note 60 */
  dap_dirty_filter_reset(s);
}

/* DirtyFilter::setupFilter: the targets of the block (its coefficient_ only feeds Vital's display). */
DAP_INLINE void dap_dirty_filter_setup(dap_dirty_filter *s, const dap_vital_filter_state *fs) {
  float *t = s->target;
  t[DAP_DIRTY_RESONANCE] = dap_vital_sqrt(dap_vital_clamp(fs->resonance_percent, 0.0f, 1.0f));
  t[DAP_DIRTY_DRIVE] = (fs->drive - 1.0f) * 2.0f + 1.0f;
  t[DAP_DIRTY_DRIVE_BOOST] = fs->drive_percent * 0.05f; /* kDriveResonanceBoost */
  float drive_blend = 1.0f, drive_mult = 1.0f, low, band, high;
  float blend = dap_vital_clamp(fs->pass_blend - 1.0f, -1.0f, 1.0f);
  if (fs->style == DAP_VITAL_FILTER_DUAL_NOTCH_BAND) {
    float t2 = blend * 0.5f + 0.5f;
    drive_blend = dap_vital_min(-blend + 1.0f, 1.0f);
    drive_mult = -t2 + 2.0f;
    low = t2, band = 0.0f, high = 1.0f;
  } else if (fs->style == DAP_VITAL_FILTER_NOTCH_PASS_SWAP) {
    drive_blend = fabsf(blend);
    low = dap_vital_min(-blend + 1.0f, 1.0f), band = 0.0f, high = dap_vital_min(blend + 1.0f, 1.0f);
  } else if (fs->style == DAP_VITAL_FILTER_BAND_PEAK_NOTCH) {
    drive_blend = dap_vital_min(-blend + 1.0f, 1.0f);
    float drive_inv_t = -drive_blend + 1.0f;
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
  t[DAP_DIRTY_DRIVE_BLEND] = drive_blend, t[DAP_DIRTY_DRIVE_MULT] = drive_mult;
  t[DAP_DIRTY_LOW] = low, t[DAP_DIRTY_BAND] = band, t[DAP_DIRTY_HIGH] = high;
  s->style = fs->style;
}

DAP_INLINE void dap_dirty_filter_block(dap_dirty_filter *s) {
  const dap_dirty_filter_params *p = &s->next;
  dap_vital_filter_state fs;
  dap_vital_filter_state_init(&fs);
  dap_vital_filter_state_load(&fs, 0.0f, 0, p->resonance, p->drive, 0.0f, p->style, p->blend, 0.5f, 0.5f, 0.0f);
  for (int i = 0; i < DAP_DIRTY_VALUES; i++) s->cur[i] = s->target[i];
  dap_dirty_filter_setup(s, &fs);
  for (int i = 0; i < DAP_DIRTY_VALUES; i++) {
    if (s->reset) s->cur[i] = s->target[i];
    s->delta[i] = (s->target[i] - s->cur[i]) * DAP_DIRTY_FILTER_INCREMENT;
  }
  s->reset = 0;
  s->coefficient = dap_vital_coefficient_lookup(&s->lookup, dap_vital_min(p->cutoff * s->inv_sample_rate, 1.0f));
  dap_vital_one_pole_flush(&s->pre_stage1);
  dap_vital_one_pole_flush(&s->pre_stage2);
  dap_vital_one_pole_flush(&s->stage1);
  dap_vital_one_pole_flush(&s->stage2);
  dap_vital_one_pole_flush(&s->stage3);
  dap_vital_one_pole_flush(&s->stage4);
}

/* DirtyFilter::tick: the pass mix and the saturating resonant loop. */
DAP_INLINE float dap_dirty_filter_loop(dap_dirty_filter *s, float audio_in, float coefficient, float resonance,
                                       float drive, float feed_mult, float normalizer, float low, float band, float high) {
  float stage1_in = normalizer * audio_in;
  float stage1_out = dap_vital_one_pole_tick_basic(&s->stage1, stage1_in, coefficient);
  float stage2_out = dap_vital_one_pole_tick_basic(&s->stage2, stage1_out, coefficient);
  float band_pass = stage1_out - stage2_out;
  float high_pass = stage1_in - stage1_out - band_pass;
  float pass_output = dap_vital_mul_add(dap_vital_mul_add(low * stage2_out, band, band_pass), high, high_pass);
  float feedback = s->stage4.sat_filter_state +
                   dap_vital_mul_add(pass_output, coefficient, pass_output - s->stage3.sat_filter_state);
  float loop_input = dap_vital_f_tanh(dap_vital_mul_add(drive * pass_output, resonance, feed_mult * feedback));
  float stage3_out = dap_vital_one_pole_tick(&s->stage3, loop_input, coefficient, dap_vital_f_quick_tanh);
  float stage4_in = loop_input - stage3_out;
  dap_vital_one_pole_tick(&s->stage4, stage4_in, coefficient, dap_vital_f_quick_tanh);
  return loop_input * (1.0f / DAP_DIRTY_FILTER_SATURATION_BOOST);
}

/* The unresonant front stages of tick24 and tickDual. Their feedback reads the saturated states, which tickBasic
   leaves at 0, as in Vital. Returns the stage-2 output and sets the band and high outputs. */
DAP_INLINE float dap_dirty_filter_front(dap_dirty_filter *s, float audio_in, float coefficient, float pre_feedback_mult,
                                        float pre_normalizer, float *band_pass, float *high_pass) {
  float mult_stage2 = -coefficient + 1.0f;
  float feedback = pre_feedback_mult * s->pre_stage1.sat_filter_state + mult_stage2 * s->pre_stage2.sat_filter_state;
  feedback *= 1.0f; /* kFlatResonance */
  float stage1_input = (audio_in - feedback) * pre_normalizer;
  float stage1_out = dap_vital_one_pole_tick_basic(&s->pre_stage1, stage1_input, coefficient);
  float stage2_out = dap_vital_one_pole_tick_basic(&s->pre_stage2, stage1_out, coefficient);
  *band_pass = stage1_out - stage2_out;
  *high_pass = stage1_input - stage1_out - *band_pass;
  return stage2_out;
}

/* One sample of Vital's process12, process24 or processDual loop body. */
DAP_INLINE float dap_dirty_filter_sample(dap_dirty_filter *s, float audio_in) {
  float *c = s->cur;
  const float *d = s->delta;
  int32_t style = s->style;
  c[DAP_DIRTY_DRIVE_BOOST] += d[DAP_DIRTY_DRIVE_BOOST];
  c[DAP_DIRTY_RESONANCE] += d[DAP_DIRTY_RESONANCE];
  float coefficient = s->coefficient;
  float coefficient_squared = coefficient * coefficient;
  float coefficient2 = coefficient * 2.0f;
  /* tuneResonance(resonance, coefficient2) */
  float tuned = c[DAP_DIRTY_RESONANCE] / dap_vital_max(1.0f, coefficient2 * 0.25f + 0.97f);
  float resonance_in = dap_vital_clamp(tuned, 0.0f, 1.0f);
  float resonance = dap_vital_interpolate(0.1f, 2.15f, resonance_in) + c[DAP_DIRTY_DRIVE_BOOST];
  float resonance_squared = resonance * resonance;
  float normalizer = DAP_DIRTY_FILTER_SATURATION_BOOST / (resonance_squared + 1.0f);
  c[DAP_DIRTY_DRIVE] += d[DAP_DIRTY_DRIVE];
  c[DAP_DIRTY_DRIVE_BLEND] += d[DAP_DIRTY_DRIVE_BLEND];
  float scaled_drive = dap_vital_max(0.1f, c[DAP_DIRTY_DRIVE]) / (resonance_squared * 0.5f + 1.0f); /* kMinDrive */
  c[DAP_DIRTY_LOW] += d[DAP_DIRTY_LOW];
  c[DAP_DIRTY_HIGH] += d[DAP_DIRTY_HIGH];
  if (style == DAP_VITAL_FILTER_12DB) {
    float compute = -resonance * (coefficient - coefficient_squared) + 1.0f;
    float feed_mult = 1.0f / (compute * (coefficient + 1.0f));
    float drive = dap_vital_interpolate(c[DAP_DIRTY_DRIVE], scaled_drive, c[DAP_DIRTY_DRIVE_BLEND]);
    c[DAP_DIRTY_BAND] += d[DAP_DIRTY_BAND];
    return dap_dirty_filter_loop(s, audio_in, coefficient, resonance, drive, feed_mult, normalizer, c[DAP_DIRTY_LOW],
                                 c[DAP_DIRTY_BAND], c[DAP_DIRTY_HIGH]);
  }
  float coefficient_diff = coefficient_squared - coefficient;
  float compute = resonance * coefficient_diff + 1.0f;
  float feed_mult = 1.0f / (compute * (coefficient + 1.0f));
  float pre_feedback = coefficient2 - coefficient_squared - 1.0f;
  float pre_normalizer = 1.0f / (coefficient_diff * 1.0f + 1.0f); /* kFlatResonance */
  float band_pass, high_pass;
  if (style == DAP_VITAL_FILTER_DUAL_NOTCH_BAND) {
    /* Vital never steps current_drive_mult: it stays at the previous block's target. */
    float drive = dap_vital_interpolate(c[DAP_DIRTY_DRIVE], scaled_drive * c[DAP_DIRTY_DRIVE_MULT],
                                        c[DAP_DIRTY_DRIVE_BLEND]);
    float low = c[DAP_DIRTY_LOW], high = c[DAP_DIRTY_HIGH];
    float stage2_out = dap_dirty_filter_front(s, audio_in, coefficient, pre_feedback, pre_normalizer, &band_pass,
                                              &high_pass);
    float pre_out = low * high_pass + high * stage2_out;
    return dap_dirty_filter_loop(s, pre_out, coefficient, resonance, drive, feed_mult, normalizer, low, 0.0f, high);
  }
  float drive = dap_vital_interpolate(c[DAP_DIRTY_DRIVE], scaled_drive, c[DAP_DIRTY_DRIVE_BLEND]);
  c[DAP_DIRTY_BAND] += d[DAP_DIRTY_BAND];
  float low = c[DAP_DIRTY_LOW], band = c[DAP_DIRTY_BAND], high = c[DAP_DIRTY_HIGH];
  float stage2_out = dap_dirty_filter_front(s, audio_in, coefficient, pre_feedback, pre_normalizer, &band_pass,
                                            &high_pass);
  float pre_out = band * band_pass + high * high_pass + low * stage2_out;
  return dap_dirty_filter_loop(s, pre_out, coefficient, resonance, drive, feed_mult, normalizer, low, band, high);
}

DAP_INLINE float dap_dirty_filter_tick(dap_dirty_filter *s, float x) {
  if (s->phase == 0) dap_dirty_filter_block(s);
  s->phase = (s->phase + 1u) & (DAP_DIRTY_FILTER_BLOCK - 1u);
  return dap_dirty_filter_sample(s, x);
}

DAP_INLINE void dap_dirty_filter_process(dap_dirty_filter *s, const float *in, float *out, uint32_t frames) {
  dap_dirty_filter st = *s;
  for (uint32_t i = 0; i < frames; i++) out[i] = dap_dirty_filter_tick(&st, in[i]);
  *s = st;
}

#endif
