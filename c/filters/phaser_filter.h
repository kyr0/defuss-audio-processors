/* Phaser filter, ported from Vital (vendor/vital/src/synthesis/filters/phaser_filter.cpp and phaser_filter.h,
   PhaserFilter, Copyright 2013-2019 Matt Tytel, GPL-3.0-or-later). Twelve first-order allpass stages in three groups of
   four, all at one cutoff, summed with the dry signal: y = (x + allpass) / 2. Each stage is Vital's trapezoidal
   one-pole lowpass used as x - 2 lp(x), the allpass (a - z^-1) / (1 - a z^-1) whose phase falls from 180 degrees at DC
   to 0 at Nyquist, through 90 degrees at the cutoff. The sum cancels where the stages together turn an odd multiple of
   180 degrees and doubles where they turn an even one: the first group (4 stages) gives two notches around one peak at
   the cutoff, the first two groups (8) four notches and three peaks, all twelve six notches and five peaks (Vital's
   peak1, peak3, peak5). `blend` crossfades between these taps: 0 takes 4 stages, 1 takes 8, 2 takes 12. The allpass
   output is fed back through a band of two one-poles (20 times above and below the cutoff) scaled by `resonance`,
   which sharpens the peaks. Style "negative" subtracts the allpass path, which swaps notches and peaks.

   Why this design: one cheap stage type, with the notch count set by how many stages feed the output, and one
   coefficient for all of them. A cascade of second-order allpasses, the usual alternative, needs a pole radius per
   notch pair and per-stage coefficients to place the same notches. The stage coefficient c is Vital's warped
   tan(w / (w + 1)), w = pi f / rate, read from Vital's coefficient table (c/vital/filter_state.h), which stays finite
   at any cutoff; it is the TPT gain g / (1 + g) of a bilinear one-pole with g = tan(pi f_c / rate). The table reads
   at 2048 / 2047 times the requested frequency ratio (c/vital/lookup_table.h), so the notches sit 0.85 cents above the
   cutoff's. With `clean` off (Vital's phaser synth filter) the input is hard-saturated (futils::hardTanh) after the
   drive; with it on (Vital's phaser effect) the input stays linear and the resonance path goes through futils::tanh.

   Parameters, Vital's units: cutoff in MIDI notes (Hz = 8.1758 * 2^(note / 12)); resonance 0 to 1; drive in dB, 0 to
   36 (Vital's clamp; the gain is futils::dbToMagnitude), scaled by (1 + resonance / 2) as in Vital; blend 0 to 2 (the
   pass blend); style 0 positive or 1 negative; clean 0 or 1.
   VERIFIED: the ranges and defaults are Vital's filter parameters in vendor/vital/src/common/synth_parameters.cpp
   (filter_parameter_list; all linear, so FilterModule passes the stored values on unscaled): filter_N_cutoff 8 to 136
   notes, default 60, filter_N_resonance 0 to 1, default 0.5, filter_N_blend 0 to 2, default 0 (4 stages), and
   filter_N_style default 0 (PhaserFilter::setupFilter inverts the allpass path for any nonzero style). The drive range
   stays wider than filter_N_drive's 0 to 20 dB (default 0), explicitly: SynthFilter's FilterState::loadSettings clamps
   the drive to [0, 36] dB and scales it over that span, and modulation adds to the stored value unclamped
   (cr::VariableAdd). `clean` has no parameter: FilterModule builds PhaserFilter(false) (off, the default) and the
   phaser effect PhaserFilter(true). Vital also plugs filter_N_blend_transpose into the phaser filter, which never reads
   it.
   Why the cutoff is a MIDI note here while the other filter models (svf_filter, sallen_key_filter, ladder_filter,
   diode_filter, dirty_filter, comb_filter) take Hz: this core is also the phaser effect's filter (c/effects/phaser.h),
   whose LFO sweeps the cutoff in semitones around `center` and hands it over as a note on every sample, the way
   Vital's PhaserFilter reads its cutoff: a base note per block and futils::midiOffsetToRatio of each sample's offset
   from it (dap_phaser_filter_coefficient). A note parameter keeps one unit for this core in both modules, matches the
   effect's `center` and `modDepth`, and replays the recordings, which drive notes, without converting them. The
   stand-alone filter holds its cutoff for a block, so Hz would serve it equally well; it was not chosen because it
   would split the core's unit between the two modules, not for accuracy.

   Vital ramps resonance, drive and the three tap gains linearly across each process() call and reads the cutoff per
   sample relative to the last sample of the call. The port does that per 64-sample block counted from the stream
   start, with the parameters latched at the block's start: a change takes effect at the next 64-sample boundary and
   ramps in over that block. The first block ramps in from zero, as in Vital after construction. A reset clears the
   stages and the ramp targets (Vital's hardReset), so the next block ramps in from zero again. Recursive state below
   1e-20 becomes 0 at each block's end. The phaser effect (c/effects/phaser.h) drives the block functions with a
   per-sample cutoff from its LFO.
   VERIFIED: per tests/filters/phaser_filter.test.ts, the port equals Vital's output bit for bit on noise (clean
   off, 12 dB drive, parameter steps) and a sweep (clean on, negative style, steps of every parameter), and on an
   impulse up to the flushed tail (at most 1.1e-19 apart after frame 1222).
   VERIFIED: per the same tests, with resonance 0 the notches of all three taps at notes 69 and 100 lie within 2.3e-7
   of the frequencies the stage phase predicts and are 120 to 137 dB deep there; the peaks between them are 0 dB
   within 0.01 dB. */
