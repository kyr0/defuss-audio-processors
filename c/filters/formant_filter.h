/* Vital's formant filter, ported from Vital (vendor/vital/src/synthesis/filters/formant_filter.cpp with
   formant_manager.cpp as its private internals, FormantFilter and FormantManager, Copyright 2013-2019 Matt Tytel,
   GPL-3.0-or-later). Four digital SVF bandpasses (dap_digital_svf of c/filters/svf_filter.h, Q 4 to 30) in parallel,
   summed, whose cutoff, Q and gain come from vowel tables: x and y move bilinearly between four vowels at the corners
   of a square, spread pulls every formant toward MIDI note 80 (831 Hz), transpose shifts them all.

   Parameters (units of the spec, src/filters/formant_filter.ts; Vital's own units, since the vowel tables are MIDI
   notes):
   - x, y, [0, 1]: position between the vowels. Style 0: A at (0, 0), I at (1, 0), U at (0, 1), O at (1, 1).
     Style 1: A at (0, 0), O at (1, 0), I at (0, 1), E at (1, 1).
   - transpose, semitones [-12, 12], added to every formant.
   - resonance, [0, 1]: scales each formant's table resonance (Q = 4 + 26 (resonance r)^3, r the table's 0.66 to 1).
   - spread, [-1, 1]: moves each formant's note toward 80, fully at 1; below 0 it moves the notes away from 80, to
     2 note - 80 at -1.
   - style, [0, 1] (integer part): the vowel set.
   Each formant's table gain (0 to -20 dB) goes through the SVF's gain clamp of -15 dB, as in Vital.
   VERIFIED: the ranges and defaults are Vital's in vendor/vital/src/common/synth_parameters.cpp (filter_parameter_list;
   all linear, so FormantModule passes the stored values on unscaled): filter_N_formant_x and _y 0 to 1, default 0.5
   (the middle of the four vowels), filter_N_formant_transpose -12 to 12, default 0, filter_N_formant_spread -1 to 1,
   default 0 (Interpolate takes the fraction unclamped), filter_N_formant_resonance default 0.85, and filter_N_style
   default 0 (FormantModule::process clamps it to the two vowel sets and the vocal tract, an empty stub not ported).
   The resonance range stays 0 to 1, wider than the parameter's 0.3 to 1, explicitly: Vital multiplies it by the table
   resonance and DigitalSvf clamps that product to [0, 1], so the processor runs every value from 0.

   How Vital wires it (FormantFilter::init, which this port follows): x, y and transpose arrive audio-rate, resonance
   and spread control-rate. Per formant, the gain and Q are the control-rate bilinear interpolation of the table at x
   and y, the note the audio-rate one plus transpose, after Vital's Interpolate toward 80 by spread, which glides the
   spread across each block. Each SVF runs Vital's 12 dB style with pass blend 1 (bandpass), 0 dB drive and its own
   per-sample cutoff: while spread, x, y or transpose glide, the note changes every sample, and Vital steps the
   frequency from the block's last note by its fast 2^(semitones / 12). FormantFilter::setupFilter, which reads pass
   blend instead of spread, only feeds Vital's display and is not ported.

   Control rate. Vital's router runs the four SVFs before the operators that compute their settings (FormantFilter::init
   adds the operators after the FormantManager), so the SVFs read what the operators wrote one block earlier: a
   parameter set before a 64-sample boundary (counted from the stream start) reaches the filters at the boundary after
   it, and a new instance runs its first block with every setting 0 (note 0, so a cutoff of 8 Hz, Q 4, 0 dB). The port
   reproduces both. Within a block, Q, gain and the blend weights glide as in svf_filter, and the spread glides through
   the per-sample notes. A reset clears the filter state at its sample, and the next boundary jumps to the settings
   instead of gliding (every glide below lands on its target). Vital switches styles by switching between two filter
   instances and clearing the new one (FormantModule::setStyle); this port has one instance, so a style change glides to
   the new vowels like any other change and keeps the filter state. This design (one-block lag, initial block included)
   was chosen over settings that apply at once because only it reproduces Vital's output.

   Glides. VERIFIED (vendor/vital/src/synthesis/modules/formant_module.cpp:33-37, read 2026-12-06): FormantModule
   creates x, y and transpose as audio-rate smoothed controls (createModControl(name, true, true)), the SmoothValue of
   the filter cutoff (a one-pole of 5 Hz per sample, c/lib/vital_filter.h), and resonance and spread plain, which
   DigitalSvf (the Q) and Interpolate (the spread) glide linearly across one call. Vital's oracle feeds all five
   constant per call, which is why the port first stepped x, y and transpose per block: the notes of four bandpasses of
   Q up to 30 stepped at a boundary, and in tests/click.ts' jumpScores a transpose jump scored 18.03, x 4.16 and y 4.38.
   The port now glides x, y and transpose as Vital does, with c/lib/smooth.h's dap_smooth at DAP_SMOOTH_VITAL in their
   own units (notes for transpose), one block late as the operators are: the SVFs take the gains and Q from the block's
   first sample of x and y (cr::BilinearInterpolate reads at(0)) and each sample's note while any of the three moves,
   against a base note at their targets (the cutoff's choice of base, c/lib/vital_filter.h). Resonance and spread get
   the two-stage glide that the other Vital filters put in front of their per-call glides (10 ms, c/lib/vital_filter.h):
   a deviation from Vital during a change, which removes the corners of the per-call glides (resonance 3.64, spread
   3.72). The glides live beside the core (dap_formant_filter_glides, allocated by the module) for the reason
   c/lib/vital_filter.h gives. Test builds with DAP_TEST_UNSMOOTHED_CUTOFF and DAP_TEST_UNSMOOTHED_CONTROLS step all
   five as the recordings do.
   VERIFIED (2026-12-06, jumpScores, the worst jump and turn of tests/clicks.test.ts' six changes; 3d87fea -> now): x
   4.16, 1.01 -> 1.02, 1.00; y 4.38, 1.00 -> 1.00, 1.00; transpose 18.03, 2.95 -> 1.01, 3.70; resonance 3.64, 1.00 ->
   1.02, 1.00; spread 3.72, 4.79 -> 1.05, 5.06. The turns of transpose and spread sweep the first formant across the 220
   Hz test tone, loud either way: jump and turn peak alike (transpose 1.46e-2 and 1.47e-2, spread 9.7e-3 and 1.1e-2),
   where the formant drives the SVF's hard tanh (level 0.93 against 0.26 held at the start); at resonance 0 (Q 4) the
   same turns score 1.57 and 2.03. tests/filters/formant_filter.test.ts holds the jumps of all five and the turns of x,
   y and resonance below 3, and a transpose jump within 2.8e-5 of the peak of a double-precision model of the one-pole
   glide one block late, which a step misses by 0.88 and the glide a block early by 0.075.
   VERIFIED (2026-12-06): with no events the module renders bit for bit what 3d87fea renders: the defaults, every
   parameter held at four non-default values and each style, 1, 2 and 5 channels, 6,000 frames of noise (Object.is per
   sample, 66 renders). tests/filters/formant_simd.test.ts, which jumps every parameter, still finds the SIMD and scalar
   builds equal bit for bit.
   VERIFIED (2026-12-06, scripts/ab.mjs against 3d87fea's build under other agents' load, 40 and 100 interleaved rounds
   of 1 s of audio, stereo, defaults, Node 26.13.1 / Bun 1.4.3): 9.10 -> 9.54, 9.88 -> 10.02 and 9.90 -> 10.01 / 8.81 ->
   9.54, 9.48 -> 9.85 and 9.55 -> 9.82 ns per sample (x1.01 to x1.08), where a copy of 3d87fea's own build ran x1.00 to
   x1.06 in the same runs: at rest the glides cost one branch per sample, within the noise.
   VERIFIED: per tests/filters/formant_filter.test.ts, with Vital's recorded SVF coefficient table written into a test
   build, the port equals Vital's output bit for bit on the vowel corners, style 1 with transpose and resonance
   changes, and spread glides with a reset; that includes the lag and the first block. With the shipped table (musl's
   tanf, 1 ULP off on 188 entries) the error is 4.5e-7 at worst. The notes' frequencies and the gains go through powf,
   where musl and Apple agreed on the recorded cases.
   VERIFIED: per the same test, the spectral peaks of vowels A and I lie within 3% of their table frequencies, spread 1
   gives one peak within 0.5% of 831 Hz, and a change lands one block after its boundary. */
