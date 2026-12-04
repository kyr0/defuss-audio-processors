/* Portamento glide, ported from Vital (vendor/vital/src/synthesis/utilities/portamento_slope.cpp, PortamentoSlope,
   Copyright 2013-2019 Matt Tytel, GPL-3.0-or-later). The output is a pitch in MIDI notes that glides from `source` to
   `target` in `time` seconds after a note-on, along the curve powerScale(position, -slope): slope 0 is linear, a
   positive slope moves fast first, a negative one slow first. With `scale` on, `time` is per octave of the distance.
   Without `force`, a note-on while only one key is held (`notesHeld` 1) jumps to the target instead, so only legato
   playing glides. A time of 1 ms or less bypasses the glide: the output is the target.

   Mapping onto this library's model. Vital's inputs are control-rate values plus the voice-event trigger, and it
   computes one value per process() call. Here every input is a parameter, so the module is a generator (no audio
   input, one output): target and source in MIDI notes, time in seconds, slope in Vital's units, scale and force as
   switches, notesHeld as Vital's pressed-note count, and noteOn as the trigger: each event that sets it to 1 (0.5 or
   more) is a note-on (Vital's kVoiceOn on kReset). Parameters and note-ons take effect at the next 64-sample boundary,
   counted from the stream start, where the port computes Vital's process(64) and holds that value for the 64 samples.
   A reset returns the glide position to 0 (Vital's initial state) and drops a pending note-on; the value already
   computed for the current block stays until its end. Within the ranges exp() in powerScale stays far from float
   overflow.
   VERIFIED: time, slope, scale and force are Vital's portamento parameters in
   vendor/vital/src/common/synth_parameters.cpp, converted as SynthVoiceHandler's controls do: portamento_time -10 to 4,
   default -10, exponential (ExponentialScale clamps it and computes 2^x s: 2^-10 to 16 s, default 2^-10 s, 0.98 ms);
   portamento_slope -8 to 8, default 0; portamento_scale and portamento_force switches, default 0. The time range starts
   at 0 instead of 2^-10 s, explicitly: PortamentoSlope glides only above kMinPortamentoTime, 1 ms, so every time up to
   it, Vital's default included, is the same bypass. target, source and notesHeld have no parameter: they are the
   voice's note, its last note and the pressed-note count (the port's MIDI ranges 0 to 127 and 0 to 128); noteOn is
   the voice's note event.
   VERIFIED: tests/utilities/portamento_slope.test.ts matches Vital's values block for block on a linear glide, curved
   glides, the octave scaling, legato jumps and the bypass, bit for bit. */
#ifndef DAP_PORTAMENTO_SLOPE_H
#define DAP_PORTAMENTO_SLOPE_H

#include "../vital/futils.h"

enum {
  DAP_PORTAMENTO_SLOPE_TARGET = 0,
  DAP_PORTAMENTO_SLOPE_SOURCE = 1,
  DAP_PORTAMENTO_SLOPE_TIME = 2,
  DAP_PORTAMENTO_SLOPE_SLOPE = 3,
  DAP_PORTAMENTO_SLOPE_SCALE = 4,
  DAP_PORTAMENTO_SLOPE_FORCE = 5,
  DAP_PORTAMENTO_SLOPE_NOTES_HELD = 6,
  DAP_PORTAMENTO_SLOPE_NOTE_ON = 7,
  DAP_PORTAMENTO_SLOPE_PARAMS = 8
};
#define DAP_PORTAMENTO_SLOPE_BLOCK 64u
#define DAP_PORTAMENTO_SLOPE_MIN_TIME 0.001f /* PortamentoSlope::kMinPortamentoTime */

typedef struct {
  float target, source, time, slope, notes_held;
  uint32_t scale, force;
} dap_portamento_slope_params;

typedef struct {
  float sample_rate;
  dap_portamento_slope_params next, cur; /* next: set since the last boundary; cur: applied at it */
  uint32_t note_on;                      /* a note-on waits for the next boundary */
  float position, value;
  uint32_t phase; /* samples into the current 64-sample block */
} dap_portamento_slope;

