/* Phaser effect, ported from Vital (vendor/vital/src/synthesis/effects/phaser.cpp and phaser.h, Phaser, Copyright
   2013-2019 Matt Tytel, GPL-3.0-or-later): Vital's phaser filter (c/filters/phaser_filter.h, clean mode) per channel,
   its cutoff swept by an internal triangle LFO, then crossfaded with the dry signal. Stereo in, stereo out: the LFO
   phase of the right channel runs behind the left by `phaseOffset` of a cycle, the left one ahead by the same amount.

   The LFO, as Vital has it: a 32-bit phase advances by rate * 64 / rate_hz of a cycle per 64-sample block and holds
   within a block; only the stereo offset and the depth ramp per sample. The phase plus the channel's offset folds into
   a triangle (phases at or above 2^31 are negated), so the modulation runs -1 to 1 and the cutoff is
   center + modulation * depth semitones. The phaser filter reads that cutoff on every sample. Why a stepped integer
   phase: wrap-around is free in unsigned arithmetic and the triangle is one compare and one negation; a per-sample
   sine LFO would cost a polynomial per sample for a sweep that the ear cannot tell from 750 steps per second. At rates
   up to 20 Hz the phase steps at most 1/37 of a cycle per block at 48 kHz.

   Parameters, in Vital's input order and units: mix 0 to 1 (dry to wet, linear crossfade); rate in Hz; feedback 0 to 1
   (the filter's resonance); center in MIDI notes (Hz = 8.1758 * 2^(note / 12)); modDepth in semitones (the sweep is
   center +- modDepth); phaseOffset 0 to 1 (stereo LFO offset, in half cycles: 0.5 puts the channels a quarter cycle
   apart each way); blend 0 to 2 (the filter's pass blend: one, three or five peaks).
   VERIFIED: the ranges and defaults are Vital's phaser parameters in vendor/vital/src/common/synth_parameters.cpp,
   which PhaserModule passes on unscaled (all linear but the rate): phaser_dry_wet 0 to 1, default 1; phaser_feedback 0
   to 1, default 0.5; phaser_center 8 to 136 notes, default 80; phaser_mod_depth 0 to 48 semitones, default 24;
   phaser_phase_offset 0 to 1, default 0.33333333; phaser_blend 0 to 2, default 1. The rate is phaser_frequency, -5 to
   2, default -3, exponential: ExponentialScale clamps it and computes 2^x Hz, so 1/32 to 4 Hz, default 0.125 Hz
   (futils::pow gives 0.12499994). The rate range stays 0 to 20 Hz, explicitly: Vital's phaser reaches its rate through
   a TempoChooser whose synced rates (phaser_tempo 0 to 10, up to 4 cycles per beat) run from 0 (freeze) to 20 Hz at the
   300 bpm top of beats_per_minute; the port has no tempo sync, so `rate` stands for both. (Vital's default patch syncs,
   phaser_sync 1: phaser_tempo 3, 1/32 cycle per beat, is 0.0625 Hz at 120 bpm.)
   Vital ramps mix, depth and offset across each process() call; the port does that per 64-sample block counted from the
   stream start, with parameters latched at the block's start, so a change takes effect at the next 64-sample boundary.
   A reset is Vital's hardReset: it clears the filters and makes the depth and offset jump to their parameters; the LFO
   phase runs on; the glides below end at their targets.

   Glides. VERIFIED: PhaserModule creates phaser_center as an audio-rate smoothed control
   (vendor/vital/src/synthesis/modules/phaser_module.cpp:40, createMonoModControl(name, true, true)), a SmoothValue that
   fills a buffer per sample with a one-pole toward the target in MIDI notes, decay exp(-2 pi 5 Hz / rate)
   (utilities/smooth_value.cpp:34), which Phaser adds to the LFO per sample (phaser.cpp:78, center_buffer[i]). The port
   puts that smoother in front: c/lib/smooth.h's dap_smooth with DAP_SMOOTH_VITAL, stepped per sample of each block as
   the block begins, with the block's latched center as its target. The other controls are plain in Vital (lines 35 to
   43 create them without smoothing): mix, depth and offset ramp across one call, and the filter ramps resonance and
   blend, which alone clicked: tests/click.ts scored jumps to 25% and 75% of the range at mix 8.9 and 3.9, phaseOffset
   5.3 (75%), blend 14.0 and 8.9, and center 7.2 and 12.6. The port glides mix, phaseOffset, feedback, modDepth and
   blend in front of those ramps with the two-stage glide of the Vital filters (c/lib/vital_filter.h: dap_smooth2's law,
   stepped one 64-sample block at a time), so each block's ramp runs to the next point of the glide. Time constants: 10
   ms (DAP_PHASER_GLIDE, DAP_SMOOTH_SECONDS) for mix, phaseOffset, feedback and modDepth; 20 ms (DAP_PHASER_BLEND_GLIDE)
   for blend, whose tap weights bend at blend 1 (peak1 and peak5 clamp there), where a glide from one end to the other
   runs fastest. VERIFIED (2026-12-06, tests/click.ts' jumpScores, the worst jump and turn of tests/clicks.test.ts' six
   changes; 3d87fea, which glided with one-poles stepped per block and left modDepth to Vital's ramp, -> now): mix 2.95,
   1.00 -> 1.44, 1.01; feedback 1.10, 1.00 -> 1.38, 1.00; blend 3.62, 1.02 -> 1.34, 1.01 (3.96 with a 10 ms two-stage
   glide, its largest second difference where the glide crosses blend 1, 393 samples in); modDepth 6.20, 5.37 -> 1.27,
   5.37; phaseOffset 1.60, 6.64 -> 1.91, 6.63; center 1.29, 6.67 and rate 1.04, 1.07 as before. A one-pole starts at its
   steepest slope, which left the jumps' corners (mix 2.95, blend 3.62), and modDepth's ramp alone bent by the whole
   jump at both ends of its block (6.20).
   The turns of center, modDepth and phaseOffset stay at 5.4 to 6.7, their jumps below 2. At the defaults the right
   channel holds the 220 Hz test tone near a notch (0.14, the left 0.26), and each of the three moves the right
   channel's cutoff, so the notch leaves the tone, which rises to 0.6 to 0.8 whether the knob jumps or turns. VERIFIED
   (2026-12-06, the probe tmp/sweep.ts of the c-vfilt worktree): jump and turn peak alike (center 7.4e-4 and 7.5e-4,
   modDepth 7.2e-4 and 7.5e-4, phaseOffset 7.7e-4 and 7.5e-4), their second differences 1.1 to 1.6 times a pure 220 Hz
   sine's at that level: no click, a notch sweep, loud either way, so tests/clicks.test.ts keeps them bounded.
   How this deviates from Vital during a change: Vital ramps mix, depth, offset, feedback and blend to the new value
   within one block; the port moves 59% of the way in 10 ms (blend 20 ms) and 99.9% in 46 ms (92 ms). Why one step per
   block rather than per sample: the phaser reads these values once per block and ramps them itself, so a per-block
   target is all a per-sample glide could change. A value set before the first sample, or right after a reset, applies
   at once.
   VERIFIED: tests/effects/phaser.test.ts holds every parameter's jumps below 3 and the turns of mix, rate, feedback and
   blend (jumpTests of tests/filters/clicks.ts), and the mix's glide within 1e-5 of the model of two-stage points joined
   by each block's ramp. Vital's recordings feed the phaser unsmoothed, so the fixture tests replay them through a build
   with the glides set to 0 (DAP_PHASER_GLIDE, DAP_PHASER_BLEND_GLIDE, DAP_PHASER_CENTER_GLIDE), where a change jumps at
   the next block as before; the reset case, without parameter changes, also through the shipped module.
   VERIFIED (2026-12-06): with no events this build renders bit for bit what 3d87fea renders: the defaults and every
   parameter held at four non-default values, stereo noise, 6,000 frames (Object.is per sample, 29 renders).
   VERIFIED (2026-12-06, scripts/ab.mjs against 3d87fea's build under other agents' load, 40 interleaved rounds of 1 s
   of audio, stereo, two runs, Node 26.13.1 / Bun 1.4.3): 26.98 -> 27.45 and 27.58 -> 27.43 / 28.57 -> 28.89 and 27.11
   -> 27.04 ns per sample (x0.99 to x1.02, a copy of 3d87fea's build x1.00 to x1.01): the glides still run once per
   block.
   VERIFIED (2026-12-06): this build renders bit for bit what 5c848f2 renders at the defaults and with each parameter
   held at 25% and 75% of its range, stereo noise at 0.7 with a 0.25 s tail, 1,800,000 samples, through 5c848f2's
   wasm/effects/phaser.wasm (render() with the spec's wasm overridden).
   VERIFIED (scripts/ab.mjs against 5c848f2's build, 2026-12-06, Apple M5 Max under other agents' load (load average 8
   to 13), 20 rounds of 1 s after 20 s of warm-up, median ns per sample, stereo noise, no events, Node 26.13.1 / Bun
   1.4.3): 26.04 -> 26.33 / 25.75 -> 26.18 (x1.01 / x1.02): the glides run once per block, the center's
   64 points of a block in one pass.

   Deviations from Vital, both deliberate. Vital's phaser never passes its sample rate on to its filter (an idle
   processor, which ProcessorRouter::setSampleRate skips), so at any host rate the filter places its cutoff as if the
   rate were 44,100 Hz. VERIFIED: a probe on 2026-12-04 built Vital's Phaser at 48,000 Hz and read 44,100 from its
   filter. The port uses the true rate, so `center` means the note it names; the oracle records Vital with the filter's
   rate set the same way. Vital's second output (the cutoff for its display) and its host-time sync (correctToTime) are
   not ported.
   One quirk is kept: a phase of exactly 2^31 folds to the most negative integer, so the modulation reads -3 there,
   not 1; with `phaseOffset` 1 and the LFO at phase 0 the right channel sits there.
   VERIFIED: per tests/effects/phaser.test.ts, the port equals Vital's output bit for bit on a sweep with steps of
   mix, offset, center and feedback, and within 6.0e-7 on noise under a 12 Hz LFO, where musl's powf or tanf round
   differently from the oracle's Apple libm (the same core compiled natively equals the recording bit for bit).
   VERIFIED: per the same tests, with the LFO stopped both channels put the filter's four notches and three peaks where
   center +
   (2 phaseOffset - 1) modDepth predicts, notches below -100 dB and peaks within 0.01 dB of 0 dB; at phaseOffset 1 the
   right channel's notches sit at center - 3 modDepth. */