#ifndef DAP_FORMANT_FILTER_H
#define DAP_FORMANT_FILTER_H

#include "svf_filter.h"

enum {
  DAP_FORMANT_FILTER_X = 0,
  DAP_FORMANT_FILTER_Y = 1,
  DAP_FORMANT_FILTER_TRANSPOSE = 2,
  DAP_FORMANT_FILTER_RESONANCE = 3,
  DAP_FORMANT_FILTER_SPREAD = 4,
  DAP_FORMANT_FILTER_STYLE = 5,
  DAP_FORMANT_FILTER_PARAMS = 6
};
#define DAP_FORMANT_FILTER_FORMANTS 4
#define DAP_FORMANT_FILTER_BLOCK 64u
#define DAP_FORMANT_FILTER_CENTER_MIDI 80.0f /* FormantFilter::kCenterMidi */

/* One formant of a vowel: gain dB, resonance, MIDI note (formant_filter.cpp's FormantValues). */
typedef struct {
  float gain, resonance, midi;
} dap_formant_value;

/* Vital's vowels A, E, I, O, U, four formants each. */
static const dap_formant_value dap_formant_vowels[5][DAP_FORMANT_FILTER_FORMANTS] = {
  { { -2, 0.66f, 75.7552343327f }, { -8, 0.75f, 84.5454706023f }, { -9, 1.0f, 100.08500317f }, { -10, 1.0f, 101.645729657f } },
  { { 0, 0.66f, 67.349957715f }, { -14, 0.75f, 92.39951181f }, { -4, 1.0f, 99.7552343327f }, { -14, 1.0f, 103.349957715f } },
  { { 0, 0.8f, 61.7825925179f }, { -15, 0.75f, 94.049554095f }, { -17, 1.0f, 101.03821678f }, { -20, 1.0f, 103.618371471f } },
  { { -2, 0.7f, 67.349957715f }, { -6, 0.75f, 79.349957715f }, { -14, 1.0f, 99.7552343327f }, { -14, 1.0f, 101.03821678f } },
  { { 0, 0.7f, 65.0382167797f }, { -20, 0.75f, 74.3695077237f }, { -17, 1.0f, 100.408607741f }, { -14, 1.0f, 101.645729657f } },
};
enum { DAP_FORMANT_A, DAP_FORMANT_E, DAP_FORMANT_I, DAP_FORMANT_O, DAP_FORMANT_U };

