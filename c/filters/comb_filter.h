/* Comb and flanger filter with a filtered feedback path, ported from Vital
   (vendor/vital/src/synthesis/filters/comb_filter.cpp, CombFilter, Copyright 2013-2019 Matt Tytel,
   GPL-3.0-or-later). A delay line of one period of the cutoff frequency feeds back through two one-pole filters, so
   the comb's peaks (or notches) sit near the cutoff and its harmonics, and the filters choose which harmonics ring.

   Three feedback styles: comb (the scaled input plus the delayed, filtered output; the loop saturates through
   futils::hardTanh), positive flange (the delayed signal, filtered, added to the dry input) and negative flange (the
   same, subtracted, at half the delay). Two filter styles shape the feedback: low/high blend (a lowpass at the cutoff
   plus transpose and its highpass complement, mixed by blend, then a highpass four octaves below the cutoff) and band
   spread (a band around the cutoff plus transpose that widens with blend, up to four octaves either side). Vital
   numbers its filter feedback style + 3 * filter style; the style parameter keeps that numbering, so Vital's style
   values carry over unchanged, where separate feedback and filter style parameters would need a mapping.

   Parameters, in Vital's units unless stated: style 0 to 5 (low/high comb, low/high positive flange, low/high
   negative flange, band-spread comb, band-spread positive flange, band-spread negative flange); cutoff in Hz from
   12.98 to 21096 (MIDI notes 8 to 136), which the port turns into Vital's MIDI note with Vital's frequencyToMidiNote;
   resonance 0 to 1, the feedback (for the combs 0.5 is none, 0 and 1 the strongest negative and positive feedback; for
   the flanges 0 is none); blend 0 to 2 (Vital's pass blend); transpose in semitones from -48 to 84, the shift of the
   feedback filters against the cutoff.
   VERIFIED: the ranges and defaults are Vital's filter parameters in vendor/vital/src/common/synth_parameters.cpp
   (filter_parameter_list, all linear, so no scale applies; FilterModule and CombModule pass them to CombFilter as they
   are): filter_N_style, default 0 (CombFilter splits it into style % 3 and style / 3, so the comb uses 0 to 5),
   filter_N_cutoff 8 to 136, default 60 (12.978, 21096.16 and 261.63 Hz, utils::midiNoteToFrequency in float),
   filter_N_resonance 0 to 1, default 0.5, filter_N_blend 0 to 2, default 0, and filter_N_blend_transpose ("Comb Blend
   Offset") 0 to 84, default 42: Vital puts the feedback filters 42 semitones above the cutoff by default. The
   transpose range keeps the port's -48 below Vital's 0, explicitly: CombFilter::setupFilter adds the transpose
   unclamped (only the resulting frequencies are clamped to 1 Hz and the Nyquist margin), and the recordings drive it
   down to -24.
   Like every Vital port here, parameters take effect at the next 64-sample boundary counted from the stream start.
   There the port computes Vital's setupFilter and then, as Vital does within one process() call, moves feedback,
   scale, filter gains and coefficients linearly to the new values over the 64 samples; the stream starts from zeros,
   so the first block fades in.
   A reset clears the audio state at its own sample: the whole delay line (both halves) and the two one-poles. Its
   control part waits for the next boundary, as Vital's kReset trigger does: scale and filter gains are held at 0 for
   that block and fade in over the next, feedback and coefficients jump to their targets, and the 64-sample grid runs
   on. A deliberate deviation from Vital: CombFilter::reset clears only the max_period + 1 newest samples of the line,
   so a longer period after the reset reads input from before it; here a reset erases all past input, so after it
   silence gives a fresh instance's silence. VERIFIED: per a probe timing 20,000 Engine.reset()
   calls (Bun 1.4.3, Apple M5 Max, 2026-12-04), clearing the whole line costs 2.1 us per stereo reset.

   The loop is one sample longer than the period P = sample_rate / cutoff, because Vital reads the delay line before
   it writes the current sample: the comb's response is scale HP / (1 - feedback HP z^-(P + 1)), HP the four-octaves-
   down highpass, when the blend leaves the first filter transparent. VERIFIED: per tests/filters/comb_filter.test.ts,
   tones from 500 Hz to 2 kHz follow that formula within 0.05 dB (low/high comb at 1 kHz, resonance 0.9, blend 1), so
   the first peak sits below the cutoff: near 989.5 Hz, 18 cents flat, in a probe that scanned 940 to 1020 Hz.

   The delay line is Vital's Memory (c/lib/memory.h) of 25,000 samples, as Vital's comb module allocates it, rounded
   up to 32,768; the period is capped at 32,760 samples, so below sample_rate / 32,760 Hz (1.5 Hz at 48 kHz, 23 Hz at
   768 kHz) the comb stops following the cutoff. Each channel owns dap_comb_filter_floats() floats (256 KiB). Values
   written into the delay line pass through dap_flush, and so do the one-pole states at each 64-sample boundary;
   Vital flushes neither.
   VERIFIED: per tests/filters/comb_filter.test.ts, the output equals Vital's bit for bit on all six styles, on
   parameter changes across a style switch and on a reset, except two band-spread cases (800 Hz and 2 kHz), where
   musl's tanf rounds the feedback filter's coefficient 1 ULP away from Apple's and the output differs by 2.8e-7 at
   most. After a reset, at a boundary or 36 frames before one, a ringing comb with silent input gives exact zeros from
   the reset's sample on.
   VERIFIED: per the same tests (reset_period), after Vital's reset at a 2 kHz cutoff a 30 Hz cutoff reads the old
   input back, up to 0.96 on silence, where the port gives exact zeros; before the reset the two agree within 3.0e-7
   (musl's tanf in the 2 kHz coefficient; the core compiled natively with Apple's libm matched bit for bit). Per
   tests/runtime.test.ts, after a reset silence gives a fresh instance's output bit for bit, also off the grid and
   with every parameter moved after the reset. */