#ifndef DAP_PHASER_H
#define DAP_PHASER_H

#include "../filters/phaser_filter.h"
#include "../lib/smooth.h"

enum {
  DAP_PHASER_MIX = 0,          /* 0 to 1 */
  DAP_PHASER_RATE = 1,         /* Hz */
  DAP_PHASER_FEEDBACK = 2,     /* 0 to 1 */
  DAP_PHASER_CENTER = 3,       /* MIDI note */
  DAP_PHASER_MOD_DEPTH = 4,    /* semitones */
  DAP_PHASER_PHASE_OFFSET = 5, /* 0 to 1 */
  DAP_PHASER_BLEND = 6,        /* 0 to 2 */
  DAP_PHASER_PARAMS = 7
};
#define DAP_PHASER_BLOCK DAP_PHASER_FILTER_BLOCK
/* The glides in seconds: the center's is Vital's audio-rate SmoothValue, mix, phase offset and feedback take
   c/lib/smooth.h's default, the blend twice that (see the header). Test builds set all three to 0, which makes every
   change a jump at the next block, to replay Vital's recordings, whose steps reach the phaser unsmoothed. */
#ifndef DAP_PHASER_CENTER_GLIDE
#define DAP_PHASER_CENTER_GLIDE DAP_SMOOTH_VITAL
#endif
#ifndef DAP_PHASER_GLIDE
#define DAP_PHASER_GLIDE DAP_SMOOTH_SECONDS
#endif
#ifndef DAP_PHASER_BLEND_GLIDE
#define DAP_PHASER_BLEND_GLIDE (2.0f * DAP_SMOOTH_SECONDS)
#endif