/* The vowels at Vital's interpolation inputs 0 to 3 (x = 0 and 1 at y = 0, then at y = 1), per style
   (formant_styles: style 0 is Vital's formant_style2, style 1 its formant_style1). */
static const uint8_t dap_formant_styles[2][4] = {
  { DAP_FORMANT_A, DAP_FORMANT_I, DAP_FORMANT_U, DAP_FORMANT_O },
  { DAP_FORMANT_A, DAP_FORMANT_O, DAP_FORMANT_I, DAP_FORMANT_E },
};

typedef struct {
  float x, y, transpose, style;
} dap_formant_filter_params;

/* What Vital's operators hand the SVFs for one block: the targets of x, y and transpose's audio-rate glides, the
   resonance, the spread's per-call ramp (its start and per-sample step) and the vowel set. */
typedef struct {
  float x, y, transpose, resonance, fraction, d_fraction;
  int32_t style;
} dap_formant_filter_ops;

/* What moves within a block (dap_formant_filter's `moves`). */
enum { DAP_FORMANT_MOVES_XY = 1, DAP_FORMANT_MOVES_TRANSPOSE = 2, DAP_FORMANT_MOVES_SPREAD = 4 };

/* The glides of a core, which the module allocates beside it: the core holds a pointer (c/lib/vital_filter.h: why). */
typedef struct {
  dap_vital_glide glide;
  dap_smooth2 resonance, spread; /* the control-rate controls behind their two-stage glide */
  dap_smooth x, y, transpose;    /* Vital's audio-rate SmoothValues, run one block late (see the header) */
} dap_formant_filter_glides;

