/* Stereo flanger, ported from Vital (vendor/vital/src/synthesis/modules/flanger_module.cpp and flanger_module.h,
   FlangerModule, Copyright 2013-2019 Matt Tytel, GPL-3.0-or-later). A short delay swept by a triangle LFO, mixed with
   the input: Vital's StereoDelay in its clamped unfiltered style (the written sum of input and feedback passes
   futils::hardTanh, no filter), here dap_multi_delay with two lanes (effects/delay.h), because the two channels' delays
   differ and dap_delay takes one frequency for both channels in that style.

   Per 64-sample block, as FlangerModule::processWithInput computes it: the LFO phase advances by frequency * 64 / rate
   and wraps to [0, 1); the left channel reads it at phase - phaseOffset / 2, the right at phase + phaseOffset / 2.
   With tri(p) Vital's triangleWave, |2 frac(p + 0.75) - 1| (0.5 at p = 0, 1 at p = 0.25, 0 at p = 0.75), a channel
   delays by
     (1 / f(center) - 0.5 ms) * (1 + modDepth (2 tri - 1)) + 0.5 ms,
   f(center) = 8.1758 * 2^(center / 12) Hz, and never by less than 50 us (1 / kMaxFrequency). The delay gets it as a
   frequency and glides its period there with a 20 ms half-life; the output is the delay's equal-power crossfade of
   input and delayed signal, whose feedback path is clamped by hardTanh. An echo arrives period + 1 samples after its
   input (period = rate * delay, see delay.h), so at an equal mix without feedback the output nulls the odd multiples
   of rate / (2 (period + 1)) Hz; positive feedback adds resonant peaks between the notches. Why this design: it is
   Vital's flanger, tested against Vital's own StereoDelay driven as the module drives it; the stereo phase offset
   makes the two channels' notches sweep apart.

   Parameters (Vital's flanger_* in vendor/vital/src/common/synth_parameters.cpp, converted by their value scales):
   - wet, 0 to 0.5, default 0.5 (flanger_dry_wet, linear; 0.5 is an equal mix, the deepest notches).
   - frequency, Hz, 1/32 to 4, default 4: the LFO rate (flanger_frequency -5 to 2, default 2, exponential: 2^x Hz).
     Vital's default patch syncs it instead (flanger_sync 1, flanger_tempo 4: 1/16 cycle per beat), 0.125 Hz at 120 bpm.
   - feedback, -1 to 1, default 0.5 (flanger_feedback, linear).
   - center, MIDI note 8 to 136, default 64: the delay at the LFO's midpoint is 1 / f(center) (3.04 ms at 64).
   - modDepth, 0 to 1, default 0.5 (flanger_mod_depth, linear).
   - phaseOffset, cycles 0 to 1, default 1/3 (flanger_phase_offset, linear).
   VERIFIED: the ranges and defaults above are those rows of synth_parameters.cpp; FlangerModule::init plugs them into
   the delay (wet, feedback) and its own LFO (frequency, center, modDepth, phaseOffset).

   Control rate: everything is read at the start of each 64-sample block counted from the stream start, and the delay
   ramps wet, dry, feedback and period across the block, as Vital does across a 64-sample process() call. The state
   after init is Vital's after FlangerModule::init: LFO phase 0, the delay at its construction state (frequency 2 Hz,
   period 100 samples, so the delay time sweeps in with the 20 ms half-life over roughly the first 0.15 s; wet and dry
   ramp in from 0 over the first block). A reset is FlangerModule::hardReset, the delay's hardReset: the memory is
   cleared; the LFO and the period glide keep running; it also ends a crossfade.
   Parameter changes, this port's: wet and feedback glide in two stages over 10 ms (c/lib/smooth.h's dap_smooth2,
   linearly), stepped per sample and read once per block, as in chorus.h; on 3d87fea a jump reached the output as one
   block's linear ramp and scored 12.29 (wet) and 3.37 (feedback) in tests/clicks.test.ts. A change of center or
   phaseOffset after the first block crossfades (dap_multi_delay_fade in delay.h): each channel's read goes on along
   its glide toward the targets of the old center and offset, a new read starts at the new targets, and the heard and
   fed-back read is old + g (new - old) over 10 ms, g = 3 t^2 - 2 t^3. A change during a crossfade waits for its end, so
   a knob turned slowly becomes a chain of crossfades. modDepth and the LFO rate keep Vital's glide (jumps and turns
   1.06 / 1.16 and 1.51 / 1.29 at worst; at center 8, 1.87 / 1.15 for modDepth).
   Why a crossfade for center and phaseOffset: both move the delay by up to its whole range at once, and Vital's glide
   (the frequency 20 ms half-life per block, then the period half the remaining way per block) then reads the memory far
   faster than it is written: from note 8 to 136 at depth 0 the first block moves the period from 3,699 to 1,875
   samples, 28.5 samples per sample (computed from the glide's formulas), and the jump scored 67.42 (turn 10.76); at
   full depth and 0.5 Hz a phaseOffset jump scored 8.95 and a center turn 44.87. A two-stage 10 ms glide of center in
   notes in front of Vital's still scored 16.32 / 11.00 (measured 2026-12-07): any glide short enough not to lag a knob
   moves thousands of samples of delay within milliseconds.
   Why the old reads go on along their own glide rather than hold still (as dap_delay's do): the LFO sweeps the delay
   all the time, and a held read would stop the sweep for 10 ms at every change, for as long as a knob turns. Why the
   new reads start from the old glide state scaled by the change of the clamped target periods rather than at the
   targets: the glide lags the LFO, and the scaled state keeps that lag, exactly so where the delay is proportional to
   1 / f(center); the clamped targets matter at center 136, where the period sits at its clamp of 3 samples for a
   target of 2.4: scaled by the unclamped ratio the new read landed 25% off, and the glide swept it back at up to 7
   samples per sample (computed; measured: jump 3.25 instead of 2.00).
   VERIFIED (2026-12-07, bun scripts/click-scores.ts '^flanger$', jump / turn at worst): wet 1.05 / 1.00, feedback
   1.00 / 1.00, center 2.00 / 1.13, phaseOffset 1.11 / 1.36; at full depth and 0.5 Hz center 1.30 / 1.04 and
   phaseOffset 1.00 / 1.00 (tests/effects/flanger.test.ts holds all of these below 3). At depth 0 without feedback a
   center change from 64 to 40 gives the outputs held at 64 and at 40 crossfaded by g within 4.7e-8, then the one held
   at 40 (the same test).
   Measured but not held (2026-12-07): at feedback 0.95 a frequency jump from 4 to 1.02 Hz scores 3.37, as on 3d87fea,
   because the LFO phase it leaves differs from the held renders' and the window of 12,000 samples sees a loud part of
   the cycle that the render held at 1.02 Hz reaches only after 28,000 samples (|y| 0.85, second difference 1.49e-3,
   against 0.18 and 1.5e-4 in the window). At feedback 0.95 a center jump from 136 to 8 scores 4.34 against the quiet
   chain of crossfades of its turn (3.32 against a turn of 53.58 on 3d87fea). UNKNOWN: why; with a 77 ms loop at gain
   0.95 the flanger takes about 1.5 s to settle, so neither held render is steady in the window, and a reset at the jump
   gave a larger peak still (3.36e-1 against 7.58e-2), so it does not isolate the memory's old content.
   Sample rate: FlangerModule never passes the host rate to its delay (an idle processor, which
   ProcessorRouter::setSampleRate skips; no setSampleRate override, unlike DelayModule), so in Vital it computes periods
   for 44,100 Hz times the oversampling, and at 48 kHz its notches sit 48,000 / 44,100 higher. The port runs it at the
   true rate, as the phaser port does; the oracle sets the delay's rate to the recording's (see chorus.h for the probe).
   Memory: Vital's 40,000 samples (kMaxSamples) per channel, rounded to 65,536: 1 MiB at any rate; the longest
   delay, center 8 at full depth, is 0.154 s, which fits up to 426 kHz; above that the period clamps at 65,533
   samples.

   VERIFIED: per tests/effects/flanger.test.ts, the port equals Vital's StereoDelay driven as FlangerModule drives it
   (tools/vital-oracle/cases/effects_composites.cpp) bit for bit on noise, a sweep up to feedback 1 and a burst with a
   reset. At depth 0, note 64 (P = 145.62 samples) and an equal mix without feedback, the output nulls 163.69, 491.07
   and 818.45 Hz, the odd multiples of rate / (2 (P + 1)), to the test's 1e-4 search grid and below 2e-5 (1.416
   between the notches; P alone would put them 0.69% higher); feedback 0.5 peaks at 2.124 on the multiples of
   rate / (P + 1). At full depth and 1/32 Hz the delay reaches 268 and 25 samples (268.24 and 25 expected) at 7.98 s
   and 24.0 s, phases 1/4 and 3/4. The noise and sweep cases change wet, feedback and center, so they replay through a
   build with DAP_DELAY_VITAL_CHANGES 1 (Vital's steps and glides); the burst also through the shipped module.
   VERIFIED (2026-12-07): this build renders bit for bit what 3d87fea renders with no events (Object.is per sample,
   stereo noise at 0.7 with a 0.25 s tail, 3 s): at the defaults and with each parameter held at 0, 25, 75 and 100% of
   its range, 25 renders, 7.8 million samples, through 3d87fea's wasm/effects/flanger.wasm (render() with the spec's
   wasm overridden).
   VERIFIED (scripts/ab.mjs against 3d87fea's build, 2026-12-07, Apple M5 Max under other agents' load (load average 8
   to 15), 40 interleaved rounds of 1 s, median ns per sample, stereo noise, no events, Node 26.13.1 / Bun 1.4.3):
   3.91 -> 4.03 / 4.18 -> 4.25 (x1.03 / x1.02; an earlier run of 20 rounds gave x0.99 / x0.99, so within the noise).
   A crossfade's blocks run the scalar path, which computes the same bits (tests/effects/delay_simd.test.ts); the module
   grows from 11.8 to 18.2 KB with it.
   UNKNOWN: the cost while a crossfade runs; the scalar path measured 1.5 times the vector one on 2026-12-04. */