#ifndef DAP_COMB_FILTER_H
#define DAP_COMB_FILTER_H

#include "../lib/futils.h"
#include "../lib/memory.h"
#include "../lib/one_pole.h"

enum {
  DAP_COMB_FILTER_STYLE = 0,
  DAP_COMB_FILTER_CUTOFF = 1,
  DAP_COMB_FILTER_RESONANCE = 2,
  DAP_COMB_FILTER_BLEND = 3,
  DAP_COMB_FILTER_TRANSPOSE = 4,
  DAP_COMB_FILTER_PARAMS = 5
};
enum { DAP_COMB_FILTER_COMB, DAP_COMB_FILTER_POSITIVE_FLANGE, DAP_COMB_FILTER_NEGATIVE_FLANGE };
#define DAP_COMB_FILTER_BLOCK 64u
#define DAP_COMB_FILTER_MEMORY 25000 /* CombModule::kMaxFeedbackSamples */
#define DAP_COMB_FILTER_FLANGE_SCALE 0.70710678119f
#define DAP_LIB_MIN_NYQUIST_MULT 0.45351473923f /* common.h kMinNyquistMult */

typedef struct {
  float sample_rate;
  dap_lib_memory memory;
  dap_lib_one_pole filter1, filter2;
  /* parameters set since the last boundary; midi is the cutoff as a MIDI note */
  float midi, resonance, blend, transpose;
  int32_t style;
  uint32_t reset_pending;
  /* Vital's members: the values the current block moves to */
  int32_t feedback_style;
  float feedback, scale, low_gain, high_gain, filter_coefficient, filter2_coefficient, max_period;
  /* the current block's values and their per-sample steps */
  float cur_feedback, cur_scale, cur_low_gain, cur_high_gain, cur_coefficient, cur_coefficient2;
  float step_feedback, step_scale, step_low_gain, step_high_gain, step_coefficient, step_coefficient2;
  float period;
  uint32_t phase; /* frames into the current 64-frame block */
} dap_comb_filter;

