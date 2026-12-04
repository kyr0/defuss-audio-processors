/* Stereo chorus, ported from Vital (vendor/vital/src/synthesis/modules/chorus_module.cpp and chorus_module.h,
   ChorusModule, Copyright 2013-2019 Matt Tytel, GPL-3.0-or-later). Up to four voice pairs each read a copy of the
   input through a modulated delay, Vital's MultiDelay (dap_multi_delay in effects/delay.h) in its filtered mono style:
   the feedback path is saturated and band-filtered around `filterCutoff` by +-96 `filterSpread` notes, as in the delay
   effect. Each pair has four lanes: left and right of a first voice and of a second voice half an LFO cycle later.

   Per 64-sample block, as ChorusModule::processWithInput computes it: the LFO phase advances by frequency * 64 / rate
   and wraps to [0, 1). Pair i of n (i from 0) offsets it by i / (4 n) cycles; the right lanes add a quarter cycle and
   the second voice half a cycle. A lane at phase p delays by
     modDepth * 0.03 s * (1 + sin(2 pi p) / 2) + base,
   so the modulation spans 0.5 to 1.5 times modDepth * 30 ms, and base runs from the pair's own delay (delay1 for the
   first voice's lanes, delay2 for the second's) at pair 0 to the mean of delay1 and delay2 at the last pair (linearly,
   t = i / (n - 1)). The delay takes it as a frequency, 1 / max(delay, 10 us), and glides its period there with a 20 ms
   half-life. The output is an equal-power crossfade (`wet`) of the input and the sum over the pairs of the mean of the
   two voices' delayed lanes, left from left lanes, right from right lanes. Why this design: it is Vital's chorus,
   tested against Vital's own delays driven as the module drives them. A single modulated delay per channel would
   shift the whole copy's pitch up and down together; here the two voices of a pair run half a cycle apart, so one's
   pitch rises while the other's falls, and the pairs and channels are spread across the cycle.

   Parameters (Vital's chorus_* in vendor/vital/src/common/synth_parameters.cpp, converted by their value scales):
   - wet, 0 to 1, default 0.5 (chorus_dry_wet, linear).
   - frequency, Hz, 1/64 to 8, default 0.125: the LFO rate (chorus_frequency -6 to 3, default -3, exponential: 2^x Hz).
     Vital's default patch syncs it instead (chorus_sync 1, chorus_tempo 4: 1/16 cycle per beat), 0.125 Hz at 120 bpm
     too.
   - feedback, -0.95 to 0.95, default 0.4 (chorus_feedback, linear).
   - filterCutoff, MIDI note 8 to 136, default 60; filterSpread 0 to 1, default 1 (chorus_cutoff, chorus_spread).
   - voices, 1 to 4 voice pairs, default 4 (chorus_voices, indexed; the port rounds, Vital truncates).
   - modDepth, 0 to 1, default 0.5 (chorus_mod_depth, linear; times kMaxChorusModulation, 0.03 s).
   - delay1, delay2, s, 2^-10 to 0.02, defaults 2^-9 and 2^-7 (1.95 and 7.81 ms; chorus_delay_1 and chorus_delay_2,
     -10 to -5.64386, defaults -9 and -7, exponential: 2^x s).
   VERIFIED: the ranges and defaults above are those rows of synth_parameters.cpp; ChorusModule::init plugs them
   (createMonoModControl applies the exponential scale) and kValueOne into each delay's wet input.

   Control rate: everything above is read at the start of each 64-sample block counted from the stream start; the
   delays ramp wet, dry, feedback, period and filter across the block and the module ramps its own wet and dry, as
   Vital does across a 64-sample process() call. Pairs switched off keep their state, as in Vital (getNextNumVoicePairs
   calls a reset that the Delay does not implement). The state after init is Vital's after construction: LFO phase 0,
   the chorus's wet and dry gains 0 (the first block fades in from silence), each delay at its construction state
   (frequency 2 Hz, period 100 samples), so the delay times sweep in with the 20 ms half-life over roughly the first
   0.15 s. A reset is what Vital's ChorusModule::enable(true) does: every delay's hardReset, and the wet and dry gains
   restart from 0 (a 64-sample fade-in); the LFO and the period glides keep running. Vital's enable also processes one
   sample first, which the port leaves out.
   Sample rate: ChorusModule never passes the host rate to its delays (idle processors, which
   ProcessorRouter::setSampleRate skips; the module has no setSampleRate override, unlike DelayModule), so in Vital
   they compute periods for 44,100 Hz times the oversampling, and at 48 kHz every delay time is 0.919 of its value.
   The port runs them at the true rate, as the phaser port does with its filter; the oracle sets the delays' rate to
   the recording's, which is what makes the recordings comparable. VERIFIED: the code path (processor_router.cpp
   setSampleRate iterates local_order_ only; addIdleProcessor does not add to it) and a probe on 2026-12-04 that built a
   ProcessorRouter with an idle MultiDelay, set the router to 48,000 Hz and read 44,100 from the delay.
   Memory: Vital's 4 delays of 15,361 samples (kMaxChorusDelay * kMaxSampleRate + 1) per lane, rounded to 16,384: 2 MiB
   in all at any rate. The longest delay, 0.02 s + 1.5 * 0.03 s = 65 ms, fits up to 252 kHz; above that the period
   clamps at 16,381 samples.

   VERIFIED: per tests/effects/chorus.test.ts, the port equals Vital's MultiDelays driven as ChorusModule drives them
   (tools/vital-oracle/cases/effects_composites.cpp) bit for bit on noise, a sine and a burst, with voice-pair changes
   and a reset. With one pair, no feedback and clicks across one 0.25 Hz LFO cycle (modDepth 0.25, delays 1 and 10
   ms), a sine fit of each lane's echo delay gives centers 409.19 and 841.26 samples (409 and 841 expected),
   amplitudes 179.8 (180), a residual of 0.3 samples (30 to 42 for a fit at 0.2 or 0.3 Hz), a lag of 0.046 rad (the
   20 ms glide), the right lane a quarter cycle ahead and the second voice half a cycle off within 3.1e-4 rad. */
