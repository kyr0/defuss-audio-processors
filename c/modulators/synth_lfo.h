/* Shape LFO, ported from Vital (vendor/vital/src/synthesis/modulators/synth_lfo.cpp, SynthLfo, Copyright 2013-2019
   Matt Tytel, GPL-3.0-or-later). It plays a drawn shape (line_generator.h) at a rate from tempo_chooser.h: the
   output at phase p in [0, 1) is the shape's value there, read from a 2048-value table with Catmull-Rom
   interpolation, so it lies in [0, 1] (a step in the shape overshoots slightly). Two outputs, left and right: the
   right channel's phase is offset by `stereo` (left at phase + stereo / 2, right at phase - stereo / 2).

   Parameters (Vital input -> parameter):
   - Rate (TempoChooser): `sync` picks time (`frequency` in Hz, 0 to 1000), tempo, dotted or triplet (`tempo`, index
     0 to 12 into Vital's synced ratios, at `bpm` 1 to 999; Vital's beats per second is bpm / 60), or keytrack (the
     frequency of MIDI `note`, 0 to 127).
   - kSyncType -> `mode`, Vital's six: trigger (free-running, a note-on restarts the cycle at `phase`), sync (a note-on
     jumps to where the cycle would be had it run since the stream started: Vital's host song position, here the
     module's own sample clock), envelope (one pass from `phase`, then holds the end), sustainEnvelope (one pass that
     stops at `phase` while the gate is held), loopPoint (one pass, then loops from `phase` to the end), loopHold
     (loops from the start to `phase` while held, then plays on to the end).
   - kPhase -> `phase` (0 to 1), kStereoPhase -> `stereo` (-0.5 to 0.5).
   - kFade -> `fade` in s (0 to 8): the amplitude ramps from 0 to 1 after each note-on; kDelay -> `delay` in s (0 to
     4): the cycle and the fade wait after a note-on.
   - kSmoothMode, kSmoothTime -> `smoothMode` (switch), `smoothTime` in s (0 to 16): a one-pole smoother with a
     half-life of smoothTime / 5 (none below a 0.2 ms half-life), which replaces the fade (the amplitude is then 1).
     A smoothTime change glides (see below), where Vital's takes effect at once.
   - The shape: `shape` picks one of Vital's default shapes (LineGenerator's linear, triangle, square, sin, sawUp,
     sawDown; triangle is Vital's default LFO) or `custom`. A custom shape is the minimum this port adds for drawn
     shapes: `customPoints` sets the point count (1 to 100), and `customX` (phase, 0 to 1), `customY` (the LFO's
     value there, 0 to 1; Vital stores 1 - value, so the port writes y = 1 - customY) and `customPower` (-20 to 20,
     the curve to the next point) write to the point numbered `customIndex` (0 to 99) on each event, so a shape is a
     run of events (src/modulators/synth_lfo.ts customShape builds them); `customSmooth` eases every segment. Points
     must be in x order, as Vital requires. The custom table starts as Vital's LineGenerator does (2 points, values 0
     at phase 0 to 1 at phase 1), and the parameters' defaults write those same values. Writing through one index
     beats a parameter per point coordinate, which would need 300 parameters for Vital's 100 points or cap the count.
   - kNoteTrigger -> `gate`: an event of 0.5 or more is a note-on (kVoiceOn: restart, and the gate is held), below
     0.5 a note-off (kVoiceOff: releases the hold of the sustainEnvelope and loopHold modes).
   kAmplitude and kNoteCount have no effect on Vital's output value, and the phase and frequency outputs are not
   ported.

   Vital resets an LFO at the start of the process() call that carries the note trigger and offsets its phase by
   the trigger's sample within the call. The port runs Vital's process() every 64 samples counted from the stream
   start, so every parameter, shape change and gate event takes effect at the next 64-sample boundary, as Vital does
   with a trigger at offset 0; the last gate event before a boundary wins (Vital carries one trigger per call).
   Acting on the event's own sample instead would mean recomputing Vital's call from its start, where Vital applies
   the reset, and the samples before the event are already out; the boundary keeps every sample Vital's.
   Vital runs LFOs at control rate (one value per call) unless they modulate an audio-rate destination; this port
   is the audio-rate path, one value per sample. A reset returns to Vital's initial state and keeps the shape; the
   sample clock of the sync mode keeps running.
   VERIFIED: the defaults are Vital's LFO parameters (lfo_parameter_list and beats_per_minute in
   vendor/vital/src/common/synth_parameters.cpp), converted as LfoModule's controls do, and so are the ranges except
   where stated: lfo_N_frequency -7 to 9, default 1, exponential (ExponentialScale clamps it and computes 2^x Hz: 1/128
   to 512 Hz, default 2 Hz); lfo_N_sync 0 to 4, default 1 (tempo); lfo_N_tempo 0 to 12, default 7 (1/2: 1 Hz at 120
   bpm); beats_per_minute 0.333 to 5 beats per second, default 2 (20 to 300 bpm, default 120); lfo_N_sync_type 0 to 5,
   default 0; lfo_N_phase 0 to 1, default 0; lfo_N_stereo -0.5 to 0.5, default 0; lfo_N_fade_time 0 to 8 s, default 0;
   lfo_N_delay_time 0 to 4 s, default 0; lfo_N_smooth_mode default 1 (on); lfo_N_smooth_time -10 to 4, default -7.5,
   exponential (2^x s: 2^-10 to 16 s, default 5.52 ms). Wider, explicitly: `frequency` 0 to 1000 Hz, because SynthLfo
   takes the TempoChooser's output unclamped, which reaches 0 Hz (tempo freeze) and, keytracked, far above 512 Hz; `bpm`
   1 to 999, because SoundEngine::setBpm passes the host's tempo on with only a lower bound of 0; `smoothTime` from 0,
   because SynthLfo treats every half-life below 0.2 ms (a smooth time below 1 ms) as none and the recordings use 0.5
   ms. `note` stands for TempoChooser's sum of the voice's MIDI note, lfo_N_keytrack_transpose (-60 to 36, default -12)
   and lfo_N_keytrack_tune (-1 to 1, default 0); the port's 0 to 127 and 60 are MIDI's, so Vital's default keytrack rate
   for a note n is `note` n - 12. The shape and the custom points have no entry in synth_parameters.cpp (SynthLfo reads
   a LineGenerator object, not a control), and `gate` is the voice's note event.
   VERIFIED: tests/modulators/synth_lfo.test.ts matches Vital sample for sample in ten cases covering the six modes,
   the seven shapes, the five rate modes, fade, delay, smoothing and stereo phase: bit for bit except the smooth
   shapes (sinf: 1.19e-7 at most), and in the smoothing case except while its smoothTime change glides (2048 to
   3740). It also checks the job: a 100 Hz triangle with stereo 0.5 follows its ideal phase
   +-0.25 over one second within 1.5e-3 (the table's resolution); the envelope mode holds its end after one cycle;
   the sustainEnvelope mode holds phase 0.5 while the gate is held; a gate event at 1000 restarts at 1024.
   No local copy of the state in process(), unlike the house style: it is 10 KB with the line table, and the
   per-sample loop only reads the block computed at the boundary.

   smoothTime changes (requested 2026-12-06, plans/2026-12-06_22-30_clicks-everywhere.md: fix every click). Vital
   applies a new smoothing time at the next block. Turned down from a long time, the smoother has lagged the shape
   by up to most of its range (a long half-life barely moves in a 100 ms turn), and the short time then closes that
   gap within a few samples; below a 0.2 ms half-life (smoothTime under 1 ms) Vital switches the smoother off, so
   the output steps to the shape. In tests/click.ts' jumpScores (3 is smooth) the 1 Hz default scored 769 on a slow
   turn from 16 s to 0 and the jump 1.44 times that; a 20 Hz LFO 14.9 from 16 s and 7.2 from the default, where the
   switch at 0.2 ms steps by the lag the smoother still has there. So smoothTime glides, two stages over 10 ms
   (c/lib/smooth.h, dap_smooth2) stepped once per block, in seconds, toward 0 for any time below 1 ms; while it
   glides, every half-life down to 0 smooths as the one-pole would (no switch at 0.2 ms), and the factor reaches
   exactly 0, Vital's none, before the glide ends. In seconds, the glide's tail toward a short time shrinks it by a
   factor e every 5 ms, slowly enough that the smoother closes its gap over several blocks. A per-block step of the
   time in octaves did as well in a double model of the smoother (2026-12-06: 1.11 / 0.77 against 0.89 / 0.73) but
   needs a floor for 0 and an exp2 per block. VERIFIED (2026-12-06, bun scripts/click-scores.ts and
   tests/modulators/synth_lfo.test.ts): smoothTime scores 1.00 / 1.00 at most over the six cases of
   tests/clicks.test.ts, and 16 s, the default and 0.16 s to 0, and 0 to 0.16 s, score below 3 for 1, 5, 20 and 100 Hz.
   VERIFIED (2026-12-06, Object.is per sample against 3d87fea's build): defaults, every parameter held at six values,
   gate events and all six modes render bit for bit what 3d87fea renders, at 44.1 and 48 kHz: at rest the factor is
   Vital's, from the smoothTime as set. */
