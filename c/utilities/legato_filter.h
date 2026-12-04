/* Legato retrigger filter, ported from Vital (vendor/vital/src/synthesis/utilities/legato_filter.cpp, LegatoFilter,
   Copyright 2013-2019 Matt Tytel, GPL-3.0-or-later). It passes voice-event triggers through, except that with legato
   on, a note-on that follows a note-on (no other event passed in between) is dropped, so an envelope it drives does
   not restart while notes are played legato.

   Mapping onto this library's model. Vital's inputs are the legato switch (control rate) and a trigger carrying a
   VoiceEvent code with a sample offset. Here both are parameters, so the module is a generator with one output:
   `legato` is a switch that takes effect at the next 64-sample boundary counted from the stream start (Vital reads it
   once per process() call), and `trigger` is the event: each event that sets it to a code from 1 to 6 (Vital's
   kVoiceIdle, kVoiceOn = 2, kVoiceHold, kVoiceDecay, kVoiceOff = 5, kVoiceKill) is a trigger on its own sample, like
   Vital's trigger offset; 0 is no event. The output is the code of each trigger that passes, on its sample, and 0
   elsewhere. Vital carries one trigger per process() call; here two triggers on one sample keep the last, and
   triggers on different samples of a block are filtered one after the other. A reset forgets the last passed event
   (Vital's initial kVoiceOff) and drops a pending trigger.
   VERIFIED: no module of this Vital commit builds a LegatoFilter (synth_voice_handler.h only declares the class), so
   no parameter reaches it; the synth's `legato` parameter in vendor/vital/src/common/synth_parameters.cpp (indexed,
   0 to 1, default 0) goes to VoiceHandler::setLegato and has the port's range and default. HYPOTHESIS: it is the
   switch LegatoFilter::kLegato was meant for; falsifier: a Vital version that plugs another control into kLegato.
   `trigger` is the voice's event, not a parameter.
   VERIFIED: tests/utilities/legato_filter.test.ts matches Vital's retriggers sample for sample with legato off, on, and
   switched within a run. */
#ifndef DAP_LEGATO_FILTER_H
#define DAP_LEGATO_FILTER_H

#include "../vital/utils.h"

enum { DAP_LEGATO_FILTER_LEGATO = 0, DAP_LEGATO_FILTER_TRIGGER = 1, DAP_LEGATO_FILTER_PARAMS = 2 };
#define DAP_LEGATO_FILTER_BLOCK 64u

typedef struct {
  uint32_t legato, next_legato; /* applied at the last boundary; set since */
  float pending;                /* trigger code for the next sample, 0 for none */
  float last_value;             /* code of the last trigger that passed */
  uint32_t phase;               /* samples into the current 64-sample block */
} dap_legato_filter;

DAP_INLINE void dap_legato_filter_set(dap_legato_filter *f, uint32_t param, float value) {
  if (param == DAP_LEGATO_FILTER_LEGATO) f->next_legato = dap_clamp(value, 0.0f, 1.0f) >= 0.5f;
  else if (param == DAP_LEGATO_FILTER_TRIGGER) f->pending = floorf(dap_clamp(value, 0.0f, 6.0f) + 0.5f);
}

DAP_INLINE void dap_legato_filter_reset(dap_legato_filter *f) {
  f->pending = 0.0f;
  f->last_value = (float)DAP_VITAL_VOICE_OFF;
}

DAP_INLINE void dap_legato_filter_init(dap_legato_filter *f, float sample_rate) {
  (void)sample_rate;
  f->legato = f->next_legato = 0;
  f->phase = 0;
  dap_legato_filter_reset(f);
}

DAP_INLINE float dap_legato_filter_tick(dap_legato_filter *f) {
  if (f->phase == 0) f->legato = f->next_legato;
  f->phase = (f->phase + 1u) % DAP_LEGATO_FILTER_BLOCK;
  float trigger = f->pending, out = 0.0f;
  if (trigger != 0.0f) {
    const float on = (float)DAP_VITAL_VOICE_ON;
    if (!f->legato || trigger != on || f->last_value != on) out = f->last_value = trigger;
    f->pending = 0.0f;
  }
  return out;
}

DAP_INLINE void dap_legato_filter_process(dap_legato_filter *f, float *out, uint32_t frames) {
  dap_legato_filter s = *f;
  for (uint32_t i = 0; i < frames; i++) out[i] = dap_legato_filter_tick(&s);
  *f = s;
}

#endif
