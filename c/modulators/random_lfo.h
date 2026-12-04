/* Random LFO, ported from Vital (vendor/vital/src/synthesis/modulators/random_lfo.cpp, RandomLfo, Copyright 2013-2019
   Matt Tytel, GPL-3.0-or-later). A new random value in [-1, 1] arrives once per cycle of the rate, and the output,
   in [0, 1] (the lorenz style only about), moves between them in one of Vital's four styles:
   - perlin: gradient noise; each cycle's curve is 0.5 where the cycle starts and ends (perlinInterpolate of the two
     random gradients) and swings up to the full range in between;
   - sampleAndHold: holds each random value for a cycle, with a step near the cycle's start;
   - sinInterpolate: glides from one random value to the next along a half sine;
   - lorenz: the x coordinate of a Lorenz attractor (a = 10, b = 28, c = 8/3) integrated with Euler steps of
     min(0.01, frequency / (2 sample rate)), scaled by 1/40 around 0.5; it is chaotic, not periodic.
   Two outputs, left and right: equal with `stereo` off; with it on, each channel draws its own random values (and
   its own Lorenz start).

   Parameters (Vital input -> parameter): the rate as in synth_lfo.h through tempo_chooser.h (`sync`, `frequency` in
   Hz 0 to 1000, `tempo`, `bpm`, `note`); kStyle -> `style`; kStereo -> `stereo` (switch); kSync -> `clockSync`
   (switch): on, the cycle follows the stream's sample clock (Vital's host song position) and note-ons do nothing;
   kReset -> `noteOn`: each event of 0.5 or more restarts the cycle and draws two new values (Lorenz: a new random
   start near (0, 0, 37.6)). `seed` (0 to 16,777,215, an integer) seeds the generator (c/vital/random_generator.h),
   which Vital seeds by construction order instead; a seed event restarts the sequence at the next boundary. kAmplitude
   and kRandomType have no effect in Vital's code.

   Vital computes the perlin and sinInterpolate styles once per process() call and ramps linearly from the last call's
   value to the new one across the call; sampleAndHold steps on sample 1 or 2 (counted from 0) of the call whose
   phase wraps (Vital divides the overshoot by a whole call's phase step instead of one sample's, so the step lands
   near the call's start rather than at the wrap); lorenz runs per sample. The port runs Vital's process() every 64
   samples counted from the stream start, so every parameter and note-on takes effect at the next 64-sample boundary
   (as Vital does with a trigger at offset 0), and the perlin and sinInterpolate outputs are ramps over 64 samples.
   With clockSync on, Vital computes a block only when the song position moved, which here holds for every block but
   the stream's first; that one stays at 0 as Vital's untouched buffer does.

   Vital's lanes: its poly_float holds two voices of two channels, and every draw fills all four lanes (or both voices
   of one value each with stereo off). The port keeps the first voice and draws the second voice's values too, so its
   sequence is Vital's with both voices triggered together; drawing only the first voice's values would be cheaper
   but would make every value differ from Vital's. A reset returns to the seeded initial state; the sample
   clock keeps running.
   VERIFIED: the defaults are Vital's random LFO parameters (random_lfo_parameter_list and beats_per_minute in
   vendor/vital/src/common/synth_parameters.cpp), converted as RandomLfoModule's controls do, and so are the ranges
   except where stated: random_N_style 0 to 3, default 0; random_N_frequency -7 to 9, default 1, exponential
   (ExponentialScale clamps it and computes 2^x Hz: 1/128 to 512 Hz, default 2 Hz); random_N_sync 0 to 4, default 1
   (tempo); random_N_tempo 0 to 12, default 8 (1/4: 2 Hz at 120 bpm); beats_per_minute default 2 beats per second (120
   bpm); random_N_stereo and random_N_sync_type (`clockSync`) switches, default 0. Wider, explicitly, as in synth_lfo.h:
   `frequency` 0 to 1000 Hz (RandomLfo takes the TempoChooser's output unclamped: 0 Hz at tempo freeze and far above
   512 Hz keytracked; the recordings run it at 700 and 900 Hz) and `bpm` 1 to 999 (SoundEngine::setBpm passes the
   host's tempo on). `note` stands for the voice's MIDI note plus random_N_keytrack_transpose (-60 to 36, default -12)
   and random_N_keytrack_tune (-1 to 1, default 0), as in synth_lfo.h. `seed` and `noteOn` have no parameter: Vital
   seeds by construction order, and the note-on is the voice's.
   VERIFIED: tests/modulators/random_lfo.test.ts matches Vital's output sample for sample, bit for bit, in six cases
   covering the four styles, mono and stereo, note-ons, tempo and keytrack rates and clockSync. It also checks the
   job: perlin, sampleAndHold and sinInterpolate stay in [0, 1] over 10 s (Lorenz is not bounded by construction and
   reached 1.002 in the clock case); sampleAndHold at 100 Hz changes 100 times in one second, 480 samples apart on
   average, each on sample 1 or 2 of a block; after a seed event and a note-on the output equals a fresh instance's.
   No local copy of the state in process(): it holds the 2.5 KB generator, and the loop only reads the block. */