#ifndef DAP_SYNTH_LFO_H
#define DAP_SYNTH_LFO_H

#include "../lib/smooth.h"
#include "line_generator.h"
#include "tempo_chooser.h"

enum {
  DAP_SYNTH_LFO_FREQUENCY = 0,
  DAP_SYNTH_LFO_SYNC = 1,
  DAP_SYNTH_LFO_TEMPO = 2,
  DAP_SYNTH_LFO_BPM = 3,
  DAP_SYNTH_LFO_NOTE = 4,
  DAP_SYNTH_LFO_MODE = 5,
  DAP_SYNTH_LFO_PHASE = 6,
  DAP_SYNTH_LFO_STEREO = 7,
  DAP_SYNTH_LFO_FADE = 8,
  DAP_SYNTH_LFO_DELAY = 9,
  DAP_SYNTH_LFO_SMOOTH_MODE = 10,
  DAP_SYNTH_LFO_SMOOTH_TIME = 11,
  DAP_SYNTH_LFO_SHAPE = 12,
  DAP_SYNTH_LFO_CUSTOM_POINTS = 13,
  DAP_SYNTH_LFO_CUSTOM_INDEX = 14,
  DAP_SYNTH_LFO_CUSTOM_X = 15,
  DAP_SYNTH_LFO_CUSTOM_Y = 16,
  DAP_SYNTH_LFO_CUSTOM_POWER = 17,
  DAP_SYNTH_LFO_CUSTOM_SMOOTH = 18,
  DAP_SYNTH_LFO_GATE = 19,
  DAP_SYNTH_LFO_PARAMS = 20
};
/* SynthLfo::SyncType */
enum { DAP_SYNTH_LFO_TRIGGER = 0, DAP_SYNTH_LFO_CLOCK = 1, DAP_SYNTH_LFO_ENVELOPE = 2, DAP_SYNTH_LFO_SUSTAIN_ENVELOPE = 3,
       DAP_SYNTH_LFO_LOOP_POINT = 4, DAP_SYNTH_LFO_LOOP_HOLD = 5, DAP_SYNTH_LFO_MODES = 6 };