typedef struct {
  float mix, rate, feedback, center, mod_depth, phase_offset, blend;
} dap_phaser_params;

typedef struct {
  float sample_rate;
  dap_phaser_params next; /* set since the last block boundary */
  dap_phaser_filter filter[2];
  float mix, mod_depth, phase_offset; /* Phaser's mix_, mod_depth_, phase_offset_: the latest block's targets */
  uint32_t lfo;                       /* Phaser's phase_: 2^32 is one cycle */
  float cur_mix, d_mix;               /* the running block's crossfade */
  float cutoff[2][DAP_PHASER_BLOCK];  /* the running block's cutoff per channel and sample, MIDI notes */
  uint32_t phase;                     /* samples into the current 64-sample block */
  dap_smooth center; /* notes, per sample */
  /* two-stage glides stepped once per block (c/lib/vital_filter.h) */
  dap_vital_glide glide, blend_glide;
  dap_smooth2 smooth_mix, smooth_phase_offset, smooth_blend, smooth_feedback, smooth_depth;
} dap_phaser;

DAP_INLINE void dap_phaser_set(dap_phaser *p, uint32_t param, float value) {
  dap_phaser_params *n = &p->next;
  switch (param) {
    case DAP_PHASER_MIX: n->mix = dap_clamp(value, 0.0f, 1.0f); break;
    case DAP_PHASER_RATE: n->rate = dap_clamp(value, 0.0f, 20.0f); break;
    case DAP_PHASER_FEEDBACK: n->feedback = dap_clamp(value, 0.0f, 1.0f); break;
    case DAP_PHASER_CENTER: n->center = dap_clamp(value, 8.0f, 136.0f); break;
    case DAP_PHASER_MOD_DEPTH: n->mod_depth = dap_clamp(value, 0.0f, 48.0f); break;
    case DAP_PHASER_PHASE_OFFSET: n->phase_offset = dap_clamp(value, 0.0f, 1.0f); break;
    case DAP_PHASER_BLEND: n->blend = dap_clamp(value, 0.0f, 2.0f); break;
    default: break;
  }
}

