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
   all six. They alias, as in Vital, which counters it the way this port does: by running them oversampled.

   Oversampling (`oversampling` 0 1x, 1 2x, 2 4x; default 1, 2x). VERIFIED: Vital's own `oversampling` setting
   defaults to index 1 (vendor/vital/src/common/synth_parameters.cpp:339) and its engine runs at 1 << oversampling
   times the rate (synth_engine/sound_engine.cpp:219-220), effects included (setOversamplingAmount passes it to the
   effect chain), so Vital's distortion runs at 2x by default; Vital halves the factor for every doubling of the rate
   above 44.1 kHz (sound_engine.cpp:228-233: 1x at 88.2 and 96 kHz), the port takes the factor as set at every rate.
   The input of each channel is upsampled through the polyphase IIR halfbands of c/lib/halfband.h (as
   effects/clipper; L. de Soras' HIIR design, passband to 0.45 fs, about 98 dB stopband per stage), the shapers run at
   the high rate, and the halfbands filter and decimate back. Vital's voices are synthesized at the high rate and
   decimated by its own Decimator; an input here has to be upsampled first. Every rate-dependent quantity follows the
   cores' rate, as in Vital's 2x engine: the down sampler's period in samples doubles at 2x, so its hold lasts as long
   in seconds, and the hold's steps and the crusher's levels are made at the high rate and then band-limited by the
   decimator. Bit crush and down sample alias on purpose; at 2x and 4x they keep their character and lose the part of
   their aliasing that the decimator removes. 1x runs the shapers at the host rate without halfbands.
   Latency: none in whole samples; the halfbands delay by phase only, 3.114 base samples at DC at 2x and 4.356 at 4x
   (c/lib/halfband.h's figures; tests/effects/distortion.test.ts measures them below the clip level within 0.01).
   VERIFIED (2026-12-06, the plan's probe: a sine at 0.5 on an exact bin of a 65,536-point Blackman-Harris spectrum at
   48 kHz, power outside 8 bins around each harmonic over the fundamental's, dB at 5000.2 / 999.8 Hz): drive 18, soft
   clip 1x -17.9 / -76.0, 2x -51.9 / -112.9, 4x -81.9 / -138.4; hard clip 1x -15.0 / -41.1, 2x -33.4 / -55.9, 4x -48.7
   / -68.4; the docs preset (soft clip, drive 12) 1x -28.2 / -93.6, 2x -76.2 / -134.4, 4x -93.0 / -141.0. The 1x
   figures are the build before oversampling's; tests/effects/distortion.test.ts bounds each within 1 dB.

   The drive glides. VERIFIED: DistortionModule creates distortion_drive as an audio-rate smoothed control
   (vendor/vital/src/synthesis/modules/distortion_module.cpp:36, createMonoModControl(name, true, true)), a SmoothValue:
   a one-pole toward the target in dB with decay exp(-2 pi 5 Hz / rate) per sample (utilities/smooth_value.cpp:34),
   whose output Distortion reads per sample (drive[i]). The port puts that smoother in front of the cores, as
   c/lib/smooth.h's dap_smooth with DAP_SMOOTH_VITAL at the cores' rate, one for all channels: a drive event starts the
   glide at its own sample, and the shapers then scale the drive per sample until it settles (within 1e-4 dB, or once
   a step no longer moves it in float32; Vital switches to a linear ramp across one process() call there instead).
   Why Vital's smoother rather than the library's 10 ms: it is the distortion's own, and its 32 ms time constant keeps
   a drive move free of zipper noise at any oversampling. VERIFIED: tests/effects/distortion.test.ts measures click
   scores (tests/click.ts) below 3 for jumps to -15 and +15 dB, every type, every oversampling (35.7 and 13.2 for soft
   clip at 1x without the smoother), and the glide within 1.9e-4 of the double-precision one-pole's gain. Vital's
   recordings (tests/fixtures/effects/distortion) feed the processor without that smoother, so the fixture tests
   replay them through a build with DAP_DISTORTION_GLIDE 0, which makes every change a jump at its sample.
   While the drive glides, the down sampler counts each pair against its even sample's period; Vital's odd lanes count
   against the odd sample's own, which differs only while the drive moves (UNKNOWN: by how much in Vital's output; the
   oracle records no glide).

   Parameters: `type` 0 to 5 (above; default 0), `drive` in dB, -30 to 30 (Vital's Distortion::kMinDrive and
   kMaxDrive; default 0), `oversampling` (above). Vital reads the type once per process() call; the port latches it
   every 64 samples of the cores' rate counted from the stream start (every 32 base samples at 2x, 16 at 4x), and an
   oversampling change starts a block at its sample. A type change clears the hold and its counter, as in Vital, and so
   do a reset (Vital's Distortion has none) and an oversampling change, which also clears the halfbands. A reset ends a
   glide at its target. Vital's distortion module adds a filter (its DigitalSvf, before or after) and a dry/wet mix
   around this processor; they are not part of distortion.cpp and not of this port.
   Channels are independent in Vital. Every setting reaches every channel, so the channels share one core's type,
   drive and block phase (dap_distortion_rack's `ctl`) and run in the lanes of dap_v4 vectors, four per group, each
   group with its own halfbands and holds; with SIMD128 the curves are simd.h's dap_lib4 functions, which compute what
   the scalar futils compute lane by lane (tests/lib/simd.test.ts), and tests/effects/distortion.test.ts renders every
   type and oversampling with a gliding drive and a reset through the build without SIMD128 (each lane calls the scalar
   curve): equal bit for bit.
   VERIFIED (2026-12-06): at oversampling 0 (1x) this build renders bit for bit what 5c848f2 renders: the defaults and
   each type held at 0 to 5 and the drive at -15 and +15 dB, stereo noise at 0.7 plus a 0.25 s tail, 1,080,000 samples
   compared through 5c848f2's wasm/effects/distortion.wasm (render() with the spec's wasm overridden). The new default
   is 2x, which changes every render: oversampling 0 gives the old output.
   VERIFIED (scripts/ab.mjs against 5c848f2's build, 2026-12-06, Apple M5 Max, load average 10 to 15, 20 rounds of 1 s
   after 20 s of warm-up, median ns per sample, stereo noise, soft clip at drive 12, Node 26.13.1 / Bun 1.4.3): 1x
   1.87 -> 2.12 / 1.55 -> 1.22, 2x 6.62 / 6.69, 4x 13.73 / 15.91. The 2x default thus costs about 3.5 times the
   unoversampled build, for 34 dB less aliasing at 5 kHz (soft clip, drive 18). A first build that ran each channel's
   scalar core per oversampled sample took 13.9 ns at 2x and 29.7 at 4x (Node): the shared control and the lanes
   halved it.
   VERIFIED: range and default match vendor/vital/src/common/synth_parameters.cpp, which DistortionModule passes on
   unscaled: distortion_type 0 to 5, default 0, and distortion_drive Distortion::kMinDrive to kMaxDrive, default 0 dB.
   VERIFIED: per tests/effects/distortion.test.ts, at 1x the processor equals Vital's output bit for bit for every
   type, with drive and type changes. Against the exact curves on a ramp from -1.5 to 1.5 at drives from -30 to +30 dB
   (1x): soft clip within 4.4e-4 of tanh(g x) while |g x| <= 6 (beyond, Vital's fit rises past 1 toward 1.0081: 1.0059
   at g x = 60), hard clip within 2.8e-7, linear fold within 9.6e-6, sine fold within 9.3e-4 (the parabolic sine), bit
   crush within 3e-7; the down sampler takes the first sample of a pair, floor(pairs / P) times, floor(P) or ceil(P)
   pairs apart. A native run of 2^26 samples at +30 dB stayed at 0 with the counter at 2^24 (probe, 2026-12-04). */
#ifndef DAP_DISTORTION_H
#define DAP_DISTORTION_H

#include "../lib/futils.h"
#include "../lib/halfband.h"
#include "../lib/smooth.h"

enum { DAP_DISTORTION_TYPE = 0, DAP_DISTORTION_DRIVE = 1, DAP_DISTORTION_OVERSAMPLING = 2, DAP_DISTORTION_PARAMS = 3 };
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
#define DAP_DISTORTION_MAX_STAGES 2u                     /* oversampling 1x, 2x, 4x */
#define DAP_DISTORTION_DEFAULT_STAGES 1u                 /* 2x, Vital's engine default */
#define DAP_DISTORTION_CHUNK 64u                         /* base frames per pass of dap_distortion_rack_process */
/* The drive's glide in seconds: Vital's audio-rate SmoothValue. Test builds set 0, which makes every change a jump at
   its sample, to replay Vital's recordings, whose drive steps reach the processor unsmoothed. */
#ifndef DAP_DISTORTION_GLIDE
#define DAP_DISTORTION_GLIDE DAP_SMOOTH_VITAL
#endif
#define DAP_DISTORTION_SNAP 1e-4f /* dB: closer than this, the glide takes its target */

typedef struct {
  float sample_rate;           /* the rate the core runs at: the host's times the oversampling */
  float next_type, next_drive; /* set since the last boundary */
  int32_t type;                /* the current block's type; DAP_DISTORTION_TYPES before the first block */
  float drive;                 /* the current block's scaled drive: gain, step or period in sample pairs */
  float last_distorted_value, current_samples; /* the hold and its counter (down sample) */
  uint32_t phase;              /* samples into the current 64-sample block */
} dap_distortion;

/* Distortion::driveDbScale, bitCrushScale and downSampleScale. */
DAP_INLINE float dap_distortion_drive_db_scale(float db) {
  return dap_lib_f_db_to_magnitude(dap_lib_clamp(db, DAP_DISTORTION_MIN_DRIVE, DAP_DISTORTION_MAX_DRIVE));
}

DAP_INLINE float dap_distortion_bit_crush_scale(float db) {
  const float drive_scale = 1.0f / (DAP_DISTORTION_MAX_DRIVE - DAP_DISTORTION_MIN_DRIVE);
  float drive = dap_lib_max(db - DAP_DISTORTION_MIN_DRIVE, 0.0f) * drive_scale;
  return dap_lib_clamp(drive * drive, DAP_DISTORTION_MIN_MULT, 1.0f);
}

DAP_INLINE float dap_distortion_down_sample_scale(float db) {
  const float drive_scale = 1.0f / (DAP_DISTORTION_MAX_DRIVE - DAP_DISTORTION_MIN_DRIVE);
  float drive = dap_lib_max(db - DAP_DISTORTION_MIN_DRIVE, 0.0f) * drive_scale;
  drive = -drive + 1.0f;
  drive = 1.0f / dap_lib_clamp(drive * drive, DAP_DISTORTION_MIN_MULT, 1.0f);
  return dap_lib_max(drive * 0.99f, 1.0f) * DAP_DISTORTION_PERIOD_SCALE;
}

/* The scaled drive `type` takes for `db`: a gain, a step, or a period in sample pairs at the core's rate. */
DAP_INLINE float dap_distortion_scale(const dap_distortion *d, int32_t type, float db) {
  if (type == DAP_DISTORTION_BIT_CRUSH) return dap_distortion_bit_crush_scale(db);
  if (type == DAP_DISTORTION_DOWN_SAMPLE) return dap_distortion_down_sample_scale(db) * d->sample_rate;
  return dap_distortion_drive_db_scale(db);
}

/* The curves of distortion.cpp, value and drive already scaled. */
DAP_INLINE float dap_distortion_soft_clip(float value, float drive) { return dap_lib_f_tanh(value * drive); }

DAP_INLINE float dap_distortion_hard_clip(float value, float drive) {
  return dap_lib_clamp(value * drive, -1.0f, 1.0f);
}

DAP_INLINE float dap_distortion_linear_fold(float value, float drive) {
  float adjust = value * drive * 0.25f + 0.75f;
  float range = dap_lib_mod(adjust);
  return fabsf(range * -4.0f + 2.0f) - 1.0f;
}

DAP_INLINE float dap_distortion_sin_fold(float value, float drive) {
  float adjust = value * drive * -0.25f + 0.5f;
  float range = dap_lib_mod(adjust);
  return dap_lib_f_sin1(range);
}

DAP_INLINE float dap_distortion_bit_crush(float value, float drive) {
  return dap_lib_round(value / drive) * drive;
}

DAP_INLINE void dap_distortion_set(dap_distortion *d, uint32_t param, float value) {
  if (param == DAP_DISTORTION_TYPE) d->next_type = dap_clamp(value, 0.0f, (float)(DAP_DISTORTION_TYPES - 1));
  else if (param == DAP_DISTORTION_DRIVE)
    d->next_drive = dap_clamp(value, DAP_DISTORTION_MIN_DRIVE, DAP_DISTORTION_MAX_DRIVE);
}

DAP_INLINE void dap_distortion_reset(dap_distortion *d) {
  d->last_distorted_value = d->current_samples = 0.0f;
}

/* sample_rate: the rate the core runs at. */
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
  d->drive = dap_distortion_scale(d, type, d->next_drive);
}

/* Distortion::processDownSample for one pair: the even sample updates the hold, the odd one repeats it. Vital packs a
   pair into one vector, the even sample in lanes 0 and 1 and the odd one in lanes 2 and 3, each lane counting against
   its own sample's period; the port counts once per pair, against the even sample's period, which is the same while the
   drive holds still. */
DAP_INLINE float dap_distortion_down_sample(dap_distortion *d, float x, float current_period, uint32_t odd) {
  if (!odd) {
    d->current_samples += 1.0f;
    int update = d->current_samples >= current_period;
    d->last_distorted_value = dap_lib_mask_load(d->last_distorted_value, x, update);
    d->current_samples = dap_lib_mask_load(d->current_samples, d->current_samples - current_period, update);
  }
  return d->last_distorted_value;
}

DAP_INLINE float dap_distortion_shape(dap_distortion *d, float x, float drive, uint32_t odd) {
  switch (d->type) {
    case DAP_DISTORTION_SOFT_CLIP: return dap_distortion_soft_clip(x, drive);
    case DAP_DISTORTION_HARD_CLIP: return dap_distortion_hard_clip(x, drive);
    case DAP_DISTORTION_LINEAR_FOLD: return dap_distortion_linear_fold(x, drive);
    case DAP_DISTORTION_SIN_FOLD: return dap_distortion_sin_fold(x, drive);
    case DAP_DISTORTION_BIT_CRUSH: return dap_distortion_bit_crush(x, drive);
    default: return dap_distortion_down_sample(d, x, drive, odd);
  }
}

/* One sample at the block's drive. */
DAP_INLINE float dap_distortion_tick(dap_distortion *d, float x) {
  uint32_t phase = d->phase;
  if (phase == 0) dap_distortion_block(d);
  d->phase = (phase + 1u) % DAP_DISTORTION_BLOCK;
  return dap_distortion_shape(d, x, d->drive, phase & 1u);
}

/* One sample at a drive of `db` for this sample alone, as Vital reads its audio-rate drive (drive[i]). */
DAP_INLINE float dap_distortion_tick_db(dap_distortion *d, float x, float db) {
  uint32_t phase = d->phase;
  if (phase == 0) dap_distortion_block(d);
  d->phase = (phase + 1u) % DAP_DISTORTION_BLOCK;
  return dap_distortion_shape(d, x, dap_distortion_scale(d, d->type, db), phase & 1u);
}

DAP_INLINE void dap_distortion_process(dap_distortion *d, const float *in, float *out, uint32_t frames) {
  dap_distortion s = *d;
  for (uint32_t i = 0; i < frames; i++) out[i] = dap_distortion_tick(&s, in[i]);
  *d = s;
}

/* ---- dap_distortion_rack: the processor ----
   The cores of all channels hold the same type, drive and block phase (every setting reaches every channel), so the
   rack keeps one core for them, `ctl`, and runs the channels in the lanes of dap_v4 vectors, four per group, each group
   with its own halfbands and down sample holds. The drive's smoother is shared. A pass covers the base frames up to the
   next 64-sample boundary of the cores (the cores' phase counts samples at the oversampled rate, so the boundary falls
   every 64 >> stages base frames), where the type and the block's drive are latched as dap_distortion_block does, and
   runs one loop per type over it. With SIMD128 the curves are simd.h's dap_lib4 versions of futils, which compute
   what the scalar ones compute, lane by lane; without it each lane calls the scalar curve. */
#ifdef __wasm_simd128__
#include "../lib/simd.h"
/* futils::sin1 on every lane, as dap_lib_f_sin1 computes it. */
DAP_INLINE dap_v4 dap_distortion4_sin1(dap_v4 phase) {
  dap_v4 adjusted_phase = 0.5f - phase;
  dap_v4 approx = adjusted_phase * dap_lib4_mul_add(dap_lib4_splat(8.0f), dap_lib4_abs(adjusted_phase),
                                                    dap_lib4_splat(-16.0f));
  return approx * dap_lib4_mul_add(dap_lib4_splat(0.776f), dap_lib4_abs(approx), dap_lib4_splat(0.224f));
}
#define DAP_DISTORTION4_CURVES 1
#endif

/* The curve of `type` (all but down sample) on every lane. */
DAP_INLINE dap_v4 dap_distortion4_shape(int32_t type, dap_v4 x, float drive) {
#ifdef DAP_DISTORTION4_CURVES
  switch (type) {
    case DAP_DISTORTION_SOFT_CLIP: return dap_lib4_f_tanh(x * drive);
    case DAP_DISTORTION_HARD_CLIP: return dap_lib4_clamp(x * drive, dap_lib4_splat(-1.0f), dap_lib4_splat(1.0f));
    case DAP_DISTORTION_LINEAR_FOLD: {
      dap_v4 range = dap_lib4_mod(x * drive * 0.25f + 0.75f);
      return dap_lib4_abs(range * -4.0f + 2.0f) - 1.0f;
    }
    case DAP_DISTORTION_SIN_FOLD: return dap_distortion4_sin1(dap_lib4_mod(x * drive * -0.25f + 0.5f));
    default: return dap_lib4_round(x / drive) * drive;
  }
#else
  dap_v4 y;
  for (int l = 0; l < 4; l++) switch (type) {
      case DAP_DISTORTION_SOFT_CLIP: y[l] = dap_distortion_soft_clip(x[l], drive); break;
      case DAP_DISTORTION_HARD_CLIP: y[l] = dap_distortion_hard_clip(x[l], drive); break;
      case DAP_DISTORTION_LINEAR_FOLD: y[l] = dap_distortion_linear_fold(x[l], drive); break;
      case DAP_DISTORTION_SIN_FOLD: y[l] = dap_distortion_sin_fold(x[l], drive); break;
      default: y[l] = dap_distortion_bit_crush(x[l], drive); break;
    }
  return y;
#endif
}

typedef struct {
  dap_oversampler os;
  dap_v4 hold;  /* down sample: the hold of each lane */
  float count;  /* and its counter, which every lane shares */
} dap_distortion_group;

typedef struct {
  float sample_rate; /* the host's */
  uint32_t channels, groups, stages;
  dap_distortion ctl; /* type, block drive and phase of every channel's core; its own hold stays unused */
  dap_smooth drive;   /* dB, at the cores' rate */
  dap_distortion_group *group;
  float db[DAP_DISTORTION_BLOCK]; /* the gliding drive per core sample of a pass */
} dap_distortion_rack;

/* Bytes of 16-byte-aligned memory dap_distortion_rack_init carves for `channels`. */
DAP_INLINE size_t dap_distortion_rack_bytes(uint32_t channels) {
  return (size_t)((channels + 3u) / 4u) * sizeof(dap_distortion_group);
}

DAP_INLINE void dap_distortion_rack_clear(dap_distortion_rack *r) {
  for (uint32_t g = 0; g < r->groups; g++) {
    r->group[g].hold = (dap_v4){ 0.0f, 0.0f, 0.0f, 0.0f };
    r->group[g].count = 0.0f;
  }
}

DAP_INLINE void dap_distortion_rack_reset(dap_distortion_rack *r) {
  for (uint32_t g = 0; g < r->groups; g++) dap_oversampler_reset(&r->group[g].os);
  dap_distortion_rack_clear(r);
  dap_smooth_reset(&r->drive); /* a glide cut short: the block's drive is the target from now on */
  r->ctl.drive = dap_distortion_scale(&r->ctl, r->ctl.type, r->drive.value);
}

DAP_INLINE void dap_distortion_rack_rate(dap_distortion_rack *r) {
  r->ctl.sample_rate = r->sample_rate * (float)(1u << r->stages);
  r->drive.a = dap_smooth_coefficient(DAP_DISTORTION_GLIDE, r->ctl.sample_rate);
}

/* memory: dap_distortion_rack_bytes(channels) bytes, 16-byte aligned. */
DAP_INLINE void dap_distortion_rack_init(dap_distortion_rack *r, float sample_rate, uint32_t channels, void *memory) {
  r->sample_rate = sample_rate;
  r->channels = channels;
  r->groups = (channels + 3u) / 4u;
  r->stages = DAP_DISTORTION_DEFAULT_STAGES;
  r->group = (dap_distortion_group *)memory;
  for (uint32_t g = 0; g < r->groups; g++) dap_oversampler_init(&r->group[g].os, r->stages);
  dap_distortion_init(&r->ctl, sample_rate);
  dap_smooth_init(&r->drive, 0.0f, 0.0f, DAP_DISTORTION_SNAP);
  dap_distortion_rack_rate(r);
  dap_distortion_rack_reset(r);
}

DAP_INLINE void dap_distortion_rack_set(dap_distortion_rack *r, uint32_t param, float value) {
  if (param == DAP_DISTORTION_OVERSAMPLING) {
    uint32_t stages = (uint32_t)dap_clamp(value + 0.5f, 0.0f, (float)DAP_DISTORTION_MAX_STAGES);
    if (stages != r->stages) { /* the halfbands and holds of the old rate mean nothing at the new one */
      r->stages = stages;
      r->ctl.phase = 0; /* a block starts at the next sample, so the phase stays a multiple of the factor */
      for (uint32_t g = 0; g < r->groups; g++) r->group[g].os.stages = stages;
      dap_distortion_rack_rate(r);
      dap_distortion_rack_reset(r);
    }
    return;
  }
  dap_distortion_set(&r->ctl, param, value);
  if (param == DAP_DISTORTION_DRIVE) dap_smooth_set(&r->drive, r->ctl.next_drive);
}

/* One group's base frames [at, at + frames) of a pass at a constant `stages` and `type`, so the halfband chains unroll
   and the curve is chosen once; db: the drive per core sample while it glides, else NULL; phase: the cores' phase at
   the pass's start. */
DAP_INLINE void dap_distortion_rack_run(const dap_distortion_rack *r, dap_distortion_group *g, const float *const *in,
                                        float *const *out, uint32_t c0, uint32_t lanes, uint32_t at, uint32_t frames,
                                        const float *db, uint32_t phase, uint32_t stages, int32_t type) {
  const uint32_t factor = 1u << stages;
  const dap_v4 zero = { 0.0f, 0.0f, 0.0f, 0.0f };
  float drive = r->ctl.drive;
  for (uint32_t i = 0; i < frames; i++) {
    dap_v4 buf[1u << DAP_DISTORTION_MAX_STAGES], x = zero;
    for (uint32_t l = 0; l < lanes; l++) x[l] = in[c0 + l][at + i];
    if (factor == 1) buf[0] = x;
    else dap_oversampler_up_n(&g->os, x, buf, stages);
    for (uint32_t j = 0; j < factor; j++) {
      uint32_t k = i * factor + j;
      if (db) drive = dap_distortion_scale(&r->ctl, type, db[k]);
      if (type != DAP_DISTORTION_DOWN_SAMPLE) {
        buf[j] = dap_distortion4_shape(type, buf[j], drive);
      } else { /* dap_distortion_down_sample on every lane, the update decided once */
        if (((phase + k) & 1u) == 0) {
          g->count += 1.0f;
          if (g->count >= drive) {
            g->hold = (zero + buf[j]); /* mask_load's 0 + x */
            g->count = 0.0f + (g->count - drive);
          } else {
            g->hold = g->hold + zero; /* mask_load's zero_value + 0 */
            g->count = g->count + 0.0f;
          }
        }
        buf[j] = g->hold;
      }
    }
    dap_v4 y = factor == 1 ? buf[0] : dap_oversampler_down_n(&g->os, buf, stages);
    for (uint32_t l = 0; l < lanes; l++) out[c0 + l][at + i] = y[l];
  }
}

/* in[c] and out[c] for c < channels; out may alias in. */
DAP_INLINE void dap_distortion_rack_process(dap_distortion_rack *r, const float *const *in, float *const *out,
                                            uint32_t frames) {
  for (uint32_t at = 0; at < frames;) {
    uint32_t phase = r->ctl.phase, room = (DAP_DISTORTION_BLOCK - phase) >> r->stages;
    uint32_t n = frames - at < room ? frames - at : room;
    if (phase == 0) {
      int32_t type = r->ctl.type;
      dap_distortion_block(&r->ctl);
      if (r->ctl.type != type) dap_distortion_rack_clear(r);
    }
    const float *db = NULL;
    if (dap_smooth_moving(&r->drive)) {
      for (uint32_t k = 0; k < n << r->stages; k++) r->db[k] = dap_smooth_next(&r->drive);
      db = r->db;
    } else {
      dap_smooth_next(&r->drive); /* at rest it returns its value; the call marks the smoother as no longer fresh */
    }
    int32_t type = r->ctl.type;
    for (uint32_t grp = 0; grp < r->groups; grp++) {
      dap_distortion_group *g = &r->group[grp];
      uint32_t c0 = 4 * grp, lanes = r->channels - c0 < 4 ? r->channels - c0 : 4;
#define DAP_DISTORTION_RUN(S)                                                                                \
  switch (type) {                                                                                           \
    case DAP_DISTORTION_SOFT_CLIP: dap_distortion_rack_run(r, g, in, out, c0, lanes, at, n, db, phase, S, 0); break; \
    case DAP_DISTORTION_HARD_CLIP: dap_distortion_rack_run(r, g, in, out, c0, lanes, at, n, db, phase, S, 1); break; \
    case DAP_DISTORTION_LINEAR_FOLD: dap_distortion_rack_run(r, g, in, out, c0, lanes, at, n, db, phase, S, 2); break; \
    case DAP_DISTORTION_SIN_FOLD: dap_distortion_rack_run(r, g, in, out, c0, lanes, at, n, db, phase, S, 3); break; \
    case DAP_DISTORTION_BIT_CRUSH: dap_distortion_rack_run(r, g, in, out, c0, lanes, at, n, db, phase, S, 4); break; \
    default: dap_distortion_rack_run(r, g, in, out, c0, lanes, at, n, db, phase, S, 5); break;              \
  }
      if (r->stages == 0) { DAP_DISTORTION_RUN(0) }
      else if (r->stages == 1) { DAP_DISTORTION_RUN(1) }
      else { DAP_DISTORTION_RUN(2) }
#undef DAP_DISTORTION_RUN
    }
    r->ctl.phase = (phase + (n << r->stages)) % DAP_DISTORTION_BLOCK;
    if (db && !dap_smooth_moving(&r->drive)) /* the glide ended: the block's drive is the target from now on */
      r->ctl.drive = dap_distortion_scale(&r->ctl, type, r->drive.value);
    at += n;
  }
  for (uint32_t g = 0; g < r->groups; g++) dap_oversampler_flush(&r->group[g].os);
}

#endif