#define DAP_SYNTH_LFO_CUSTOM DAP_LINE_SHAPES
#define DAP_SYNTH_LFO_BLOCK 64u
#define DAP_SYNTH_LFO_MAX_FADE 8.0f    /* lfo_N_fade_time */
#define DAP_SYNTH_LFO_MAX_DELAY 4.0f   /* lfo_N_delay_time */
#define DAP_SYNTH_LFO_MAX_SMOOTH 16.0f /* lfo_N_smooth_time: 2^4 */
#define DAP_SYNTH_LFO_HALF_LIFE_RATIO 0.2f /* SynthLfo::kHalfLifeRatio */
#define DAP_SYNTH_LFO_MIN_HALF_LIFE 0.0002f /* SynthLfo::kMinHalfLife */
#define DAP_SYNTH_LFO_SMOOTH_SNAP 1e-6f /* s: the smoothTime glide takes its target this close */

typedef struct {
  float frequency, tempo, bpm, note, phase, stereo, fade, delay, smooth_time;
  uint32_t sync, mode, smooth_mode, shape;
} dap_synth_lfo_params;

/* SynthLfo::LfoState for one lane (the audio-rate state). */
typedef struct {
  float delay_time_passed, fade_amplitude, smooth_value, offset, phase;
} dap_synth_lfo_lane;

typedef struct {
  float sample_rate;
  dap_synth_lfo_params next;
  dap_smooth2 smooth_glide; /* next.smooth_time, two-stage, one step per block: the smoothing time a block uses */
  uint32_t shape; /* the shape in the line table; DAP_LINE_SHAPES + 1 forces a rebuild */
  struct {
    float x[DAP_LINE_GENERATOR_MAX_POINTS], y[DAP_LINE_GENERATOR_MAX_POINTS], power[DAP_LINE_GENERATOR_MAX_POINTS];
    uint32_t count, index, smooth, changed;
  } custom;
  dap_line_generator line;
  dap_synth_lfo_lane lane[2];
  int held;          /* held_mask_ */
  float pending;     /* gate trigger for the next boundary: a VoiceEvent code or 0 */
  uint64_t clock;    /* samples from the stream start to the current block */
  float out[2][DAP_SYNTH_LFO_BLOCK];
  uint32_t phase;    /* samples into the current 64-sample block */
} dap_synth_lfo;

/* Where the smoothTime glide heads: the time, or 0 for one Vital treats as none (a half-life below kMinHalfLife). */
DAP_INLINE float dap_synth_lfo_glide_target(float smooth_time) {
  return smooth_time * DAP_SYNTH_LFO_HALF_LIFE_RATIO > DAP_SYNTH_LFO_MIN_HALF_LIFE ? smooth_time : 0.0f;
}

