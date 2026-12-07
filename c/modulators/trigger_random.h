/* Random value per note, ported from Vital (vendor/vital/src/synthesis/modulators/trigger_random.cpp, TriggerRandom,
   Copyright 2013-2019 Matt Tytel, GPL-3.0-or-later). Each note-on draws a new value, uniform in [0, 1] (1 itself
   with probability 2^-25, as libc++ rounds), and the output holds it until the next note-on; before the first it
   is 0.

   Mapping onto this library's model. Vital's input is the voice trigger (kReset, a note-on on kVoiceOn) and its
   output a control-rate value per process() call. Here the trigger is the parameter `noteOn`: each event of 0.5 or
   more is a note-on. The module is a generator with one output. The port runs Vital's process() every 64 samples
   counted from the stream start, so a note-on changes the value at the next 64-sample boundary, as Vital's would for
   a trigger in that call; several note-ons before one boundary draw once. `seed` (0 to 16,777,215, an integer)
   seeds the generator (c/lib/random_generator.h), which Vital seeds by construction order instead; a seed event
   restarts the sequence at the next boundary. Vital draws once per triggered voice; the port is one voice and draws
   once per note-on. A reset returns the value to 0 and restarts the sequence from the seed.
   `smooth` (0 to 1 s, default 5 ms; added 2026-12-07, when the docs card crackled on strong jumps: the value drives
   a gain there, and a held value that steps is a step in the gain) glides the output to each new value through
   c/lib/smooth.h's two-stage one-pole, which starts flat, so even a jump across the whole range reaches a gain
   without a corner; 0 is Vital's step. The first value after an init or a reset is taken at once, as every smoothed
   parameter's is. Why a glide rather than oversampling: the step is in the value itself, not an alias of a
   nonlinearity, so a higher rate only makes the same step shorter; a glide removes it.
   VERIFIED: tests/modulators/trigger_random.test.ts checks that smooth 0 keeps every value of a block equal, and
   tests/clicks.test.ts scores trigger_random's jumps as a gain (asGain) like every other modulator.
   VERIFIED: neither parameter has an entry in vendor/vital/src/common/synth_parameters.cpp (TriggerRandom has only its
   note trigger), so `seed`'s range and default are this port's.
   VERIFIED: tests/modulators/trigger_random.test.ts matches Vital's values block for block, bit for bit, for seeds 0
   and 42 over 1,024 blocks each, and 1,000 note-ons give 1,000 distinct values in [0, 1) with mean 0.5 within 0.03
   and variance 1/12 within 0.01. No local copy of the state in process(): it holds the 2.5 KB generator. */
#ifndef DAP_TRIGGER_RANDOM_H
#define DAP_TRIGGER_RANDOM_H

#include "../lib/random_generator.h"
#include "../lib/smooth.h"

enum { DAP_TRIGGER_RANDOM_SEED = 0, DAP_TRIGGER_RANDOM_NOTE_ON = 1, DAP_TRIGGER_RANDOM_SMOOTH = 2, DAP_TRIGGER_RANDOM_PARAMS = 3 };
#define DAP_TRIGGER_RANDOM_BLOCK 64u
#define DAP_TRIGGER_RANDOM_MAX_SEED 16777215.0f /* 2^24 - 1: every integer up to it is a float */
#define DAP_TRIGGER_RANDOM_SMOOTH_DEFAULT 0.005f
#define DAP_TRIGGER_RANDOM_SMOOTH_MAX 1.0f

typedef struct {
  dap_lib_random_generator random;
  uint32_t seed, reseed, note_on; /* reseed and note_on wait for the next boundary */
  float value;    /* the last draw: the glide's target */
  uint32_t phase; /* samples into the current 64-sample block */
  float sample_rate;
  dap_smooth2 glide; /* the output, gliding to `value` over `smooth` */
} dap_trigger_random;

DAP_INLINE void dap_trigger_random_set(dap_trigger_random *t, uint32_t param, float value) {
  if (param == DAP_TRIGGER_RANDOM_SEED) {
    t->seed = (uint32_t)dap_clamp(value + 0.5f, 0.0f, DAP_TRIGGER_RANDOM_MAX_SEED);
    t->reseed = 1;
  } else if (param == DAP_TRIGGER_RANDOM_NOTE_ON) {
    t->note_on |= dap_clamp(value, 0.0f, 1.0f) >= 0.5f;
  } else if (param == DAP_TRIGGER_RANDOM_SMOOTH) {
    t->glide.a = dap_smooth_coefficient2(dap_clamp(value, 0.0f, DAP_TRIGGER_RANDOM_SMOOTH_MAX), t->sample_rate);
  }
}

DAP_INLINE void dap_trigger_random_reset(dap_trigger_random *t) {
  dap_lib_random_init(&t->random, 0.0f, 1.0f, t->seed);
  t->reseed = t->note_on = 0;
  t->value = 0.0f;
  dap_smooth2_init(&t->glide, 0.0f, t->glide.a, 1e-6f);
}

DAP_INLINE void dap_trigger_random_init(dap_trigger_random *t, float sample_rate) {
  t->sample_rate = sample_rate;
  t->seed = 0;
  t->phase = 0;
  t->glide.a = dap_smooth_coefficient2(DAP_TRIGGER_RANDOM_SMOOTH_DEFAULT, sample_rate);
  dap_trigger_random_reset(t);
}

DAP_INLINE float dap_trigger_random_tick(dap_trigger_random *t) {
  if (t->phase == 0) {
    if (t->reseed) dap_lib_random_seed(&t->random, t->seed);
    if (t->note_on) dap_smooth2_set(&t->glide, t->value = dap_lib_random_next(&t->random));
    t->reseed = t->note_on = 0;
  }
  t->phase = (t->phase + 1u) % DAP_TRIGGER_RANDOM_BLOCK;
  return dap_smooth2_next(&t->glide);
}

DAP_INLINE void dap_trigger_random_process(dap_trigger_random *t, float *out, uint32_t frames) {
  for (uint32_t i = 0; i < frames; i++) out[i] = dap_trigger_random_tick(t);
}

#endif