/* Floats of delay line one channel needs. */
DAP_INLINE uint32_t dap_comb_filter_floats(void) { return dap_lib_memory_floats(DAP_COMB_FILTER_MEMORY); }

DAP_INLINE void dap_comb_filter_set(dap_comb_filter *c, uint32_t param, float value) {
  switch (param) {
    case DAP_COMB_FILTER_STYLE: c->style = dap_lib_to_int(dap_clamp(value, 0.0f, 5.0f)); break;
    case DAP_COMB_FILTER_CUTOFF: /* Vital's notes 8 and 136, as utils::midiNoteToFrequency computes them */
      c->midi = dap_lib_frequency_to_midi_note(dap_clamp(value, 12.978272438049316f, 21096.16015625f));
      break;
    case DAP_COMB_FILTER_RESONANCE: c->resonance = dap_clamp(value, 0.0f, 1.0f); break;
    case DAP_COMB_FILTER_BLEND: c->blend = dap_clamp(value, 0.0f, 2.0f); break;
    case DAP_COMB_FILTER_TRANSPOSE: c->transpose = dap_clamp(value, -48.0f, 84.0f); break;
    default: break;
  }
}

/* Clears the audio state at its sample: the whole delay line (both halves) and the two one-poles. Vital's own reset
   (CombFilter::reset) clears only the max_period + 1 newest samples, which a longer period after the reset reads
   again; its control part (gains to 0, coefficients jump) waits for the next boundary, as in Vital. */
DAP_INLINE void dap_comb_filter_reset(dap_comb_filter *c) {
  dap_lib_memory_clear_all(&c->memory);
  dap_lib_one_pole_reset(&c->filter1);
  dap_lib_one_pole_reset(&c->filter2);
  c->reset_pending = 1;
}

/* buffer: dap_comb_filter_floats() floats, owned by the caller. */
DAP_INLINE void dap_comb_filter_init(dap_comb_filter *c, float sample_rate, float *buffer) {
  c->sample_rate = sample_rate;
  dap_lib_memory_init(&c->memory, buffer, DAP_COMB_FILTER_MEMORY);
  dap_lib_one_pole_reset(&c->filter1);
  dap_lib_one_pole_reset(&c->filter2);
  dap_comb_filter_set(c, DAP_COMB_FILTER_STYLE, 0.0f);
  dap_comb_filter_set(c, DAP_COMB_FILTER_CUTOFF, 261.62557983398438f); /* Vital's note 60 */
  dap_comb_filter_set(c, DAP_COMB_FILTER_RESONANCE, 0.5f);
  dap_comb_filter_set(c, DAP_COMB_FILTER_BLEND, 0.0f);
  dap_comb_filter_set(c, DAP_COMB_FILTER_TRANSPOSE, 42.0f);
  c->reset_pending = 0;
  /* CombFilter's constructor: everything 0, max_period_ = Memory::kMinPeriod */
  c->feedback_style = DAP_COMB_FILTER_COMB;
  c->feedback = c->scale = c->low_gain = c->high_gain = c->filter_coefficient = c->filter2_coefficient = 0.0f;
  c->max_period = DAP_LIB_MEMORY_MIN_PERIOD;
  c->phase = 0;
}