/* Phaser::hardReset; the glides end at their targets. */
DAP_INLINE void dap_phaser_reset(dap_phaser *p) {
  dap_phaser_filter_clear(&p->filter[0]);
  dap_phaser_filter_clear(&p->filter[1]);
  p->mod_depth = p->next.mod_depth;
  p->phase_offset = p->next.phase_offset;
  dap_smooth_reset(&p->center);
  dap_smooth2_reset(&p->smooth_mix);
  dap_smooth2_reset(&p->smooth_phase_offset);
  dap_smooth2_reset(&p->smooth_blend);
  dap_smooth2_reset(&p->smooth_feedback);
  dap_smooth2_reset(&p->smooth_depth);
}

/* lookup: a reader of a table filled by dap_phaser_filter_table, which must outlive the phaser. The state is Vital's
   after construction: mix, depth, offset and LFO phase 0, the filters' ramp targets 0. */
DAP_INLINE void dap_phaser_init(dap_phaser *p, float sample_rate, dap_lib_lookup lookup) {
  p->sample_rate = sample_rate;
  p->next = (dap_phaser_params){ .mix = 1.0f, .rate = 0.125f, .feedback = 0.5f, .center = 80.0f, .mod_depth = 24.0f,
                                 .phase_offset = 0.33333333f, .blend = 1.0f };
  dap_phaser_filter_init(&p->filter[0], sample_rate, lookup);
  dap_phaser_filter_init(&p->filter[1], sample_rate, lookup);
  p->mix = p->mod_depth = p->phase_offset = 0.0f;
  p->lfo = 0;
  p->cur_mix = p->d_mix = 0.0f;
  p->phase = 0;
  dap_smooth_init(&p->center, p->next.center, dap_smooth_coefficient(DAP_PHASER_CENTER_GLIDE, sample_rate), 1e-4f);
  p->glide = dap_vital_glide_block(DAP_PHASER_GLIDE, sample_rate);
  p->blend_glide = dap_vital_glide_block(DAP_PHASER_BLEND_GLIDE, sample_rate);
  dap_vital_glide_init(&p->smooth_mix, &p->glide, p->next.mix, 1e-6f);
  dap_vital_glide_init(&p->smooth_phase_offset, &p->glide, p->next.phase_offset, 1e-6f);
  dap_vital_glide_init(&p->smooth_blend, &p->blend_glide, p->next.blend, 1e-6f);
  dap_vital_glide_init(&p->smooth_feedback, &p->glide, p->next.feedback, 1e-6f);
  dap_vital_glide_init(&p->smooth_depth, &p->glide, p->next.mod_depth, 1e-5f);
}

/* The block prologue of Phaser::processWithInput: the cutoff buffer from the LFO, the filters' ramps, the LFO step
   and the crossfade ramp, with the parameters latched now. */