#ifndef DAP_RANDOM_LFO_H
#define DAP_RANDOM_LFO_H

#include "../vital/futils.h"
#include "../vital/random_generator.h"
#include "tempo_chooser.h"

enum {
  DAP_RANDOM_LFO_FREQUENCY = 0,
  DAP_RANDOM_LFO_SYNC = 1,
  DAP_RANDOM_LFO_TEMPO = 2,
  DAP_RANDOM_LFO_BPM = 3,
  DAP_RANDOM_LFO_NOTE = 4,
  DAP_RANDOM_LFO_STYLE = 5,
  DAP_RANDOM_LFO_STEREO = 6,
  DAP_RANDOM_LFO_CLOCK_SYNC = 7,
  DAP_RANDOM_LFO_SEED = 8,
  DAP_RANDOM_LFO_NOTE_ON = 9,
  DAP_RANDOM_LFO_PARAMS = 10
};
/* RandomLfo::RandomType */
enum { DAP_RANDOM_LFO_PERLIN = 0, DAP_RANDOM_LFO_SAMPLE_AND_HOLD = 1, DAP_RANDOM_LFO_SIN_INTERPOLATE = 2,
       DAP_RANDOM_LFO_LORENZ = 3 };
#define DAP_RANDOM_LFO_BLOCK 64u
#define DAP_RANDOM_LFO_MAX_SEED 16777215.0f /* 2^24 - 1: every integer up to it is a float */

typedef struct {
  float frequency, tempo, bpm, note;
  uint32_t sync, style, stereo, clock_sync, seed;
} dap_random_lfo_params;

/* RandomLfo::RandomState: the phase is the same in every lane, the values are per channel. */
typedef struct {
  float offset;
  float last_random_value[2], next_random_value[2];
  float state1[2], state2[2], state3[2];
} dap_random_lfo_state;

typedef struct {
  float sample_rate;
  dap_random_lfo_params next;
  uint32_t reseed, note_on; /* events waiting for the next boundary */
  dap_vital_random_generator random;
  dap_random_lfo_state state, shared_state; /* Vital's state_ (free) and shared_state_ (clockSync) */
  float last_value[2];
  double last_sync;
  uint64_t clock; /* samples from the stream start to the current block */
  float out[2][DAP_RANDOM_LFO_BLOCK];
  uint32_t phase;
} dap_random_lfo;

