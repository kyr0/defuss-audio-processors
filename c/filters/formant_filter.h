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
   per-sample cutoff: while spread glides, the note changes every sample, and Vital steps the frequency from the
   block's last note by its fast 2^(semitones / 12). FormantFilter::setupFilter, which reads pass blend instead of
   spread, only feeds Vital's display and is not ported.

   Control rate. Vital's router runs the four SVFs before the operators that compute their settings
   (FormantFilter::init adds the operators after the FormantManager), so the SVFs read what the operators wrote one
   block earlier: a parameter set before a 64-sample boundary (counted from the stream start) reaches the filters at
   the boundary after it, and a new instance runs its first block with every setting 0 (note 0, so a cutoff of 8 Hz,
   Q 4, 0 dB). The port reproduces both. Within a block, Q, gain and the blend weights glide as in svf_filter, and the
   spread glides through the per-sample notes. A reset clears the filter state at its sample, and the next boundary
   jumps to the settings instead of gliding. Vital switches styles by switching between two filter instances and
   clearing the new one (FormantModule::setStyle); this port has one instance, so a style change glides to the new
   vowels like any other change and keeps the filter state. This design (one-block lag, initial block included) was
   chosen over settings that apply at once because only it reproduces Vital's output.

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
  float x, y, transpose, resonance, spread, style;
} dap_formant_filter_params;

/* What Vital's operators hand the SVFs for one block: per formant the gain (dB), resonance * table resonance and table
   note, plus transpose and the spread glide (its start and per-sample step). */
typedef struct {
  float gain[DAP_FORMANT_FILTER_FORMANTS], resonance[DAP_FORMANT_FILTER_FORMANTS], midi[DAP_FORMANT_FILTER_FORMANTS];
  float transpose, fraction, d_fraction;
} dap_formant_filter_ops;

typedef struct {
  dap_vital_lookup lookup; /* the SVF table, shared */
  float inv_sample_rate;
  dap_formant_filter_params next;
  dap_formant_filter_ops ops, cur; /* ops: computed at the last boundary for the next block; cur: this block's */
  float fraction;                   /* Interpolate's fraction_: the spread target of the last boundary */
  dap_digital_svf svf[DAP_FORMANT_FILTER_FORMANTS];
  /* This block: the note of each formant's last sample, its frequency ratio, the coefficient while notes hold. */
  float base_midi[DAP_FORMANT_FILTER_FORMANTS], base_frequency[DAP_FORMANT_FILTER_FORMANTS];
  float coefficient[DAP_FORMANT_FILTER_FORMANTS];
  uint32_t phase, reset;
} dap_formant_filter;

DAP_INLINE void dap_formant_filter_set(dap_formant_filter *s, uint32_t param, float value) {
  dap_formant_filter_params *n = &s->next;
  switch (param) {
    case DAP_FORMANT_FILTER_X: n->x = dap_clamp(value, 0.0f, 1.0f); break;
    case DAP_FORMANT_FILTER_Y: n->y = dap_clamp(value, 0.0f, 1.0f); break;
    case DAP_FORMANT_FILTER_TRANSPOSE: n->transpose = dap_clamp(value, -12.0f, 12.0f); break;
    case DAP_FORMANT_FILTER_RESONANCE: n->resonance = dap_clamp(value, 0.0f, 1.0f); break;
    case DAP_FORMANT_FILTER_SPREAD: n->spread = dap_clamp(value, -1.0f, 1.0f); break;
    case DAP_FORMANT_FILTER_STYLE: n->style = dap_clamp(value, 0.0f, 1.0f); break;
    default: break;
  }
}

DAP_INLINE void dap_formant_filter_reset(dap_formant_filter *s) {
  for (int i = 0; i < DAP_FORMANT_FILTER_FORMANTS; i++) dap_digital_svf_reset(&s->svf[i]);
  s->reset = 1;
}

/* lookup: filled by dap_svf_filter_lookup_init; its table must outlive the core. A new core's first block runs with
   the operators' initial outputs, all 0 (note 0, resonance 0, 0 dB), as Vital's does. */
DAP_INLINE void dap_formant_filter_init(dap_formant_filter *s, float sample_rate, const dap_vital_lookup *lookup) {
  *s = (dap_formant_filter){ .lookup = *lookup, .inv_sample_rate = 1.0f / sample_rate };
  s->next = (dap_formant_filter_params){ .x = 0.5f, .y = 0.5f, .resonance = 0.85f };
  for (int i = 0; i < DAP_FORMANT_FILTER_FORMANTS; i++)
    dap_digital_svf_init(&s->svf[i], 4.0f, 30.0f); /* FormantManager::kMinResonance, kMaxResonance */
  dap_formant_filter_reset(s);
}