#ifndef DAP_CHORUS_H
#define DAP_CHORUS_H

#include "delay.h"

enum {
  DAP_CHORUS_WET = 0,           /* 0 to 1 */
  DAP_CHORUS_FREQUENCY = 1,     /* Hz */
  DAP_CHORUS_FEEDBACK = 2,      /* -0.95 to 0.95 */
  DAP_CHORUS_FILTER_CUTOFF = 3, /* MIDI note */
  DAP_CHORUS_FILTER_SPREAD = 4, /* 0 to 1 */
  DAP_CHORUS_VOICES = 5,        /* voice pairs, 1 to 4 */
  DAP_CHORUS_MOD_DEPTH = 6,     /* 0 to 1 */
  DAP_CHORUS_DELAY_1 = 7,       /* s */
  DAP_CHORUS_DELAY_2 = 8,       /* s */
  DAP_CHORUS_PARAMS = 9
};
#define DAP_CHORUS_PAIRS 4u
#define DAP_CHORUS_DELAY_SAMPLES 15361 /* kMaxChorusDelay * kMaxSampleRate + 1, whatever the rate */
#define DAP_CHORUS_MIN_DELAY 0.0009765625f /* 2^-10 s */
#define DAP_CHORUS_MAX_DELAY 0.02f         /* 2^-5.64386 s */

typedef struct {
  float wet, frequency, feedback, filter_cutoff, filter_spread, mod_depth, delay_1, delay_2;
  uint32_t voices;
} dap_chorus_params;

typedef struct {
  float sample_rate;
  dap_chorus_params next; /* set since the last block boundary */
  float phase;            /* the LFO, cycles in [0, 1) */
  float wet, dry;         /* ChorusModule's wet_ and dry_: the latest block's targets */
  float cur_wet, cur_dry, d_wet, d_dry;
  uint32_t voices; /* pairs running in this block */
  uint32_t block;  /* samples into the current 64-sample block */
  dap_multi_delay delays[DAP_CHORUS_PAIRS];
} dap_chorus;

/* Floats of caller memory dap_chorus_init needs. */
DAP_INLINE uint32_t dap_chorus_floats(void) {
  return DAP_CHORUS_PAIRS * dap_multi_delay_floats(DAP_CHORUS_DELAY_SAMPLES, DAP_MULTI_DELAY_LANES);
}