/* CombFilter::setupFilter from the latched parameters, in Vital's operation order. */
DAP_INLINE void dap_comb_filter_setup(dap_comb_filter *c) {
  float sample_rate = c->sample_rate;
  c->feedback_style = c->style % 3;
  float resonance = dap_lib_clamp(c->resonance, 0.0f, 1.0f);
  if (c->feedback_style == DAP_COMB_FILTER_COMB) {
    float feedback = dap_lib_interpolate(-1.0f, 1.0f, resonance);
    feedback /= dap_lib_sqrt(fabsf(feedback) + 0.00001f);
    c->feedback = feedback;
    c->scale = -feedback * feedback * 0.5f + 1.0f;
  } else {
    c->feedback = dap_lib_interpolate(0.0f, 1.0f, resonance);
    c->scale = 1.0f / (c->feedback + 1.0f);
  }

  float midi_cutoff = c->midi;
  float min_nyquist = sample_rate * DAP_LIB_MIN_NYQUIST_MULT;
  float blend = c->blend;
  float min_cutoff = midi_cutoff - 4 * DAP_LIB_NOTES_PER_OCTAVE;
  float filter1_cutoff, filter2_cutoff;
  if (c->style / 3 == 1) { /* band spread */
    float center_midi_cutoff = midi_cutoff + c->transpose;
    float midi_band_range = (blend * 0.5f * 8.0f + 0.0f) * DAP_LIB_NOTES_PER_OCTAVE;
    float filter_midi_cutoff = center_midi_cutoff + midi_band_range;
    float filter2_midi_cutoff = dap_lib_max(min_cutoff, center_midi_cutoff - midi_band_range);
    filter1_cutoff = dap_lib_midi_note_to_frequency(filter_midi_cutoff);
    filter2_cutoff = dap_lib_midi_note_to_frequency(filter2_midi_cutoff);
    filter1_cutoff = dap_lib_clamp(filter1_cutoff, 1.0f, sample_rate / 2.1f);
    filter2_cutoff = dap_lib_clamp(filter2_cutoff, 1.0f, sample_rate / 2.1f);
    c->low_gain = filter2_cutoff / filter1_cutoff + 1.0f;
    c->high_gain = 0.0f;
  } else { /* low/high blend */
    c->low_gain = dap_lib_clamp(-blend + 2.0f, 0.0f, 1.0f);
    c->high_gain = dap_lib_clamp(blend, 0.0f, 1.0f);
    filter1_cutoff = dap_lib_midi_note_to_frequency(midi_cutoff + c->transpose);
    filter2_cutoff = dap_lib_midi_note_to_frequency(min_cutoff);
    filter1_cutoff = dap_lib_clamp(filter1_cutoff, 1.0f, min_nyquist);
    filter2_cutoff = dap_lib_clamp(filter2_cutoff, 1.0f, min_nyquist);
  }
  c->filter_coefficient = dap_lib_one_pole_coefficient(filter1_cutoff, sample_rate);
  c->filter2_coefficient = dap_lib_one_pole_coefficient(filter2_cutoff, sample_rate);
}

/* The start of CombFilter::processFilter for one 64-sample block: new targets, the reset, the per-sample steps and the
   period, which is constant within a block because the cutoff is. */