DAP_INLINE void dap_phaser_begin(dap_phaser *p) {
  const dap_phaser_params *n = &p->next;
  const float tick_inc = 1.0f / (float)DAP_PHASER_BLOCK;
  const float int_max = 2147483648.0f;   /* INT_MAX as float */
  const float uint_max = 4294967296.0f;  /* UINT_MAX as float */
  float tick_delta = n->rate * (1.0f / p->sample_rate);
  /* The smoothers: the center for each of the block's samples (as Vital's SmoothValue fills its buffer), the others
     one step to this block's target. At rest they give their targets, the parameters as set. */
  float center[DAP_PHASER_BLOCK];
  dap_smooth_set(&p->center, n->center);
  for (uint32_t i = 0; i < DAP_PHASER_BLOCK; ++i) center[i] = dap_smooth_next(&p->center);
  dap_smooth2_set(&p->smooth_mix, n->mix);
  dap_smooth2_set(&p->smooth_phase_offset, n->phase_offset);
  dap_smooth2_set(&p->smooth_blend, n->blend);
  dap_smooth2_set(&p->smooth_feedback, n->feedback);
  dap_smooth2_set(&p->smooth_depth, n->mod_depth);
  float mix = dap_vital_glide_next(&p->smooth_mix, &p->glide);
  float blend = dap_vital_glide_next(&p->smooth_blend, &p->blend_glide);
  float feedback = dap_vital_glide_next(&p->smooth_feedback, &p->glide);
  float start_offset = p->phase_offset;
  p->phase_offset = dap_vital_glide_next(&p->smooth_phase_offset, &p->glide);
  float start_depth = p->mod_depth;
  p->mod_depth = dap_vital_glide_next(&p->smooth_depth, &p->glide);
  float delta_depth = (p->mod_depth - start_depth) * tick_inc;
  for (int c = 0; c < 2; ++c) {
    float split = c ? -1.0f : 1.0f; /* constants::kStereoSplit */
    float phase_spread = start_offset * split;
    uint32_t offset = (uint32_t)dap_lib_to_int(phase_spread * int_max);
    float delta_spread = (p->phase_offset * split - phase_spread) * tick_inc;
    uint32_t delta_offset = (uint32_t)dap_lib_to_int(delta_spread * int_max);
    float depth = start_depth;
    for (uint32_t i = 0; i < DAP_PHASER_BLOCK; ++i) {
      offset += delta_offset;
      depth += delta_depth;
      uint32_t shifted = p->lfo + offset;
      uint32_t folded = shifted > 0x7fffffffu ? 0u - shifted : shifted;
      float modulation = dap_lib_to_float((int32_t)folded) * (2.0f / int_max) - 1.0f;
      p->cutoff[c][i] = center[i] + modulation * depth;
    }
    dap_phaser_filter_begin(&p->filter[c], feedback, 0.0f, blend, 0, 1, p->cutoff[c][DAP_PHASER_BLOCK - 1]);
  }
  p->lfo += (uint32_t)dap_lib_to_int((tick_delta * (float)DAP_PHASER_BLOCK) * uint_max);
  p->cur_mix = p->mix;
  p->mix = dap_lib_clamp(mix, 0.0f, 1.0f);
  p->d_mix = (p->mix - p->cur_mix) * (1.0f / (float)DAP_PHASER_BLOCK);
}

DAP_INLINE void dap_phaser_tick(dap_phaser *p, float in_l, float in_r, float *out_l, float *out_r) {
  if (p->phase == 0) dap_phaser_begin(p);
  dap_phaser_filter *f = p->filter;
  float wet_l = dap_phaser_filter_sample(&f[0], in_l, dap_phaser_filter_coefficient(&f[0], p->cutoff[0][p->phase]));
  float wet_r = dap_phaser_filter_sample(&f[1], in_r, dap_phaser_filter_coefficient(&f[1], p->cutoff[1][p->phase]));
  p->cur_mix += p->d_mix;
  *out_l = dap_lib_interpolate(in_l, wet_l, p->cur_mix);
  *out_r = dap_lib_interpolate(in_r, wet_r, p->cur_mix);
  if (++p->phase == DAP_PHASER_BLOCK) {
    dap_phaser_filter_end(&f[0]);
    dap_phaser_filter_end(&f[1]);
    p->phase = 0;
  }
}

DAP_INLINE void dap_phaser_process(dap_phaser *p, const float *in_l, const float *in_r, float *out_l, float *out_r,
                                   uint32_t frames) {
  dap_phaser s = *p;
  for (uint32_t i = 0; i < frames; i++) dap_phaser_tick(&s, in_l[i], in_r[i], &out_l[i], &out_r[i]);
  *p = s;
}