typedef struct {
  dap_lib_lookup lookup; /* the SVF table, shared */
  float inv_sample_rate;
  dap_formant_filter_params next;  /* x, y, transpose and style as set */
  dap_formant_filter_glides *g;
  dap_formant_filter_ops ops, cur; /* ops: computed at the last boundary for the next block; cur: this block's */
  float fraction;                  /* Interpolate's fraction_: the spread target of the last boundary */
  dap_digital_svf svf[DAP_FORMANT_FILTER_FORMANTS];
  /* This sample's table note of each formant and transpose (while x, y or transpose glide); this block's note of
     each formant at its targets, its frequency ratio, and the coefficient while the notes hold. */
  float midi[DAP_FORMANT_FILTER_FORMANTS], transpose_now;
  float base_midi[DAP_FORMANT_FILTER_FORMANTS], base_frequency[DAP_FORMANT_FILTER_FORMANTS];
  float coefficient[DAP_FORMANT_FILTER_FORMANTS];
  uint32_t moves, primed, phase, reset;
} dap_formant_filter;

DAP_INLINE void dap_formant_filter_set(dap_formant_filter *s, uint32_t param, float value) {
  dap_formant_filter_params *n = &s->next;
  switch (param) {
    case DAP_FORMANT_FILTER_X: n->x = dap_clamp(value, 0.0f, 1.0f); break;
    case DAP_FORMANT_FILTER_Y: n->y = dap_clamp(value, 0.0f, 1.0f); break;
    case DAP_FORMANT_FILTER_TRANSPOSE: n->transpose = dap_clamp(value, -12.0f, 12.0f); break;
    case DAP_FORMANT_FILTER_RESONANCE: dap_smooth2_set(&s->g->resonance, dap_clamp(value, 0.0f, 1.0f)); break;
    case DAP_FORMANT_FILTER_SPREAD: dap_smooth2_set(&s->g->spread, dap_clamp(value, -1.0f, 1.0f)); break;
    case DAP_FORMANT_FILTER_STYLE: n->style = dap_clamp(value, 0.0f, 1.0f); break;
    default: break;
  }
}

/* The filter state, and every glide lands on its target. */
DAP_INLINE void dap_formant_filter_reset(dap_formant_filter *s) {
  for (int i = 0; i < DAP_FORMANT_FILTER_FORMANTS; i++) dap_digital_svf_reset(&s->svf[i]);
  dap_smooth2_reset(&s->g->resonance);
  dap_smooth2_reset(&s->g->spread);
  dap_smooth_reset(&s->g->x);
  dap_smooth_reset(&s->g->y);
  dap_smooth_reset(&s->g->transpose);
  s->reset = 1;
}

/* lookup: filled by dap_svf_filter_lookup_init; its table must outlive the core; g: the core's glides. A new core's
   first block runs with the operators' initial outputs, all 0 (note 0, resonance 0, 0 dB), as Vital's does. */
DAP_INLINE void dap_formant_filter_init(dap_formant_filter *s, float sample_rate, const dap_lib_lookup *lookup,
                                        dap_formant_filter_glides *g) {
  *s = (dap_formant_filter){ .lookup = *lookup, .inv_sample_rate = 1.0f / sample_rate, .g = g };
  s->next = (dap_formant_filter_params){ .x = 0.5f, .y = 0.5f };
  g->glide = dap_vital_glide_block(DAP_VITAL_GLIDE_SECONDS, sample_rate);
  dap_vital_glide_init(&g->resonance, &g->glide, 0.85f, DAP_VITAL_GLIDE_SNAP);
  dap_vital_glide_init(&g->spread, &g->glide, 0.0f, DAP_VITAL_GLIDE_SNAP);
  float a = dap_smooth_coefficient(DAP_VITAL_CUTOFF_SECONDS, sample_rate);
  dap_smooth_init(&g->x, 0.5f, a, DAP_VITAL_GLIDE_SNAP);
  dap_smooth_init(&g->y, 0.5f, a, DAP_VITAL_GLIDE_SNAP);
  dap_smooth_init(&g->transpose, 0.0f, a, DAP_VITAL_CUTOFF_SNAP);
  for (int i = 0; i < DAP_FORMANT_FILTER_FORMANTS; i++)
    dap_digital_svf_init(&s->svf[i], 4.0f, 30.0f); /* FormantManager::kMinResonance, kMaxResonance */
  dap_formant_filter_reset(s);
}