DAP_INLINE void dap_portamento_slope_set(dap_portamento_slope *p, uint32_t param, float value) {
  dap_portamento_slope_params *n = &p->next;
  switch (param) {
    case DAP_PORTAMENTO_SLOPE_TARGET: n->target = dap_clamp(value, 0.0f, 127.0f); break;
    case DAP_PORTAMENTO_SLOPE_SOURCE: n->source = dap_clamp(value, 0.0f, 127.0f); break;
    case DAP_PORTAMENTO_SLOPE_TIME: n->time = dap_clamp(value, 0.0f, 16.0f); break;
    case DAP_PORTAMENTO_SLOPE_SLOPE: n->slope = dap_clamp(value, -8.0f, 8.0f); break;
    case DAP_PORTAMENTO_SLOPE_SCALE: n->scale = dap_clamp(value, 0.0f, 1.0f) >= 0.5f; break;
    case DAP_PORTAMENTO_SLOPE_FORCE: n->force = dap_clamp(value, 0.0f, 1.0f) >= 0.5f; break;
    case DAP_PORTAMENTO_SLOPE_NOTES_HELD: n->notes_held = dap_clamp(value, 0.0f, 128.0f); break;
    case DAP_PORTAMENTO_SLOPE_NOTE_ON: p->note_on |= dap_clamp(value, 0.0f, 1.0f) >= 0.5f; break;
    default: break;
  }
}

DAP_INLINE void dap_portamento_slope_reset(dap_portamento_slope *p) {
  p->position = 0.0f;
  p->note_on = 0;
}

DAP_INLINE void dap_portamento_slope_init(dap_portamento_slope *p, float sample_rate) {
  p->sample_rate = sample_rate;
  p->next = (dap_portamento_slope_params){ .target = 60.0f, .source = 60.0f, .time = 0.0009765625f, .notes_held = 1.0f };
  p->cur = p->next;
  p->phase = 0;
  p->value = 60.0f;
  dap_portamento_slope_reset(p);
}

/* PortamentoSlope::process for one 64-sample block, with the parameters latched at its start. */
DAP_INLINE void dap_portamento_slope_block(dap_portamento_slope *p) {
  const dap_portamento_slope_params *c = &p->cur;
  int reset = (int)p->note_on;
  p->note_on = 0;
  float run_seconds = c->time;
  if (!(run_seconds > DAP_PORTAMENTO_SLOPE_MIN_TIME)) {
    p->position = 1.0f;
    p->value = c->target;
    return;
  }
  p->position = dap_vital_mask_load(p->position, 0.0f, reset);
  if (!c->force) p->position = dap_vital_mask_load(p->position, 1.0f, reset && c->notes_held == 1.0f);
  if (c->scale) run_seconds *= fabsf(c->target - c->source) * (1.0f / DAP_VITAL_NOTES_PER_OCTAVE);
  float position_delta = (float)DAP_PORTAMENTO_SLOPE_BLOCK / (run_seconds * p->sample_rate);
  p->position = dap_vital_clamp(p->position + position_delta, 0.0f, 1.0f);
  float adjusted_position = dap_vital_f_power_scale(p->position, -c->slope);
  p->value = dap_vital_interpolate(c->source, c->target, adjusted_position);
}

DAP_INLINE float dap_portamento_slope_tick(dap_portamento_slope *p) {
  if (p->phase == 0) {
    p->cur = p->next;
    dap_portamento_slope_block(p);
  }
  p->phase = (p->phase + 1u) % DAP_PORTAMENTO_SLOPE_BLOCK;
  return p->value;
}

DAP_INLINE void dap_portamento_slope_process(dap_portamento_slope *p, float *out, uint32_t frames) {
  dap_portamento_slope s = *p;
  for (uint32_t i = 0; i < frames; i++) out[i] = dap_portamento_slope_tick(&s);
  *p = s;
}

#endif