#ifdef __wasm_simd128__
/* The left and right filters in lanes 0 and 1 of one dap_phaser_filter4_lanes. dap_phaser_begin gives both filters
   the same settings but the base cutoff, so filter[0] steps the ramps for both lanes, and the lanes differ in their
   audio, their base cutoffs and their per-sample cutoffs. Each sample computes both coefficients in one vector
   (dap_phaser_filter4_coefficient) where the scalar tick computes them one by one. Lanes 2 and 3 run on silence with
   coefficient 0 and stay 0. Lane c computes what dap_phaser_tick computes for channel c, operation for operation;
   filter[0] and filter[1] keep their scalar audio state unused.
   VERIFIED (scripts/ab.mjs probe builds, 2026-12-04, Apple M5 Max, Node 26.13.1 / Bun 1.4.3): per channel and sample
   the scalar module spent 30.1 ns, of which the twelve stages took 17.5 (58%), the per-sample coefficient lookup 3.7
   (12%) and the LFO 0.6 (2%, within the noise). The scalar left and right chains already overlapped in the CPU, so
   the lanes gain less here than in the stand-alone filter: one vector chain per sample sets the speed. A probe
   without the LFO and the lookups ran no faster than this path, and computing a block's 128 coefficients up front
   ran 3 to 5% slower than computing them per sample, where they overlap the chain (6-round probes).
   VERIFIED: tests/filters/phaser_simd.test.ts renders every parameter, the phase quirk, a NaN, a reset and a tail
   down to exact zeros through this path and through the scalar one (the module built without -msimd128), in random
   block splits: equal bit for bit. The Vital fixtures of tests/effects/phaser.test.ts run this path.
   VERIFIED (scripts/ab.mjs against main's scalar build, 2026-12-04, Apple M5 Max, 40 rounds of 5 s after 20 s of
   warm-up, median ns per sample, Node 26.13.1 / Bun 1.4.3): 30.9 -> 25.9 / 28.9 -> 25.0 (x0.84 / x0.87). */
typedef struct {
  dap_phaser p;
  dap_phaser_filter4_lanes lanes;
  dap_f32x4 base_midi, base_frequency; /* filter[0] and filter[1]'s, in lanes 0 and 1 */
} dap_phaser4;

DAP_INLINE void dap_phaser4_init(dap_phaser4 *v, float sample_rate, dap_lib_lookup lookup) {
  dap_phaser_init(&v->p, sample_rate, lookup);
  dap_phaser_filter4_clear(&v->lanes);
  v->base_midi = v->base_frequency = dap_lib4_splat(0.0f);
}

DAP_INLINE void dap_phaser4_reset(dap_phaser4 *v) {
  dap_phaser_reset(&v->p);
  dap_phaser_filter4_clear(&v->lanes);
}

DAP_INLINE void dap_phaser4_process(dap_phaser4 *v, const float *in_l, const float *in_r, float *out_l, float *out_r,
                                    uint32_t frames) {
  dap_phaser4 s = *v;
  dap_phaser_filter *f = s.p.filter;
  for (uint32_t i = 0; i < frames; i++) {
    if (s.p.phase == 0) {
      dap_phaser_begin(&s.p);
      s.base_midi = dap_lib4_make(f[0].base_midi, f[1].base_midi, 0.0f, 0.0f);
      s.base_frequency = dap_lib4_make(f[0].base_frequency, f[1].base_frequency, 0.0f, 0.0f);
    }
    dap_f32x4 cutoff = dap_lib4_make(s.p.cutoff[0][s.p.phase], s.p.cutoff[1][s.p.phase], 0.0f, 0.0f);
    dap_f32x4 coefficient = dap_phaser_filter4_coefficient(&f[0].lookup, s.base_midi, s.base_frequency, cutoff);
    dap_f32x4 x = dap_lib4_make(in_l[i], in_r[i], 0.0f, 0.0f);
    dap_f32x4 wet = dap_phaser_filter4_sample(&f[0], &s.lanes, x, coefficient);
    s.p.cur_mix += s.p.d_mix;
    dap_f32x4 y = dap_lib4_interpolate(x, wet, dap_lib4_splat(s.p.cur_mix));
    out_l[i] = dap_lib4_lane(y, 0);
    out_r[i] = dap_lib4_lane(y, 1);
    if (++s.p.phase == DAP_PHASER_BLOCK) {
      dap_phaser_filter4_end(&s.lanes);
      s.p.phase = 0;
    }
  }
  *v = s;
}
#endif

#endif