/* cr::BilinearInterpolate and BilinearInterpolate (the latter clamps x and y to [-1, 2], a no-op in [0, 1]). */
DAP_INLINE float dap_formant_bilinear(float in0, float in1, float in2, float in3, float x, float y) {
  float top = dap_lib_interpolate(in0, in1, x);
  float bottom = dap_lib_interpolate(in2, in3, x);
  return dap_lib_interpolate(top, bottom, y);
}

/* The note of a formant: Vital's Add of transpose and Interpolate of its table note toward 80 by the spread. */
DAP_INLINE float dap_formant_filter_note(float transpose, float midi, float fraction) {
  return transpose + dap_lib_interpolate(midi, DAP_FORMANT_FILTER_CENTER_MIDI, fraction);
}

/* The table notes of the four formants at x and y (BilinearInterpolate, audio rate). */
DAP_INLINE void dap_formant_filter_midi(float *midi, int32_t style, float x, float y) {
  const uint8_t *corners = dap_formant_styles[style];
  x = dap_lib_clamp(x, -1.0f, 2.0f), y = dap_lib_clamp(y, -1.0f, 2.0f);
  for (int f = 0; f < DAP_FORMANT_FILTER_FORMANTS; f++)
    midi[f] = dap_formant_bilinear(dap_formant_vowels[corners[0]][f].midi, dap_formant_vowels[corners[1]][f].midi,
                                   dap_formant_vowels[corners[2]][f].midi, dap_formant_vowels[corners[3]][f].midi, x,
                                   y);
}

/* A block boundary. Vital's router runs the four SVFs before the operators that compute their settings
   (FormantFilter::init adds the operators after the FormantManager), so the SVFs read what the operators wrote in the
   previous block: the settings take effect one block late. x, y and transpose glide there as Vital's SmoothValues
   glide them in the block before; this block's first sample of them is taken here, the others in
   dap_formant_filter_sample. */