DAP_INLINE void dap_random_lfo_set(dap_random_lfo *r, uint32_t param, float value) {
  dap_random_lfo_params *n = &r->next;
  switch (param) {
    case DAP_RANDOM_LFO_FREQUENCY: n->frequency = dap_clamp(value, 0.0f, 1000.0f); break;
    case DAP_RANDOM_LFO_SYNC: n->sync = (uint32_t)dap_clamp(value + 0.5f, 0.0f, (float)DAP_TEMPO_KEYTRACK); break;
    case DAP_RANDOM_LFO_TEMPO: n->tempo = dap_clamp(value, 0.0f, (float)(DAP_TEMPO_RATIOS - 1)); break;
    case DAP_RANDOM_LFO_BPM: n->bpm = dap_clamp(value, 1.0f, 999.0f); break;
    case DAP_RANDOM_LFO_NOTE: n->note = dap_clamp(value, 0.0f, 127.0f); break;
    case DAP_RANDOM_LFO_STYLE: n->style = (uint32_t)dap_clamp(value + 0.5f, 0.0f, (float)DAP_RANDOM_LFO_LORENZ); break;
    case DAP_RANDOM_LFO_STEREO: n->stereo = dap_clamp(value, 0.0f, 1.0f) >= 0.5f; break;
    case DAP_RANDOM_LFO_CLOCK_SYNC: n->clock_sync = dap_clamp(value, 0.0f, 1.0f) >= 0.5f; break;
    case DAP_RANDOM_LFO_SEED:
      n->seed = (uint32_t)dap_clamp(value + 0.5f, 0.0f, DAP_RANDOM_LFO_MAX_SEED);
      r->reseed = 1;
      break;
    case DAP_RANDOM_LFO_NOTE_ON: r->note_on |= dap_clamp(value, 0.0f, 1.0f) >= 0.5f; break;
    default: break;
  }
}

DAP_INLINE void dap_random_lfo_reset(dap_random_lfo *r) {
  /* RandomState's constructor */
  const dap_random_lfo_state initial = { .state1 = { 0.1f, 0.1f } };
  r->state = r->shared_state = initial;
  r->last_value[0] = r->last_value[1] = 0.0f;
  r->last_sync = 0.0;
  r->note_on = 0;
  r->reseed = 0;
  dap_vital_random_init(&r->random, -1.0f, 1.0f, r->next.seed);
}

DAP_INLINE void dap_random_lfo_init(dap_random_lfo *r, float sample_rate) {
  r->sample_rate = sample_rate;
  r->next = (dap_random_lfo_params){ .frequency = 2.0f, .tempo = 8.0f, .bpm = 120.0f, .note = 60.0f,
                                     .sync = DAP_TEMPO_STRAIGHT };
  r->clock = 0;
  r->phase = 0;
  for (uint32_t c = 0; c < 2; c++)
    for (uint32_t i = 0; i < DAP_RANDOM_LFO_BLOCK; i++) r->out[c][i] = 0.0f;
  dap_random_lfo_reset(r);
}

/* RandomGenerator::polyVoiceNext (stereo off: one value per voice) or polyNext (one per lane), first voice kept. */
DAP_INLINE void dap_random_lfo_draw(dap_random_lfo *r, int mono, float value[2]) {
  value[0] = dap_vital_random_next(&r->random);
  value[1] = mono ? value[0] : dap_vital_random_next(&r->random);
  dap_vital_random_next(&r->random); /* the second voice */
  if (!mono) dap_vital_random_next(&r->random);
}

/* utils::perlinInterpolate. */
DAP_INLINE float dap_random_lfo_perlin(float from, float to, float t) {
  float interpolate_from = from * t;
  float interpolate_to = to * (t - 1.0f);
  float interpolate_t = t * t * (t * -2.0f + 3.0f);
  return dap_vital_interpolate(interpolate_from, interpolate_to, interpolate_t) * 2.0f;
}

/* RandomLfo::doReset. */
DAP_INLINE void dap_random_lfo_do_reset(dap_random_lfo *r, dap_random_lfo_state *s, int mono, int reset) {
  if (!reset || r->next.clock_sync) return;
  /* Assignments keep Vital's maskLoad (a sum that turns -0 into +0) so every bit matches; here the loaded value is
     -(frequency / sample_rate * trigger offset 0). */
  s->offset = dap_vital_mask_load(s->offset, -0.0f, 1);
  float from[2], to[2];
  dap_random_lfo_draw(r, mono, from);
  dap_random_lfo_draw(r, mono, to);
  for (uint32_t c = 0; c < 2; c++) {
    s->last_random_value[c] = dap_vital_mask_load(s->last_random_value[c], from[c], 1);
    s->next_random_value[c] = dap_vital_mask_load(s->next_random_value[c], to[c], 1);
    r->last_value[c] = s->last_random_value[c] * 0.5f + 0.5f;
  }
}

