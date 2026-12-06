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
   Glides, this port's: from that boundary a new value glides in two stages (c/lib/smooth.h's dap_smooth2), the
   cutoff over Vital's 31.8 ms (DAP_SMOOTH_VITAL) in MIDI notes, resonance, blend and transpose over 10 ms, linearly.
   As Vital's CombFilter does with the audio-rate cutoff of its FilterModule (midi_cutoff_buffer), the delay line is
   read at a period per sample while the cutoff glides, and setupFilter takes the block's first cutoff (Vital's
   FilterState::loadSettings, input->at(0)); resonance, blend and transpose are read once per block, so each block's
   ramp ends where their glide is at its end. In the band-spread styles the filter gain, 1 + the ratio of the band's
   corners, follows the blend per sample while it glides: it falls by a quarter of its range over the first 3% of a
   blend jump from 0, so a gain ramped per block cornered there.
   Why: Vital creates resonance, blend and transpose unsmoothed and steps the cutoff with its oracle's constant
   buffer, so a jump reached the output as one block's ramp and the period stepped at each block's end. On 3d87fea
   tests/clicks.test.ts scored cutoff 3.98 / 5.00 (jump / turn), resonance 6.45 / 1.47, blend 14.78 / 1.47 and
   transpose 22.45 / 1.01; the band-spread comb's blend jumped from 0 to 0.5 scored 35.86; with feedback (positive
   band-spread flange at the default resonance) a cutoff turned over 100 ms from the default to 25, 75 or 100% of its
   range zippered at 382 to 641. VERIFIED (2026-12-07, scripts/click-scores.ts and tests/filters/comb_filter.test.ts):
   cutoff 1.01 / 1.84, resonance 1.30 / 1.45, blend 1.59 / 1.09, transpose 1.13 / 1.01; the band-spread blend 1.29 at
   worst in styles 3 to 5 at resonance 0.1, 0.5 and 0.9; that flange's cutoff turns 1.08 to 1.10.
   Why two stages for the cutoff rather than Vital's one-pole of the same 31.8 ms: the one-pole's first step is its
   steepest, which steps the read speed of the delay line, and in the flange styles at the default resonance a cutoff
   jump scored up to 6.24 with it (style 4, from the default to 25%), at most 1.32 with two stages (measured
   2026-12-07).
   Why 10 ms for the others: the library's default; Vital has no glide for them to follow.
   Measured but not held: with feedback (a resonance away from 0.5 in the comb styles, any resonance above 0 in the
   flanges) a cutoff turned over 100 ms across its whole range scores 3.3 to 307 on turn (jump 1.2 to 1.7 against it):
   the period shrinks from 3,698 samples to 3, the line is read up to several times faster than it is written, and the
   loop pitches its content up on every pass, as Vital's comb does with its per-sample period; the turn's largest second
   difference stood 196 times above that of any cutoff held still along the way (band-spread comb, resonance 0.1). A
   resonant comb or a band crossing the test tone is loud either way: at resonance 0.9 the comb held at 220 Hz reaches
   17 times the second difference of the default, and a transpose turn in the band-spread comb peaks 1.08 times above
   the band held on the tone; there the jumps score 0.26 and 1.45.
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
   768 kHz) the comb stops following the cutoff. Each channel owns dap_comb_filter_floats() floats (256 KiB, then its
   glides and their per-sample buffers, 608 bytes). Values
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
   with every parameter moved after the reset. The recordings with parameter changes (changes, reset_period) replay
   through a build with DAP_COMB_FILTER_VITAL_CHANGES 1, where every glide takes no time; the others through the
   shipped module as well.
   VERIFIED (2026-12-07): this build renders bit for bit what 3d87fea renders with no events (Object.is per sample,
   stereo noise at 0.7 with a 0.25 s tail, 3 s): at the defaults, in each style, and with each other parameter held at
   0, 25, 75 and 100% of its range, 23 renders, 7.2 million samples, through 3d87fea's wasm/filters/comb_filter.wasm
   (render() with the spec's wasm overridden).
   VERIFIED (scripts/ab.mjs against 3d87fea's build, 2026-12-07, Apple M5 Max under other agents' load (load average 7
   to 15), stereo noise, no events, six runs of 60 interleaved rounds of 1 s, median ns per sample, Node 26.13.1 / Bun
   1.4.3): median x1.04 / x1.03 (x0.97 to x1.13 / x0.95 to x1.10; 3.28 -> 3.45 ns at the lowest load), where an A/A
   control, an identical copy of 3d87fea's build in the same runs, measured x0.94 to x1.10. At rest a block checks one
   flag for its glides. The module grows from 16.6 to 25.9 KB (the sweep's loops for the three feedback styles). */
#ifndef DAP_COMB_FILTER_H
#define DAP_COMB_FILTER_H

#include "../lib/futils.h"
#include "../lib/memory.h"
#include "../lib/one_pole.h"
#include "../lib/smooth.h"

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
enum { DAP_COMB_FILTER_GLIDE_RESONANCE, DAP_COMB_FILTER_GLIDE_BLEND, DAP_COMB_FILTER_GLIDE_TRANSPOSE,
       DAP_COMB_FILTER_GLIDES };
/* Test builds set DAP_COMB_FILTER_VITAL_CHANGES to 1: every parameter then steps at the next boundary, as in Vital's
   recordings (whose oracle holds the cutoff constant within each call), to replay them. */
#ifndef DAP_COMB_FILTER_VITAL_CHANGES
#define DAP_COMB_FILTER_VITAL_CHANGES 0
#endif
#if DAP_COMB_FILTER_VITAL_CHANGES
#define DAP_COMB_FILTER_CUTOFF_SECONDS 0.0f
#define DAP_COMB_FILTER_GLIDE_SECONDS 0.0f
#else
#define DAP_COMB_FILTER_CUTOFF_SECONDS DAP_SMOOTH_VITAL /* Vital's audio-rate SmoothValue of a filter cutoff */
#define DAP_COMB_FILTER_GLIDE_SECONDS DAP_SMOOTH_SECONDS
#endif

/* The glides and, while one moves within a block (a sweep), its per-sample values: the period while the cutoff glides
   (as Vital computes it from midi_cutoff_buffer), the band-spread styles' filter gain while the blend glides. They live
   in the caller's memory after the delay line, and their loops in the noinline helpers below, so dap_comb_filter and
   its block setup stay as small as before: the process loops keep a copy of the struct in locals, and with the glides
   inside it and inlined the loops at rest ran x1.43 to x1.52 slower (Node, Bun; scripts/ab.mjs, 2026-12-07); a
   noinline setup on the caller's struct cost x1.05 to x1.16 for its two copies per block. */
typedef struct {
  dap_smooth2 cutoff;                         /* the cutoff in MIDI notes, read per sample */
  dap_smooth2 glide[DAP_COMB_FILTER_GLIDES]; /* resonance, blend and transpose, read once per block */
  float periods[DAP_COMB_FILTER_BLOCK], gains[DAP_COMB_FILTER_BLOCK];
} dap_comb_filter_glides;

typedef struct {
  float sample_rate;
  dap_lib_memory memory;
  dap_lib_one_pole filter1, filter2;
  /* the block's parameters, from the glides; midi is the cutoff as a MIDI note */
  float midi, resonance, blend, transpose;
  dap_comb_filter_glides *glides;
  int32_t style; /* set since the last boundary */
  uint32_t reset_pending;
  /* Vital's members: the values the current block moves to */
  int32_t feedback_style;
  float feedback, scale, low_gain, high_gain, filter_coefficient, filter2_coefficient, max_period;
  /* the current block's values and their per-sample steps */
  float cur_feedback, cur_scale, cur_low_gain, cur_high_gain, cur_coefficient, cur_coefficient2;
  float step_feedback, step_scale, step_low_gain, step_high_gain, step_coefficient, step_coefficient2;
  float period;
  int sweep, sweep_period, sweep_gain; /* a glide moves within the block: periods[], gains[] of the glides apply */
  int idle; /* no glide moves and none was set since the last block: the block keeps midi to transpose */
  uint32_t phase; /* frames into the current 64-frame block */
} dap_comb_filter;

/* Floats of caller memory one channel needs: its delay line and its glides. */
DAP_INLINE uint32_t dap_comb_filter_floats(void) {
  return dap_lib_memory_floats(DAP_COMB_FILTER_MEMORY) +
         (uint32_t)((sizeof(dap_comb_filter_glides) + sizeof(float) - 1u) / sizeof(float));
}

DAP_INLINE void dap_comb_filter_set(dap_comb_filter *c, uint32_t param, float value) {
  dap_smooth2 *g = c->glides->glide;
  c->idle = 0;
  switch (param) {
    case DAP_COMB_FILTER_STYLE: c->style = dap_lib_to_int(dap_clamp(value, 0.0f, 5.0f)); break;
    case DAP_COMB_FILTER_CUTOFF: /* Vital's notes 8 and 136, as utils::midiNoteToFrequency computes them */
      dap_smooth2_set(&c->glides->cutoff,
                      dap_lib_frequency_to_midi_note(dap_clamp(value, 12.978272438049316f, 21096.16015625f)));
      break;
    case DAP_COMB_FILTER_RESONANCE:
      dap_smooth2_set(&g[DAP_COMB_FILTER_GLIDE_RESONANCE], dap_clamp(value, 0.0f, 1.0f));
      break;
    case DAP_COMB_FILTER_BLEND: dap_smooth2_set(&g[DAP_COMB_FILTER_GLIDE_BLEND], dap_clamp(value, 0.0f, 2.0f)); break;
    case DAP_COMB_FILTER_TRANSPOSE:
      dap_smooth2_set(&g[DAP_COMB_FILTER_GLIDE_TRANSPOSE], dap_clamp(value, -48.0f, 84.0f));
      break;
    default: break;
  }
}

/* The rest of a block's samples of a glide that moves, from its value `v` after the first; its value after the last. */
static inline __attribute__((noinline)) float dap_comb_filter_glide_run(dap_smooth2 *s, float v) {
  for (uint32_t i = 1; i < DAP_COMB_FILTER_BLOCK && dap_smooth2_moving(s); ++i) v = dap_smooth2_next(s);
  return v;
}

/* The value of a two-stage glide after the samples of one 64-sample block (dap_delay_glide_block in
   effects/delay.h): at rest one dap_smooth2_next, which gives the target itself. */
DAP_INLINE float dap_comb_filter_glide_block(dap_smooth2 *s) {
  float v = dap_smooth2_next(s);
  return dap_smooth2_moving(s) ? dap_comb_filter_glide_run(s, v) : v;
}

/* A glide's value at each of a block's samples. */
static inline __attribute__((noinline)) void dap_comb_filter_glide_fill(dap_smooth2 *s, float *values) {
  for (uint32_t i = 0; i < DAP_COMB_FILTER_BLOCK; ++i) values[i] = dap_smooth2_next(s);
}

/* Clears the audio state at its sample: the whole delay line (both halves) and the two one-poles. Vital's own reset
   (CombFilter::reset) clears only the max_period + 1 newest samples, which a longer period after the reset reads
   again; its control part (gains to 0, coefficients jump) waits for the next boundary, as in Vital. */
DAP_INLINE void dap_comb_filter_reset(dap_comb_filter *c) {
  dap_lib_memory_clear_all(&c->memory);
  dap_lib_one_pole_reset(&c->filter1);
  dap_lib_one_pole_reset(&c->filter2);
  c->reset_pending = 1;
  for (int k = 0; k < DAP_COMB_FILTER_GLIDES; ++k) dap_smooth2_reset(&c->glides->glide[k]);
  dap_smooth2_reset(&c->glides->cutoff);
  c->idle = 0; /* the next block ends the glides' freshness */
}

/* buffer: dap_comb_filter_floats() floats, owned by the caller. */
DAP_INLINE void dap_comb_filter_init(dap_comb_filter *c, float sample_rate, float *buffer) {
  c->sample_rate = sample_rate;
  dap_lib_memory_init(&c->memory, buffer, DAP_COMB_FILTER_MEMORY);
  c->glides = (dap_comb_filter_glides *)(void *)(buffer + dap_lib_memory_floats(DAP_COMB_FILTER_MEMORY));
  dap_lib_one_pole_reset(&c->filter1);
  dap_lib_one_pole_reset(&c->filter2);
  /* Snaps: a thousandth of a note (0.1 cent; as vital_filter.h's cutoff), a millionth of the linear ranges, 1e-4 of a
     semitone. */
  static const float snap[DAP_COMB_FILTER_GLIDES] = { 1e-6f, 1e-6f, 1e-4f };
  float a = dap_smooth_coefficient2(DAP_COMB_FILTER_GLIDE_SECONDS, sample_rate);
  for (int k = 0; k < DAP_COMB_FILTER_GLIDES; ++k) dap_smooth2_init(&c->glides->glide[k], 0.0f, a, snap[k]);
  float cutoff_a = dap_smooth_coefficient2(DAP_COMB_FILTER_CUTOFF_SECONDS, sample_rate);
  dap_smooth2_init(&c->glides->cutoff, 0.0f, cutoff_a, 1e-3f);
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

/* The band-spread styles' corners (filter1 at the band's top, filter2 at its bottom) for a cutoff, a transpose and a
   blend, and their filter gain, 1 + bottom / top: setupFilter's band-spread branch. */
DAP_INLINE float dap_comb_filter_band(float midi_cutoff, float transpose, float blend, float sample_rate,
                                      float *filter1_cutoff, float *filter2_cutoff) {
  float min_cutoff = midi_cutoff - 4 * DAP_LIB_NOTES_PER_OCTAVE;
  float center_midi_cutoff = midi_cutoff + transpose;
  float midi_band_range = (blend * 0.5f * 8.0f + 0.0f) * DAP_LIB_NOTES_PER_OCTAVE;
  float filter_midi_cutoff = center_midi_cutoff + midi_band_range;
  float filter2_midi_cutoff = dap_lib_max(min_cutoff, center_midi_cutoff - midi_band_range);
  *filter1_cutoff = dap_lib_midi_note_to_frequency(filter_midi_cutoff);
  *filter2_cutoff = dap_lib_midi_note_to_frequency(filter2_midi_cutoff);
  *filter1_cutoff = dap_lib_clamp(*filter1_cutoff, 1.0f, sample_rate / 2.1f);
  *filter2_cutoff = dap_lib_clamp(*filter2_cutoff, 1.0f, sample_rate / 2.1f);
  return *filter2_cutoff / *filter1_cutoff + 1.0f;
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
    c->low_gain = dap_comb_filter_band(midi_cutoff, c->transpose, blend, sample_rate, &filter1_cutoff, &filter2_cutoff);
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

/* A sweep's period per sample from the cutoff's MIDI notes in periods[], as CombFilter::processFilter computes it from
   midi_cutoff_buffer (base: the block's last note). */
static inline __attribute__((noinline)) void dap_comb_filter_period_fill(float *periods, float last, float sample_rate,
                                                                         float min_period, float memory_max) {
  float base_frequency = dap_lib_midi_note_to_frequency(last);
  for (uint32_t i = 0; i < DAP_COMB_FILTER_BLOCK; ++i) {
    float frequency = base_frequency * dap_lib_f_midi_offset_to_ratio(periods[i] - last);
    periods[i] = dap_lib_clamp(sample_rate / frequency, min_period, memory_max);
  }
}

/* A sweep's band-spread filter gain per sample from the blends in gains[]. */
static inline __attribute__((noinline)) void dap_comb_filter_gain_fill(float *gains, float midi, float transpose,
                                                                       float sample_rate) {
  float corner1, corner2;
  for (uint32_t i = 0; i < DAP_COMB_FILTER_BLOCK; ++i)
    gains[i] = dap_comb_filter_band(midi, transpose, gains[i], sample_rate, &corner1, &corner2);
}

/* The start of CombFilter::processFilter for one 64-sample block: new targets, the reset, the per-sample steps and the
   period, which is constant within a block unless the cutoff glides. */
DAP_INLINE void dap_comb_filter_block(dap_comb_filter *c) {
  dap_lib_one_pole_flush(&c->filter1);
  dap_lib_one_pole_flush(&c->filter2);
  float feedback = c->feedback, coefficient = c->filter_coefficient, coefficient2 = c->filter2_coefficient;
  float scale = c->scale, low_gain = c->low_gain, high_gain = c->high_gain;
  /* The cutoff glides sample by sample into periods[], as MIDI notes until the periods replace them below: Vital's
     midi_cutoff_buffer. As in Vital (FilterState::loadSettings), the setup takes the block's first value. */
  dap_comb_filter_glides *g = c->glides;
  float last = c->midi;
  c->sweep_period = c->sweep_gain = 0;
  if (!c->idle) { /* at rest the block keeps the glides' values, which equal their targets */
    c->sweep_period = dap_smooth2_moving(&g->cutoff);
    if (c->sweep_period) {
      dap_comb_filter_glide_fill(&g->cutoff, g->periods);
      c->midi = g->periods[0];
      last = g->periods[DAP_COMB_FILTER_BLOCK - 1u];
    } else {
      c->midi = last = dap_smooth2_next(&g->cutoff);
    }
    c->resonance = dap_comb_filter_glide_block(&g->glide[DAP_COMB_FILTER_GLIDE_RESONANCE]);
  /* In the band-spread styles the blend glides sample by sample into gains[], as blends until the gains replace them
     below: the filter gain falls steepest at blend 0 (by a quarter of its range over the first 3% of a jump there), so
     a gain ramped per block leaves a corner. The setup takes the blend at the block's end, as the other glides'. */
    dap_smooth2 *blend = &g->glide[DAP_COMB_FILTER_GLIDE_BLEND];
    c->sweep_gain = !DAP_COMB_FILTER_VITAL_CHANGES && c->style / 3 == 1 && dap_smooth2_moving(blend);
    if (c->sweep_gain) {
      dap_comb_filter_glide_fill(blend, g->gains);
      c->blend = g->gains[DAP_COMB_FILTER_BLOCK - 1u];
    } else {
      c->blend = dap_comb_filter_glide_block(blend);
    }
    c->transpose = dap_comb_filter_glide_block(&g->glide[DAP_COMB_FILTER_GLIDE_TRANSPOSE]);
    c->idle = !dap_smooth2_moving(&g->cutoff) && !dap_smooth2_moving(&g->glide[0]) &&
              !dap_smooth2_moving(&g->glide[1]) && !dap_smooth2_moving(&g->glide[2]);
  }
  dap_comb_filter_setup(c);

  float sample_rate = c->sample_rate;
  float min_frequency = dap_lib_midi_note_to_frequency(dap_lib_min(c->midi, last));
  float min_nyquist = sample_rate * DAP_LIB_MIN_NYQUIST_MULT;
  c->max_period = sample_rate / dap_lib_clamp(min_frequency, 1.0f, min_nyquist);
  float min_period = DAP_LIB_MEMORY_MIN_PERIOD;
  if (c->feedback_style == DAP_COMB_FILTER_NEGATIVE_FLANGE) min_period *= 2.0f;
  float memory_max = (float)dap_lib_memory_max_period(&c->memory) - 5.0f;
  c->max_period = dap_lib_clamp(c->max_period, min_period, memory_max);

  if (c->reset_pending) { /* CombFilter::reset's gains (its state was cleared at the reset), then the jump */
    c->scale = c->low_gain = c->high_gain = 0.0f;
    c->sweep_gain = 0; /* the gains stay 0 in this block */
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

  float base_frequency = dap_lib_midi_note_to_frequency(last);
  float frequency = base_frequency * dap_lib_f_midi_offset_to_ratio(c->midi - last);
  c->period = dap_lib_clamp(sample_rate / frequency, min_period, memory_max);
  if (c->sweep_period) dap_comb_filter_period_fill(g->periods, last, sample_rate, min_period, memory_max);
  /* The gain of each sample's blend; the last is the setup's own, which the next block starts from. */
  if (c->sweep_gain) dap_comb_filter_gain_fill(g->gains, c->midi, c->transpose, sample_rate);
  c->sweep = c->sweep_period || c->sweep_gain;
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
  const uint32_t at = c->phase;
  const float period = c->sweep_period ? c->glides->periods[at] : c->period;
  c->phase = (c->phase + 1u) % DAP_COMB_FILTER_BLOCK;
  c->cur_feedback += c->step_feedback;
  c->cur_coefficient += c->step_coefficient;
  c->cur_coefficient2 += c->step_coefficient2;
  c->cur_scale += c->step_scale;
  c->cur_low_gain += c->step_low_gain;
  c->cur_high_gain += c->step_high_gain;
  if (c->sweep_gain) c->cur_low_gain = c->glides->gains[at]; /* the next block ramps from the setup's gain */

  if (c->feedback_style == DAP_COMB_FILTER_COMB) {
    float read = dap_lib_memory_get(&c->memory, period);
    float result = dap_comb_filter_shape(c, dap_lib_mul_add(c->cur_scale * x, read, c->cur_feedback));
    dap_lib_memory_push(&c->memory, dap_flush(dap_lib_f_hard_tanh(result)));
    return result;
  }
  float scaled_input = x * DAP_COMB_FILTER_FLANGE_SCALE;
  if (c->feedback_style == DAP_COMB_FILTER_POSITIVE_FLANGE) {
    float filter_output = dap_comb_filter_shape(c, dap_lib_memory_get(&c->memory, period));
    dap_lib_memory_push(&c->memory, dap_flush(scaled_input + dap_lib_f_hard_tanh(filter_output * c->cur_feedback)));
    return scaled_input * c->cur_scale + filter_output;
  }
  float filter_output = dap_comb_filter_shape(c, dap_lib_memory_get(&c->memory, period * 0.5f));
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

/* dap_comb_filter_tick after the block setup, on every lane; `style` (the block's feedback style) and `sweep` (whether
   a glide moves within the block) are constants of the caller's loop, `lanes` the group's channels. */
DAP_INLINE dap_f32x4 dap_comb_filter4_tick(dap_comb_filter4 *v, dap_f32x4 x, int32_t style, uint32_t lanes,
                                           int sweep) {
  dap_comb_filter *c = &v->s;
  const uint32_t at = c->phase;
  const float period = sweep && c->sweep_period ? c->glides->periods[at] : c->period;
  c->phase = (c->phase + 1u) % DAP_COMB_FILTER_BLOCK;
  c->cur_feedback += c->step_feedback;
  c->cur_coefficient += c->step_coefficient;
  c->cur_coefficient2 += c->step_coefficient2;
  c->cur_scale += c->step_scale;
  c->cur_low_gain += c->step_low_gain;
  c->cur_high_gain += c->step_high_gain;
  if (sweep && c->sweep_gain) c->cur_low_gain = c->glides->gains[at];

  if (style == DAP_COMB_FILTER_COMB) {
    dap_f32x4 read = dap_comb_filter4_get(v, period);
    dap_f32x4 result = dap_comb_filter4_shape(v, dap_lib4_mul_add(c->cur_scale * x, read,
                                                                  dap_lib4_splat(c->cur_feedback)));
    dap_comb_filter4_push(v, dap_lib4_flush(dap_lib4_f_hard_tanh(result)), lanes);
    return result;
  }
  dap_f32x4 scaled_input = x * DAP_COMB_FILTER_FLANGE_SCALE;
  if (style == DAP_COMB_FILTER_POSITIVE_FLANGE) {
    dap_f32x4 filter_output = dap_comb_filter4_shape(v, dap_comb_filter4_get(v, period));
    dap_comb_filter4_push(v, dap_lib4_flush(scaled_input + dap_lib4_f_hard_tanh(filter_output * c->cur_feedback)),
                          lanes);
    return scaled_input * c->cur_scale + filter_output;
  }
  dap_f32x4 filter_output = dap_comb_filter4_shape(v, dap_comb_filter4_get(v, period * 0.5f));
  dap_comb_filter4_push(v, dap_lib4_flush(scaled_input - dap_lib4_f_hard_tanh(filter_output * c->cur_feedback)),
                        lanes);
  return scaled_input * c->cur_scale - filter_output;
}

/* `frames` samples of one block's style from in[c] to out[c], c < lanes; the lanes above run on silence. `sweep`, a
   constant of the caller: a glide moves within the block. */
DAP_INLINE void dap_comb_filter4_run(dap_comb_filter4 *v, const float *const *in, float *const *out, uint32_t from,
                                     uint32_t frames, int32_t style, uint32_t lanes, int sweep) {
  for (uint32_t i = from; i < from + frames; i++) {
    dap_f32x4 x = dap_lib4_make(in[0][i], lanes > 1 ? in[1][i] : 0.0f, lanes > 2 ? in[2][i] : 0.0f,
                                lanes > 3 ? in[3][i] : 0.0f);
    dap_f32x4 y = dap_comb_filter4_tick(v, x, style, lanes, sweep);
    out[0][i] = dap_lib4_lane(y, 0);
    if (lanes > 1) out[1][i] = dap_lib4_lane(y, 1);
    if (lanes > 2) out[2][i] = dap_lib4_lane(y, 2);
    if (lanes > 3) out[3][i] = dap_lib4_lane(y, 3);
  }
}

/* A block in which a glide moves (sweep): its period or filter gain per sample. Not inlined, so the loops at rest stay
   as they were. */
static inline __attribute__((noinline)) void dap_comb_filter4_sweep_run(dap_comb_filter4 *v, const float *const *in,
                                                                        float *const *out, uint32_t from,
                                                                        uint32_t frames, uint32_t lanes) {
  switch (v->s.feedback_style) {
    case DAP_COMB_FILTER_COMB: dap_comb_filter4_run(v, in, out, from, frames, DAP_COMB_FILTER_COMB, lanes, 1); break;
    case DAP_COMB_FILTER_POSITIVE_FLANGE:
      dap_comb_filter4_run(v, in, out, from, frames, DAP_COMB_FILTER_POSITIVE_FLANGE, lanes, 1);
      break;
    default: dap_comb_filter4_run(v, in, out, from, frames, DAP_COMB_FILTER_NEGATIVE_FLANGE, lanes, 1); break;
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
    if (st.s.sweep) { /* through *v: handing it &st would keep st in memory for the loops at rest as well */
      *v = st;
      dap_comb_filter4_sweep_run(v, in, out, i, n, lanes);
      st = *v;
      i += n;
      continue;
    }
    switch (st.s.feedback_style) {
      case DAP_COMB_FILTER_COMB: dap_comb_filter4_run(&st, in, out, i, n, DAP_COMB_FILTER_COMB, lanes, 0); break;
      case DAP_COMB_FILTER_POSITIVE_FLANGE:
        dap_comb_filter4_run(&st, in, out, i, n, DAP_COMB_FILTER_POSITIVE_FLANGE, lanes, 0);
        break;
      default: dap_comb_filter4_run(&st, in, out, i, n, DAP_COMB_FILTER_NEGATIVE_FLANGE, lanes, 0); break;
    }
    i += n;
  }
  *v = st;
}
#endif

#endif
