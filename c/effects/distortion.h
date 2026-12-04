/* Distortion, ported from Vital (vendor/vital/src/synthesis/effects/distortion.cpp, Distortion, Copyright 2013-2019
   Matt Tytel, GPL-3.0-or-later): six waveshapers and degraders behind one drive control, per sample and per channel.
   With g = 2^(drive / 6.02) (Vital's fast dbToMagnitude, a 5th-order exp2 polynomial):
   - 0 soft clip: tanh(g x), with Vital's rational tanh.
   - 1 hard clip: g x clamped to [-1, 1].
   - 2 linear fold: a triangle of g x with period 4: g x within [-1, 1], folded back at +-1 (1.5 maps to 0.5, 2 to 0).
   - 3 sine fold: sin(pi g x / 2), with Vital's parabolic sine (sin1).
   - 4 bit crush: x rounded to a multiple of q = d^2, d = (drive + 30) / 60, q at least 32 / INT_MAX: q runs from
     about 1.5e-8 at -30 dB (finer than float32 resolves near full scale) to 1 at +30 dB (only -1, 0 and 1
     remain).
   - 5 down sample: sample and hold. Vital counts in pairs of samples (it packs two samples into one 4-lane vector):
     per pair a counter adds 1, and when it reaches the period P = max(0.99 / (1 - d)^2, 1) x sample_rate / 88200 the
     hold takes the pair's first sample and the counter drops by P. The hold thus refreshes every 2 P samples on
     average, and every pair while P < 1 (at -30 dB below 88.2 kHz). Near +30 dB P exceeds 2^24, where the float32
     counter stops counting (x + 1 = x): the hold never refreshes, and from a cleared hold the output stays 0.

   Why this design: the shapers are memoryless curves, cheap and deterministic, and each drive unit is the one that
   suits the shape (a gain for the curves, a step for the crusher, a period for the hold), so one knob in dB covers
   all six. They alias: there is no oversampling and no antiderivative smoothing, as in Vital. This library's
   effects/adaa_saturate trades half a sample of delay and some treble for 27 to 29 dB less aliasing; this module
   keeps Vital's sound.

   Parameters: `type` 0 to 5 (above; default 0), `drive` in dB, -30 to 30 (Vital's Distortion::kMinDrive and
   kMaxDrive; default 0). Vital reads the type once per process() call and the drive per sample; the port applies
   both every 64 samples counted from the stream start. A type change clears the hold and its counter, as in Vital,
   and so does a reset (Vital's Distortion has none). Vital's distortion module adds a filter (its DigitalSvf, before
   or after) and a dry/wet mix around this processor; they are not part of distortion.cpp and not of this port.
   Channels are independent in Vital, so the module runs one core per channel.
   VERIFIED: range and default match vendor/vital/src/common/synth_parameters.cpp, which DistortionModule passes on
   unscaled: distortion_type 0 to 5, default 0, and distortion_drive Distortion::kMinDrive to kMaxDrive, default 0 dB.
   VERIFIED: per tests/effects/distortion.test.ts, the port equals Vital's output bit for bit for every type, with drive
   and type changes. Against the exact curves on a ramp from -1.5 to 1.5 at drives from -30 to +30 dB: soft clip within
   4.4e-4 of tanh(g x) while |g x| <= 6 (beyond, Vital's fit rises past 1 toward 1.0081: 1.0059 at g x = 60), hard clip
   within 2.8e-7, linear fold within 9.6e-6, sine fold within 9.3e-4 (the parabolic sine), bit crush within 3e-7; the
   down sampler takes the first sample of a pair, floor(pairs / P) times, floor(P) or ceil(P) pairs apart. A native
   run of 2^26 samples at +30 dB stayed at 0 with the counter at 2^24 (probe, 2026-12-04). */
#ifndef DAP_DISTORTION_H
#define DAP_DISTORTION_H

#include "../vital/futils.h"

enum { DAP_DISTORTION_TYPE = 0, DAP_DISTORTION_DRIVE = 1, DAP_DISTORTION_PARAMS = 2 };
enum {
  DAP_DISTORTION_SOFT_CLIP,
  DAP_DISTORTION_HARD_CLIP,
  DAP_DISTORTION_LINEAR_FOLD,
  DAP_DISTORTION_SIN_FOLD,
  DAP_DISTORTION_BIT_CRUSH,
  DAP_DISTORTION_DOWN_SAMPLE,
  DAP_DISTORTION_TYPES
};
#define DAP_DISTORTION_BLOCK 64u
#define DAP_DISTORTION_MAX_DRIVE 30.0f
#define DAP_DISTORTION_MIN_DRIVE -30.0f
#define DAP_DISTORTION_PERIOD_SCALE (1.0f / 88200.0f)
#define DAP_DISTORTION_MIN_MULT (32.0f / 2147483647.0f) /* Vital's kMinDistortionMult = 32.0f / INT_MAX */

typedef struct {
  float sample_rate;
  float next_type, next_drive; /* set since the last boundary */
  int32_t type;                /* the current block's type; DAP_DISTORTION_TYPES before the first block */
  float drive;                 /* the current block's scaled drive: gain, step or period in sample pairs */
  float last_distorted_value, current_samples; /* the hold and its counter (down sample) */
  uint32_t phase;              /* samples into the current 64-sample block */
} dap_distortion;

/* Distortion::driveDbScale, bitCrushScale and downSampleScale. */
DAP_INLINE float dap_distortion_drive_db_scale(float db) {
  return dap_vital_f_db_to_magnitude(dap_vital_clamp(db, DAP_DISTORTION_MIN_DRIVE, DAP_DISTORTION_MAX_DRIVE));
}