DAP_INLINE void dap_chorus_set(dap_chorus *c, uint32_t param, float value) {
  dap_chorus_params *n = &c->next;
  switch (param) {
    case DAP_CHORUS_WET: n->wet = dap_clamp(value, 0.0f, 1.0f); break;
    case DAP_CHORUS_FREQUENCY: n->frequency = dap_clamp(value, 0.015625f, 8.0f); break;
    case DAP_CHORUS_FEEDBACK: n->feedback = dap_clamp(value, -0.95f, 0.95f); break;
    case DAP_CHORUS_FILTER_CUTOFF: n->filter_cutoff = dap_clamp(value, 8.0f, 136.0f); break;
    case DAP_CHORUS_FILTER_SPREAD: n->filter_spread = dap_clamp(value, 0.0f, 1.0f); break;
    case DAP_CHORUS_VOICES: n->voices = (uint32_t)(dap_clamp(value, 1.0f, (float)DAP_CHORUS_PAIRS) + 0.5f); break;
    case DAP_CHORUS_MOD_DEPTH: n->mod_depth = dap_clamp(value, 0.0f, 1.0f); break;
    case DAP_CHORUS_DELAY_1: n->delay_1 = dap_clamp(value, DAP_CHORUS_MIN_DELAY, DAP_CHORUS_MAX_DELAY); break;
    case DAP_CHORUS_DELAY_2: n->delay_2 = dap_clamp(value, DAP_CHORUS_MIN_DELAY, DAP_CHORUS_MAX_DELAY); break;
    default: break;
  }
}

/* ChorusModule::enable(true) without its one-sample process: the gains restart from 0, the delays hardReset. */
DAP_INLINE void dap_chorus_reset(dap_chorus *c) {
  c->wet = c->dry = 0.0f;
  for (uint32_t i = 0; i < DAP_CHORUS_PAIRS; ++i) dap_multi_delay_reset(&c->delays[i]);
}

/* mem: dap_chorus_floats() floats. */
DAP_INLINE void dap_chorus_init(dap_chorus *c, float sample_rate, float *mem) {
  *c = (dap_chorus){ .sample_rate = sample_rate };
  c->next = (dap_chorus_params){ .wet = 0.5f, .frequency = 0.125f, .feedback = 0.4f, .filter_cutoff = 60.0f,
                                 .filter_spread = 1.0f, .mod_depth = 0.5f, .delay_1 = 0.001953125f,
                                 .delay_2 = 0.0078125f, .voices = DAP_CHORUS_PAIRS };
  uint32_t floats = dap_multi_delay_floats(DAP_CHORUS_DELAY_SAMPLES, DAP_MULTI_DELAY_LANES);
  for (uint32_t i = 0; i < DAP_CHORUS_PAIRS; ++i)
    dap_multi_delay_init(&c->delays[i], sample_rate, mem + i * floats, DAP_CHORUS_DELAY_SAMPLES, DAP_MULTI_DELAY_LANES,
                         DAP_MULTI_DELAY_FILTERED);
}

/* The block prologue of ChorusModule::processWithInput, with the parameters latched now. */
DAP_INLINE void dap_chorus_begin(dap_chorus *c) {
  static const float right_offset[4] = { 0.0f, 0.25f, 0.0f, 0.25f }, voice_offset[4] = { 0.0f, 0.0f, 0.5f, 0.5f };
  const dap_chorus_params *n = &c->next;
  float delta_phase = (n->frequency * (float)DAP_DELAY_BLOCK) * (1.0f / c->sample_rate);
  c->phase = dap_lib_mod(c->phase + delta_phase);

  uint32_t voices = n->voices;
  c->voices = voices;
  const float delay_time[4] = { n->delay_1, n->delay_1, n->delay_2, n->delay_2 };
  float average_delay = (n->delay_1 + n->delay_2) * 0.5f;
  float mod_depth = n->mod_depth * 0.03f; /* kMaxChorusModulation */
  for (uint32_t i = 0; i < voices; ++i) {
    float pair_offset = (float)i * 0.25f / (float)voices;
    float delay_t = i > 0 ? (float)i / ((float)voices - 1.0f) : 0.0f;
    float frequency[4];
    for (int l = 0; l < 4; ++l) {
      float phase = c->phase + right_offset[l] + voice_offset[l] + pair_offset;
      float mod = dap_lib_sin(phase * DAP_LIB_PI * 2.0f) * 0.5f + 1.0f;
      float delay = mod * mod_depth + dap_lib_interpolate(delay_time[l], average_delay, delay_t);
      frequency[l] = 1.0f / dap_lib_max(0.00001f, delay);
    }
    dap_multi_delay_begin(&c->delays[i], frequency, 1.0f, n->feedback, n->filter_cutoff, n->filter_spread);
  }

  const float tick_increment = 1.0f / (float)DAP_DELAY_BLOCK;
  c->cur_wet = c->wet;
  c->cur_dry = c->dry;
  float wet_value = dap_lib_clamp(n->wet, 0.0f, 1.0f);
  c->wet = dap_lib_f_equal_power_fade(wet_value);
  c->dry = dap_lib_f_equal_power_fade_inverse(wet_value);
  c->d_wet = (c->wet - c->cur_wet) * tick_increment;
  c->d_dry = (c->dry - c->cur_dry) * tick_increment;
}