DAP_INLINE void dap_comb_filter_block(dap_comb_filter *c) {
  dap_lib_one_pole_flush(&c->filter1);
  dap_lib_one_pole_flush(&c->filter2);
  float feedback = c->feedback, coefficient = c->filter_coefficient, coefficient2 = c->filter2_coefficient;
  float scale = c->scale, low_gain = c->low_gain, high_gain = c->high_gain;
  dap_comb_filter_setup(c);

  float sample_rate = c->sample_rate;
  float min_frequency = dap_lib_midi_note_to_frequency(c->midi);
  float min_nyquist = sample_rate * DAP_LIB_MIN_NYQUIST_MULT;
  c->max_period = sample_rate / dap_lib_clamp(min_frequency, 1.0f, min_nyquist);
  float min_period = DAP_LIB_MEMORY_MIN_PERIOD;
  if (c->feedback_style == DAP_COMB_FILTER_NEGATIVE_FLANGE) min_period *= 2.0f;
  float memory_max = (float)dap_lib_memory_max_period(&c->memory) - 5.0f;
  c->max_period = dap_lib_clamp(c->max_period, min_period, memory_max);

  if (c->reset_pending) { /* CombFilter::reset's gains (its state was cleared at the reset), then the jump */
    c->scale = c->low_gain = c->high_gain = 0.0f;
    feedback = dap_lib_mask_load(feedback, c->feedback, 1);
    coefficient = dap_lib_mask_load(coefficient, c->filter_coefficient, 1);
    coefficient2 = dap_lib_mask_load(coefficient2, c->filter2_coefficient, 1);
    scale = dap_lib_mask_load(scale, c->scale, 1);
    low_gain = dap_lib_mask_load(low_gain, c->low_gain, 1);
    high_gain = dap_lib_mask_load(high_gain, c->high_gain, 1);
    c->reset_pending = 0;
  }

  const float tick_increment = 1.0f / (float)DAP_COMB_FILTER_BLOCK;
  c->cur_feedback = feedback;
  c->cur_coefficient = coefficient;
  c->cur_coefficient2 = coefficient2;
  c->cur_scale = scale;
  c->cur_low_gain = low_gain;
  c->cur_high_gain = high_gain;
  c->step_feedback = (c->feedback - feedback) * tick_increment;
  c->step_coefficient = (c->filter_coefficient - coefficient) * tick_increment;
  c->step_scale = (c->scale - scale) * tick_increment;
  c->step_coefficient2 = (c->filter2_coefficient - coefficient2) * tick_increment;
  c->step_low_gain = (c->low_gain - low_gain) * tick_increment;
  c->step_high_gain = (c->high_gain - high_gain) * tick_increment;

  float base_frequency = dap_lib_midi_note_to_frequency(c->midi);
  float frequency = base_frequency * dap_lib_f_midi_offset_to_ratio(c->midi - c->midi);
  c->period = dap_lib_clamp(sample_rate / frequency, min_period, memory_max);
}

/* The two feedback filters of every style: a lowpass, its highpass complement mixed by the gains, then a highpass. */
DAP_INLINE float dap_comb_filter_shape(dap_comb_filter *c, float x) {
  float low_output = dap_lib_one_pole_tick_basic(&c->filter1, x, c->cur_coefficient);
  float high_output = x - low_output;
  float stage1_output = dap_lib_mul_add(c->cur_low_gain * low_output, c->cur_high_gain, high_output);
  float stage2_output = dap_lib_one_pole_tick_basic(&c->filter2, stage1_output, c->cur_coefficient2);
  return stage1_output - stage2_output;
}

DAP_INLINE float dap_comb_filter_tick(dap_comb_filter *c, float x) {
  if (c->phase == 0) dap_comb_filter_block(c);
  c->phase = (c->phase + 1u) % DAP_COMB_FILTER_BLOCK;
  c->cur_feedback += c->step_feedback;
  c->cur_coefficient += c->step_coefficient;
  c->cur_coefficient2 += c->step_coefficient2;
  c->cur_scale += c->step_scale;
  c->cur_low_gain += c->step_low_gain;
  c->cur_high_gain += c->step_high_gain;

  if (c->feedback_style == DAP_COMB_FILTER_COMB) {
    float read = dap_lib_memory_get(&c->memory, c->period);
    float result = dap_comb_filter_shape(c, dap_lib_mul_add(c->cur_scale * x, read, c->cur_feedback));
    dap_lib_memory_push(&c->memory, dap_flush(dap_lib_f_hard_tanh(result)));
    return result;
  }
  float scaled_input = x * DAP_COMB_FILTER_FLANGE_SCALE;
  if (c->feedback_style == DAP_COMB_FILTER_POSITIVE_FLANGE) {
    float filter_output = dap_comb_filter_shape(c, dap_lib_memory_get(&c->memory, c->period));
    dap_lib_memory_push(&c->memory, dap_flush(scaled_input + dap_lib_f_hard_tanh(filter_output * c->cur_feedback)));
    return scaled_input * c->cur_scale + filter_output;
  }
  float filter_output = dap_comb_filter_shape(c, dap_lib_memory_get(&c->memory, c->period * 0.5f));
  dap_lib_memory_push(&c->memory, dap_flush(scaled_input - dap_lib_f_hard_tanh(filter_output * c->cur_feedback)));
  return scaled_input * c->cur_scale - filter_output;
}