/* cr::BilinearInterpolate and BilinearInterpolate (the latter clamps x and y to [-1, 2], a no-op in [0, 1]). */
DAP_INLINE float dap_formant_bilinear(float in0, float in1, float in2, float in3, float x, float y) {
  float top = dap_vital_interpolate(in0, in1, x);
  float bottom = dap_vital_interpolate(in2, in3, x);
  return dap_vital_interpolate(top, bottom, y);
}

/* The note of a formant at a fraction of the spread glide: Vital's Add of transpose and Interpolate toward 80. */
DAP_INLINE float dap_formant_filter_note(const dap_formant_filter_ops *o, int f, float fraction) {
  return o->transpose + dap_vital_interpolate(o->midi[f], DAP_FORMANT_FILTER_CENTER_MIDI, fraction);
}

/* A block boundary. Vital's router runs the four SVFs before the operators that compute their settings
   (FormantFilter::init adds the operators after the FormantManager), so the SVFs read what the operators wrote in the
   previous block: the settings take effect one block late. */
DAP_INLINE void dap_formant_filter_block(dap_formant_filter *s) {
  /* The SVFs, with the previous block's operator outputs. */
  s->cur = s->ops;
  const dap_formant_filter_ops *o = &s->cur;
  float last_fraction = o->fraction;
  for (uint32_t i = 0; i < DAP_FORMANT_FILTER_BLOCK; i++) last_fraction += o->d_fraction;
  for (int f = 0; f < DAP_FORMANT_FILTER_FORMANTS; f++) {
    /* The SVF's other inputs: 0 dB drive, the 12 dB style, pass blend 1 (bandpass). */
    dap_vital_filter_state fs;
    dap_vital_filter_state_init(&fs);
    dap_vital_filter_state_load(&fs, 0.0f, 0, o->resonance[f], 0.0f, o->gain[f], 0.0f, 1.0f, 0.0f, 0.0f, 0.0f);
    dap_digital_svf_begin(&s->svf[f], &fs, (int)s->reset);
    s->base_midi[f] = dap_formant_filter_note(o, f, last_fraction);
    s->base_frequency[f] = dap_vital_midi_note_to_frequency(s->base_midi[f]) * s->inv_sample_rate;
    float delta = dap_vital_max(s->base_midi[f], 0.0f) - s->base_midi[f];
    float frequency = dap_vital_min(s->base_frequency[f] * dap_vital_f_midi_offset_to_ratio(delta), 1.0f);
    s->coefficient[f] = dap_vital_lookup_cubic(&s->lookup, frequency);
  }
  /* The operators, with this block's parameters, for the next block. */
  const dap_formant_filter_params *p = &s->next;
  dap_formant_filter_ops *n = &s->ops;
  const uint8_t *corners = dap_formant_styles[dap_vital_to_int(p->style)];
  float x = dap_vital_clamp(p->x, -1.0f, 2.0f), y = dap_vital_clamp(p->y, -1.0f, 2.0f);
  for (int f = 0; f < DAP_FORMANT_FILTER_FORMANTS; f++) {
    const dap_formant_value *v0 = &dap_formant_vowels[corners[0]][f], *v1 = &dap_formant_vowels[corners[1]][f];
    const dap_formant_value *v2 = &dap_formant_vowels[corners[2]][f], *v3 = &dap_formant_vowels[corners[3]][f];
    n->gain[f] = dap_formant_bilinear(v0->gain, v1->gain, v2->gain, v3->gain, p->x, p->y);
    n->resonance[f] = p->resonance * dap_formant_bilinear(v0->resonance, v1->resonance, v2->resonance, v3->resonance,
                                                          p->x, p->y);
    n->midi[f] = dap_formant_bilinear(v0->midi, v1->midi, v2->midi, v3->midi, x, y);
  }
  n->transpose = p->transpose;
  /* Interpolate: the spread glides from its last target to the new one, or jumps there after a reset. */
  n->fraction = s->fraction;
  s->fraction = p->spread;
  if (s->reset) n->fraction = s->fraction;
  n->d_fraction = (s->fraction - n->fraction) * DAP_SVF_FILTER_INCREMENT;
  s->reset = 0;
}

/* One sample: the spread glide steps, each SVF reads the frequency of its note at this sample (DigitalSvf::process12),
   and the four outputs are summed in order (VariableAdd). */
DAP_INLINE float dap_formant_filter_sample(dap_formant_filter *s, float audio_in) {
  float out = 0.0f;
  dap_formant_filter_ops *o = &s->cur;
  if (o->d_fraction == 0.0f) {
    for (int f = 0; f < DAP_FORMANT_FILTER_FORMANTS; f++)
      out += dap_digital_svf_tick(&s->svf[f], audio_in, s->coefficient[f]);
    return out;
  }
  o->fraction += o->d_fraction;
  for (int f = 0; f < DAP_FORMANT_FILTER_FORMANTS; f++) {
    float delta = dap_vital_max(dap_formant_filter_note(o, f, o->fraction), 0.0f) - s->base_midi[f];
    float frequency = dap_vital_min(s->base_frequency[f] * dap_vital_f_midi_offset_to_ratio(delta), 1.0f);
    out += dap_digital_svf_tick(&s->svf[f], audio_in, dap_vital_lookup_cubic(&s->lookup, frequency));
  }
  return out;
}