DAP_INLINE void dap_synth_lfo_set(dap_synth_lfo *l, uint32_t param, float value) {
  dap_synth_lfo_params *n = &l->next;
  uint32_t i = l->custom.index;
  switch (param) {
    case DAP_SYNTH_LFO_FREQUENCY: n->frequency = dap_clamp(value, 0.0f, 1000.0f); break;
    case DAP_SYNTH_LFO_SYNC: n->sync = (uint32_t)dap_clamp(value + 0.5f, 0.0f, (float)DAP_TEMPO_KEYTRACK); break;
    case DAP_SYNTH_LFO_TEMPO: n->tempo = dap_clamp(value, 0.0f, (float)(DAP_TEMPO_RATIOS - 1)); break;
    case DAP_SYNTH_LFO_BPM: n->bpm = dap_clamp(value, 1.0f, 999.0f); break;
    case DAP_SYNTH_LFO_NOTE: n->note = dap_clamp(value, 0.0f, 127.0f); break;
    case DAP_SYNTH_LFO_MODE: n->mode = (uint32_t)dap_clamp(value + 0.5f, 0.0f, (float)(DAP_SYNTH_LFO_MODES - 1)); break;
    case DAP_SYNTH_LFO_PHASE: n->phase = dap_clamp(value, 0.0f, 1.0f); break;
    case DAP_SYNTH_LFO_STEREO: n->stereo = dap_clamp(value, -0.5f, 0.5f); break;
    case DAP_SYNTH_LFO_FADE: n->fade = dap_clamp(value, 0.0f, DAP_SYNTH_LFO_MAX_FADE); break;
    case DAP_SYNTH_LFO_DELAY: n->delay = dap_clamp(value, 0.0f, DAP_SYNTH_LFO_MAX_DELAY); break;
    case DAP_SYNTH_LFO_SMOOTH_MODE: n->smooth_mode = dap_clamp(value, 0.0f, 1.0f) >= 0.5f; break;
    case DAP_SYNTH_LFO_SMOOTH_TIME:
      n->smooth_time = dap_clamp(value, 0.0f, DAP_SYNTH_LFO_MAX_SMOOTH);
      dap_smooth2_set(&l->smooth_glide, dap_synth_lfo_glide_target(n->smooth_time));
      break;
    case DAP_SYNTH_LFO_SHAPE: n->shape = (uint32_t)dap_clamp(value + 0.5f, 0.0f, (float)DAP_SYNTH_LFO_CUSTOM); break;
    case DAP_SYNTH_LFO_CUSTOM_POINTS:
      l->custom.count = (uint32_t)dap_clamp(value + 0.5f, 1.0f, (float)DAP_LINE_GENERATOR_MAX_POINTS);
      l->custom.changed = 1;
      break;
    case DAP_SYNTH_LFO_CUSTOM_INDEX:
      l->custom.index = (uint32_t)dap_clamp(value + 0.5f, 0.0f, (float)(DAP_LINE_GENERATOR_MAX_POINTS - 1));
      break;
    case DAP_SYNTH_LFO_CUSTOM_X: l->custom.x[i] = dap_clamp(value, 0.0f, 1.0f), l->custom.changed = 1; break;
    case DAP_SYNTH_LFO_CUSTOM_Y: l->custom.y[i] = 1.0f - dap_clamp(value, 0.0f, 1.0f), l->custom.changed = 1; break;
    case DAP_SYNTH_LFO_CUSTOM_POWER: l->custom.power[i] = dap_clamp(value, -20.0f, 20.0f), l->custom.changed = 1; break;
    case DAP_SYNTH_LFO_CUSTOM_SMOOTH: l->custom.smooth = dap_clamp(value, 0.0f, 1.0f) >= 0.5f, l->custom.changed = 1; break;
    case DAP_SYNTH_LFO_GATE:
      l->pending = (float)(dap_clamp(value, 0.0f, 1.0f) >= 0.5f ? DAP_LIB_VOICE_ON : DAP_LIB_VOICE_OFF);
      break;
    default: break;
  }
}

DAP_INLINE void dap_synth_lfo_reset(dap_synth_lfo *l) {
  for (uint32_t c = 0; c < 2; c++) l->lane[c] = (dap_synth_lfo_lane){ 0 };
  l->held = 0;
  l->pending = 0.0f;
  dap_smooth2_reset(&l->smooth_glide);
}

DAP_INLINE void dap_synth_lfo_init(dap_synth_lfo *l, float sample_rate) {
  l->sample_rate = sample_rate;
  l->next = (dap_synth_lfo_params){ .frequency = 2.0f, .tempo = 7.0f, .bpm = 120.0f, .note = 60.0f,
                                    .smooth_mode = 1, .smooth_time = 0.0055242717f, /* 2^-7.5 s */
                                    .sync = DAP_TEMPO_STRAIGHT, .mode = DAP_SYNTH_LFO_TRIGGER, .shape = DAP_LINE_TRIANGLE };
  for (uint32_t i = 0; i < DAP_LINE_GENERATOR_MAX_POINTS; i++)
    l->custom.x[i] = l->custom.y[i] = l->custom.power[i] = 0.0f;
  l->custom.x[1] = 1.0f; /* LineGenerator's constructor: initLinear, (0, 1) to (1, 0) */
  l->custom.y[0] = 1.0f;
  l->custom.count = 2;
  l->custom.index = l->custom.smooth = l->custom.changed = 0;
  dap_smooth2_init(&l->smooth_glide, dap_synth_lfo_glide_target(l->next.smooth_time),
                   dap_smooth_coefficient2(DAP_SMOOTH_SECONDS, sample_rate / (float)DAP_SYNTH_LFO_BLOCK),
                   DAP_SYNTH_LFO_SMOOTH_SNAP);
  l->shape = DAP_LINE_SHAPES + 1;
  l->clock = 0;
  l->phase = 0;
  dap_synth_lfo_reset(l);
}

/* SynthLfo::getValueAtPhase on the line table: Catmull-Rom between the two values around phase * 2048. */
DAP_INLINE float dap_synth_lfo_value_at(const float *buffer, float phase) {
  const float resolution = (float)DAP_LINE_GENERATOR_RESOLUTION;
  const int32_t max_index = (int32_t)DAP_LINE_GENERATOR_RESOLUTION - 1;
  float boost = dap_lib_clamp(phase * resolution, 0.0f, resolution);
  int32_t index = dap_lib_to_int(boost);
  index = index < max_index ? index : max_index;
  index = index > 0 ? index : 0;
  float t = boost - (float)index, w[4];
  dap_lib_catmull_weights(t, w);
  return dap_lib_weighted_sum(w, buffer + index);
}