DAP_INLINE void dap_comb_filter_process(dap_comb_filter *c, const float *in, float *out, uint32_t frames) {
  dap_comb_filter s = *c;
  for (uint32_t i = 0; i < frames; i++) out[i] = dap_comb_filter_tick(&s, in[i]);
  *c = s;
}

#ifdef __wasm_simd128__
#include "../lib/simd.h"

/* Up to four channels in the four lanes of one f32x4, as in ladder_filter.h. A module sets and resets all its channels
   alike, so the lanes share one scalar core for the block setup (four powf and two tanf per block), the ramps and the
   period, stepped once per sample and splatted; only the delay lines and the one-poles are per lane. Lane c computes
   what dap_comb_filter_tick computes for channel c, operation for operation (c/lib/simd.h). The lines stay one per
   lane, each dap_comb_filter_floats() floats; since every lane reads the same period, a read loads the same four
   positions of each line and transposes them. Lanes past the group's channels read lane 0's line and write nothing.
   VERIFIED: tests/effects/delay_simd.test.ts renders 1 to 5 channels with all six styles, parameter steps and two
   resets in random block splits through this path and through the scalar one (the module built without -msimd128):
   equal bit for bit.
   VERIFIED: per scripts/ab.mjs against main's scalar build, 2026-12-04, Apple M5 Max, 20 rounds of 1 s after 20 s of
   warm-up, median ns per sample, Node 26.13.1 / Bun 1.4.3, stereo 9.28 -> 3.45 (x0.37) / 6.43 -> 3.45 (x0.54), four
   channels 12.2 -> 3.03 (x0.25) / 8.46 -> 2.98 (x0.35; this pair under other host load), mono 9.10 -> 6.32 (x0.70) / 6.24 -> 6.13 (x0.98, inside the
   self-noise). The module grows from 12.9 to 16.6 KB. */
typedef struct {
  dap_comb_filter s; /* parameters, ramps and period; s.memory is lane 0's line, s.filter1 and s.filter2 stay unused */
  float *line[4];    /* each lane's line; lane 0's for unused lanes */
  uint32_t lanes;
  dap_lib4_one_pole filter1, filter2;
} dap_comb_filter4;

/* Floats between one lane's line and the next: one 64-byte cache line, so the lanes' writes (power-of-two lines, one
   offset) do not all fall into one cache set. */
#define DAP_COMB_FILTER4_PAD 16u

/* Floats of caller memory for a group of `lanes` channels. */
DAP_INLINE uint32_t dap_comb_filter4_floats(uint32_t lanes) {
  return lanes * (dap_comb_filter_floats() + DAP_COMB_FILTER4_PAD);
}

/* dap_comb_filter_reset on every lane. */
DAP_INLINE void dap_comb_filter4_reset(dap_comb_filter4 *v) {
  dap_comb_filter_reset(&v->s);
  for (uint32_t l = 1; l < v->lanes; ++l)
    for (uint32_t i = 0; i < 2u * v->s.memory.size; ++i) v->line[l][i] = 0.0f;
  dap_lib4_one_pole_reset(&v->filter1);
  dap_lib4_one_pole_reset(&v->filter2);
}

/* mem: dap_comb_filter4_floats(lanes) floats; lanes 1 to 4. */
DAP_INLINE void dap_comb_filter4_init(dap_comb_filter4 *v, float sample_rate, float *mem, uint32_t lanes) {
  dap_comb_filter_init(&v->s, sample_rate, mem);
  v->lanes = lanes;
  for (uint32_t l = 0; l < 4; ++l) v->line[l] = l < lanes ? mem + l * (dap_comb_filter_floats() + DAP_COMB_FILTER4_PAD) : mem;
  for (uint32_t l = 1; l < lanes; ++l)
    for (uint32_t i = 0; i < 2u * v->s.memory.size; ++i) v->line[l][i] = 0.0f;
  dap_lib4_one_pole_reset(&v->filter1);
  dap_lib4_one_pole_reset(&v->filter2);
}