DAP_INLINE void dap_formant_filter_block(dap_formant_filter *s) {
  /* The SVFs, with the previous block's operator outputs; a new core's first block with all of them 0. */
  s->cur = s->ops;
  const dap_formant_filter_ops *o = &s->cur;
  float gain[DAP_FORMANT_FILTER_FORMANTS] = { 0 }, resonance[DAP_FORMANT_FILTER_FORMANTS] = { 0 };
  float target[DAP_FORMANT_FILTER_FORMANTS] = { 0 };
  s->moves = 0;
  s->transpose_now = 0.0f;
  for (int f = 0; f < DAP_FORMANT_FILTER_FORMANTS; f++) s->midi[f] = 0.0f;
  if (s->primed) {
    dap_formant_filter_glides *g = s->g;
    dap_smooth_set(&g->x, o->x), dap_smooth_set(&g->y, o->y), dap_smooth_set(&g->transpose, o->transpose);
    if (dap_smooth_moving(&g->x) || dap_smooth_moving(&g->y)) s->moves |= DAP_FORMANT_MOVES_XY;
    if (dap_smooth_moving(&g->transpose)) s->moves |= DAP_FORMANT_MOVES_TRANSPOSE;
    /* the first sample: x and y as the control-rate cr::BilinearInterpolate reads them (at(0)) */
    float x = dap_smooth_next(&g->x), y = dap_smooth_next(&g->y);
    s->transpose_now = dap_smooth_next(&g->transpose);
    const uint8_t *corners = dap_formant_styles[o->style];
    for (int f = 0; f < DAP_FORMANT_FILTER_FORMANTS; f++) {
      const dap_formant_value *v0 = &dap_formant_vowels[corners[0]][f], *v1 = &dap_formant_vowels[corners[1]][f];
      const dap_formant_value *v2 = &dap_formant_vowels[corners[2]][f], *v3 = &dap_formant_vowels[corners[3]][f];
      gain[f] = dap_formant_bilinear(v0->gain, v1->gain, v2->gain, v3->gain, x, y);
      resonance[f] = o->resonance * dap_formant_bilinear(v0->resonance, v1->resonance, v2->resonance, v3->resonance,
                                                         x, y);
    }
    dap_formant_filter_midi(s->midi, o->style, x, y);
    if (s->moves & DAP_FORMANT_MOVES_XY) dap_formant_filter_midi(target, o->style, o->x, o->y);
    else
      for (int f = 0; f < DAP_FORMANT_FILTER_FORMANTS; f++) target[f] = s->midi[f];
  }
  if (o->d_fraction != 0.0f) s->moves |= DAP_FORMANT_MOVES_SPREAD;
  float last_fraction = o->fraction;
  for (uint32_t i = 0; i < DAP_FORMANT_FILTER_BLOCK; i++) last_fraction += o->d_fraction;
  for (int f = 0; f < DAP_FORMANT_FILTER_FORMANTS; f++) {
    /* The SVF's other inputs: 0 dB drive, the 12 dB style, pass blend 1 (bandpass). */
    dap_lib_filter_state fs;
    dap_lib_filter_state_init(&fs);
    dap_lib_filter_state_load(&fs, 0.0f, 0, resonance[f], 0.0f, gain[f], 0.0f, 1.0f, 0.0f, 0.0f, 0.0f);
    dap_digital_svf_begin(&s->svf[f], &fs, (int)s->reset);
    /* the note the formant glides toward: its last sample's while only the spread moves, as in Vital */
    s->base_midi[f] = dap_formant_filter_note(o->transpose, target[f], last_fraction);
    s->base_frequency[f] = dap_lib_midi_note_to_frequency(s->base_midi[f]) * s->inv_sample_rate;
    float delta = dap_lib_max(s->base_midi[f], 0.0f) - s->base_midi[f];
    float frequency = dap_lib_min(s->base_frequency[f] * dap_lib_f_midi_offset_to_ratio(delta), 1.0f);
    s->coefficient[f] = dap_lib_lookup_cubic(&s->lookup, frequency);
  }
  /* The operators, with this block's parameters, for the next block. */
  const dap_formant_filter_params *p = &s->next;
  dap_formant_filter_ops *n = &s->ops;
  n->x = p->x, n->y = p->y, n->transpose = p->transpose;
  n->style = dap_lib_to_int(p->style);
  n->resonance = dap_vital_glide_next(&s->g->resonance, &s->g->glide);
  /* Interpolate: the spread glides from its last target to the new one, or jumps there after a reset. */
  n->fraction = s->fraction;
  s->fraction = dap_vital_glide_next(&s->g->spread, &s->g->glide);
  if (s->reset) n->fraction = s->fraction;
  n->d_fraction = (s->fraction - n->fraction) * DAP_SVF_FILTER_INCREMENT;
  s->reset = 0;
  s->primed = 1;
}

/* One sample of the glides within a block: x, y and transpose one step on (not on the block's first sample, taken at
   the boundary), and the spread's per-call ramp. */
DAP_INLINE void dap_formant_filter_step(dap_formant_filter *s, int first) {
  dap_formant_filter_ops *o = &s->cur;
  if (!first) {
    if (s->moves & DAP_FORMANT_MOVES_XY) {
      float x = dap_smooth_next(&s->g->x), y = dap_smooth_next(&s->g->y);
      dap_formant_filter_midi(s->midi, o->style, x, y);
    }
    if (s->moves & DAP_FORMANT_MOVES_TRANSPOSE) s->transpose_now = dap_smooth_next(&s->g->transpose);
  }
  o->fraction += o->d_fraction;
}

/* One sample: the glides step, each SVF reads the frequency of its note at this sample (DigitalSvf::process12), and
   the four outputs are summed in order (VariableAdd). first: the block's first sample. */