/* The smoothing factor of the next block, 0 for none, from the smoothTime glide (which this advances by a block).
   At rest it is Vital's: a one-pole of half-life smoothTime * kHalfLifeRatio, none below kMinHalfLife (a smoothTime
   below 1 ms). While smoothTime glides it is the same one-pole for every half-life down to 0, which is where a
   smoothTime below 1 ms glides, so the glide does not step the output where it crosses kMinHalfLife; its value of 0
   at the end equals Vital's none. */
DAP_INLINE float dap_synth_lfo_smooth_mult(dap_synth_lfo *l) {
  const float tick_time = 1.0f / l->sample_rate;
  float smooth_time = dap_smooth2_next(&l->smooth_glide);
  if (!l->next.smooth_mode) return 0.0f;
  if (dap_smooth2_moving(&l->smooth_glide)) {
    float exponent = -tick_time / (smooth_time * DAP_SYNTH_LFO_HALF_LIFE_RATIO);
    return exponent > -100.0f ? dap_lib_f_exp2(exponent) : 0.0f; /* exp2 holds to -126; 2^-100 is none */
  }
  float half_life = l->next.smooth_time * DAP_SYNTH_LFO_HALF_LIFE_RATIO;
  int smooth_mask = half_life > DAP_SYNTH_LFO_MIN_HALF_LIFE;
  float exponent = -tick_time / dap_lib_max(half_life, DAP_SYNTH_LFO_MIN_HALF_LIFE);
  return smooth_mask ? dap_lib_f_exp2(exponent) : 0.0f;
}

/* One lane of SynthLfo::processAudioRate for a 64-sample block, after processTrigger. */
DAP_INLINE void dap_synth_lfo_lane_block(dap_synth_lfo *l, uint32_t c, int reset, float frequency, float smooth_mult) {
  const dap_synth_lfo_params *p = &l->next;
  const float *table = l->line.buffer;
  dap_synth_lfo_lane *s = &l->lane[c];
  float *dest = l->out[c];
  const uint32_t n = DAP_SYNTH_LFO_BLOCK;
  const float tick_time = 1.0f / l->sample_rate;

  /* processAudioRate */
  float current_phase = s->phase;
  s->phase = p->phase + p->stereo * (c ? -0.5f : 0.5f);
  if (p->mode == DAP_SYNTH_LFO_SUSTAIN_ENVELOPE) current_phase = dap_lib_mask_load(current_phase, 0.0f, reset);
  else current_phase = dap_lib_mask_load(current_phase, s->phase, reset);
  float delta_offset = frequency * tick_time;
  float current_offset = dap_lib_max(0.0f, s->offset);

  /* the shared start of the processAudioRate* functions */
  float delta_phase = (s->phase - current_phase) * (1.0f / (float)n);
  float delay_time = p->delay + 0.0f; /* + trigger_delay_, which is 0 for a trigger at a block's start */
  float delay_time_passed = s->delay_time_passed;
  float current_amplitude = s->fade_amplitude;
  float fade_increase = tick_time / dap_lib_max(tick_time, p->fade);
  if (p->smooth_mode) current_amplitude = 1.0f;
  /* The smoother is recursive state: dap_flush zeroes it below 1e-20, where Vital's would turn subnormal. */
  float current_value = s->smooth_value;
  int delaying = delay_time > delay_time_passed;
  int hold = 0; /* current_hold_mask, set at trigger_sample_, which is 0 here */

  for (uint32_t i = 0; i < n; i++) {
    delay_time_passed += tick_time;
    int past_delay = delay_time_passed >= delay_time;
    current_amplitude = dap_lib_clamp(current_amplitude + (past_delay ? fade_increase : 0.0f), 0.0f, 1.0f);
    float step = past_delay ? delta_offset : 0.0f, read;
    switch (p->mode) {
      case DAP_SYNTH_LFO_ENVELOPE:
        read = dap_lib_min(current_offset + current_phase, 1.0f);
        current_value = dap_flush(dap_lib_interpolate(dap_synth_lfo_value_at(table, read), current_value, smooth_mult));
        current_offset = dap_lib_min(current_offset + step, 1.0f);
        break;
      case DAP_SYNTH_LFO_SUSTAIN_ENVELOPE: {
        if (i == 0) hold = l->held;
        float max = dap_lib_mask_load(1.0f, current_phase, hold);
        current_value = dap_flush(dap_lib_interpolate(dap_synth_lfo_value_at(table, current_offset), current_value, smooth_mult));
        current_offset = dap_lib_min(current_offset + step, max);
        break;
      }
      case DAP_SYNTH_LFO_LOOP_POINT: {
        current_offset += step;
        int over = current_offset >= 1.0f;
        current_offset = dap_lib_min(dap_lib_mask_load(current_offset, current_offset - 1.0f + current_phase, over), 1.0f);
        current_value = dap_flush(dap_lib_interpolate(dap_synth_lfo_value_at(table, current_offset), current_value, smooth_mult));
        break;
      }
      case DAP_SYNTH_LFO_LOOP_HOLD: {
        current_offset += step;
        int over = l->held && current_offset >= current_phase;
        current_offset = dap_lib_min(dap_lib_mask_load(current_offset, current_offset - current_phase, over), 1.0f);
        current_value = dap_flush(dap_lib_interpolate(dap_synth_lfo_value_at(table, current_offset), current_value, smooth_mult));
        break;
      }
      default: /* trigger and sync */
        read = dap_lib_mod(current_offset + current_phase);
        current_value = dap_flush(dap_lib_interpolate(dap_synth_lfo_value_at(table, read), current_value, smooth_mult));
        current_offset = dap_lib_mod(current_offset + step);
        break;
    }
    dest[i] = current_amplitude * current_value;
    current_phase += delta_phase;
  }

  s->smooth_value = current_value;
  s->fade_amplitude = current_amplitude;
  s->delay_time_passed = delay_time_passed;
  switch (p->mode) {
    case DAP_SYNTH_LFO_ENVELOPE: s->offset = dap_lib_min(current_offset, 1.0f); break;
    case DAP_SYNTH_LFO_SUSTAIN_ENVELOPE:
      s->offset = dap_lib_min(current_offset, dap_lib_mask_load(1.0f, current_phase, hold));
      break;
    case DAP_SYNTH_LFO_LOOP_POINT:
    case DAP_SYNTH_LFO_LOOP_HOLD: s->offset = current_offset; break;
    default: {
      /* Vital advances the stored offset by a whole block in one step unless the block started in the delay. */
      float undelayed_offset = dap_lib_mod(s->offset + delta_offset * (float)n);
      s->offset = dap_lib_mask_load(undelayed_offset, current_offset, delaying);
      break;
    }
  }
}