#ifndef DAP_FLANGER_H
#define DAP_FLANGER_H

#include "delay.h"

enum {
  DAP_FLANGER_WET = 0,          /* 0 to 0.5 */
  DAP_FLANGER_FREQUENCY = 1,    /* Hz */
  DAP_FLANGER_FEEDBACK = 2,     /* -1 to 1 */
  DAP_FLANGER_CENTER = 3,       /* MIDI note */
  DAP_FLANGER_MOD_DEPTH = 4,    /* 0 to 1 */
  DAP_FLANGER_PHASE_OFFSET = 5, /* cycles */
  DAP_FLANGER_PARAMS = 6
};
#define DAP_FLANGER_DELAY_SAMPLES 40000 /* FlangerModule's kMaxSamples, whatever the rate */

typedef struct {
  float frequency, center, mod_depth, phase_offset;
} dap_flanger_params;

typedef struct {
  float sample_rate;
  dap_flanger_params next; /* set since the last block boundary */
  dap_smooth2 wet, feedback; /* two-stage glides, read once per block */
  float phase;             /* the LFO, cycles in [0, 1) */
  /* The center and phase offset the delay's reads follow and, while a crossfade runs, those they leave; whether a block
     has begun. */
  float center, phase_offset, old_center, old_phase_offset;
  int started;
  uint32_t block; /* samples into the current 64-sample block */
  dap_multi_delay delay;
} dap_flanger;