/* memory.h's dap_lib_memory_get at one `past` for every lane: the scalar weights splatted, lane l from line[l]. */
DAP_INLINE dap_f32x4 dap_comb_filter4_get(const dap_comb_filter4 *v, float past) {
  const dap_lib_memory *m = &v->s.memory;
  int32_t past_index = dap_lib_to_int(past);
  float t = dap_lib_to_float(past_index) - past + 1.0f;
  float weights[4];
  dap_lib_catmull_weights(t, weights);
  uint32_t index = (m->offset - (uint32_t)past_index - 2u) & m->bitmask;
  dap_f32x4 w[4] = { dap_lib4_splat(weights[0]), dap_lib4_splat(weights[1]), dap_lib4_splat(weights[2]),
                     dap_lib4_splat(weights[3]) };
  dap_f32x4 p[4] = { dap_lib4_load(v->line[0] + index), dap_lib4_load(v->line[1] + index),
                     dap_lib4_load(v->line[2] + index), dap_lib4_load(v->line[3] + index) };
  dap_lib4_transpose(&p[0], &p[1], &p[2], &p[3]);
  return dap_lib4_weighted_sum(w, p);
}

/* memory.h's dap_lib_memory_push on every active lane. */
DAP_INLINE void dap_comb_filter4_push(dap_comb_filter4 *v, dap_f32x4 sample, uint32_t lanes) {
  dap_lib_memory *m = &v->s.memory;
  m->offset = (m->offset + 1u) & m->bitmask;
  uint32_t offset = m->offset, size = m->size;
  for (uint32_t l = 0; l < lanes; ++l) {
    float value = l == 0 ? dap_lib4_lane(sample, 0) : l == 1 ? dap_lib4_lane(sample, 1)
                : l == 2 ? dap_lib4_lane(sample, 2) : dap_lib4_lane(sample, 3);
    v->line[l][offset] = value;
    v->line[l][offset + size] = value;
  }
}

DAP_INLINE dap_f32x4 dap_comb_filter4_shape(dap_comb_filter4 *v, dap_f32x4 x) {
  const dap_comb_filter *c = &v->s;
  dap_f32x4 low_output = dap_lib4_one_pole_tick_basic(&v->filter1, x, dap_lib4_splat(c->cur_coefficient));
  dap_f32x4 high_output = x - low_output;
  dap_f32x4 stage1_output = dap_lib4_mul_add(c->cur_low_gain * low_output, dap_lib4_splat(c->cur_high_gain),
                                             high_output);
  dap_f32x4 stage2_output = dap_lib4_one_pole_tick_basic(&v->filter2, stage1_output,
                                                         dap_lib4_splat(c->cur_coefficient2));
  return stage1_output - stage2_output;
}

/* dap_comb_filter_tick after the block setup, on every lane; `style` (the block's feedback style) is a constant of the
   caller's loop, `lanes` the group's channels. */
