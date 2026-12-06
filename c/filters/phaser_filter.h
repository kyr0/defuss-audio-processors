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
   tan(w / (w + 1)), w = pi f / rate, read from Vital's coefficient table (c/lib/filter_state.h), which stays finite
   at any cutoff; it is the TPT gain g / (1 + g) of a bilinear one-pole with g = tan(pi f_c / rate). The table reads
   at 2048 / 2047 times the requested frequency ratio (c/lib/lookup_table.h), so the notches sit 0.85 cents above the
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
   stand-alone filter would serve Hz equally well (its cutoff glides in notes either way); Hz was not chosen because it
   would split the core's unit between the two modules, not for accuracy.

   Vital ramps resonance, drive and the three tap gains linearly across each process() call and reads the cutoff per
   sample relative to the last sample of the call. The port does that per 64-sample block counted from the stream
   start, with the parameters latched at the block's start: a change takes effect at the next 64-sample boundary and
   ramps in over that block. The first block ramps in from zero, as in Vital after construction. A reset clears the
   stages and the ramp targets (Vital's hardReset), so the next block ramps in from zero again. Recursive state below
   1e-20 becomes 0 at each block's end. The phaser effect (c/effects/phaser.h) drives the block functions with a
   per-sample cutoff from its LFO. The stand-alone module (below) puts Vital's FilterModule in front: the cutoff glides
   from each boundary as a 5 Hz one-pole in notes, the coefficient per sample (c/lib/vital_filter.h); resonance, drive
   and blend, which Vital creates unsmoothed (filter_module.cpp:67-69), keep Vital's per-call ramps behind a two-stage
   glide of 10 ms (the blend 20 ms) stepped once per block, so each ramp runs from one point of it to the next: during
   a change this deviates from Vital, which ramps to the new value within one block and clicks doing so
   (c/lib/vital_filter.h); and `oversampling` (1x, 2x default, 4x) runs the core between IIR halfbands with its ramps
   over the same audio time. The phaser effect (c/effects/phaser.h) drives the core with glides of its own.
   VERIFIED: per tests/filters/phaser_filter.test.ts, the port equals Vital's output bit for bit on noise (clean
   off, 12 dB drive, parameter steps) and a sweep (clean on, negative style, steps of every parameter), and on an
   impulse up to the flushed tail (at most 1.1e-19 apart after frame 1222).
   VERIFIED: per the same tests, with resonance 0 the notches of all three taps at notes 69 and 100 lie within 2.3e-7
   of the frequencies the stage phase predicts and are 120 to 137 dB deep there; the peaks between them are 0 dB
   within 0.01 dB.
   VERIFIED (2026-12-06): at oversampling 1x the module renders bit for bit what 5c848f2 renders: the defaults and every
   parameter held at four non-default values (each style, clean on and off), 1, 2 and 5 channels, 6,000 frames of noise,
   no events (Object.is per sample, 63 renders); the phaser effect (c/effects/phaser.h) compiles to the same bytes. The
   default is 2x (plan decision 2), which changes the output; the recorded tests run at 1x.
   VERIFIED (2026-12-06, tests/click.ts' jumpScores, the worst jump and turn of tests/clicks.test.ts' six changes at the
   defaults (2x); 3d87fea -> now): blend 9.38, 1.01 -> 1.04, 1.00; resonance 4.59, 1.36 -> 1.46, 1.21; drive 1.00, 1.00
   as before; the cutoff 1.02, 1.59 as before. tests/filters/phaser_filter.test.ts holds every change of every parameter
   below 3, jump and turn (the cutoff's jumps), at 1x, 2x and 4x. In the negative style the cutoff's turn scores 11.1 to
   11.2, its jump 1.13: the notches pass the test tone.
   VERIFIED (2026-12-06): with no events the module renders bit for bit what 3d87fea renders: the defaults, every
   parameter held at four non-default values and at each style, clean mode and factor, and the continuous ones at 60% of
   their range together at each factor in styles 0 and 1, 1, 2 and 5 channels, 6,000 frames of noise (Object.is per
   sample, 81 renders).
   VERIFIED (2026-12-06, the plan's aliasing figure: a 5000.2 / 999.8 Hz sine at 0.5, cutoff note 133.27 (18 kHz), power
   outside the harmonics over the fundamental, 1x (= 5c848f2), 2x, 4x): drive 18 dB -14.6 / -45.3, -36.9 / -79.3, -53.9
   / -101.5; drive 0 -133.9 / -88.8, -130.5 / -114.4, -128.2 / -128.0.
   VERIFIED (2026-12-06, scripts/ab.mjs against 5c848f2's build, Apple M5 Max, 30 interleaved rounds of 1 s, median ns
   per sample, Node 26.13.1 / Bun 1.4.3, stereo): 26.37 / 27.30 at 5c848f2; 1x 27.43 / 27.26, 2x 59.51 / 58.62, 4x
   126.39 / 114.68. A cutoff that keeps gliding (a jump every 50 ms) costs 28.2 / 27.8 against 27.9 / 27.0 held at 1x:
   one coefficient per sample beside twelve stages.
   VERIFIED (2026-12-06, the same A/B against 3d87fea's build under other agents' load, 40 rounds, stereo at 2x, two
   runs): 61.93 -> 62.30 and 65.21 -> 65.50 / 59.55 -> 59.70 and 62.83 -> 62.10 (x0.99 to x1.01, a copy of 3d87fea's
   build x0.97 to x1.01): the control glides, in the module's control struct, which the process loop reads through a
   pointer, cost nothing measurable at rest. */
#ifndef DAP_PHASER_FILTER_H
#define DAP_PHASER_FILTER_H

#include "../lib/filter_state.h"
#include "../lib/one_pole.h"
#include "../lib/vital_filter.h"

enum {
  DAP_PHASER_FILTER_CUTOFF = 0,    /* MIDI note */
  DAP_PHASER_FILTER_RESONANCE = 1, /* 0 to 1 */
  DAP_PHASER_FILTER_DRIVE = 2,     /* dB, 0 to 36 */
  DAP_PHASER_FILTER_BLEND = 3,     /* 0 to 2: one, three or five notches */
  DAP_PHASER_FILTER_STYLE = 4,     /* 0 positive, 1 negative */
  DAP_PHASER_FILTER_CLEAN = 5,     /* 0 saturated input (synth filter), 1 saturated resonance (phaser effect) */
  DAP_PHASER_FILTER_OVERSAMPLING = 6, /* the module's (wasm/filters/phaser_filter.c): 0 1x, 1 2x, 2 4x */
  DAP_PHASER_FILTER_PARAMS = 7
};
#define DAP_PHASER_FILTER_BLOCK 64u
#define DAP_PHASER_FILTER_PEAK_STAGE 4  /* PhaserFilter::kPeakStage */
#define DAP_PHASER_FILTER_STAGES 12     /* kMaxStages */
#define DAP_PHASER_FILTER_CLEAR_RATIO 20.0f
/* Floats of the coefficient table that dap_phaser_filter_table fills; one table serves any number of filters. */
#define DAP_PHASER_FILTER_TABLE_FLOATS (DAP_LIB_COEFFICIENT_RESOLUTION + 4u)

typedef struct {
  float cutoff, resonance, drive, blend;
  uint32_t style, clean;
} dap_phaser_filter_params;

typedef struct {
  float sample_rate;
  dap_lib_lookup lookup;
  dap_phaser_filter_params next; /* set since the last block boundary */
  /* PhaserFilter's members: the ramp targets of the latest block, and the sign of the allpass path. */
  float resonance, drive, peak1, peak3, peak5, invert_mult;
  /* The running block: current ramp values, their steps, the cutoff it is relative to, the saturation mode. */
  float cur_resonance, cur_drive, cur_peak1, cur_peak3, cur_peak5;
  float d_resonance, d_drive, d_peak1, d_peak3, d_peak5;
  float base_midi, base_frequency, coefficient;
  uint32_t clean;
  dap_lib_one_pole stages[DAP_PHASER_FILTER_STAGES], remove_lows, remove_highs;
  float allpass_output;
  uint32_t phase; /* samples into the current 64-sample block */
} dap_phaser_filter;

/* Fills `table` (DAP_PHASER_FILTER_TABLE_FLOATS floats) with Vital's one-pole coefficients and returns its reader. */
DAP_INLINE dap_lib_lookup dap_phaser_filter_table(float *table) {
  dap_lib_lookup l;
  dap_lib_coefficient_lookup_init(&l, table);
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
  for (int i = 0; i < DAP_PHASER_FILTER_STAGES; ++i) dap_lib_one_pole_reset(&f->stages[i]);
  dap_lib_one_pole_reset(&f->remove_lows);
  dap_lib_one_pole_reset(&f->remove_highs);
}

/* PhaserFilter::hardReset: the state above and the ramp targets. */
DAP_INLINE void dap_phaser_filter_reset(dap_phaser_filter *f) {
  dap_phaser_filter_clear(f);
  f->resonance = f->drive = f->peak1 = f->peak3 = f->peak5 = 0.0f;
}

/* lookup: a reader of a table filled by dap_phaser_filter_table, which must outlive the filter. */
DAP_INLINE void dap_phaser_filter_init(dap_phaser_filter *f, float sample_rate, dap_lib_lookup lookup) {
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

  dap_lib_filter_state s;
  dap_lib_filter_state_init(&s);
  dap_lib_filter_state_load(&s, base_midi, 0, resonance_in, drive_db, 0.0f, (float)style, blend_in, 0.5f, 0.5f, 0.0f);
  float resonance_percent = dap_lib_clamp(s.resonance_percent, 0.0f, 1.0f);
  f->resonance = dap_lib_interpolate(0.0f, 1.0f, resonance_percent);
  f->drive = (f->resonance * 0.5f + 1.0f) * s.drive;
  float blend = s.pass_blend;
  f->peak1 = dap_lib_clamp(-blend + 1.0f, 0.0f, 1.0f);
  f->peak5 = dap_lib_clamp(blend - 1.0f, 0.0f, 1.0f);
  f->peak3 = -f->peak1 - f->peak5 + 1.0f;
  f->invert_mult = s.style ? -1.0f : 1.0f;
  f->clean = clean;

  f->d_resonance = (f->resonance - f->cur_resonance) * tick_increment;
  f->d_drive = (f->drive - f->cur_drive) * tick_increment;
  f->d_peak1 = (f->peak1 - f->cur_peak1) * tick_increment;
  f->d_peak3 = (f->peak3 - f->cur_peak3) * tick_increment;
  f->d_peak5 = (f->peak5 - f->cur_peak5) * tick_increment;

  f->base_midi = base_midi;
  f->base_frequency = dap_lib_midi_note_to_frequency(base_midi) * (1.0f / f->sample_rate);
}

/* The stages' coefficient for a cutoff (MIDI note) relative to the block's base cutoff. */
DAP_INLINE float dap_phaser_filter_coefficient(const dap_phaser_filter *f, float midi_cutoff) {
  float midi_delta = midi_cutoff - f->base_midi;
  float frequency = dap_lib_min(f->base_frequency * dap_lib_f_midi_offset_to_ratio(midi_delta), 1.0f);
  return dap_lib_coefficient_lookup(&f->lookup, frequency);
}

DAP_INLINE float dap_phaser_filter_saturate_tanh(float x) { return dap_lib_f_tanh(x); }
DAP_INLINE float dap_phaser_filter_saturate_hard(float x) { return dap_lib_f_hard_tanh(x); }

/* PhaserFilter::tick and the output line of its loop, for one sample with the ramps stepped first. */
DAP_INLINE float dap_phaser_filter_sample(dap_phaser_filter *f, float audio_in, float coefficient) {
  f->cur_resonance += f->d_resonance;
  f->cur_drive += f->d_drive;
  f->cur_peak1 += f->d_peak1;
  f->cur_peak3 += f->d_peak3;
  f->cur_peak5 += f->d_peak5;

  float lows = dap_lib_one_pole_tick_basic(&f->remove_lows, f->allpass_output,
                                             dap_lib_min(coefficient * DAP_PHASER_FILTER_CLEAR_RATIO, 0.9f));
  float highs = dap_lib_one_pole_tick_basic(&f->remove_highs, lows,
                                              coefficient * (1.0f / DAP_PHASER_FILTER_CLEAR_RATIO));
  float filter_state = f->cur_resonance * (lows - highs);
  if (f->clean) filter_state = dap_phaser_filter_saturate_tanh(filter_state);
  float filter_input = dap_lib_mul_add(f->cur_drive * audio_in, f->invert_mult, filter_state);
  float all_pass_input = f->clean ? filter_input : dap_phaser_filter_saturate_hard(filter_input);

  float peak_out[3];
  for (int group = 0; group < 3; ++group) {
    for (int i = group * DAP_PHASER_FILTER_PEAK_STAGE; i < (group + 1) * DAP_PHASER_FILTER_PEAK_STAGE; ++i) {
      float stage_out = dap_lib_one_pole_tick_basic(&f->stages[i], all_pass_input, coefficient);
      all_pass_input = dap_lib_mul_add(all_pass_input, stage_out, -2.0f);
    }
    peak_out[group] = all_pass_input;
  }
  float all_pass_output_1_3 = dap_lib_mul_add(f->cur_peak1 * peak_out[0], f->cur_peak3, peak_out[1]);
  f->allpass_output = dap_lib_mul_add(all_pass_output_1_3, f->cur_peak5, peak_out[2]);
  return (audio_in + f->invert_mult * f->allpass_output) * 0.5f;
}

/* The end of a block: recursive state below 1e-20 becomes 0 (Vital's ticks do not flush; c/lib/one_pole.h). */
DAP_INLINE void dap_phaser_filter_end(dap_phaser_filter *f) {
  for (int i = 0; i < DAP_PHASER_FILTER_STAGES; ++i) dap_lib_one_pole_flush(&f->stages[i]);
  dap_lib_one_pole_flush(&f->remove_lows);
  dap_lib_one_pole_flush(&f->remove_highs);
  f->allpass_output = dap_flush(f->allpass_output);
}

/* ---- the stand-alone module (wasm/filters/phaser_filter.c); the phaser effect drives the functions above itself ----
   The module puts Vital's FilterModule in front of the core (c/lib/vital_filter.h): the cutoff glides as Vital's
   audio-rate SmoothValue, in MIDI notes, its target taken at each block boundary, and the core runs at 2^stages times
   the rate with a block of 64 << stages samples, over which the ramps take 1 / (64 << stages) steps. */
typedef struct {
  dap_vital_cutoff cutoff;
  dap_vital_controls controls; /* resonance, drive and blend behind their two-stage glide (the core's next holds the
                                  rest) */
  uint32_t block;    /* 64 << stages */
  float glide_scale; /* 1 / (1 << stages) */
  uint32_t reset;    /* a reset since the last boundary: the cutoff lands on its target there */
} dap_phaser_filter_control;

/* sample_rate: the base rate. */
DAP_INLINE void dap_phaser_filter_control_init(dap_phaser_filter_control *k, float sample_rate) {
  dap_vital_cutoff_init(&k->cutoff, 60.0f, sample_rate);
  dap_vital_controls_init(&k->controls, sample_rate, 0.5f);
  k->block = DAP_PHASER_FILTER_BLOCK;
  k->glide_scale = 1.0f;
  k->reset = 0;
}

/* The stand-alone module's parameters: resonance, drive and blend to their glides, the others to the core. */
DAP_INLINE void dap_phaser_filter_module_set(dap_phaser_filter *f, dap_phaser_filter_control *k, uint32_t param,
                                             float value) {
  switch (param) {
    case DAP_PHASER_FILTER_RESONANCE: dap_smooth2_set(&k->controls.resonance, dap_clamp(value, 0.0f, 1.0f)); break;
    case DAP_PHASER_FILTER_DRIVE: dap_smooth2_set(&k->controls.drive, dap_clamp(value, 0.0f, 36.0f)); break;
    case DAP_PHASER_FILTER_BLEND: dap_smooth2_set(&k->controls.blend, dap_clamp(value, 0.0f, 2.0f)); break;
    default: dap_phaser_filter_set(f, param, value); break;
  }
}

/* The core's rate: sample_rate times 2^stages. At a block boundary. */
DAP_INLINE void dap_phaser_filter_rate(dap_phaser_filter *f, dap_phaser_filter_control *k, float sample_rate,
                                       uint32_t stages) {
  f->sample_rate = sample_rate * (float)(1u << stages);
  dap_vital_cutoff_rate(&k->cutoff, f->sample_rate);
  k->block = DAP_PHASER_FILTER_BLOCK << stages;
  k->glide_scale = 1.0f / (float)(1u << stages);
}

/* The stand-alone filter's block start: the parameters latched now, the ramps over the block (exactly 1 / block: the
   scale is a power of two), the coefficient of their cutoff and the cutoff's glide toward it. */
DAP_INLINE void dap_phaser_filter_block(dap_phaser_filter *f, dap_phaser_filter_control *k) {
  const dap_phaser_filter_params *n = &f->next;
  dap_vital_controls *c = &k->controls;
  dap_vital_controls_next(c);
  dap_phaser_filter_begin(f, c->resonance.value, c->drive.value, c->blend.value, n->style, n->clean, n->cutoff);
  if (k->glide_scale != 1.0f) {
    float g = k->glide_scale;
    f->d_resonance *= g, f->d_drive *= g, f->d_peak1 *= g, f->d_peak3 *= g, f->d_peak5 *= g;
  }
  f->coefficient = dap_phaser_filter_coefficient(f, n->cutoff);
  dap_vital_cutoff_begin(&k->cutoff, n->cutoff, (int)k->reset);
  k->reset = 0;
}

/* One sample of a gliding cutoff: the coefficient of the smoothed note against the block's (Vital's loop). */
DAP_INLINE void dap_phaser_filter_glide(dap_phaser_filter *f, dap_phaser_filter_control *k) {
  f->coefficient = dap_phaser_filter_coefficient(f, dap_smooth_next(&k->cutoff.note));
}

/* One sample of the stand-alone filter. */
DAP_INLINE float dap_phaser_filter_tick(dap_phaser_filter *f, dap_phaser_filter_control *k, float x) {
  if (f->phase == 0) dap_phaser_filter_block(f, k);
  if (dap_vital_cutoff_moving(&k->cutoff)) dap_phaser_filter_glide(f, k);
  float y = dap_phaser_filter_sample(f, x, f->coefficient);
  if (++f->phase == k->block) {
    dap_phaser_filter_end(f);
    f->phase = 0;
  }
  return y;
}

DAP_INLINE void dap_phaser_filter_process(dap_phaser_filter *f, dap_phaser_filter_control *k, const float *in,
                                          float *out, uint32_t frames) {
  dap_phaser_filter s = *f;
  for (uint32_t i = 0; i < frames; i++) out[i] = dap_phaser_filter_tick(&s, k, in[i]);
  *f = s;
}

/* A module's reset: the core's hardReset, and the cutoff lands at the next boundary. */
DAP_INLINE void dap_phaser_filter_module_reset(dap_phaser_filter *f, dap_phaser_filter_control *k) {
  dap_phaser_filter_reset(f);
  dap_vital_controls_reset(&k->controls);
  k->reset = 1;
}

#ifdef __wasm_simd128__
#include "../lib/simd.h"

/* Up to four filters in the four lanes of one f32x4: the channels of the stand-alone module, the left and right
   filters of the phaser effect. The lanes share one scalar dap_phaser_filter for the settings, the ramps and the base
   cutoff, stepped once per sample and splatted; only the audio state is per lane, and the coefficient may differ per
   lane (the effect's channels sweep their own cutoffs). Lane l computes what dap_phaser_filter_sample computes for
   filter l, operation for operation (c/lib/simd.h). The twelve stages cannot share one vector instead: each needs
   the previous stage's output of the same sample, and the feedback needs the last stage's output of the previous
   sample, so a filter is one serial chain per sample and only separate filters run side by side.
   VERIFIED (scripts/ab.mjs, 2026-12-04, Apple M5 Max, Node 26.13.1 and Bun 1.4.3): that chain's latency, not the
   operation count, sets the speed. One, two or four lanes take the same 52.8 to 53.4 ns per sample, and the scalar
   phaser effect, whose left and right chains the CPU overlaps, takes 30 ns per channel and sample where this module,
   one channel after the other, takes 51. A probe build without the twelve stages ran at 0.41 of the scalar module's
   time (Node, stereo): the stages are 59% of a sample, the feedback path with its two one-poles and the saturation
   the other 41%.
   VERIFIED: tests/filters/phaser_simd.test.ts renders 1 to 5 channels with every parameter, a NaN, an infinity,
   subnormal input and a reset through this path and through the scalar one (the module built without -msimd128), in
   random block splits: equal bit for bit. The Vital fixtures of tests/filters/phaser_filter.test.ts run this path.
   VERIFIED (scripts/ab.mjs against main's scalar build, 2026-12-04, Apple M5 Max, 40 rounds of 5 s after 20 s of
   warm-up, median ns per sample, Node 26.13.1 / Bun 1.4.3): stereo 52.0 -> 26.7 / 51.1 -> 26.4 (x0.51 / x0.52), four
   channels 50.8 -> 13.3 / 51.0 -> 13.2 (x0.26), mono 51.4 -> 52.9 / 51.8 -> 53.2 (x1.03 / x1.03, outside that run's
   spread of a build against itself, x0.99 to x1.01). Mono stays on the lanes: a scalar fallback inside the SIMD
   module ran at x1.00 to x1.05 in Node and x1.09 to x1.13 in Bun. */
typedef struct {
  dap_lib4_one_pole stages[DAP_PHASER_FILTER_STAGES], remove_lows, remove_highs;
  dap_f32x4 allpass_output;
} dap_phaser_filter4_lanes;

/* dap_phaser_filter_clear on every lane. */
DAP_INLINE void dap_phaser_filter4_clear(dap_phaser_filter4_lanes *v) {
  v->allpass_output = dap_lib4_splat(0.0f);
  for (int i = 0; i < DAP_PHASER_FILTER_STAGES; ++i) dap_lib4_one_pole_reset(&v->stages[i]);
  dap_lib4_one_pole_reset(&v->remove_lows);
  dap_lib4_one_pole_reset(&v->remove_highs);
}

/* dap_phaser_filter_end on every lane. */
DAP_INLINE void dap_phaser_filter4_end(dap_phaser_filter4_lanes *v) {
  for (int i = 0; i < DAP_PHASER_FILTER_STAGES; ++i) dap_lib4_one_pole_flush(&v->stages[i]);
  dap_lib4_one_pole_flush(&v->remove_lows);
  dap_lib4_one_pole_flush(&v->remove_highs);
  v->allpass_output = dap_lib4_flush(v->allpass_output);
}

/* dap_phaser_filter_sample on every lane: f holds the shared settings and steps the shared ramps. */
DAP_INLINE dap_f32x4 dap_phaser_filter4_sample(dap_phaser_filter *f, dap_phaser_filter4_lanes *v, dap_f32x4 audio_in,
                                               dap_f32x4 coefficient) {
  f->cur_resonance += f->d_resonance;
  f->cur_drive += f->d_drive;
  f->cur_peak1 += f->d_peak1;
  f->cur_peak3 += f->d_peak3;
  f->cur_peak5 += f->d_peak5;

  dap_f32x4 lows_coefficient = dap_lib4_min(coefficient * DAP_PHASER_FILTER_CLEAR_RATIO, dap_lib4_splat(0.9f));
  dap_f32x4 lows = dap_lib4_one_pole_tick_basic(&v->remove_lows, v->allpass_output, lows_coefficient);
  dap_f32x4 highs =
      dap_lib4_one_pole_tick_basic(&v->remove_highs, lows, coefficient * (1.0f / DAP_PHASER_FILTER_CLEAR_RATIO));
  dap_f32x4 filter_state = f->cur_resonance * (lows - highs);
  if (f->clean) filter_state = dap_lib4_f_tanh(filter_state);
  dap_f32x4 filter_input = dap_lib4_mul_add(f->cur_drive * audio_in, dap_lib4_splat(f->invert_mult), filter_state);
  dap_f32x4 all_pass_input = f->clean ? filter_input : dap_lib4_f_hard_tanh(filter_input);

  dap_f32x4 peak_out[3];
  for (int group = 0; group < 3; ++group) {
    for (int i = group * DAP_PHASER_FILTER_PEAK_STAGE; i < (group + 1) * DAP_PHASER_FILTER_PEAK_STAGE; ++i) {
      dap_f32x4 stage_out = dap_lib4_one_pole_tick_basic(&v->stages[i], all_pass_input, coefficient);
      all_pass_input = dap_lib4_mul_add(all_pass_input, stage_out, dap_lib4_splat(-2.0f));
    }
    peak_out[group] = all_pass_input;
  }
  dap_f32x4 all_pass_output_1_3 =
      dap_lib4_mul_add(f->cur_peak1 * peak_out[0], dap_lib4_splat(f->cur_peak3), peak_out[1]);
  v->allpass_output = dap_lib4_mul_add(all_pass_output_1_3, dap_lib4_splat(f->cur_peak5), peak_out[2]);
  return (audio_in + f->invert_mult * v->allpass_output) * 0.5f;
}


/* dap_phaser_filter_coefficient on every lane: lane l's cutoff (MIDI note) relative to lane l's base cutoff, as a
   note and as a frequency ratio (dap_phaser_filter's base_midi and base_frequency). */
DAP_INLINE dap_f32x4 dap_phaser_filter4_coefficient(const dap_lib_lookup *lookup, dap_f32x4 base_midi,
                                                    dap_f32x4 base_frequency, dap_f32x4 midi_cutoff) {
  dap_f32x4 midi_delta = midi_cutoff - base_midi;
  dap_f32x4 frequency =
      dap_lib4_min(base_frequency * dap_lib4_f_midi_offset_to_ratio(midi_delta), dap_lib4_splat(1.0f));
  return dap_lib4_lookup_cubic(lookup, frequency);
}

/* The stand-alone module's channels in lanes: a module sets all its channels alike, so one scalar core serves the
   group's parameters, ramps and coefficient; its audio state stays unused. */
typedef struct {
  dap_phaser_filter s;
  dap_phaser_filter_control k;
  dap_phaser_filter4_lanes lanes;
} dap_phaser_filter4;

DAP_INLINE void dap_phaser_filter4_init(dap_phaser_filter4 *v, float sample_rate, dap_lib_lookup lookup) {
  dap_phaser_filter_init(&v->s, sample_rate, lookup);
  dap_phaser_filter_control_init(&v->k, sample_rate);
  dap_phaser_filter4_clear(&v->lanes);
}

DAP_INLINE void dap_phaser_filter4_reset(dap_phaser_filter4 *v) {
  dap_phaser_filter_module_reset(&v->s, &v->k);
  dap_phaser_filter4_clear(&v->lanes);
}

/* Four channels, one per lane: lane c reads in[c] and writes out[c]. A group with fewer channels points the other
   lanes at silence and a scratch buffer; they cost nothing extra, because a sample's chain of dependent operations,
   not the operation count, sets the speed. */
DAP_INLINE void dap_phaser_filter4_process(dap_phaser_filter4 *v, const float *const in[4], float *const out[4],
                                           uint32_t frames) {
  /* The lanes stay in memory: copied into locals like s, they ran 24% slower in JavaScriptCore (Bun 1.4.3, 32.1 against
     25.9 ns per sample, stereo) and no faster in V8. */
  dap_phaser_filter s = v->s;
  for (uint32_t i = 0; i < frames; i++) {
    if (s.phase == 0) dap_phaser_filter_block(&s, &v->k);
    if (dap_vital_cutoff_moving(&v->k.cutoff)) dap_phaser_filter_glide(&s, &v->k);
    dap_f32x4 x = dap_lib4_make(in[0][i], in[1][i], in[2][i], in[3][i]);
    dap_f32x4 y = dap_phaser_filter4_sample(&s, &v->lanes, x, dap_lib4_splat(s.coefficient));
    out[0][i] = dap_lib4_lane(y, 0);
    out[1][i] = dap_lib4_lane(y, 1);
    out[2][i] = dap_lib4_lane(y, 2);
    out[3][i] = dap_lib4_lane(y, 3);
    if (++s.phase == v->k.block) {
      dap_phaser_filter4_end(&v->lanes);
      s.phase = 0;
    }
  }
  v->s = s;
}
#endif

#endif
