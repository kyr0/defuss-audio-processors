/* DAHDSR envelope, ported from Vital (vendor/vital/src/synthesis/modulators/envelope.cpp, Envelope, Copyright
   2013-2019 Matt Tytel, GPL-3.0-or-later). After a note-on the output rises from its current value (0 for a fresh
   note) to 1 in `attack` seconds, stays at 1 for `hold` seconds, falls to `sustain` in `decay` seconds and stays
   there; a note-off releases from wherever the output is to 0 in `release` seconds. With a `delay`, the note-on
   first fades the current value linearly to 0 over the delay, and the attack then starts again from the value the
   note-on found (Vital keeps one start value per trigger). Each moving stage follows powerScale(position, power) of
   its linear position, Vital's curve (e^(power p) - 1) / (e^power - 1): 0 is linear; the attack uses -attackPower,
   so a positive attackPower and a negative decayPower or releasePower bend the stage toward an exponential shape
   (fast first). A kill (Vital's
   voice-steal event) fades from the current value to 0 in 50 ms.

   Mapping onto this library's model. Vital's inputs are control-rate times and powers plus a trigger carrying a
   VoiceEvent. Here every input is a parameter, so the module is a generator (no audio input, one output in [0, 1]):
   times in seconds (delay and hold 0 to 4 s, attack, decay and release 0 to 32 s), sustain as a level from 0 to 1, the
   three powers in Vital's units (-20 to 20). `gate` is the trigger: each event that sets it to 0.5 or more is a note-on
   (kVoiceOn), each event below 0.5 a note-off (kVoiceOff), on the event's own sample as Vital handles a trigger's
   sample offset; `kill` events of 0.5 or more are kills (kVoiceKill). Two triggers on one sample keep the last. Times,
   sustain and powers take effect at the next 64-sample boundary counted from the stream start, where Vital would start
   a process() call; the powers and the sustain glide linearly across that block from their old values, as in Vital. A
   reset returns to Vital's initial state (output 0, no stage) and drops a pending trigger.
   VERIFIED: the ranges and defaults are Vital's envelope parameters (env_parameter_list in
   vendor/vital/src/common/synth_parameters.cpp), converted as EnvelopeModule's controls do: the times are quartic, so
   the processor gets the stored value to the fourth power. env_N_delay and env_N_hold, 0 to 1.4142135624: 0 to 4 s,
   default 0; env_N_attack, env_N_decay and env_N_release, 0 to 2.37842: 0 to 32 s (32.0003), defaults 0.1495, 1 and
   0.5476: 0.4995 ms, 1 s and 89.92 ms; env_N_sustain 0 to 1, default 1; env_N_attack_power, _decay_power and
   _release_power -20 to 20, defaults 0, -2 and -2, linear. gate and kill have no parameter: they are the voice's note
   events.

   Vital runs an envelope either once per block (control rate) or per sample (audio rate, always for its amplitude
   envelope). This port is the audio-rate one, because a per-sample output is what this library's modules produce;
   a control-rate envelope is its value held per block. Vital's audio-rate loop splits each block into sections at
   the trigger sample and at the end of the attack, and evaluates stage changes only at section ends. A block
   computed ahead would need to know a trigger's sample before it arrives, so the port keeps Vital's sections open
   sample by sample and closes one early when a trigger lands in it; the arithmetic is Vital's in Vital's order.
   Consequences of Vital's sectioning that the port keeps: the attack ends on its sample, but delay and hold end only
   at a block's end (up to 63 samples late, 1.3 ms at 48 kHz), and the release turns into the kill stage at a block's
   end too.
   VERIFIED: tests/modulators/envelope.test.ts matches Vital's output sample for sample, bit for bit, in five cases:
   every stage with linear and curved powers, retriggers and kills at any sample, and parameter changes between
   blocks. The same file checks the job: a linear 10 ms attack reaches 1 on sample 480 and decay and release follow
   their lines within 1e-6; a curved stage follows (e^(p x) - 1) / (e^p - 1) within 5e-6 (futils' exp polynomial); a
   3 ms delay starts the attack on sample 192, the end of its block; a kill reaches 0 after 2,400 samples. */