/* RandomLfo::updatePhase: advances the cycle by a block, draws on a wrap and returns the sample of the step. */
DAP_INLINE int32_t dap_random_lfo_update_phase(dap_random_lfo *r, dap_random_lfo_state *s, float frequency,
                                               double seconds, int reset) {
  const dap_random_lfo_params *p = &r->next;
  float phase_delta = frequency * (1.0f / r->sample_rate) * (float)DAP_RANDOM_LFO_BLOCK;
  int mono = !p->stereo, new_random = 0;
  if (p->clock_sync) {
    if (r->last_sync != seconds) {
      float new_offset = dap_tempo_cycle_offset(seconds, frequency);
      new_random = new_offset < 0.5f && s->offset >= 0.5f;
      s->offset = new_offset;
    }
  } else {
    dap_random_lfo_do_reset(r, s, mono, reset);
    s->offset += phase_delta;
    new_random = s->offset >= 1.0f;
    s->offset = dap_vital_mod(s->offset);
  }
  if (!new_random) return 0;
  float next[2];
  for (uint32_t c = 0; c < 2; c++)
    s->last_random_value[c] = dap_vital_mask_load(s->last_random_value[c], s->next_random_value[c], 1);
  dap_random_lfo_draw(r, mono, next);
  for (uint32_t c = 0; c < 2; c++)
    s->next_random_value[c] = dap_vital_mask_load(s->next_random_value[c], next[c], 1);
  float delta = dap_vital_mask_load(phase_delta, 1.0f, phase_delta <= 0.0f);
  return dap_vital_round_to_int(s->offset / delta);
}

/* RandomLfo::processLorenzAttractor. */
DAP_INLINE void dap_random_lfo_lorenz(dap_random_lfo *r, dap_random_lfo_state *s, float frequency, int reset) {
  const float a = 10.0f, b = 28.0f, c3 = 8.0f / 3.0f, scale = 1.0f / 40.0f, max_frequency = 0.01f;
  int mono = !r->next.stereo;
  int stereo_equal = s->state1[0] == s->state1[1];
  float s1[2] = { s->state1[0], s->state1[1] }, s2[2] = { s->state2[0], s->state2[1] };
  float s3[2] = { s->state3[0], s->state3[1] };
  if (reset && !r->next.clock_sync) {
    float v1[2], v2[2], v3[2];
    dap_random_lfo_draw(r, mono, v1);
    dap_random_lfo_draw(r, mono, v2);
    dap_random_lfo_draw(r, mono, v3);
    for (uint32_t c = 0; c < 2; c++) {
      s1[c] = dap_vital_mask_load(s1[c], v1[c] + 0.0f, 1);
      s2[c] = dap_vital_mask_load(s2[c], v2[c] + 0.0f, 1);
      s3[c] = dap_vital_mask_load(s3[c], v3[c] + 37.6f, 1);
    }
  }
  if (mono) {
    /* state & kLeftMask, plus its stereo swap: both lanes get the left one */
    s1[1] = 0.0f + s1[0], s1[0] = s1[0] + 0.0f;
    s2[1] = 0.0f + s2[0], s2[0] = s2[0] + 0.0f;
    s3[1] = 0.0f + s3[0], s3[0] = s3[0] + 0.0f;
  } else {
    s1[0] -= stereo_equal ? s1[0] * 0.5f : 0.0f; /* equal channels drift apart: the left one is halved */
  }
  float t = dap_vital_min(max_frequency, frequency * (0.5f / r->sample_rate));
  for (uint32_t i = 0; i < DAP_RANDOM_LFO_BLOCK; i++)
    for (uint32_t c = 0; c < 2; c++) {
      float delta1 = (s2[c] - s1[c]) * a;
      float delta2 = (-s3[c] + b) * s1[c] - s2[c];
      float delta3 = s1[c] * s2[c] - s3[c] * c3;
      s1[c] += delta1 * t;
      s2[c] += delta2 * t;
      s3[c] += delta3 * t;
      r->out[c][i] = s1[c] * scale + 0.5f;
    }
  for (uint32_t c = 0; c < 2; c++) {
    s->state1[c] = dap_flush(s1[c]);
    s->state2[c] = dap_flush(s2[c]);
    s->state3[c] = dap_flush(s3[c]);
  }
}