DAP_INLINE float dap_formant_filter_tick(dap_formant_filter *s, float x) {
  if (s->phase == 0) dap_formant_filter_block(s);
  s->phase = (s->phase + 1u) & (DAP_FORMANT_FILTER_BLOCK - 1u);
  return dap_formant_filter_sample(s, x);
}

DAP_INLINE void dap_formant_filter_process(dap_formant_filter *s, const float *in, float *out, uint32_t frames) {
  dap_formant_filter st = *s;
  for (uint32_t i = 0; i < frames; i++) out[i] = dap_formant_filter_tick(&st, in[i]);
  *s = st;
}

#ifdef __wasm_simd128__
/* c/vital/simd.h comes with svf_filter.h; its dap_vital4_lookup_cubic reads the coefficient table on every lane.
   VERIFIED: tests/filters/formant_simd.test.ts runs it and dap_vital4_catmull_weights on the same values as their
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
  dap_f32x4 coefficient, midi, base_midi, base_frequency; /* this block's, per formant */
} dap_formant_filter4;

DAP_INLINE void dap_formant_filter4_reset(dap_formant_filter4 *v) {
  dap_formant_filter_reset(&v->s);
  dap_digital_svf4_reset(&v->svf);
}

/* As dap_formant_filter_init. */
DAP_INLINE void dap_formant_filter4_init(dap_formant_filter4 *v, float sample_rate, const dap_vital_lookup *lookup) {
  *v = (dap_formant_filter4){ 0 };
  dap_formant_filter_init(&v->s, sample_rate, lookup);
  dap_formant_filter4_reset(v);
}

/* dap_formant_filter_block, then its SVF settings as lanes. The SVFs run the 12 dB style, which
   dap_formant_filter_block always loads. */
DAP_INLINE void dap_formant_filter4_block(dap_formant_filter4 *v) {
  dap_formant_filter *s = &v->s;
  dap_formant_filter_block(s);
  dap_digital_svf4_begin(&v->svf, &s->svf[0], &s->svf[1], &s->svf[2], &s->svf[3]);
  v->coefficient = dap_vital4_load(s->coefficient);
  v->midi = dap_vital4_load(s->cur.midi);
  v->base_midi = dap_vital4_load(s->base_midi);
  v->base_frequency = dap_vital4_load(s->base_frequency);
}

/* dap_formant_filter_sample with the formants in lanes. */
DAP_INLINE float dap_formant_filter4_sample(dap_formant_filter4 *v, float audio_in) {
  dap_formant_filter_ops *o = &v->s.cur;
  dap_f32x4 g = v->coefficient;
  if (o->d_fraction != 0.0f) { /* the spread glides: each formant's note, frequency ratio and coefficient per sample */
    o->fraction += o->d_fraction;
    dap_f32x4 note = o->transpose + dap_vital4_interpolate(v->midi, dap_vital4_splat(DAP_FORMANT_FILTER_CENTER_MIDI),
                                                           dap_vital4_splat(o->fraction));
    dap_f32x4 delta = dap_vital4_max(note, dap_vital4_splat(0.0f)) - v->base_midi;
    dap_f32x4 ratio = v->base_frequency * dap_vital4_f_midi_offset_to_ratio(delta);
    g = dap_vital4_lookup_cubic(&v->s.lookup, dap_vital4_min(ratio, dap_vital4_splat(1.0f)));
  }
  dap_f32x4 y = dap_digital_svf4_tick_12db(&v->svf, dap_vital4_splat(audio_in), g);
  float out = 0.0f;
  out += dap_vital4_lane(y, 0);
  out += dap_vital4_lane(y, 1);
  out += dap_vital4_lane(y, 2);
  out += dap_vital4_lane(y, 3);
  return out;
}

DAP_INLINE void dap_formant_filter4_process(dap_formant_filter4 *v, const float *in, float *out, uint32_t frames) {
  dap_formant_filter4 st = *v;
  for (uint32_t i = 0; i < frames; i++) {
    if (st.s.phase == 0) dap_formant_filter4_block(&st);
    st.s.phase = (st.s.phase + 1u) & (DAP_FORMANT_FILTER_BLOCK - 1u);
    out[i] = dap_formant_filter4_sample(&st, in[i]);
  }
  *v = st;
}
#endif

#endif
