/* The settings every Vital filter model reads, and the shared one-pole coefficient table, ported from Vital
   (vendor/vital/src/synthesis/filters/synth_filter.h and synth_filter.cpp, SynthFilter::FilterState and
   SynthFilter::coefficient_lookup_, Copyright 2013-2019 Matt Tytel, GPL-3.0-or-later). The svf, sallen-key, ladder,
   diode, dirty, formant and phaser filter ports take their settings from dap_vital_filter_state_load, which converts the raw inputs the
   way Vital's loadSettings does (drive in dB clamped to [0, 36] and turned into a gain by the fast dbToMagnitude, pass
   blend clamped to [0, 2], style truncated to an integer). Vital's filters read the cutoff per sample from
   midi_cutoff_buffer; a port points it at its own buffer of MIDI-note cutoffs.

   The coefficient table holds tan(min(0.499 pi, w / (w + 1))), w = pi * frequency ratio, at 2048 + 4 points over the
   ratio range [0, 1], read by dap_vital_coefficient_lookup with Catmull-Rom interpolation. It is filled once with
   libm's tanf, as Vital fills it at startup, so the table depends on the libm. VERIFIED: per
   tests/vital/helpers.test.ts, filled with musl's tanf in Wasm, 258 of the 2052 entries differ from the oracle's
   (Apple libm) by 1 ULP, and lookups at ratios in [0, 1] by up to 2 ULP; read through Vital's recorded table, the lookups match bit for bit. A port that
   needs Vital's numbers exactly can pass a recorded table to dap_vital_lookup_init instead. */
#ifndef DAP_VITAL_FILTER_STATE_H
#define DAP_VITAL_FILTER_STATE_H

#include "futils.h"
#include "lookup_table.h"

enum { DAP_VITAL_FILTER_12DB, DAP_VITAL_FILTER_24DB, DAP_VITAL_FILTER_NOTCH_PASS_SWAP, DAP_VITAL_FILTER_DUAL_NOTCH_BAND,
       DAP_VITAL_FILTER_BAND_PEAK_NOTCH, DAP_VITAL_FILTER_SHELVING, DAP_VITAL_FILTER_STYLES };

#define DAP_VITAL_COEFFICIENT_RESOLUTION 2048u
#define DAP_VITAL_MIN_DRIVE_GAIN 0.0f
#define DAP_VITAL_MAX_DRIVE_GAIN 36.0f

typedef struct {
  float midi_cutoff;
  const float *midi_cutoff_buffer;
  float resonance_percent, drive, drive_percent, gain;
  int32_t style;
  float pass_blend, interpolate_x, interpolate_y, transpose;
} dap_vital_filter_state;

/* FilterState's constructor defaults. */
DAP_INLINE void dap_vital_filter_state_init(dap_vital_filter_state *s) {
  s->midi_cutoff = 1.0f;
  s->midi_cutoff_buffer = 0;
  s->resonance_percent = 0.0f;
  s->drive = 1.0f;
  s->drive_percent = 0.0f;
  s->gain = 0.0f;
  s->style = 0;
  s->pass_blend = 0.0f;
  s->interpolate_x = s->interpolate_y = 0.5f;
  s->transpose = 0.0f;
}

/* FilterState::loadSettings from the raw input values (Vital's input order). */
DAP_INLINE void dap_vital_filter_state_load(dap_vital_filter_state *s, float midi_cutoff,
                                            const float *midi_cutoff_buffer, float resonance, float drive_db, float gain,
                                            float style, float pass_blend, float interpolate_x, float interpolate_y,
                                            float transpose) {
  s->midi_cutoff = midi_cutoff;
  s->midi_cutoff_buffer = midi_cutoff_buffer;
  s->resonance_percent = resonance;
  float input_drive = dap_vital_clamp(drive_db, DAP_VITAL_MIN_DRIVE_GAIN, DAP_VITAL_MAX_DRIVE_GAIN);
  s->drive_percent =
      (input_drive - DAP_VITAL_MIN_DRIVE_GAIN) * (1.0f / (DAP_VITAL_MAX_DRIVE_GAIN - DAP_VITAL_MIN_DRIVE_GAIN));
  s->drive = dap_vital_f_db_to_magnitude(input_drive);
  s->gain = gain;
  s->style = dap_vital_to_int(style);
  s->pass_blend = dap_vital_clamp(pass_blend, 0.0f, 2.0f);
  s->interpolate_x = interpolate_x;
  s->interpolate_y = interpolate_y;
  s->transpose = transpose;
}

/* SynthFilter::computeOnePoleFilterCoefficient: the table's function of the frequency ratio (cutoff / sample rate). */
DAP_INLINE float dap_vital_one_pole_filter_coefficient(float frequency_ratio) {
  const float max_rads = 0.499f * DAP_VITAL_PI;
  float scaled = frequency_ratio * DAP_VITAL_PI;
  float rads = scaled / (scaled + 1.0f);
  return tanf(rads < max_rads ? rads : max_rads); /* std::min(max_rads, rads) */
}

/* table: dap_vital_lookup_floats(DAP_VITAL_COEFFICIENT_RESOLUTION) floats, shared by every filter of a module. */
DAP_INLINE void dap_vital_coefficient_lookup_init(dap_vital_lookup *l, float *table) {
  dap_vital_lookup_fill(table, DAP_VITAL_COEFFICIENT_RESOLUTION, 1.0f, dap_vital_one_pole_filter_coefficient);
  dap_vital_lookup_init(l, table, DAP_VITAL_COEFFICIENT_RESOLUTION, 1.0f);
}

DAP_INLINE float dap_vital_coefficient_lookup(const dap_vital_lookup *l, float frequency_ratio) {
  return dap_vital_lookup_cubic(l, frequency_ratio);
}

#endif