#ifndef DAP_ENVELOPE_H
#define DAP_ENVELOPE_H

#include "../vital/futils.h"

enum {
  DAP_ENVELOPE_DELAY = 0,
  DAP_ENVELOPE_ATTACK = 1,
  DAP_ENVELOPE_HOLD = 2,
  DAP_ENVELOPE_DECAY = 3,
  DAP_ENVELOPE_SUSTAIN = 4,
  DAP_ENVELOPE_RELEASE = 5,
  DAP_ENVELOPE_ATTACK_POWER = 6,
  DAP_ENVELOPE_DECAY_POWER = 7,
  DAP_ENVELOPE_RELEASE_POWER = 8,
  DAP_ENVELOPE_KILL = 9,
  DAP_ENVELOPE_GATE = 10,
  DAP_ENVELOPE_PARAMS = 11
};
#define DAP_ENVELOPE_BLOCK 64u
#define DAP_ENVELOPE_MAX_TIME 32.0f /* attack, decay, release: Vital's 2.37842^4 */
#define DAP_ENVELOPE_MAX_WAIT 4.0f  /* delay, hold: Vital's 1.4142135624^4 */
#define DAP_ENVELOPE_MAX_POWER 20.0f
#define DAP_ENVELOPE_KILL_TIME 0.05f /* kVoiceKillTime */

typedef struct {
  float delay, attack, hold, decay, sustain, release, attack_power, decay_power, release_power;
} dap_envelope_params;

typedef struct {
  float sample_rate;
  dap_envelope_params next; /* set since the last boundary */
  /* Latched at a block's start: Vital's per-process() values. */
  float delta_delay, delta_attack, delta_hold, delta_decay, delta_release, delta_kill;
  float attack_power_end, decay_power_end, release_power_end, sustain_end;
  int has_delay, has_hold;
  /* Vital's state: the stage is a VoiceEvent code (0 before the first trigger). */
  float state, position, value, start_value, attack_power, decay_power, release_power, sustain;
  /* The open section, [from, to) within the block; Vital's processSection arguments and running values. */
  int open;
  uint32_t from, to;
  float section_state, section_position, delta_position, power, delta_power, run_position, start, end, delta_end;
  float pending; /* trigger code for the current sample, 0 for none */
  uint32_t phase; /* samples into the current 64-sample block */
} dap_envelope;

DAP_INLINE void dap_envelope_set(dap_envelope *e, uint32_t param, float value) {
  dap_envelope_params *n = &e->next;
  switch (param) {
    case DAP_ENVELOPE_DELAY: n->delay = dap_clamp(value, 0.0f, DAP_ENVELOPE_MAX_WAIT); break;
    case DAP_ENVELOPE_ATTACK: n->attack = dap_clamp(value, 0.0f, DAP_ENVELOPE_MAX_TIME); break;
    case DAP_ENVELOPE_HOLD: n->hold = dap_clamp(value, 0.0f, DAP_ENVELOPE_MAX_WAIT); break;
    case DAP_ENVELOPE_DECAY: n->decay = dap_clamp(value, 0.0f, DAP_ENVELOPE_MAX_TIME); break;
    case DAP_ENVELOPE_SUSTAIN: n->sustain = dap_clamp(value, 0.0f, 1.0f); break;
    case DAP_ENVELOPE_RELEASE: n->release = dap_clamp(value, 0.0f, DAP_ENVELOPE_MAX_TIME); break;
    case DAP_ENVELOPE_ATTACK_POWER: n->attack_power = dap_clamp(value, -DAP_ENVELOPE_MAX_POWER, DAP_ENVELOPE_MAX_POWER); break;
    case DAP_ENVELOPE_DECAY_POWER: n->decay_power = dap_clamp(value, -DAP_ENVELOPE_MAX_POWER, DAP_ENVELOPE_MAX_POWER); break;
    case DAP_ENVELOPE_RELEASE_POWER: n->release_power = dap_clamp(value, -DAP_ENVELOPE_MAX_POWER, DAP_ENVELOPE_MAX_POWER); break;
    case DAP_ENVELOPE_KILL:
      if (dap_clamp(value, 0.0f, 1.0f) >= 0.5f) e->pending = (float)DAP_VITAL_VOICE_KILL;
      break;
    case DAP_ENVELOPE_GATE:
      e->pending = (float)(dap_clamp(value, 0.0f, 1.0f) >= 0.5f ? DAP_VITAL_VOICE_ON : DAP_VITAL_VOICE_OFF);
      break;
    default: break;
  }
}