DAP_INLINE dap_f32x4 dap_comb_filter4_tick(dap_comb_filter4 *v, dap_f32x4 x, int32_t style, uint32_t lanes) {
  dap_comb_filter *c = &v->s;
  c->phase = (c->phase + 1u) % DAP_COMB_FILTER_BLOCK;
  c->cur_feedback += c->step_feedback;
  c->cur_coefficient += c->step_coefficient;
  c->cur_coefficient2 += c->step_coefficient2;
  c->cur_scale += c->step_scale;
  c->cur_low_gain += c->step_low_gain;
  c->cur_high_gain += c->step_high_gain;

  if (style == DAP_COMB_FILTER_COMB) {
    dap_f32x4 read = dap_comb_filter4_get(v, c->period);
    dap_f32x4 result = dap_comb_filter4_shape(v, dap_lib4_mul_add(c->cur_scale * x, read,
                                                                  dap_lib4_splat(c->cur_feedback)));
    dap_comb_filter4_push(v, dap_lib4_flush(dap_lib4_f_hard_tanh(result)), lanes);
    return result;
  }
  dap_f32x4 scaled_input = x * DAP_COMB_FILTER_FLANGE_SCALE;
  if (style == DAP_COMB_FILTER_POSITIVE_FLANGE) {
    dap_f32x4 filter_output = dap_comb_filter4_shape(v, dap_comb_filter4_get(v, c->period));
    dap_comb_filter4_push(v, dap_lib4_flush(scaled_input + dap_lib4_f_hard_tanh(filter_output * c->cur_feedback)),
                          lanes);
    return scaled_input * c->cur_scale + filter_output;
  }
  dap_f32x4 filter_output = dap_comb_filter4_shape(v, dap_comb_filter4_get(v, c->period * 0.5f));
  dap_comb_filter4_push(v, dap_lib4_flush(scaled_input - dap_lib4_f_hard_tanh(filter_output * c->cur_feedback)),
                        lanes);
  return scaled_input * c->cur_scale - filter_output;
}

/* `frames` samples of one block's style from in[c] to out[c], c < lanes; the lanes above run on silence. */
DAP_INLINE void dap_comb_filter4_run(dap_comb_filter4 *v, const float *const *in, float *const *out, uint32_t from,
                                     uint32_t frames, int32_t style, uint32_t lanes) {
  for (uint32_t i = from; i < from + frames; i++) {
    dap_f32x4 x = dap_lib4_make(in[0][i], lanes > 1 ? in[1][i] : 0.0f, lanes > 2 ? in[2][i] : 0.0f,
                                lanes > 3 ? in[3][i] : 0.0f);
    dap_f32x4 y = dap_comb_filter4_tick(v, x, style, lanes);
    out[0][i] = dap_lib4_lane(y, 0);
    if (lanes > 1) out[1][i] = dap_lib4_lane(y, 1);
    if (lanes > 2) out[2][i] = dap_lib4_lane(y, 2);
    if (lanes > 3) out[3][i] = dap_lib4_lane(y, 3);
  }
}

/* Channel c < lanes reads in[c] and writes out[c]. One loop per style; a loop per lane count as well ran no faster in
   stereo and made the module 29 KB instead of 17 KB (scripts/ab.mjs, 2026-12-04). */
DAP_INLINE void dap_comb_filter4_process(dap_comb_filter4 *v, const float *const *in, float *const *out,
                                         uint32_t lanes, uint32_t frames) {
  dap_comb_filter4 st = *v;
  for (uint32_t i = 0; i < frames;) {
    if (st.s.phase == 0) {
      dap_comb_filter_block(&st.s);
      dap_lib4_one_pole_flush(&st.filter1);
      dap_lib4_one_pole_flush(&st.filter2);
    }
    uint32_t n = frames - i < DAP_COMB_FILTER_BLOCK - st.s.phase ? frames - i : DAP_COMB_FILTER_BLOCK - st.s.phase;
    switch (st.s.feedback_style) {
      case DAP_COMB_FILTER_COMB: dap_comb_filter4_run(&st, in, out, i, n, DAP_COMB_FILTER_COMB, lanes); break;
      case DAP_COMB_FILTER_POSITIVE_FLANGE:
        dap_comb_filter4_run(&st, in, out, i, n, DAP_COMB_FILTER_POSITIVE_FLANGE, lanes);
        break;
      default: dap_comb_filter4_run(&st, in, out, i, n, DAP_COMB_FILTER_NEGATIVE_FLANGE, lanes); break;
    }
    i += n;
  }
  *v = st;
}
#endif

#endif