DAP_INLINE void dap_chorus_tick(dap_chorus *c, float in_l, float in_r, float *out_l, float *out_r) {
  if (c->block == 0) dap_chorus_begin(c);
  const float in[4] = { in_l, in_r, in_l, in_r };
  float sum_l = 0.0f, sum_r = 0.0f;
  for (uint32_t i = 0; i < c->voices; ++i) {
    float y[4];
    dap_multi_delay_tick(&c->delays[i], in, y);
    sum_l += y[0] * 0.5f + y[2] * 0.5f; /* sample_out + swapVoices(sample_out), left lane */
    sum_r += y[1] * 0.5f + y[3] * 0.5f;
  }
  c->cur_dry += c->d_dry;
  c->cur_wet += c->d_wet;
  *out_l = c->cur_dry * in_l + c->cur_wet * sum_l;
  *out_r = c->cur_dry * in_r + c->cur_wet * sum_r;
  if (++c->block == DAP_DELAY_BLOCK) {
    for (uint32_t i = 0; i < c->voices; ++i) dap_multi_delay_end(&c->delays[i]);
    c->block = 0;
  }
}

#ifdef __wasm_simd128__
/* The vector path: each voice pair's four lanes in one f32x4 (dap_multi_delay4 in effects/delay.h), for the samples of
   one 64-sample block from `block` on. Lane l of pair i computes what dap_chorus_tick computes for delays[i] lane l,
   and the sum over the pairs keeps the scalar order: sum + (y0 / 2 + y2 / 2), pair after pair.
   VERIFIED: per scripts/ab.mjs against main's scalar build, 2026-12-04, Apple M5 Max, 20 rounds of 1 s after 20 s of
   warm-up, median ns per sample, stereo, four pairs, Node 26.13.1 81.1 -> 21.8 (x0.27), Bun 1.4.3 79.7 -> 21.8
   (x0.27), with identical output; the lane padding of delay.h alone gives x0.68 / x0.66 of that. Computing the band
   filter's targets once per block for all pairs instead of per pair (two powf and two tanf each) measured x0.98 /
   x1.00 on top and was left out. The module grows from 14.3 to 16.0 KB. */
DAP_INLINE void dap_chorus4_run(dap_chorus *c, const float *in_l, const float *in_r, float *out_l, float *out_r,
                                uint32_t frames) {
  dap_multi_delay4 v[DAP_CHORUS_PAIRS];
  uint32_t voices = c->voices;
  for (uint32_t i = 0; i < voices; ++i) dap_multi_delay4_load(&v[i], &c->delays[i]);
  for (uint32_t j = 0; j < frames; ++j) {
    dap_f32x4 in = dap_lib4_make(in_l[j], in_r[j], in_l[j], in_r[j]);
    dap_f32x4 sum = dap_lib4_splat(0.0f);
    for (uint32_t i = 0; i < voices; ++i) {
      dap_f32x4 half = dap_multi_delay4_tick(&c->delays[i], &v[i], in, DAP_MULTI_DELAY_LANES, 1) * 0.5f;
      sum += half + __builtin_shufflevector(half, half, 2, 3, 0, 1);
    }
    c->cur_dry += c->d_dry;
    c->cur_wet += c->d_wet;
    out_l[j] = c->cur_dry * in_l[j] + c->cur_wet * dap_lib4_lane(sum, 0);
    out_r[j] = c->cur_dry * in_r[j] + c->cur_wet * dap_lib4_lane(sum, 1);
  }
  for (uint32_t i = 0; i < voices; ++i) dap_multi_delay4_store(&v[i], &c->delays[i]);
}
#endif

DAP_INLINE void dap_chorus_process(dap_chorus *c, const float *in_l, const float *in_r, float *out_l, float *out_r,
                                   uint32_t frames) {
#ifdef __wasm_simd128__
  for (uint32_t i = 0; i < frames;) {
    if (c->block == 0) dap_chorus_begin(c);
    uint32_t n = frames - i < DAP_DELAY_BLOCK - c->block ? frames - i : DAP_DELAY_BLOCK - c->block;
    dap_chorus4_run(c, in_l + i, in_r + i, out_l + i, out_r + i, n);
    i += n;
    c->block += n;
    if (c->block == DAP_DELAY_BLOCK) {
      for (uint32_t p = 0; p < c->voices; ++p) dap_multi_delay_end(&c->delays[p]);
      c->block = 0;
    }
  }
#else
  for (uint32_t i = 0; i < frames; i++) dap_chorus_tick(c, in_l[i], in_r[i], &out_l[i], &out_r[i]);
#endif
}

#endif