#ifndef DAP_PHASER_FILTER_H
#define DAP_PHASER_FILTER_H

#include "../vital/filter_state.h"
#include "../vital/one_pole.h"

enum {
  DAP_PHASER_FILTER_CUTOFF = 0,    /* MIDI note */
  DAP_PHASER_FILTER_RESONANCE = 1, /* 0 to 1 */
  DAP_PHASER_FILTER_DRIVE = 2,     /* dB, 0 to 36 */
  DAP_PHASER_FILTER_BLEND = 3,     /* 0 to 2: one, three or five notches */
  DAP_PHASER_FILTER_STYLE = 4,     /* 0 positive, 1 negative */
  DAP_PHASER_FILTER_CLEAN = 5,     /* 0 saturated input (synth filter), 1 saturated resonance (phaser effect) */
  DAP_PHASER_FILTER_PARAMS = 6
};
#define DAP_PHASER_FILTER_BLOCK 64u
#define DAP_PHASER_FILTER_PEAK_STAGE 4  /* PhaserFilter::kPeakStage */
#define DAP_PHASER_FILTER_STAGES 12     /* kMaxStages */
#define DAP_PHASER_FILTER_CLEAR_RATIO 20.0f
/* Floats of the coefficient table that dap_phaser_filter_table fills; one table serves any number of filters. */
#define DAP_PHASER_FILTER_TABLE_FLOATS (DAP_VITAL_COEFFICIENT_RESOLUTION + 4u)

typedef struct {
  float cutoff, resonance, drive, blend;
  uint32_t style, clean;
} dap_phaser_filter_params;

typedef struct {
  float sample_rate;
  dap_vital_lookup lookup;
  dap_phaser_filter_params next; /* set since the last block boundary */
  /* PhaserFilter's members: the ramp targets of the latest block, and the sign of the allpass path. */
  float resonance, drive, peak1, peak3, peak5, invert_mult;
  /* The running block: current ramp values, their steps, the cutoff it is relative to, the saturation mode. */
  float cur_resonance, cur_drive, cur_peak1, cur_peak3, cur_peak5;
  float d_resonance, d_drive, d_peak1, d_peak3, d_peak5;
  float base_midi, base_frequency, coefficient;
  uint32_t clean;
  dap_vital_one_pole stages[DAP_PHASER_FILTER_STAGES], remove_lows, remove_highs;
  float allpass_output;
  uint32_t phase; /* samples into the current 64-sample block */
} dap_phaser_filter;

/* Fills `table` (DAP_PHASER_FILTER_TABLE_FLOATS floats) with Vital's one-pole coefficients and returns its reader. */
DAP_INLINE dap_vital_lookup dap_phaser_filter_table(float *table) {
  dap_vital_lookup l;
  dap_vital_coefficient_lookup_init(&l, table);
  return l;
}

DAP_INLINE void dap_phaser_filter_set(dap_phaser_filter *f, uint32_t param, float value) {
  dap_phaser_filter_params *n = &f->next;
  switch (param) {
    case DAP_PHASER_FILTER_CUTOFF: n->cutoff = dap_clamp(value, 8.0f, 136.0f); break;
    case DAP_PHASER_FILTER_RESONANCE: n->resonance = dap_clamp(value, 0.0f, 1.0f); break;
    case DAP_PHASER_FILTER_DRIVE: n->drive = dap_clamp(value, 0.0f, 36.0f); break;
    case DAP_PHASER_FILTER_BLEND: n->blend = dap_clamp(value, 0.0f, 2.0f); break;
    case DAP_PHASER_FILTER_STYLE: n->style = dap_clamp(value, 0.0f, 1.0f) >= 0.5f; break;
    case DAP_PHASER_FILTER_CLEAN: n->clean = dap_clamp(value, 0.0f, 1.0f) >= 0.5f; break;
    default: break;
  }
}