DAP_INLINE void dap_envelope_reset(dap_envelope *e) {
  e->state = e->position = e->value = e->start_value = 0.0f;
  e->attack_power = e->decay_power = e->release_power = e->sustain = 0.0f;
  e->open = 0;
  e->pending = 0.0f;
}

DAP_INLINE void dap_envelope_init(dap_envelope *e, float sample_rate) {
  e->sample_rate = sample_rate;
  e->next = (dap_envelope_params){ .attack = 0.00049953366f, .decay = 1.0f, .sustain = 1.0f, .release = 0.08991945f,
                                   .decay_power = -2.0f, .release_power = -2.0f };
  e->phase = 0;
  dap_envelope_reset(e);
}

/* The start of Envelope::processAudioRate: per-block values from the parameters. */
DAP_INLINE void dap_envelope_latch(dap_envelope *e) {
  const dap_envelope_params *c = &e->next;
  float delta_time = 1.0f / e->sample_rate;
  e->sustain_end = dap_vital_clamp(c->sustain, 0.0f, 1.0f);
  float delay_time = dap_vital_max(c->delay, 0.0f);
  e->delta_delay = delta_time / dap_vital_max(delay_time, 0.0000001f);
  e->delta_attack = delta_time / dap_vital_max(c->attack, 0.000000001f);
  e->attack_power_end = -c->attack_power;
  float hold_time = dap_vital_max(c->hold, 0.0f);
  e->has_hold = hold_time != 0.0f;
  e->delta_hold = delta_time / dap_vital_max(hold_time, 0.0000001f);
  e->delta_decay = delta_time / dap_vital_max(c->decay, 0.000000001f);
  e->decay_power_end = c->decay_power;
  e->delta_release = delta_time / dap_vital_max(c->release, 0.000000001f);
  e->release_power_end = c->release_power;
  e->delta_kill = delta_time * (1.0f / DAP_ENVELOPE_KILL_TIME);
  e->has_delay = delay_time != 0.0f;
}

/* The loop head of processAudioRate at sample i: the masks of the current stage and processSection's arguments. */
DAP_INLINE void dap_envelope_open(dap_envelope *e, uint32_t i) {
  const float n = (float)DAP_ENVELOPE_BLOCK, delta_sample = 1.0f / n, s = e->state;
  int delay = s == DAP_VITAL_VOICE_IDLE, attack = s == DAP_VITAL_VOICE_ON, hold = s == DAP_VITAL_VOICE_HOLD;
  int decay = s == DAP_VITAL_VOICE_DECAY, release = s == DAP_VITAL_VOICE_OFF, kill = s == DAP_VITAL_VOICE_KILL;
  float delta_position = (delay ? e->delta_delay : 0.0f) + (attack ? e->delta_attack : 0.0f) +
                         (hold ? e->delta_hold : 0.0f) + (decay ? e->delta_decay : 0.0f) +
                         (release ? e->delta_release : 0.0f) + (kill ? e->delta_kill : 0.0f);
  float from_power = (attack ? e->attack_power : 0.0f) + (decay ? e->decay_power : 0.0f) +
                     (release ? e->release_power : 0.0f);
  float to_power = (attack ? e->attack_power_end : 0.0f) + (decay ? e->decay_power_end : 0.0f) +
                   (release ? e->release_power_end : 0.0f);
  float at = (float)i / (1.0f * n);
  float cycles_remaining = (dap_vital_ceil(e->position) - e->position) / delta_position;
  float end_cycle = attack ? cycles_remaining + (float)i : n;
  /* Vital also caps at the trigger's sample; the port closes the section there when the trigger arrives instead. */
  end_cycle = dap_vital_min(end_cycle, n);
  int last = dap_vital_to_int(end_cycle);
  float current_sustain = dap_vital_interpolate(e->sustain, e->sustain_end, at);
  e->open = 1;
  e->from = i;
  e->to = (uint32_t)(last > (int)i + 1 ? last : (int)i + 1);
  e->section_state = s;
  e->section_position = e->run_position = e->position;
  e->delta_position = delta_position;
  e->power = dap_vital_interpolate(from_power, to_power, at);
  e->delta_power = (to_power - from_power) * delta_sample;
  e->start = dap_vital_mask_load(e->start_value, 1.0f, decay || hold);
  e->end = (attack || hold ? 1.0f : 0.0f) + (decay ? current_sustain : 0.0f);
  e->delta_end = decay ? (e->sustain_end - e->sustain) * delta_sample : 0.0f;
}