/* Floats of caller memory dap_flanger_init needs. */
DAP_INLINE uint32_t dap_flanger_floats(void) { return dap_multi_delay_floats(DAP_FLANGER_DELAY_SAMPLES, 2u); }

DAP_INLINE void dap_flanger_set(dap_flanger *f, uint32_t param, float value) {
  dap_flanger_params *n = &f->next;
  switch (param) {
    case DAP_FLANGER_WET: dap_smooth2_set(&f->wet, dap_clamp(value, 0.0f, 0.5f)); break;
    case DAP_FLANGER_FREQUENCY: n->frequency = dap_clamp(value, 0.03125f, 4.0f); break;
    case DAP_FLANGER_FEEDBACK: dap_smooth2_set(&f->feedback, dap_clamp(value, -1.0f, 1.0f)); break;
    case DAP_FLANGER_CENTER: n->center = dap_clamp(value, 8.0f, 136.0f); break;
    case DAP_FLANGER_MOD_DEPTH: n->mod_depth = dap_clamp(value, 0.0f, 1.0f); break;
    case DAP_FLANGER_PHASE_OFFSET: n->phase_offset = dap_clamp(value, 0.0f, 1.0f); break;
    default: break;
  }
}

/* FlangerModule::hardReset; it also ends a crossfade and lets the glides take what is set next at once. */
DAP_INLINE void dap_flanger_reset(dap_flanger *f) {
  dap_multi_delay_reset(&f->delay);
  dap_smooth2_reset(&f->wet);
  dap_smooth2_reset(&f->feedback);
}