#ifdef __wasm_simd128__
#include "../lib/simd.h"

/* The vector path of the two lanes: left and right in lanes 0 and 1 of one f32x4, lanes 2 and 3 repeating them, for
   one 64-sample block in `mode`, which the caller passes as a constant so each mode gets its own loop. Lane c computes
   what dap_synth_lfo_lane_block computes for lane c, operation for operation (c/lib/simd.h); the values shared by both
   lanes (the delay and fade times, the smoothing factor, the hold mask) stay scalar.
   VERIFIED: tests/modulators/synth_lfo_simd.test.ts renders every mode, the default shapes and a custom one, gates,
   delay, fade, both smoothing settings and a reset in random block splits through this path and through the scalar
   one (the module built without -msimd128): equal bit for bit.
   VERIFIED: per scripts/ab.mjs against main's scalar build, 2026-12-04, Apple M5 Max, 20 rounds of 1 s after 20 s of
   warm-up, median ns per output sample, trigger mode, Node 26.13.1 9.75 -> 4.82 (x0.49), Bun 1.4.3 9.31 -> 4.45
   (x0.48), with identical output; of that, copying a block's outputs a run at a time in dap_synth_lfo_process instead
   of a tick per frame gave x0.90 / x0.81. Loop-point mode: 6.62 -> 4.42 (x0.67) / 6.87 -> 4.63 (x0.67) before the
   copy. The module grows from 17.6 to 22.5 KB (one loop per mode). */

/* dap_synth_lfo_value_at, one lane per phase; lanes 2 and 3 take lanes 0 and 1's table rows. */
DAP_INLINE dap_f32x4 dap_synth_lfo4_value_at(const float *buffer, dap_f32x4 phase) {
  const float resolution = (float)DAP_LINE_GENERATOR_RESOLUTION;
  dap_f32x4 boost = dap_lib4_clamp(phase * resolution, dap_lib4_splat(0.0f), dap_lib4_splat(resolution));
  v128_t index = wasm_i32x4_min(dap_lib4_to_int(boost), wasm_i32x4_splat((int32_t)DAP_LINE_GENERATOR_RESOLUTION - 1));
  index = wasm_i32x4_max(index, wasm_i32x4_splat(0));
  dap_f32x4 t = boost - dap_lib4_to_float(index), w[4], p[4];
  dap_lib4_catmull_weights(t, w);
  p[0] = p[2] = dap_lib4_load(buffer + wasm_i32x4_extract_lane(index, 0));
  p[1] = p[3] = dap_lib4_load(buffer + wasm_i32x4_extract_lane(index, 1));
  dap_lib4_transpose(&p[0], &p[1], &p[2], &p[3]);
  return dap_lib4_weighted_sum(w, p);
}