/* The end of a section at sample k: processSection's returned position and the stage transitions. */
DAP_INLINE void dap_envelope_close(dap_envelope *e, uint32_t k) {
  const float s = e->section_state;
  int delay = s == DAP_VITAL_VOICE_IDLE, attack = s == DAP_VITAL_VOICE_ON, hold = s == DAP_VITAL_VOICE_HOLD;
  int release = s == DAP_VITAL_VOICE_OFF;
  float position = dap_vital_clamp(e->section_position + e->delta_position * (float)(k - e->from), 0.0f, 1.0f);
  int at_end = position == 1.0f;
  int attack_transition = delay && at_end;
  int hold_transition = attack && at_end && e->has_hold;
  int decay_transition = ((attack && !e->has_hold) || hold) && at_end;
  if (attack_transition) e->state = (float)DAP_VITAL_VOICE_ON;
  if (hold_transition) e->state = (float)DAP_VITAL_VOICE_HOLD;
  if (decay_transition) e->state = (float)DAP_VITAL_VOICE_DECAY;
  if (attack_transition || hold_transition || decay_transition) position = 0.0f;
  if (release && position == 1.0f) e->state = (float)DAP_VITAL_VOICE_KILL;
  e->position = position;
  e->open = 0;
}

DAP_INLINE float dap_envelope_tick(dap_envelope *e) {
  uint32_t i = e->phase;
  if (i == 0) dap_envelope_latch(e);
  if (e->pending != 0.0f) {
    float trigger = e->pending;
    e->pending = 0.0f;
    if (e->open) dap_envelope_close(e, i);
    if (e->has_delay && trigger == (float)DAP_VITAL_VOICE_ON) trigger = (float)DAP_VITAL_VOICE_IDLE;
    e->state = trigger;
    e->position = 0.0f;
    /* Vital's maskLoad, not a plain copy: its sum turns -0 into +0, which a later product can carry. */
    e->start_value = dap_vital_mask_load(e->start_value, e->value, 1);
    e->attack_power = e->attack_power_end;
    e->decay_power = e->decay_power_end;
    e->release_power = e->release_power_end;
    e->sustain = e->sustain_end;
  }
  if (!e->open) dap_envelope_open(e, i);
  /* processSection, one sample */
  float t = dap_vital_f_power_scale(e->run_position, e->power);
  float out = dap_vital_interpolate(e->start, e->end, t);
  e->power += e->delta_power;
  e->run_position = dap_vital_clamp(e->run_position + e->delta_position, 0.0f, 1.0f);
  e->end += e->delta_end;
  e->value = out;
  e->phase = ++i;
  if (i == e->to) dap_envelope_close(e, i);
  if (i == DAP_ENVELOPE_BLOCK) {
    e->attack_power = e->attack_power_end;
    e->decay_power = e->decay_power_end;
    e->release_power = e->release_power_end;
    e->sustain = e->sustain_end;
    e->phase = 0;
  }
  return out;
}

DAP_INLINE void dap_envelope_process(dap_envelope *e, float *out, uint32_t frames) {
  dap_envelope s = *e;
  for (uint32_t i = 0; i < frames; i++) out[i] = dap_envelope_tick(&s);
  *e = s;
}

#endif