/* mem: dap_flanger_floats() floats. */
DAP_INLINE void dap_flanger_init(dap_flanger *f, float sample_rate, float *mem) {
  *f = (dap_flanger){ .sample_rate = sample_rate };
  f->next = (dap_flanger_params){ .frequency = 4.0f, .center = 64.0f, .mod_depth = 0.5f, .phase_offset = 0.33333333f };
  float a = dap_smooth_coefficient2(DAP_DELAY_GLIDE_SECONDS, sample_rate);
  dap_smooth2_init(&f->wet, 0.5f, a, 1e-6f);
  dap_smooth2_init(&f->feedback, 0.5f, a, 1e-6f);
  dap_multi_delay_init(&f->delay, sample_rate, mem, DAP_FLANGER_DELAY_SAMPLES, 2u, DAP_MULTI_DELAY_CLAMPED_UNFILTERED);
}

/* utils::triangleWave: |2 frac(t + 0.75) - 1|. */
DAP_INLINE float dap_flanger_triangle(float t) { return fabsf(dap_lib_mul_add(-1.0f, dap_lib_mod(t + 0.75f), 2.0f)); }

/* The delay's frequency targets of both channels at the LFO phase `phase` for a center note, depth and phase offset. */
DAP_INLINE void dap_flanger_frequencies(float phase, float center, float mod_depth, float phase_offset,
                                        float *frequency) {
  float phase_left = phase - phase_offset / 2.0f;
  float phase_total[2] = { phase_left + 0.0f, phase_left + phase_offset }; /* right_offset: kRightMask */
  float center_delay = 1.0f / dap_lib_midi_note_to_frequency(center);
  for (int c = 0; c < 2; ++c) {
    float mod = mod_depth * (dap_flanger_triangle(phase_total[c]) * 2.0f - 1.0f) + 1.0f;
    float delay = (center_delay - 0.0005f) * mod + 0.0005f; /* kModulationDelayBuffer */
    frequency[c] = 1.0f / dap_lib_max(delay, 1.0f / 20000.0f); /* kMaxFrequency */
  }
}

/* The block prologue of FlangerModule::processWithInput, with the parameters latched now. A center or phase offset
   changed after the first block crossfades (dap_multi_delay_fade); one changed during a crossfade waits for its end. */
DAP_INLINE void dap_flanger_begin(dap_flanger *f) {
  const dap_flanger_params *n = &f->next;
  float wet = dap_delay_glide_block(&f->wet), feedback = dap_delay_glide_block(&f->feedback);
  float delta_phase = (n->frequency * (float)DAP_DELAY_BLOCK) / f->sample_rate;
  f->phase = dap_lib_mod(f->phase + delta_phase);
  float frequency[2], old_frequency[2];
  int fading = f->delay.fade != 0;
  if (!f->started) { /* set before the first block: Vital's glide from its initial 2 Hz */
    f->center = n->center;
    f->phase_offset = n->phase_offset;
    f->started = 1;
  } else if (DAP_DELAY_VITAL_CHANGES) { /* Vital's glide */
    f->center = n->center;
    f->phase_offset = n->phase_offset;
  } else if (!fading && (n->center != f->center || n->phase_offset != f->phase_offset)) {
    f->old_center = f->center;
    f->old_phase_offset = f->phase_offset;
    f->center = n->center;
    f->phase_offset = n->phase_offset;
    dap_flanger_frequencies(f->phase, f->old_center, n->mod_depth, f->old_phase_offset, old_frequency);
    dap_flanger_frequencies(f->phase, f->center, n->mod_depth, f->phase_offset, frequency);
    dap_multi_delay_fade(&f->delay, old_frequency, frequency);
    fading = 1;
  }
  dap_flanger_frequencies(f->phase, f->center, n->mod_depth, f->phase_offset, frequency);
  dap_multi_delay_begin(&f->delay, frequency, wet, feedback, 0.0f, 0.0f);
  if (fading) {
    dap_flanger_frequencies(f->phase, f->old_center, n->mod_depth, f->old_phase_offset, old_frequency);
    dap_multi_delay_begin_old(&f->delay, old_frequency);
  }
}