DAP_INLINE void dap_synth_lfo4_lanes(dap_synth_lfo *l, int reset, float frequency, float smooth_mult, uint32_t mode) {
  const dap_synth_lfo_params *p = &l->next;
  const float *table = l->line.buffer;
  dap_synth_lfo_lane *s = l->lane;
  const uint32_t n = DAP_SYNTH_LFO_BLOCK;
  const float tick_time = 1.0f / l->sample_rate;
  const v128_t reset_mask = wasm_i32x4_splat(reset ? -1 : 0);
#define DAP_SYNTH_LFO4_LANES(field) dap_lib4_make(s[0].field, s[1].field, s[0].field, s[1].field)

  dap_f32x4 current_phase = DAP_SYNTH_LFO4_LANES(phase);
  dap_f32x4 phase = p->phase + p->stereo * dap_lib4_make(0.5f, -0.5f, 0.5f, -0.5f);
  current_phase = dap_lib4_mask_load(current_phase, mode == DAP_SYNTH_LFO_SUSTAIN_ENVELOPE ? dap_lib4_splat(0.0f) : phase,
                                     reset_mask);
  float delta_offset = frequency * tick_time;
  dap_f32x4 stored_offset = DAP_SYNTH_LFO4_LANES(offset);
  dap_f32x4 current_offset = dap_lib4_max(dap_lib4_splat(0.0f), stored_offset);

  dap_f32x4 delta_phase = (phase - current_phase) * (1.0f / (float)n);
  float delay_time = p->delay + 0.0f;
  dap_f32x4 delay_time_passed = DAP_SYNTH_LFO4_LANES(delay_time_passed);
  dap_f32x4 current_amplitude = DAP_SYNTH_LFO4_LANES(fade_amplitude);
  float fade_increase = tick_time / dap_lib_max(tick_time, p->fade);
  if (p->smooth_mode) current_amplitude = dap_lib4_splat(1.0f);
  dap_f32x4 current_value = DAP_SYNTH_LFO4_LANES(smooth_value);
  v128_t delaying = wasm_f32x4_gt(wasm_f32x4_splat(delay_time), DAP_V(delay_time_passed));
  const int hold = mode == DAP_SYNTH_LFO_SUSTAIN_ENVELOPE ? l->held : 0;
  const v128_t hold_mask = wasm_i32x4_splat(hold ? -1 : 0);
  const dap_f32x4 one = dap_lib4_splat(1.0f), smooth = dap_lib4_splat(smooth_mult);

  for (uint32_t i = 0; i < n; i++) {
    delay_time_passed += tick_time;
    v128_t past_delay = wasm_f32x4_ge(DAP_V(delay_time_passed), wasm_f32x4_splat(delay_time));
    current_amplitude = dap_lib4_clamp(current_amplitude + DAP_F(wasm_v128_and(past_delay, wasm_f32x4_splat(fade_increase))),
                                       dap_lib4_splat(0.0f), one);
    dap_f32x4 step = DAP_F(wasm_v128_and(past_delay, wasm_f32x4_splat(delta_offset))), value;
    switch (mode) {
      case DAP_SYNTH_LFO_ENVELOPE:
        value = dap_synth_lfo4_value_at(table, dap_lib4_min(current_offset + current_phase, one));
        current_offset = dap_lib4_min(current_offset + step, one);
        break;
      case DAP_SYNTH_LFO_SUSTAIN_ENVELOPE:
        value = dap_synth_lfo4_value_at(table, current_offset);
        current_offset = dap_lib4_min(current_offset + step, dap_lib4_mask_load(one, current_phase, hold_mask));
        break;
      case DAP_SYNTH_LFO_LOOP_POINT: {
        current_offset += step;
        v128_t over = wasm_f32x4_ge(DAP_V(current_offset), wasm_f32x4_splat(1.0f));
        current_offset = dap_lib4_min(dap_lib4_mask_load(current_offset, current_offset - 1.0f + current_phase, over), one);
        value = dap_synth_lfo4_value_at(table, current_offset);
        break;
      }
      case DAP_SYNTH_LFO_LOOP_HOLD: {
        current_offset += step;
        v128_t over = wasm_v128_and(wasm_i32x4_splat(l->held ? -1 : 0),
                                    wasm_f32x4_ge(DAP_V(current_offset), DAP_V(current_phase)));
        current_offset = dap_lib4_min(dap_lib4_mask_load(current_offset, current_offset - current_phase, over), one);
        value = dap_synth_lfo4_value_at(table, current_offset);
        break;
      }
      default: /* trigger and sync */
        value = dap_synth_lfo4_value_at(table, dap_lib4_mod(current_offset + current_phase));
        current_offset = dap_lib4_mod(current_offset + step);
        break;
    }
    current_value = dap_lib4_flush(dap_lib4_interpolate(value, current_value, smooth));
    dap_f32x4 y = current_amplitude * current_value;
    l->out[0][i] = dap_lib4_lane(y, 0);
    l->out[1][i] = dap_lib4_lane(y, 1);
    current_phase += delta_phase;
  }

  switch (mode) {
    case DAP_SYNTH_LFO_ENVELOPE: current_offset = dap_lib4_min(current_offset, one); break;
    case DAP_SYNTH_LFO_SUSTAIN_ENVELOPE:
      current_offset = dap_lib4_min(current_offset, dap_lib4_mask_load(one, current_phase, hold_mask));
      break;
    case DAP_SYNTH_LFO_LOOP_POINT:
    case DAP_SYNTH_LFO_LOOP_HOLD: break;
    default: {
      dap_f32x4 undelayed_offset = dap_lib4_mod(stored_offset + delta_offset * (float)n);
      current_offset = dap_lib4_mask_load(undelayed_offset, current_offset, delaying);
      break;
    }
  }
  for (int c = 0; c < 2; c++) {
    s[c].phase = c ? dap_lib4_lane(phase, 1) : dap_lib4_lane(phase, 0);
    s[c].smooth_value = c ? dap_lib4_lane(current_value, 1) : dap_lib4_lane(current_value, 0);
    s[c].fade_amplitude = c ? dap_lib4_lane(current_amplitude, 1) : dap_lib4_lane(current_amplitude, 0);
    s[c].delay_time_passed = c ? dap_lib4_lane(delay_time_passed, 1) : dap_lib4_lane(delay_time_passed, 0);
    s[c].offset = c ? dap_lib4_lane(current_offset, 1) : dap_lib4_lane(current_offset, 0);
  }
#undef DAP_SYNTH_LFO4_LANES
}
#endif