/* RandomLfo::process(RandomState*, 64). */
DAP_INLINE void dap_random_lfo_run(dap_random_lfo *r, dap_random_lfo_state *s, float frequency, double seconds,
                                   int reset) {
  uint32_t style = r->next.style;
  if (style == DAP_RANDOM_LFO_LORENZ) {
    dap_random_lfo_lorenz(r, s, frequency, reset);
    return;
  }
  if (style == DAP_RANDOM_LFO_SAMPLE_AND_HOLD) {
    float last[2], current[2];
    for (uint32_t c = 0; c < 2; c++) last[c] = s->last_random_value[c] * 0.5f + 0.5f;
    int32_t sample_change = dap_random_lfo_update_phase(r, s, frequency, seconds, reset);
    for (uint32_t c = 0; c < 2; c++) {
      current[c] = s->last_random_value[c] * 0.5f + 0.5f;
      for (uint32_t i = 0; i < DAP_RANDOM_LFO_BLOCK; i++)
        r->out[c][i] = dap_vital_mask_load(last[c], current[c], (int32_t)i > sample_change);
    }
    return;
  }
  dap_random_lfo_update_phase(r, s, frequency, seconds, reset);
  for (uint32_t c = 0; c < 2; c++) {
    float from = s->last_random_value[c], to = s->next_random_value[c];
    float result = style == DAP_RANDOM_LFO_SIN_INTERPOLATE ? dap_vital_f_sin_interpolate(from, to, s->offset)
                                                           : dap_random_lfo_perlin(from, to, s->offset);
    result = result * 0.5f + 0.5f;
    float current_value = r->last_value[c];
    float delta_value = (result - current_value) * (1.0f / (float)DAP_RANDOM_LFO_BLOCK);
    for (uint32_t i = 0; i < DAP_RANDOM_LFO_BLOCK; i++) {
      current_value += delta_value;
      r->out[c][i] = current_value;
    }
    r->last_value[c] = result;
  }
}

/* RandomLfo::process(64) with the parameters set before the block's start. */
DAP_INLINE void dap_random_lfo_block(dap_random_lfo *r) {
  const dap_random_lfo_params *p = &r->next;
  if (r->reseed) dap_vital_random_seed(&r->random, p->seed);
  r->reseed = 0;
  int reset = (int)r->note_on;
  r->note_on = 0;
  float frequency = dap_tempo_chooser(p->frequency, p->tempo, p->bpm / 60.0f, p->sync, p->note);
  double seconds = (double)r->clock / (double)r->sample_rate; /* correctToTime at the block's start */
  if (p->clock_sync) {
    if (r->last_sync != seconds) {
      dap_random_lfo_run(r, &r->shared_state, frequency, seconds, reset);
      r->last_sync = seconds;
    }
  } else {
    dap_random_lfo_run(r, &r->state, frequency, seconds, reset);
  }
  r->clock += DAP_RANDOM_LFO_BLOCK;
}

DAP_INLINE void dap_random_lfo_tick(dap_random_lfo *r, float *left, float *right) {
  if (r->phase == 0) dap_random_lfo_block(r);
  *left = r->out[0][r->phase];
  *right = r->out[1][r->phase];
  r->phase = (r->phase + 1u) % DAP_RANDOM_LFO_BLOCK;
}

DAP_INLINE void dap_random_lfo_process(dap_random_lfo *r, float *left, float *right, uint32_t frames) {
  for (uint32_t i = 0; i < frames; i++) dap_random_lfo_tick(r, &left[i], &right[i]);
}

#endif