DAP_INLINE void dap_flanger_tick(dap_flanger *f, float in_l, float in_r, float *out_l, float *out_r) {
  if (f->block == 0) dap_flanger_begin(f);
  const float in[2] = { in_l, in_r };
  float y[2];
  if (f->delay.fade) dap_multi_delay_tick_fade(&f->delay, in, y);
  else dap_multi_delay_tick(&f->delay, in, y);
  *out_l = y[0];
  *out_r = y[1];
  if (++f->block == DAP_DELAY_BLOCK) f->block = 0; /* no filter states to flush in this style */
}

/* A crossfade's samples, through the scalar path, which computes what the vector path computes. Not inlined, as
   dap_delay_fade_run in delay.h. */
static inline __attribute__((noinline)) void dap_flanger_fade_run(dap_flanger *f, const float *in_l, const float *in_r,
                                                                   float *out_l, float *out_r, uint32_t frames) {
  for (uint32_t j = 0; j < frames; ++j) {
    const float in[2] = { in_l[j], in_r[j] };
    float y[2];
    dap_multi_delay_tick_fade(&f->delay, in, y);
    out_l[j] = y[0];
    out_r[j] = y[1];
  }
}

DAP_INLINE void dap_flanger_process(dap_flanger *f, const float *in_l, const float *in_r, float *out_l, float *out_r,
                                    uint32_t frames) {
#ifdef __wasm_simd128__
  /* The vector path: left and right in lanes 0 and 1 of one f32x4 (dap_multi_delay4 in effects/delay.h), one 64-sample
     block's samples at a time; lanes 2 and 3 compute values nobody reads. A crossfade's blocks take the scalar path.
     VERIFIED: per scripts/ab.mjs against main's scalar build, 2026-12-04, Apple M5 Max, 20 rounds of 1 s after 20 s of
     warm-up, median ns per sample, stereo, Node 26.13.1 5.53 -> 3.68 (x0.67), Bun 1.4.3 5.09 -> 3.79 (x0.74), with
     identical output. The module grows from 10.9 to 11.8 KB. */
  for (uint32_t i = 0; i < frames;) {
    if (f->block == 0) dap_flanger_begin(f);
    uint32_t n = frames - i < DAP_DELAY_BLOCK - f->block ? frames - i : DAP_DELAY_BLOCK - f->block;
    if (f->delay.fade) {
      dap_flanger_fade_run(f, in_l + i, in_r + i, out_l + i, out_r + i, n);
    } else {
      dap_multi_delay4 v;
      dap_multi_delay4_load(&v, &f->delay);
      for (uint32_t j = i; j < i + n; ++j) {
        dap_f32x4 y = dap_multi_delay4_tick(&f->delay, &v, dap_lib4_make(in_l[j], in_r[j], in_l[j], in_r[j]), 2u, 0);
        out_l[j] = dap_lib4_lane(y, 0);
        out_r[j] = dap_lib4_lane(y, 1);
      }
      dap_multi_delay4_store(&v, &f->delay);
    }
    i += n;
    f->block = (f->block + n) % DAP_DELAY_BLOCK;
  }
#else
  for (uint32_t i = 0; i < frames; i++) dap_flanger_tick(f, in_l[i], in_r[i], &out_l[i], &out_r[i]);
#endif
}

#endif