DAP_INLINE float dap_distortion_bit_crush_scale(float db) {
  const float drive_scale = 1.0f / (DAP_DISTORTION_MAX_DRIVE - DAP_DISTORTION_MIN_DRIVE);
  float drive = dap_vital_max(db - DAP_DISTORTION_MIN_DRIVE, 0.0f) * drive_scale;
  return dap_vital_clamp(drive * drive, DAP_DISTORTION_MIN_MULT, 1.0f);
}

DAP_INLINE float dap_distortion_down_sample_scale(float db) {
  const float drive_scale = 1.0f / (DAP_DISTORTION_MAX_DRIVE - DAP_DISTORTION_MIN_DRIVE);
  float drive = dap_vital_max(db - DAP_DISTORTION_MIN_DRIVE, 0.0f) * drive_scale;
  drive = -drive + 1.0f;
  drive = 1.0f / dap_vital_clamp(drive * drive, DAP_DISTORTION_MIN_MULT, 1.0f);
  return dap_vital_max(drive * 0.99f, 1.0f) * DAP_DISTORTION_PERIOD_SCALE;
}

/* The curves of distortion.cpp, value and drive already scaled. */
DAP_INLINE float dap_distortion_soft_clip(float value, float drive) { return dap_vital_f_tanh(value * drive); }

DAP_INLINE float dap_distortion_hard_clip(float value, float drive) {
  return dap_vital_clamp(value * drive, -1.0f, 1.0f);
}

DAP_INLINE float dap_distortion_linear_fold(float value, float drive) {
  float adjust = value * drive * 0.25f + 0.75f;
  float range = dap_vital_mod(adjust);
  return fabsf(range * -4.0f + 2.0f) - 1.0f;
}

DAP_INLINE float dap_distortion_sin_fold(float value, float drive) {
  float adjust = value * drive * -0.25f + 0.5f;
  float range = dap_vital_mod(adjust);
  return dap_vital_f_sin1(range);
}

DAP_INLINE float dap_distortion_bit_crush(float value, float drive) {
  return dap_vital_round(value / drive) * drive;
}

DAP_INLINE void dap_distortion_set(dap_distortion *d, uint32_t param, float value) {
  if (param == DAP_DISTORTION_TYPE) d->next_type = dap_clamp(value, 0.0f, (float)(DAP_DISTORTION_TYPES - 1));
  else if (param == DAP_DISTORTION_DRIVE)
    d->next_drive = dap_clamp(value, DAP_DISTORTION_MIN_DRIVE, DAP_DISTORTION_MAX_DRIVE);
}

DAP_INLINE void dap_distortion_reset(dap_distortion *d) { d->last_distorted_value = d->current_samples = 0.0f; }

DAP_INLINE void dap_distortion_init(dap_distortion *d, float sample_rate) {
  d->sample_rate = sample_rate;
  d->next_type = (float)DAP_DISTORTION_SOFT_CLIP;
  d->next_drive = 0.0f;
  d->type = DAP_DISTORTION_TYPES;
  d->drive = 1.0f;
  d->phase = 0;
  dap_distortion_reset(d);
}

/* The start of Distortion::processWithInput for one 64-sample block. */
DAP_INLINE void dap_distortion_block(dap_distortion *d) {
  int32_t type = (int32_t)d->next_type;
  if (type != d->type) {
    d->type = type;
    dap_distortion_reset(d);
  }
  if (type == DAP_DISTORTION_BIT_CRUSH) d->drive = dap_distortion_bit_crush_scale(d->next_drive);
  else if (type == DAP_DISTORTION_DOWN_SAMPLE)
    d->drive = dap_distortion_down_sample_scale(d->next_drive) * d->sample_rate;
  else d->drive = dap_distortion_drive_db_scale(d->next_drive);
}

/* Distortion::processDownSample for one pair: the even sample updates the hold, the odd one repeats it. */
DAP_INLINE float dap_distortion_down_sample(dap_distortion *d, float x, uint32_t odd) {
  if (!odd) {
    float current_period = d->drive;
    d->current_samples += 1.0f;
    int update = d->current_samples >= current_period;
    d->last_distorted_value = dap_vital_mask_load(d->last_distorted_value, x, update);
    d->current_samples = dap_vital_mask_load(d->current_samples, d->current_samples - current_period, update);
  }
  return d->last_distorted_value;
}

DAP_INLINE float dap_distortion_tick(dap_distortion *d, float x) {
  uint32_t phase = d->phase;
  if (phase == 0) dap_distortion_block(d);
  d->phase = (phase + 1u) % DAP_DISTORTION_BLOCK;
  switch (d->type) {
    case DAP_DISTORTION_SOFT_CLIP: return dap_distortion_soft_clip(x, d->drive);
    case DAP_DISTORTION_HARD_CLIP: return dap_distortion_hard_clip(x, d->drive);
    case DAP_DISTORTION_LINEAR_FOLD: return dap_distortion_linear_fold(x, d->drive);
    case DAP_DISTORTION_SIN_FOLD: return dap_distortion_sin_fold(x, d->drive);
    case DAP_DISTORTION_BIT_CRUSH: return dap_distortion_bit_crush(x, d->drive);
    default: return dap_distortion_down_sample(d, x, phase & 1u);
  }
}

DAP_INLINE void dap_distortion_process(dap_distortion *d, const float *in, float *out, uint32_t frames) {
  dap_distortion s = *d;
  for (uint32_t i = 0; i < frames; i++) out[i] = dap_distortion_tick(&s, in[i]);
  *d = s;
}

#endif