DAP_INLINE float dap_formant_filter_sample(dap_formant_filter *s, float audio_in, int first) {
  float out = 0.0f;
  if (!s->moves) {
    for (int f = 0; f < DAP_FORMANT_FILTER_FORMANTS; f++)
      out += dap_digital_svf_tick(&s->svf[f], audio_in, s->coefficient[f]);
    return out;
  }
  dap_formant_filter_step(s, first);
  const dap_formant_filter_ops *o = &s->cur;
  for (int f = 0; f < DAP_FORMANT_FILTER_FORMANTS; f++) {
    float note = dap_formant_filter_note(s->transpose_now, s->midi[f], o->fraction);
    float delta = dap_lib_max(note, 0.0f) - s->base_midi[f];
    float frequency = dap_lib_min(s->base_frequency[f] * dap_lib_f_midi_offset_to_ratio(delta), 1.0f);
    out += dap_digital_svf_tick(&s->svf[f], audio_in, dap_lib_lookup_cubic(&s->lookup, frequency));
  }
  return out;
}

DAP_INLINE float dap_formant_filter_tick(dap_formant_filter *s, float x) {
  int first = s->phase == 0;
  if (first) dap_formant_filter_block(s);
  s->phase = (s->phase + 1u) & (DAP_FORMANT_FILTER_BLOCK - 1u);
  return dap_formant_filter_sample(s, x, first);
}

DAP_INLINE void dap_formant_filter_process(dap_formant_filter *s, const float *in, float *out, uint32_t frames) {
  dap_formant_filter st = *s;
  for (uint32_t i = 0; i < frames; i++) out[i] = dap_formant_filter_tick(&st, in[i]);
  *s = st;
}

#ifdef __wasm_simd128__
/* c/lib/simd.h comes with svf_filter.h; its dap_lib4_lookup_cubic reads the coefficient table on every lane.
   VERIFIED: tests/filters/formant_simd.test.ts runs it and dap_lib4_catmull_weights on the same values as their
   scalar twins (t and frequency ratios across and beyond the table, 0, -0, subnormals, NaN, +-inf, float32's
   extremes), every value through every lane: equal bits, NaN where the scalar result is NaN. */

/* The four formants of one channel in the four lanes of dap_digital_svf4 (c/filters/svf_filter.h): formant f in lane
   f. The parameters, operators and block settings stay in the scalar core, run at each boundary as before; the lanes
   take its SVFs' glides, coefficients, notes and frequencies over. On the modulated path (a spread glide) the note,
   frequency ratio and table lookup run per lane too. The four outputs are summed lane by lane in formant order from
   0.0f, as dap_formant_filter_sample sums them, so lane f computes what the scalar core computes for formant f and the
   sum stays bit for bit. Spreading channels over the lanes instead would leave a mono instance with one lane busy;
   here every channel fills all four.
   VERIFIED: tests/filters/formant_simd.test.ts renders 1 to 5 channels with every parameter, spread glides (the
   per-sample path), resets and random block splits, at 48 kHz and at 16 kHz where the frequency ratio clamps, through
   this path and the scalar build (no -msimd128): equal bit for bit. The recorded-table checks of
   tests/filters/formant_filter.test.ts run this path and equal Vital's output bit for bit.
   VERIFIED (scripts/ab.mjs against main's scalar build, 2026-12-04, Apple M5 Max, 30 rounds of 1 s, median ns per
   sample, Node 26.13.1 / Bun 1.4.3, default parameters): mono 18.49 -> 7.76 / 17.60 -> 7.61 (x0.42 / x0.43), stereo
   18.19 -> 7.75 / 18.07 -> 7.71 (x0.43 / x0.43). Output identical. The module shrank from 17,325 to 15,950 bytes; its
   memory stays 64 KiB. The spread glide's per-sample path is not timed (ab.mjs holds the parameters still). */
typedef struct {
  dap_formant_filter s; /* parameters, operators and block settings; its SVFs' audio state stays unused */
  dap_digital_svf4 svf;
  dap_f32x4 coefficient, midi, base_midi, base_frequency; /* this block's (midi: this sample's), per formant */
  dap_f32x4 corner[4]; /* this block's vowel notes at the four corners, per formant: x and y glide between them */
} dap_formant_filter4;

DAP_INLINE void dap_formant_filter4_reset(dap_formant_filter4 *v) {
  dap_formant_filter_reset(&v->s);
  dap_digital_svf4_reset(&v->svf);
}

/* As dap_formant_filter_init. */
DAP_INLINE void dap_formant_filter4_init(dap_formant_filter4 *v, float sample_rate, const dap_lib_lookup *lookup,
                                         dap_formant_filter_glides *g) {
  *v = (dap_formant_filter4){ 0 };
  dap_formant_filter_init(&v->s, sample_rate, lookup, g);
  dap_formant_filter4_reset(v);
}