/* PhaserFilter::reset: the stages, the band filters of the feedback path and the allpass output. */
DAP_INLINE void dap_phaser_filter_clear(dap_phaser_filter *f) {
  f->allpass_output = 0.0f;
  for (int i = 0; i < DAP_PHASER_FILTER_STAGES; ++i) dap_vital_one_pole_reset(&f->stages[i]);
  dap_vital_one_pole_reset(&f->remove_lows);
  dap_vital_one_pole_reset(&f->remove_highs);
}

/* PhaserFilter::hardReset: the state above and the ramp targets. */
DAP_INLINE void dap_phaser_filter_reset(dap_phaser_filter *f) {
  dap_phaser_filter_clear(f);
  f->resonance = f->drive = f->peak1 = f->peak3 = f->peak5 = 0.0f;
}

/* lookup: a reader of a table filled by dap_phaser_filter_table, which must outlive the filter. */
DAP_INLINE void dap_phaser_filter_init(dap_phaser_filter *f, float sample_rate, dap_vital_lookup lookup) {
  f->sample_rate = sample_rate;
  f->lookup = lookup;
  f->next = (dap_phaser_filter_params){ .cutoff = 60.0f, .resonance = 0.5f, .drive = 0.0f, .blend = 0.0f };
  f->invert_mult = 1.0f;
  f->cur_resonance = f->cur_drive = f->cur_peak1 = f->cur_peak3 = f->cur_peak5 = 0.0f;
  f->d_resonance = f->d_drive = f->d_peak1 = f->d_peak3 = f->d_peak5 = 0.0f;
  f->base_midi = f->base_frequency = f->coefficient = 0.0f;
  f->clean = 0;
  f->phase = 0;
  dap_phaser_filter_reset(f);
}

/* The prologue of PhaserFilter::process for one block of 64 samples: FilterState::loadSettings and setupFilter on
   the raw values, the ramps from the previous targets, and the base frequency from the block's last cutoff. */
DAP_INLINE void dap_phaser_filter_begin(dap_phaser_filter *f, float resonance_in, float drive_db, float blend_in,
                                        uint32_t style, uint32_t clean, float base_midi) {
  const float tick_increment = 1.0f / (float)DAP_PHASER_FILTER_BLOCK;
  f->cur_resonance = f->resonance;
  f->cur_drive = f->drive;
  f->cur_peak1 = f->peak1;
  f->cur_peak3 = f->peak3;
  f->cur_peak5 = f->peak5;

  dap_vital_filter_state s;
  dap_vital_filter_state_init(&s);
  dap_vital_filter_state_load(&s, base_midi, 0, resonance_in, drive_db, 0.0f, (float)style, blend_in, 0.5f, 0.5f, 0.0f);
  float resonance_percent = dap_vital_clamp(s.resonance_percent, 0.0f, 1.0f);
  f->resonance = dap_vital_interpolate(0.0f, 1.0f, resonance_percent);
  f->drive = (f->resonance * 0.5f + 1.0f) * s.drive;
  float blend = s.pass_blend;
  f->peak1 = dap_vital_clamp(-blend + 1.0f, 0.0f, 1.0f);
  f->peak5 = dap_vital_clamp(blend - 1.0f, 0.0f, 1.0f);
  f->peak3 = -f->peak1 - f->peak5 + 1.0f;
  f->invert_mult = s.style ? -1.0f : 1.0f;
  f->clean = clean;

  f->d_resonance = (f->resonance - f->cur_resonance) * tick_increment;
  f->d_drive = (f->drive - f->cur_drive) * tick_increment;
  f->d_peak1 = (f->peak1 - f->cur_peak1) * tick_increment;
  f->d_peak3 = (f->peak3 - f->cur_peak3) * tick_increment;
  f->d_peak5 = (f->peak5 - f->cur_peak5) * tick_increment;

  f->base_midi = base_midi;
  f->base_frequency = dap_vital_midi_note_to_frequency(base_midi) * (1.0f / f->sample_rate);
}

