/* The rate of an LFO, ported from Vital (vendor/vital/src/synthesis/framework/operators.cpp, TempoChooser, Copyright
   2013-2019 Matt Tytel, GPL-3.0-or-later): a frequency in Hz, a tempo-synced rate (straight, dotted or triplet) or
   the frequency of a MIDI note. Vital puts a TempoChooser in front of every LFO (synth_module.cpp
   createTempoSyncSwitch); synth_lfo.h and random_lfo.h call this once per 64-sample block, as Vital does per
   process() call.

   A private helper of the modulators group, not a processor. Tempo rates are cycles per beat from
   kSyncedFrequencyRatios (vendor/vital/src/common/synth_constants.h) times the beats per second; Vital's beats are
   quarter notes (bpm / 60, sound_engine.cpp setBpm), so index 8 (one cycle per beat) is a 1/4 note and index 1 (1/128
   cycle per beat) is 32 bars of 4/4. Dotted rates run at 2/3 of the straight rate, triplets at 3/2. Keytrack is
   utils::midiNoteToFrequency of the note (Vital adds its keytrack transpose and tune to the note first), computed
   with powf: musl's in Wasm, Apple's in the oracle, which agreed on the recorded notes 33 and 45.
   VERIFIED: tests/modulators/synth_lfo.test.ts matches Vital's LFO behind Vital's own TempoChooser in all five
   modes bit for bit (case tempo), and measures a 1/4 note at 120 bpm as 2 Hz, dotted as 4/3 Hz, triplet as 3 Hz and
   keytracked note 69 as 440 Hz. */
#ifndef DAP_TEMPO_CHOOSER_H
#define DAP_TEMPO_CHOOSER_H

#include "../vital/utils.h"

enum { DAP_TEMPO_TIME = 0, DAP_TEMPO_STRAIGHT = 1, DAP_TEMPO_DOTTED = 2, DAP_TEMPO_TRIPLET = 3, DAP_TEMPO_KEYTRACK = 4 };
#define DAP_TEMPO_RATIOS 13u

/* TempoChooser::process: frequency in Hz (time mode), tempo index 0 to 12, beats per second, mode, MIDI note. */
DAP_INLINE float dap_tempo_chooser(float frequency, float tempo_index, float beats_per_second, uint32_t mode,
                                   float note) {
  static const float ratios[DAP_TEMPO_RATIOS] = { 0.0f, 1.0f / 128.0f, 1.0f / 64.0f, 1.0f / 32.0f, 1.0f / 16.0f,
                                                  1.0f / 8.0f, 1.0f / 4.0f, 1.0f / 2.0f, 1.0f, 2.0f, 4.0f, 8.0f, 16.0f };
  float tempo = dap_vital_clamp(tempo_index, 0.0f, (float)(DAP_TEMPO_RATIOS - 1));
  float tempo_value = ratios[dap_vital_to_int(tempo + 0.3f)] * beats_per_second;
  int triplet = mode == DAP_TEMPO_TRIPLET, dotted = mode == DAP_TEMPO_DOTTED && !triplet;
  float triplet_mult = dap_vital_mask_load(1.0f, 3.0f / 2.0f, triplet);
  float dotted_mult = dap_vital_mask_load(1.0f, 2.0f / 3.0f, dotted);
  float tempo_adjusted = triplet_mult * dotted_mult * tempo_value;
  float keytrack_frequency = dap_vital_midi_note_to_frequency(note);
  float result = dap_vital_mask_load(tempo_adjusted, frequency, mode == DAP_TEMPO_TIME);
  return dap_vital_mask_load(result, keytrack_frequency, mode == DAP_TEMPO_KEYTRACK);
}

/* utils::getCycleOffsetFromSeconds: the phase in [0, 1) that `frequency` reaches after `seconds`, in double. */
DAP_INLINE float dap_tempo_cycle_offset(double seconds, float frequency) {
  double cycles = (double)frequency * seconds;
  return (float)(cycles - floor(cycles));
}

#endif