/* dap_formant_filter_block, then its SVF settings as lanes. The SVFs run the 12 dB style, which
   dap_formant_filter_block always loads. */
DAP_INLINE void dap_formant_filter4_block(dap_formant_filter4 *v) {
  dap_formant_filter *s = &v->s;
  dap_formant_filter_block(s);
  dap_digital_svf4_begin(&v->svf, &s->svf[0], &s->svf[1], &s->svf[2], &s->svf[3]);
  v->coefficient = dap_lib4_load(s->coefficient);
  v->midi = dap_lib4_load(s->midi);
  v->base_midi = dap_lib4_load(s->base_midi);
  v->base_frequency = dap_lib4_load(s->base_frequency);
  if (s->moves & DAP_FORMANT_MOVES_XY) {
    const uint8_t *corners = dap_formant_styles[s->cur.style];
    for (int k = 0; k < 4; k++) {
      const dap_formant_value *c = dap_formant_vowels[corners[k]];
      v->corner[k] = dap_lib4_make(c[0].midi, c[1].midi, c[2].midi, c[3].midi);
    }
  }
}

/* dap_formant_filter_sample with the formants in lanes; x, y and transpose step in the scalar core, the table notes
   follow lane by lane as dap_formant_filter_midi computes them. */
DAP_INLINE float dap_formant_filter4_sample(dap_formant_filter4 *v, float audio_in, int first) {
  dap_formant_filter *s = &v->s;
  dap_f32x4 g = v->coefficient;
  if (s->moves) { /* the notes glide: each formant's note, frequency ratio and coefficient per sample */
    dap_formant_filter_ops *o = &s->cur;
    if (!first) {
      if (s->moves & DAP_FORMANT_MOVES_XY) {
        dap_f32x4 x = dap_lib4_splat(dap_lib_clamp(dap_smooth_next(&s->g->x), -1.0f, 2.0f));
        dap_f32x4 y = dap_lib4_splat(dap_lib_clamp(dap_smooth_next(&s->g->y), -1.0f, 2.0f));
        dap_f32x4 top = dap_lib4_interpolate(v->corner[0], v->corner[1], x);
        dap_f32x4 bottom = dap_lib4_interpolate(v->corner[2], v->corner[3], x);
        v->midi = dap_lib4_interpolate(top, bottom, y);
      }
      if (s->moves & DAP_FORMANT_MOVES_TRANSPOSE) s->transpose_now = dap_smooth_next(&s->g->transpose);
    }
    o->fraction += o->d_fraction;
    dap_f32x4 note = s->transpose_now + dap_lib4_interpolate(v->midi, dap_lib4_splat(DAP_FORMANT_FILTER_CENTER_MIDI),
                                                             dap_lib4_splat(o->fraction));
    dap_f32x4 delta = dap_lib4_max(note, dap_lib4_splat(0.0f)) - v->base_midi;
    dap_f32x4 ratio = v->base_frequency * dap_lib4_f_midi_offset_to_ratio(delta);
    g = dap_lib4_lookup_cubic(&s->lookup, dap_lib4_min(ratio, dap_lib4_splat(1.0f)));
  }
  dap_f32x4 y = dap_digital_svf4_tick_12db(&v->svf, dap_lib4_splat(audio_in), g);
  float out = 0.0f;
  out += dap_lib4_lane(y, 0);
  out += dap_lib4_lane(y, 1);
  out += dap_lib4_lane(y, 2);
  out += dap_lib4_lane(y, 3);
  return out;
}

DAP_INLINE void dap_formant_filter4_process(dap_formant_filter4 *v, const float *in, float *out, uint32_t frames) {
  dap_formant_filter4 st = *v;
  for (uint32_t i = 0; i < frames; i++) {
    int first = st.s.phase == 0;
    if (first) dap_formant_filter4_block(&st);
    st.s.phase = (st.s.phase + 1u) & (DAP_FORMANT_FILTER_BLOCK - 1u);
    out[i] = dap_formant_filter4_sample(&st, in[i], first);
  }
  *v = st;
}
#endif

#endif