/* The stages' coefficient for a cutoff (MIDI note) relative to the block's base cutoff. */
DAP_INLINE float dap_phaser_filter_coefficient(const dap_phaser_filter *f, float midi_cutoff) {
  float midi_delta = midi_cutoff - f->base_midi;
  float frequency = dap_vital_min(f->base_frequency * dap_vital_f_midi_offset_to_ratio(midi_delta), 1.0f);
  return dap_vital_coefficient_lookup(&f->lookup, frequency);
}

DAP_INLINE float dap_phaser_filter_saturate_tanh(float x) { return dap_vital_f_tanh(x); }
DAP_INLINE float dap_phaser_filter_saturate_hard(float x) { return dap_vital_f_hard_tanh(x); }

/* PhaserFilter::tick and the output line of its loop, for one sample with the ramps stepped first. */
DAP_INLINE float dap_phaser_filter_sample(dap_phaser_filter *f, float audio_in, float coefficient) {
  f->cur_resonance += f->d_resonance;
  f->cur_drive += f->d_drive;
  f->cur_peak1 += f->d_peak1;
  f->cur_peak3 += f->d_peak3;
  f->cur_peak5 += f->d_peak5;

  float lows = dap_vital_one_pole_tick_basic(&f->remove_lows, f->allpass_output,
                                             dap_vital_min(coefficient * DAP_PHASER_FILTER_CLEAR_RATIO, 0.9f));
  float highs = dap_vital_one_pole_tick_basic(&f->remove_highs, lows,
                                              coefficient * (1.0f / DAP_PHASER_FILTER_CLEAR_RATIO));
  float filter_state = f->cur_resonance * (lows - highs);
  if (f->clean) filter_state = dap_phaser_filter_saturate_tanh(filter_state);
  float filter_input = dap_vital_mul_add(f->cur_drive * audio_in, f->invert_mult, filter_state);
  float all_pass_input = f->clean ? filter_input : dap_phaser_filter_saturate_hard(filter_input);

  float peak_out[3];
  for (int group = 0; group < 3; ++group) {
    for (int i = group * DAP_PHASER_FILTER_PEAK_STAGE; i < (group + 1) * DAP_PHASER_FILTER_PEAK_STAGE; ++i) {
      float stage_out = dap_vital_one_pole_tick_basic(&f->stages[i], all_pass_input, coefficient);
      all_pass_input = dap_vital_mul_add(all_pass_input, stage_out, -2.0f);
    }
    peak_out[group] = all_pass_input;
  }
  float all_pass_output_1_3 = dap_vital_mul_add(f->cur_peak1 * peak_out[0], f->cur_peak3, peak_out[1]);
  f->allpass_output = dap_vital_mul_add(all_pass_output_1_3, f->cur_peak5, peak_out[2]);
  return (audio_in + f->invert_mult * f->allpass_output) * 0.5f;
}

/* The end of a block: recursive state below 1e-20 becomes 0 (Vital's ticks do not flush; c/vital/one_pole.h). */
DAP_INLINE void dap_phaser_filter_end(dap_phaser_filter *f) {
  for (int i = 0; i < DAP_PHASER_FILTER_STAGES; ++i) dap_vital_one_pole_flush(&f->stages[i]);
  dap_vital_one_pole_flush(&f->remove_lows);
  dap_vital_one_pole_flush(&f->remove_highs);
  f->allpass_output = dap_flush(f->allpass_output);
}

/* One sample of the stand-alone filter, whose cutoff is a parameter and so constant across a block. */
DAP_INLINE float dap_phaser_filter_tick(dap_phaser_filter *f, float x) {
  if (f->phase == 0) {
    const dap_phaser_filter_params *n = &f->next;
    dap_phaser_filter_begin(f, n->resonance, n->drive, n->blend, n->style, n->clean, n->cutoff);
    f->coefficient = dap_phaser_filter_coefficient(f, n->cutoff);
  }
  float y = dap_phaser_filter_sample(f, x, f->coefficient);
  if (++f->phase == DAP_PHASER_FILTER_BLOCK) {
    dap_phaser_filter_end(f);
    f->phase = 0;
  }
  return y;
}

DAP_INLINE void dap_phaser_filter_process(dap_phaser_filter *f, const float *in, float *out, uint32_t frames) {
  dap_phaser_filter s = *f;
  for (uint32_t i = 0; i < frames; i++) out[i] = dap_phaser_filter_tick(&s, in[i]);
  *f = s;
}

#endif
