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

   Control rate. Vital applies a parameter change over one process() call: resonance, drive, output gain and the
   blend weights glide linearly from their old to their new value across the call, while the cutoff steps. The port
   does the same in 64-sample blocks counted from the stream start (Vital's oracle runs 64-sample calls), so the output
   does not depend on how the host splits process() calls; a change lands at the next 64-sample boundary. A reset
   clears the filter state at its sample, and the next boundary applies the parameters without a glide, as Vital does
   on a voice's note-on; a new instance starts that way too.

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

#include "../vital/filter_state.h"

enum {
  DAP_SVF_FILTER_CUTOFF = 0,
  DAP_SVF_FILTER_RESONANCE = 1,
  DAP_SVF_FILTER_DRIVE = 2,
  DAP_SVF_FILTER_BLEND = 3,
  DAP_SVF_FILTER_STYLE = 4,
  DAP_SVF_FILTER_GAIN = 5,
  DAP_SVF_FILTER_PARAMS = 6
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
  return dap_vital_tan(dap_vital_min(0.499f, frequency_ratio) * DAP_VITAL_PI);
}

/* table: dap_vital_lookup_floats(DAP_VITAL_COEFFICIENT_RESOLUTION) floats, shared by every SVF of a module. */
DAP_INLINE void dap_svf_filter_lookup_init(dap_vital_lookup *l, float *table) {
  dap_vital_lookup_fill(table, DAP_VITAL_COEFFICIENT_RESOLUTION, 1.0f, dap_svf_filter_coefficient);
  dap_vital_lookup_init(l, table, DAP_VITAL_COEFFICIENT_RESOLUTION, 1.0f);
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
DAP_INLINE void dap_digital_svf_setup(dap_digital_svf *s, const dap_vital_filter_state *fs) {
  float gain_decibels = dap_vital_clamp(fs->gain, -15.0f, 15.0f);
  float gain_amplitude = dap_vital_db_to_magnitude(gain_decibels);
  float resonance_percent = dap_vital_clamp(fs->resonance_percent, 0.0f, 1.0f);
  float resonance_adjust = resonance_percent * resonance_percent * resonance_percent;
  float resonance = dap_vital_interpolate(s->min_resonance, s->max_resonance, resonance_adjust);
  s->drive = fs->drive / (resonance_adjust * 2.0f + 1.0f); /* drive compensation, on by default */
  s->post_multiply = gain_amplitude / dap_vital_sqrt(fs->drive);
  s->resonance = 1.0f / resonance;
  s->style = fs->style;

  float blend = dap_vital_clamp(fs->pass_blend - 1.0f, -1.0f, 1.0f);
  float low, band, high;
  if (fs->style == DAP_VITAL_FILTER_DUAL_NOTCH_BAND) {
    float t = blend * 0.5f + 0.5f;
    float drive_t = dap_vital_min(-blend + 1.0f, 1.0f);
    float drive_mult = -t + 2.0f;
    s->drive = dap_vital_interpolate(fs->drive, s->drive * drive_mult, drive_t);
    low = t, band = 0.0f, high = 1.0f;
  } else if (fs->style == DAP_VITAL_FILTER_NOTCH_PASS_SWAP) {
    float drive_t = fabsf(blend);
    s->drive = dap_vital_interpolate(fs->drive, s->drive, drive_t);
    low = dap_vital_min(-blend + 1.0f, 1.0f), band = 0.0f, high = dap_vital_min(blend + 1.0f, 1.0f);
  } else if (fs->style == DAP_VITAL_FILTER_BAND_PEAK_NOTCH) {
    float drive_t = dap_vital_min(-blend + 1.0f, 1.0f);
    s->drive = dap_vital_interpolate(fs->drive, s->drive, drive_t);
    float drive_inv_t = -drive_t + 1.0f;
    float mult = dap_vital_sqrt((drive_inv_t * drive_inv_t) * 0.5f + 0.5f);
    float peak_band_value = -dap_vital_max(-blend, 0.0f);
    low = mult * (peak_band_value + 1.0f);
    band = mult * (peak_band_value - blend + 1.0f) * 2.0f;
    high = low;
  } else if (fs->style == DAP_VITAL_FILTER_SHELVING) {
    s->drive = 1.0f;
    s->post_multiply = 1.0f;
    float low_bell_t = dap_vital_clamp(blend + 1.0f, 0.0f, 1.0f);
    float bell_high_t = dap_vital_clamp(blend, 0.0f, 1.0f);
    float band_t = 1.0f - blend * blend;
    float amplitude_sqrt = dap_vital_sqrt(gain_amplitude);
    low = dap_vital_interpolate(gain_amplitude, 1.0f, low_bell_t);
    high = dap_vital_interpolate(1.0f, gain_amplitude, bell_high_t);
    band = s->resonance * amplitude_sqrt * dap_vital_interpolate(1.0f, amplitude_sqrt, band_t);
  } else {
    band = dap_vital_sqrt(-blend * blend + 1.0f);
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
DAP_INLINE void dap_digital_svf_begin(dap_digital_svf *s, const dap_vital_filter_state *fs, int reset) {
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
    v1 = dap_vital_mul_add(c0 * ic1, c1, v3);                                               \
    v2 = dap_vital_mul_add(dap_vital_mul_add(ic2, c1, ic1), c2, v3);                        \
    ic1 = v1 * 2.0f - ic1;                                                                  \
    ic2 = v2 * 2.0f - ic2;                                                                  \
  }

/* DigitalSvf::tickBasic (shelving, and the second stage of the others before their hard tanh). */
DAP_INLINE float dap_digital_svf_tick_basic(dap_digital_svf *s, float audio_in, float g, float k, float drive,
                                            const dap_digital_svf_blends *b) {
  float g_squared = g * g, in = drive * audio_in;
  DAP_DIGITAL_SVF_STAGE(s->ic1eq, s->ic2eq, g, g_squared, k, in, v1, v2)
  return dap_vital_mul_add(dap_vital_mul_add(b->v0 * in, b->v1, v1), b->v2, v2);
}

/* The unresonant first stage of the 24 dB and dual styles, mixed with blends1. */
DAP_INLINE float dap_digital_svf_pre(dap_digital_svf *s, float in, float g, float g_squared) {
  DAP_DIGITAL_SVF_STAGE(s->ic1eq_pre, s->ic2eq_pre, g, g_squared, 1.0f, in, v1, v2)
  return dap_vital_mul_add(dap_vital_mul_add(s->cur1.v0 * in, s->cur1.v1, v1), s->cur1.v2, v2);
}

/* One output sample of the style given at the last boundary, after the glides step (Vital's process12, 24, Dual and
   Basic12 loop bodies), times the output gain. */
DAP_INLINE float dap_digital_svf_tick(dap_digital_svf *s, float audio_in, float g) {
  int32_t style = s->style;
  if (style == DAP_VITAL_FILTER_SHELVING) {
    dap_digital_svf_step(s, 0);
    return dap_digital_svf_tick_basic(s, audio_in, g, s->cur_resonance, s->cur_drive, &s->cur1) * s->cur_post_multiply;
  }
  if (style == DAP_VITAL_FILTER_12DB) {
    dap_digital_svf_step(s, 0);
    float y = dap_digital_svf_tick_basic(s, audio_in, g, s->cur_resonance, s->cur_drive, &s->cur1);
    return dap_vital_f_hard_tanh(y) * s->cur_post_multiply;
  }
  int dual = style == DAP_VITAL_FILTER_DUAL_NOTCH_BAND;
  dap_digital_svf_step(s, dual);
  float g_squared = g * g, in = s->cur_drive * audio_in;
  float distort = dap_vital_f_hard_tanh(dap_digital_svf_pre(s, in, g, g_squared));
  /* 24 dB: tick(distort, drive 1) with blends1; dual: the same stage mixed with blends2. */
  float y = dap_digital_svf_tick_basic(s, distort, g, s->cur_resonance, 1.0f, dual ? &s->cur2 : &s->cur1);
  return dap_vital_f_hard_tanh(y) * s->cur_post_multiply;
}

/* ---- the svf_filter module core: one DigitalSvf per channel ---- */

typedef struct {
  float cutoff, resonance, drive, blend, style, gain;
} dap_svf_filter_params;

typedef struct {
  dap_vital_lookup lookup; /* the SVF table, shared */
  float inv_sample_rate;
  dap_svf_filter_params next; /* set since the last boundary */
  dap_digital_svf svf;
  float coefficient; /* this block's integrator gain */
  uint32_t phase, reset;
} dap_svf_filter;

DAP_INLINE void dap_svf_filter_set(dap_svf_filter *s, uint32_t param, float value) {
  dap_svf_filter_params *n = &s->next;
  switch (param) {
    case DAP_SVF_FILTER_CUTOFF: n->cutoff = dap_clamp(value, DAP_SVF_FILTER_MIN_CUTOFF, DAP_SVF_FILTER_MAX_CUTOFF); break;
    case DAP_SVF_FILTER_RESONANCE: n->resonance = dap_clamp(value, 0.0f, 1.0f); break;
    case DAP_SVF_FILTER_DRIVE: n->drive = dap_clamp(value, 0.0f, 36.0f); break;
    case DAP_SVF_FILTER_BLEND: n->blend = dap_clamp(value, 0.0f, 2.0f); break;
    case DAP_SVF_FILTER_STYLE: n->style = dap_clamp(value, 0.0f, 5.0f); break;
    case DAP_SVF_FILTER_GAIN: n->gain = dap_clamp(value, -15.0f, 15.0f); break;
    default: break;
  }
}

DAP_INLINE void dap_svf_filter_reset(dap_svf_filter *s) {
  dap_digital_svf_reset(&s->svf);
  s->reset = 1;
}

/* lookup: filled by dap_svf_filter_lookup_init; its table must outlive the core. */
DAP_INLINE void dap_svf_filter_init(dap_svf_filter *s, float sample_rate, const dap_vital_lookup *lookup) {
  s->lookup = *lookup;
  s->inv_sample_rate = 1.0f / sample_rate;
  s->next = (dap_svf_filter_params){ .cutoff = DAP_SVF_FILTER_DEFAULT_CUTOFF, .resonance = 0.5f };
  dap_digital_svf_init(&s->svf, 0.5f, 16.0f); /* DigitalSvf::kDefaultMinResonance, kDefaultMaxResonance */
  s->coefficient = 0.0f;
  s->phase = 0;
  dap_svf_filter_reset(s);
}

DAP_INLINE void dap_svf_filter_block(dap_svf_filter *s) {
  const dap_svf_filter_params *p = &s->next;
  dap_vital_filter_state fs;
  dap_vital_filter_state_init(&fs);
  dap_vital_filter_state_load(&fs, 0.0f, 0, p->resonance, p->drive, p->gain, p->style, p->blend, 0.5f, 0.5f, 0.0f);
  dap_digital_svf_begin(&s->svf, &fs, (int)s->reset);
  s->reset = 0;
  s->coefficient = dap_vital_lookup_cubic(&s->lookup, dap_vital_min(p->cutoff * s->inv_sample_rate, 1.0f));
}

DAP_INLINE float dap_svf_filter_tick(dap_svf_filter *s, float x) {
  if (s->phase == 0) dap_svf_filter_block(s);
  s->phase = (s->phase + 1u) & (DAP_SVF_FILTER_BLOCK - 1u);
  return dap_digital_svf_tick(&s->svf, x, s->coefficient);
}

DAP_INLINE void dap_svf_filter_process(dap_svf_filter *s, const float *in, float *out, uint32_t frames) {
  dap_svf_filter st = *s;
  for (uint32_t i = 0; i < frames; i++) out[i] = dap_svf_filter_tick(&st, in[i]);
  *s = st;
}

#endif