/* SynthLfo::process for one 64-sample block, with the parameters set before its start. */
DAP_INLINE void dap_synth_lfo_block(dap_synth_lfo *l) {
  const dap_synth_lfo_params *p = &l->next;
  uint32_t shape = p->shape;
  if (shape != l->shape || (shape == DAP_SYNTH_LFO_CUSTOM && l->custom.changed)) {
    if (shape == DAP_SYNTH_LFO_CUSTOM) {
      dap_line_generator_set(&l->line, l->custom.count, l->custom.x, l->custom.y, l->custom.power, l->custom.smooth);
      l->custom.changed = 0;
    } else {
      dap_line_generator_init_shape(&l->line, shape);
    }
    l->shape = shape;
  }
  float frequency = dap_tempo_chooser(p->frequency, p->tempo, p->bpm / 60.0f, p->sync, p->note);
  float smooth_mult = dap_synth_lfo_smooth_mult(l);

  /* processTrigger, with the trigger at the block's first sample */
  int reset = l->pending == (float)DAP_LIB_VOICE_ON, release = l->pending == (float)DAP_LIB_VOICE_OFF;
  l->pending = 0.0f;
  l->held = (l->held || reset) && !release;
  if (reset) {
    float offset = p->mode == DAP_SYNTH_LFO_CLOCK
                       ? dap_tempo_cycle_offset((double)l->clock / (double)l->sample_rate, frequency)
                       : 0.0f; /* -(frequency * offset / sample_rate) with offset 0 */
    for (uint32_t c = 0; c < 2; c++) {
      dap_synth_lfo_lane *s = &l->lane[c];
      s->delay_time_passed = s->fade_amplitude = s->smooth_value = 0.0f;
      s->offset = dap_lib_mask_load(s->offset, offset, 1); /* Vital's maskLoad: -0 becomes +0 */
    }
  }
#ifdef __wasm_simd128__
  switch (p->mode) {
    case DAP_SYNTH_LFO_ENVELOPE: dap_synth_lfo4_lanes(l, reset, frequency, smooth_mult, DAP_SYNTH_LFO_ENVELOPE); break;
    case DAP_SYNTH_LFO_SUSTAIN_ENVELOPE: dap_synth_lfo4_lanes(l, reset, frequency, smooth_mult, DAP_SYNTH_LFO_SUSTAIN_ENVELOPE); break;
    case DAP_SYNTH_LFO_LOOP_POINT: dap_synth_lfo4_lanes(l, reset, frequency, smooth_mult, DAP_SYNTH_LFO_LOOP_POINT); break;
    case DAP_SYNTH_LFO_LOOP_HOLD: dap_synth_lfo4_lanes(l, reset, frequency, smooth_mult, DAP_SYNTH_LFO_LOOP_HOLD); break;
    default: dap_synth_lfo4_lanes(l, reset, frequency, smooth_mult, DAP_SYNTH_LFO_TRIGGER); break;
  }
#else
  for (uint32_t c = 0; c < 2; c++) dap_synth_lfo_lane_block(l, c, reset, frequency, smooth_mult);
#endif
  l->clock += DAP_SYNTH_LFO_BLOCK;
}

DAP_INLINE void dap_synth_lfo_tick(dap_synth_lfo *l, float *left, float *right) {
  if (l->phase == 0) dap_synth_lfo_block(l);
  *left = l->out[0][l->phase];
  *right = l->out[1][l->phase];
  l->phase = (l->phase + 1u) % DAP_SYNTH_LFO_BLOCK;
}

/* dap_synth_lfo_tick for each frame, the block's outputs copied a run at a time. */
DAP_INLINE void dap_synth_lfo_process(dap_synth_lfo *l, float *left, float *right, uint32_t frames) {
  for (uint32_t i = 0; i < frames;) {
    if (l->phase == 0) dap_synth_lfo_block(l);
    uint32_t n = frames - i < DAP_SYNTH_LFO_BLOCK - l->phase ? frames - i : DAP_SYNTH_LFO_BLOCK - l->phase;
    for (uint32_t j = 0; j < n; j++) {
      left[i + j] = l->out[0][l->phase + j];
      right[i + j] = l->out[1][l->phase + j];
    }
    l->phase = (l->phase + n) % DAP_SYNTH_LFO_BLOCK;
    i += n;
  }
}

#endif
