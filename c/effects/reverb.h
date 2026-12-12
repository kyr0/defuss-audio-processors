/* Feedback-delay-network reverb, ported from Vital (vendor/vital/src/synthesis/effects/reverb.cpp and reverb.h, Reverb,
   Copyright 2013-2019 Matt Tytel, GPL-3.0-or-later). This is Vital's reverb; effects/defuss_reverb (the defuss-reverb
   package) has a Dattorro plate among its algorithms, and stays separate. Stereo in, stereo out.

   Signal flow, as Vital has it. The input passes a band of two one-poles (preLowCutoff, preHighCutoff), a quarter of it
   is fed into 16 lines (each stereo channel into 8), and each line is a Schroeder allpass (coefficient 0.6, delays of
   567 to 1019 samples at 44.1 kHz, times the power of two at or above rate / 44.1 kHz; the left and right lanes of a
   pair read each other's allpass memory) in front of a long delay (3,120 to 11,328 samples at 44.1 kHz, times 2^(4 size
   - 3) and the exact rate ratio). The lines are mixed by the Kronecker product of two 4 x 4 Householder reflections I -
   J / 2, one across the four lanes and one across the four groups, which is orthogonal and so keeps the energy; then
   damped by a high shelf (highCutoff, highGain) and a low shelf (lowCutoff, lowGain), and scaled by the decay gain
   0.001^(delay / (decay * 44,100)): every pass through a line loses its length's share of 60 dB in `decay` seconds.
   Chorus moves the long delays' read positions by up to chorusAmount * 2,500 samples (at 44.1 kHz), on a quadrature
   oscillator at chorusFrequency with a different phase per lane. The output sums the lines (plus an eighth of their
   decayed, remixed values, as Vital has it) per stereo channel, passes a predelay (`delay`) and is crossfaded with the
   dry input at equal power (`wet`).
   Why an FDN over a plate's figure-of-eight: 16 lines with a dense mixing matrix build echo density fast and decay
   evenly; the decay gain per line follows from the line's own length, so `decay` sets the T60 directly.

   Parameters, in Vital's input order and units: decay in seconds (0.1 to 100, Vital's clamp; the T60 for the tank
   loss); preLowCutoff, preHighCutoff, lowCutoff and highCutoff in MIDI notes (Hz = 8.1758 * 2^(note / 12), 0 to 130,
   Vital's clamp); lowGain and highGain in dB (-24 to 0, Vital's clamp; the shelves' cut); chorusAmount 0 to 1;
   chorusFrequency in Hz (0 to 16, Vital's clamp); size 0 to 1; delay (the predelay) in seconds; wet 0 to 1. Vital's
   kStereoWidth input is declared but never read, so the port has no such parameter.
   VERIFIED: the defaults are Vital's reverb parameters in vendor/vital/src/common/synth_parameters.cpp, converted the
   way ReverbModule's controls convert them: reverb_decay_time -6 to 6, default 0, exponential (2^x s: 1/64 to 64 s,
   default 1 s); reverb_pre_low_cutoff and reverb_low_shelf_cutoff 0 to 128 notes, default 0; reverb_pre_high_cutoff
   default 110; reverb_high_shelf_cutoff default 90; reverb_low_shelf_gain -6 to 0 dB, default 0;
   reverb_high_shelf_gain -6 to 0 dB, default -1; reverb_chorus_amount 0 to 1, default 0.223607, quadratic (the
   processor gets its square: 0 to 1, default 0.05); reverb_chorus_frequency -8 to 3, default -2, exponential (1/256 to
   8 Hz, default 0.25 Hz); reverb_size 0 to 1, default 0.5; reverb_delay 0 to 0.3 s, default 0; reverb_dry_wet 0 to 1,
   default 0.25. The ranges stay Reverb's own clamps, wider than the parameters' and stated above, explicitly:
   modulation adds to the stored values unclamped (cr::VariableAdd) before Reverb clamps them; the predelay is clamped
   to 192,000 samples (kMaxSampleRate), 4 s at 48 kHz.

   Vital ramps wet, dry, decays, chorus depth, high-shelf coefficient and gain across each process() call, and the
   lookup wrap-around and the chorus phase advance once per call; the port does all of that per 64-sample block counted
   from the stream start, with the parameters latched at the block's start, so a change takes effect at the next
   64-sample boundary. Kept as Vital has it while the parameters hold still: the pre-filters, the low-shelf coefficient
   and its gain take a new value one block late (Vital computes their ramps but never steps them), and the predelay
   glides from its 3-sample start by a second-order ramp toward 5% of the way to its target per block. Deviations, both
   deliberate: the predelay memory holds a power of two of at least `capacity` seconds (Vital allocates 192,000 samples)
   and the predelay is clamped to [3, min(192,000, that size - 3)] samples; a reset also clears the predelay memory,
   which Vital's hardReset leaves. Values written to the lines and recursive filter states below 1e-20 become 0 (Wasm
   has no flush-to-zero mode).
   One more of Vital's quirks follows from the late pre-filters: the first block runs both on their initial
   coefficient 0.1, whose difference is 0, so the first 64 input samples never reach the network.

   Parameter changes, this port's deliberate deviations, since Vital's click. ReverbModule::init
   (vendor/vital/src/synthesis/modules/reverb_module.cpp) smooths none of the controls, and Reverb itself ramps wet,
   decays and the high shelf linearly across one block, which leaves a corner at each end; steps the pre-filters and the
   low shelf one block late; glides the predelay, which plays the memory back at a varying speed, a sweep of the tail's
   pitch; sets the lines' read positions from the size once per call without a ramp, so a size change moves all 16
   reads at once; and ramps the chorus depth from the last target times 2^(4 size - 3) by the unscaled change, so each
   block's ramp ends off where the next one starts by (1 - 2^(4 size - 3)) times the change. Measured on 3d87fea's
   build (tests/click.ts' jumpScores, worst [jump, turn] of its six cases, 3 or more a click, 2026-12-06): wet [25.75,
   1.10]; delay [5.70, 256.36], fully wet [5.84, 1287.54]; preLowCutoff [18.34, 1.18], fully wet [66.36, 2.28];
   preHighCutoff [17.86, 1.25]; lowGain [13.82, 1.30], at lowCutoff 80 [22.80, 56.29]; lowCutoff at lowGain -24
   [73.88, 2.56]; highCutoff at highGain -24 [14.63, 1.50]; highGain at highCutoff 40 [14.79, 1.65]; decay fully wet
   [4.06, 2.88]; chorusAmount fully wet at a 10 s decay and size 1 [14.43, 2.42]. Earlier, tests/click.ts' clickScore
   scored Vital's size steps 8.2 and 31.3 and its chorus ramp 2.0 and 4.7 (jumps to 25% and 75% of the range). Every
   change below starts from a value set before the first block, or after a reset, at once; a reset ends every glide at
   its target and every crossfade.
   - Wet and the shelves' gains glide per sample through c/lib/smooth.h's two-stage glide (dap_smooth2) over the
     library's 10 ms (DAP_REVERB_GLIDE): wet linearly in front of its equal-power fade, the gains in dB in front of
     their amplitudes. While one moves, its block ramp is 0 and each sample sets what the ramp would hold
     (dap_reverb_glide_sample, run only while `gliding`).
   - Decay, the four cutoffs and the chorus amount step a dap_smooth2 once per block, at the block rate, and the block
     ramps run toward each step as Vital's run toward a new value: decay in 1 / decay, in which every line's gain moves
     linearly in dB, the cutoffs in MIDI notes; the pre-filters and the low shelf's coefficient, which Vital takes one
     block late without a ramp, ramp across the blocks their glides move in. Why per block: their coefficients cost a
     powf or a tanf each (16 powf for the decays), and a ramp toward a glide that starts flat changes its slope at a
     block boundary by at most the glide's first step, 5.5% of the change at 48 kHz, where Vital's ramp changes it by
     all of it. Why wet and the gains per sample: through the same block steps they still scored up to 2.05 (wet) and
     3.36 (lowGain at lowCutoff 80), and a gain costs one powf or a polynomial per sample while it moves.
   - The chorus amount's glide takes 30 ms (DAP_REVERB_CHORUS_GLIDE), three times the library's: fully wet with a 10 s
     decay at size 1, its jumps scored 5.76 at 20 ms, 2.59 at 30 ms and 1.34 at 50 ms. Its slow turns score 2.4 to 2.9
     at every glide time and on 3d87fea's one-pole (2.42), since a turn over 100 ms moves the reads by up to 2,500
     samples and bends the tail's pitch on its own. 30 ms keeps the time the one-pole had.
   - Size crossfades. On a size change the lines keep reading at their old positions (the last block's delays and the
     chorus depth the last block reached, turned by the same chorus oscillator) while new reads start at the new
     ones, and each line's read is old + g (new - old) for 480 samples at 48 kHz (DAP_REVERB_FADE, 10 ms), g a
     smoothstep, 3 t^2 - 2 t^3, which starts and ends with zero slope. Every size-dependent value (decay gains, chorus
     clamp and scale) takes the new size at once, as in Vital's step; a change during the crossfade waits for its end.
     Why a crossfade rather than a glide of the read positions: a size change scales every delay by up to 2^4, which a
     glide of 10 ms plays as a sweep of the tail's pitch by many octaves, and a glide slow enough to keep the pitch
     would take seconds; Vital's own step is that crossfade at 0 samples. Why the amplitude-complementary fade rather
     than an equal-power one: the reads feed back, and old + g (new - old) never exceeds the larger read, so the loop
     gain stays at or below Vital's; the price is that two uncorrelated reads sum to half their power at g = 1/2, a
     dip of up to 3 dB in the middle of the 10 ms.
     A crossfade costs the second set of 16 reads while it runs.
   - The predelay crossfades the same way. On a change, the read Vital's glide moves runs on toward the old target while
     a read at the new length fades in over the same 480 samples, old + g (new - old) with the same smoothstep; then
     the glide's read takes the new length and rests there, its increment 0 (dap_reverb_pre_fade). A change during the
     crossfade waits for its end and the next block. Why a crossfade rather than Vital's glide: the glide's pitch sweep
     is the click measured above, and a crossfade reaches any length in 10 ms without bending the tail; why the old read
     keeps gliding rather than stopping: early on, Vital's glide toward a length set at the start is still moving, and
     stopping it would turn its speed into a corner. The new read sits at its target exactly, where Vital's glide comes
     to rest a fraction of a sample short of it in float (on noise, 2.5e-3 off a 957-sample shift after 3 s, in
     3d87fea's build too).
   The chorus depth's ramp runs from the last block's depth to this block's, both times 2^(4 size - 3) (Vital scales
   only its start).
   VERIFIED: tests/effects/reverb.test.ts measures jump and turn scores below 3 (tests/click.ts' jumpScores, six cases
   each) for every case listed above, which 3d87fea's build failed (measured on 2026-12-06: at most 2.59 for jumps,
   chorusAmount fully wet at a 10 s decay and size 1, and 2.94 for turns, the same at size 0.5; every other case at
   most 1.71 and 2.44); that a predelay change renders old + g (new - old) bit for bit in float, while Vital's glide
   toward the old length still runs, and from the crossfade's end the read at the new length bit for bit; that a
   predelay change during its crossfade starts at the next block after its end; click scores below 3 for size and
   chorusAmount, to 25% and 75% of their range and, fully wet with a 10 s decay, to both ends; that a size event first
   changes the output 3 samples later (the predelay's minimum) and that one arriving during the crossfade gives what it
   gives right after the crossfade's end. Vital's recordings make their changes Vital's way, so the fixture tests
   replay them through a build with DAP_REVERB_VITAL_CHANGES 1, which keeps all of Vital's steps, ramps and glides; a
   case whose events change no parameter but chorusFrequency (today only the sweep, which has no events) also runs
   through the shipped module, which without events computes what that build computes, bit for bit.
   tests/lib/simd.test.ts renders changes of every parameter through the vector and the scalar path: equal bit for bit.
   VERIFIED (2026-12-06): this build renders bit for bit what 3d87fea renders at the defaults and with each parameter
   held at 0, 25, 75 and 100% of its range, stereo noise at 0.7 with a 0.25 s tail, 2,000,000 samples at 48 kHz and
   300,000 at 44.1 and 96 kHz, through 3d87fea's wasm/effects/reverb.wasm (render() with the spec's wasm overridden).
   VERIFIED (scripts/ab.mjs against 3d87fea's build, 2026-12-06, Apple M5 Max under other agents' load, 30 rounds of 1
   s after 20 s of warm-up, median ns per sample, stereo noise, no events, Node 26.13.1 / Bun 1.4.3): 27.78 -> 27.37 /
   29.06 -> 28.05 (x0.99 / x0.97); an earlier run under heavier load, 20 rounds: x0.96 / x0.99. At rest the glides cost
   a test of `gliding` and of the predelay's crossfade per sample, three zero ramps per sample and nine glide steps per
   block. While a parameter moves the cost barely shows: render() timings with a change every 20 ms, 10 s of noise,
   gave 69 -> 75 ns per frame for wet, 71 -> 75 for delay, 70 -> 73 for decay (rough: render() overhead included).
   Earlier (5c848f2, 2026-12-06): with the size crossfade's reads inline in the vector tick Bun ran x1.20 (x1.04 with
   the branch removed); the old reads sit in a noinline function (dap_reverb4_fade_read), as do the per-sample glides
   and the predelay's crossfade.
   VERIFIED: per tests/effects/reverb.test.ts, the port matches Vital's output within 3.0e-7 on a sweep and within
   6.0e-8 on noise and a burst with parameter steps (chorus, size, decay, predelay, wet); the differences come from
   musl's cosf, sinf, powf and tanf, since the same core compiled natively with Apple's libm equals the recordings bit
   for bit.
   VERIFIED: per the same tests, the Schroeder RT60 (-5 to -35 dB) is decay * (1 + t_allpass / t_feedback) within
   5.8% for decays of 3 and 10 s at sizes 0.5 and 1, at 44.1, 48 and 96 kHz, where t_allpass and t_feedback are the
   mean allpass and feedback delays in seconds: each line's gain counts its feedback delay only, so the allpass in
   front of it adds time without loss. Because the allpass lengths scale by a power of two of the rate ratio, the
   factor depends on the sample rate: at size 0.5 and decay 3 s the RT60 measures 1.25, 1.53 and 1.57 times the decay
   at 44.1, 48 and 96 kHz (the model: 1.26, 1.48, 1.48). An impulse in the first block leaves a peak below 1e-6. */
#ifndef DAP_REVERB_H
#define DAP_REVERB_H

#include "../lib/futils.h"
#include "../lib/memory.h"
#include "../lib/one_pole.h"
#include "../lib/smooth.h"

/* Test builds set DAP_REVERB_VITAL_CHANGES to 1: parameter changes then act as in Vital's recordings (no glide or
   crossfade: the chorus amount ramped as Vital ramps it, the size stepped, the predelay gliding, every other value
   ramped or stepped as Vital does), to replay them. */
#ifndef DAP_REVERB_VITAL_CHANGES
#define DAP_REVERB_VITAL_CHANGES 0
#endif
#ifndef DAP_REVERB_CHORUS_GLIDE
#define DAP_REVERB_CHORUS_GLIDE (3.0f * DAP_SMOOTH_SECONDS) /* s: the chorus amount's two-stage glide (the header) */
#endif
#ifndef DAP_REVERB_FADE
#define DAP_REVERB_FADE DAP_SMOOTH_SECONDS /* s: the crossfades of a size or predelay change */
#endif
#ifndef DAP_REVERB_GLIDE
#define DAP_REVERB_GLIDE DAP_SMOOTH_SECONDS /* s: the block-wise glides of decay, cutoffs, gains and wet */
#endif

enum {
  DAP_REVERB_DECAY = 0,            /* seconds */
  DAP_REVERB_PRE_LOW_CUTOFF = 1,   /* MIDI note */
  DAP_REVERB_PRE_HIGH_CUTOFF = 2,  /* MIDI note */
  DAP_REVERB_LOW_CUTOFF = 3,       /* MIDI note */
  DAP_REVERB_LOW_GAIN = 4,         /* dB */
  DAP_REVERB_HIGH_CUTOFF = 5,      /* MIDI note */
  DAP_REVERB_HIGH_GAIN = 6,        /* dB */
  DAP_REVERB_CHORUS_AMOUNT = 7,    /* 0 to 1 */
  DAP_REVERB_CHORUS_FREQUENCY = 8, /* Hz */
  DAP_REVERB_SIZE = 9,             /* 0 to 1 */
  DAP_REVERB_DELAY = 10,           /* predelay, seconds */
  DAP_REVERB_WET = 11,             /* 0 to 1 */
  DAP_REVERB_PARAMS = 12
};
#define DAP_REVERB_BLOCK 64u
#define DAP_REVERB_BASE_SAMPLE_RATE 44100
#define DAP_REVERB_MAX_SAMPLE_RATE 192000.0f /* kMaxSampleRate, Vital's predelay limit */
#define DAP_REVERB_MIN_DELAY 3.0f
#define DAP_REVERB_MIN_SAMPLES 64 /* the port's smallest predelay memory request */

static const int32_t dap_reverb_allpass_delays[4][4] = {
  { 1001, 799, 933, 876 }, { 895, 807, 907, 853 }, { 957, 1019, 711, 567 }, { 833, 779, 663, 997 }};
static const float dap_reverb_feedback_delays[4][4] = {
  { 6753.2f, 9278.4f, 7704.5f, 11328.5f }, { 9701.12f, 5512.5f, 8480.45f, 5638.65f },
  { 3120.73f, 3429.5f, 3626.37f, 7713.52f }, { 4521.54f, 6518.97f, 5265.56f, 5630.25f }};

typedef struct {
  float decay, pre_low_cutoff, pre_high_cutoff, low_cutoff, low_gain, high_cutoff, high_gain, chorus_amount,
      chorus_frequency, size, delay, wet;
} dap_reverb_params;

typedef struct {
  float sample_rate, sample_rate_ratio;
  int32_t buffer_scale;
  dap_reverb_params next; /* set since the last block boundary */
  float *feedback_memories[16]; /* line 4 k + lane: max_feedback_size + 4 floats; the lookups start one in */
  float *allpass[4];            /* container k: 4 max_allpass_size floats, lanes interleaved like Vital's poly_float */
  dap_lib_memory memory[2];   /* the predelay, left and right */
  uint32_t max_feedback_size, max_allpass_size, feedback_mask, allpass_mask, poly_allpass_mask;
  float max_delay;
  /* Reverb's members. */
  float decays[4][4];
  dap_lib_one_pole low_shelf[4][4], high_shelf[4][4], low_pre[2], high_pre[2];
  float low_pre_coefficient, high_pre_coefficient, low_coefficient, low_amplitude, high_coefficient, high_amplitude;
  float chorus_phase, chorus_amount[4];
  float sample_delay, sample_delay_increment, dry, wet;
  uint32_t write_index;
  /* The running block. */
  float cur_decay[4][4], d_decay[4][4], delay[4][4];
  uint32_t allpass_offset[4][4];
  float cur_dry, d_dry, cur_wet, d_wet;
  float cur_low_pre, cur_high_pre, cur_low, cur_low_amplitude, cur_high, d_high, cur_high_amplitude, d_high_amplitude;
  float d_low_pre, d_high_pre, d_low; /* 0 but in a block their glides move (this port's) */
  float cur_chorus_amount[4], d_chorus_amount[4], chorus_real[4], chorus_imaginary[4];
  float chorus_increment_real, chorus_increment_imaginary;
  float cur_sample_delay, cur_delay_increment, d_delay_increment;
  uint32_t phase; /* samples into the current 64-sample block */
  /* Glides of this port (see the header): stepped once per block, */
  dap_smooth2 chorus;                                               /* the chorus amount */
  dap_smooth2 glide_decay;                                          /* 1 / decay */
  dap_smooth2 glide_pre_low, glide_pre_high, glide_low, glide_high; /* the cutoffs, MIDI notes */
  /* and per sample while `gliding`. */
  dap_smooth2 glide_low_gain, glide_high_gain; /* dB */
  dap_smooth2 glide_wet;
  int gliding;
  float size;                 /* the size the lines run at; a change crossfades to it */
  int started;                /* a block has begun since init or a reset */
  uint32_t fade, fade_length; /* samples left of the size's crossfade, and its length */
  float delay_from[4][4], chorus_from[4]; /* the old read positions during a crossfade: delays and chorus depth */
  /* The predelay's crossfade: the target Vital's glide runs to, the new read's position while a crossfade runs, the
     crossfade's samples left and its length. */
  float delay_target, pre_to;
  uint32_t pre_fade, pre_fade_length;
} dap_reverb;

/* Reverb::getBufferScale: the power of two at or above rate / 44.1 kHz. */
DAP_INLINE int32_t dap_reverb_buffer_scale(float sample_rate) {
  float ratio = (float)(int32_t)sample_rate / (1.0f * (float)DAP_REVERB_BASE_SAMPLE_RATE);
  int32_t scale = 1;
  while ((float)scale < ratio) scale *= 2;
  return scale;
}

/* The predelay memory request in samples for `capacity` seconds. */
DAP_INLINE int32_t dap_reverb_request(float sample_rate, float capacity) {
  int32_t size = (int32_t)(dap_clamp(capacity, 0.0f, 600.0f) * sample_rate);
  return size > DAP_REVERB_MIN_SAMPLES ? size : DAP_REVERB_MIN_SAMPLES;
}

/* Floats of caller memory dap_reverb_init carves: 16 lines, 4 allpass containers and the stereo predelay. */
DAP_INLINE uint32_t dap_reverb_floats(float sample_rate, float capacity) {
  uint32_t scale = (uint32_t)dap_reverb_buffer_scale(sample_rate);
  uint32_t feedback = scale * (1u << 15) + 4u, allpass = 4u * scale * (1u << 10);
  return 16u * feedback + 4u * allpass + 2u * dap_lib_memory_floats(dap_reverb_request(sample_rate, capacity));
}

DAP_INLINE void dap_reverb_set(dap_reverb *r, uint32_t param, float value) {
  dap_reverb_params *n = &r->next;
  switch (param) {
    case DAP_REVERB_DECAY: n->decay = dap_clamp(value, 0.1f, 100.0f); break;
    case DAP_REVERB_PRE_LOW_CUTOFF: n->pre_low_cutoff = dap_clamp(value, 0.0f, 130.0f); break;
    case DAP_REVERB_PRE_HIGH_CUTOFF: n->pre_high_cutoff = dap_clamp(value, 0.0f, 130.0f); break;
    case DAP_REVERB_LOW_CUTOFF: n->low_cutoff = dap_clamp(value, 0.0f, 130.0f); break;
    case DAP_REVERB_LOW_GAIN: n->low_gain = dap_clamp(value, -24.0f, 0.0f); break;
    case DAP_REVERB_HIGH_CUTOFF: n->high_cutoff = dap_clamp(value, 0.0f, 130.0f); break;
    case DAP_REVERB_HIGH_GAIN: n->high_gain = dap_clamp(value, -24.0f, 0.0f); break;
    case DAP_REVERB_CHORUS_AMOUNT: n->chorus_amount = dap_clamp(value, 0.0f, 1.0f); break;
    case DAP_REVERB_CHORUS_FREQUENCY: n->chorus_frequency = dap_clamp(value, 0.0f, 16.0f); break;
    case DAP_REVERB_SIZE: n->size = dap_clamp(value, 0.0f, 1.0f); break;
    case DAP_REVERB_DELAY: n->delay = dap_clamp(value, 0.0f, 4.0f); break;
    case DAP_REVERB_WET: n->wet = dap_clamp(value, 0.0f, 1.0f); break;
    default: break;
  }
}

/* Reverb::hardReset, plus the predelay memory. */
DAP_INLINE void dap_reverb_reset(dap_reverb *r) {
  r->wet = r->dry = 0.0f;
  r->started = 0;
  r->fade = r->pre_fade = 0;
  r->gliding = 0;
  dap_smooth2 *glides[9] = { &r->chorus, &r->glide_decay, &r->glide_pre_low, &r->glide_pre_high, &r->glide_low,
                             &r->glide_high, &r->glide_low_gain, &r->glide_high_gain, &r->glide_wet };
  for (int i = 0; i < 9; ++i) dap_smooth2_reset(glides[i]);
  for (int c = 0; c < 2; ++c) {
    dap_lib_one_pole_reset(&r->low_pre[c]);
    dap_lib_one_pole_reset(&r->high_pre[c]);
    dap_lib_memory_clear_all(&r->memory[c]);
  }
  float chorus_amount = dap_lib_clamp(r->next.chorus_amount, 0.0f, 1.0f) * 2500.0f; /* kMaxChorusDrift */
  for (int k = 0; k < 4; ++k) {
    r->chorus_amount[k] = chorus_amount;
    for (int l = 0; l < 4; ++l) {
      dap_lib_one_pole_reset(&r->low_shelf[k][l]);
      dap_lib_one_pole_reset(&r->high_shelf[k][l]);
      r->decays[k][l] = 0.0f;
    }
    for (uint32_t i = 0; i < 4u * r->max_allpass_size; ++i) r->allpass[k][i] = 0.0f;
  }
  for (int i = 0; i < 16; ++i)
    for (uint32_t j = 0; j < r->max_feedback_size + 4u; ++j) r->feedback_memories[i][j] = 0.0f;
}

/* mem: dap_reverb_floats(sample_rate, capacity) floats. The state is Vital's after construction. */
DAP_INLINE void dap_reverb_init(dap_reverb *r, float sample_rate, float *mem, float capacity) {
  r->sample_rate = sample_rate;
  r->sample_rate_ratio = (float)(int32_t)sample_rate / (1.0f * (float)DAP_REVERB_BASE_SAMPLE_RATE);
  r->buffer_scale = dap_reverb_buffer_scale(sample_rate);
  r->next = (dap_reverb_params){ .decay = 1.0f, .pre_low_cutoff = 0.0f, .pre_high_cutoff = 110.0f,
                                 .low_cutoff = 0.0f, .low_gain = 0.0f, .high_cutoff = 90.0f, .high_gain = -1.0f,
                                 .chorus_amount = 0.05f, .chorus_frequency = 0.25f, .size = 0.5f, .delay = 0.0f,
                                 .wet = 0.25f };
  r->max_feedback_size = (uint32_t)r->buffer_scale * (1u << 15); /* kBaseFeedbackBits + kMaxSizePower */
  r->feedback_mask = r->max_feedback_size - 1u;
  r->max_allpass_size = (uint32_t)r->buffer_scale * (1u << 10); /* kBaseAllpassBits */
  r->poly_allpass_mask = r->max_allpass_size - 1u;
  r->allpass_mask = r->max_allpass_size * 4u - 1u;
  for (int i = 0; i < 16; ++i, mem += r->max_feedback_size + 4u) r->feedback_memories[i] = mem;
  for (int k = 0; k < 4; ++k, mem += 4u * r->max_allpass_size) r->allpass[k] = mem;
  int32_t size = dap_reverb_request(sample_rate, capacity);
  dap_lib_memory_init(&r->memory[0], mem, size);
  dap_lib_memory_init(&r->memory[1], mem + dap_lib_memory_floats(size), size);
  r->max_delay = dap_lib_min(DAP_REVERB_MAX_SAMPLE_RATE, (float)dap_lib_memory_max_period(&r->memory[0]));
  r->low_pre_coefficient = r->high_pre_coefficient = r->low_coefficient = r->high_coefficient = 0.1f;
  r->low_amplitude = r->high_amplitude = 0.0f;
  r->chorus_phase = 0.0f;
  r->sample_delay = DAP_REVERB_MIN_DELAY;
  r->sample_delay_increment = 0.0f;
  r->write_index = 0;
  r->phase = 0;
  r->size = r->next.size;
  r->fade_length = (uint32_t)lroundf(DAP_REVERB_FADE * sample_rate);
  r->pre_fade_length = r->fade_length > 1u ? r->fade_length : 1u;
  r->delay_target = r->pre_to = DAP_REVERB_MIN_DELAY;
  const float block_rate = sample_rate / (float)DAP_REVERB_BLOCK;
  const float a = dap_smooth_coefficient2(DAP_REVERB_GLIDE, block_rate);
  const dap_reverb_params *n = &r->next;
  dap_smooth2_init(&r->chorus, n->chorus_amount, dap_smooth_coefficient2(DAP_REVERB_CHORUS_GLIDE, block_rate), 1e-6f);
  dap_smooth2_init(&r->glide_decay, 1.0f / n->decay, a, 1e-6f);
  dap_smooth2_init(&r->glide_pre_low, n->pre_low_cutoff, a, 1e-3f);
  dap_smooth2_init(&r->glide_pre_high, n->pre_high_cutoff, a, 1e-3f);
  dap_smooth2_init(&r->glide_low, n->low_cutoff, a, 1e-3f);
  dap_smooth2_init(&r->glide_high, n->high_cutoff, a, 1e-3f);
  const float a_sample = dap_smooth_coefficient2(DAP_REVERB_GLIDE, sample_rate);
  dap_smooth2_init(&r->glide_low_gain, n->low_gain, a_sample, 1e-4f);
  dap_smooth2_init(&r->glide_high_gain, n->high_gain, a_sample, 1e-4f);
  dap_smooth2_init(&r->glide_wet, n->wet, a_sample, 1e-6f);
  dap_reverb_reset(r);
  for (int k = 0; k < 4; ++k) r->chorus_amount[k] = 0.0f; /* the constructor's 0, not hardReset's value */
}

/* One block's step of a parameter's glide toward `target`, latched now: the value for the block that begins, and in
   *moved whether the step changed it. The build with Vital's changes takes the target at once. */
DAP_INLINE float dap_reverb_glide(dap_smooth2 *s, float target, int *moved) {
#if DAP_REVERB_VITAL_CHANGES
  (void)s;
  *moved = 0;
  return target;
#else
  dap_smooth2_set(s, target);
  *moved = dap_smooth2_moving(s);
  return dap_smooth2_next(s);
#endif
}

/* Latches a target of a glide that runs per sample: whether it moves in the block that begins (the build with Vital's
   changes never glides). At rest the call also ends the smoother's freshness and leaves its value, the target. */
DAP_INLINE int dap_reverb_latch(dap_smooth2 *s, float target) {
#if DAP_REVERB_VITAL_CHANGES
  s->value = s->mid = s->target = target;
  return 0;
#else
  dap_smooth2_set(s, target);
  if (dap_smooth2_moving(s)) return 1;
  dap_smooth2_next(s);
  return 0;
#endif
}

/* One sample of the glides that run per sample: wet and dry, and the shelves' amplitudes, set where the block's
   ramps would have them (their ramps are 0 while they glide). Not inlined: it runs only while a glide moves. */
static inline __attribute__((noinline)) void dap_reverb_glide_sample(dap_reverb *r) {
  if (dap_smooth2_moving(&r->glide_wet)) {
    float wet_in = dap_smooth2_next(&r->glide_wet);
    r->wet = r->cur_wet = dap_lib_f_equal_power_fade(wet_in);
    r->dry = r->cur_dry = dap_lib_f_equal_power_fade_inverse(wet_in);
  }
  if (dap_smooth2_moving(&r->glide_low_gain))
    r->low_amplitude = r->cur_low_amplitude = 1.0f - dap_lib_db_to_magnitude(dap_smooth2_next(&r->glide_low_gain));
  if (dap_smooth2_moving(&r->glide_high_gain))
    r->high_amplitude = r->cur_high_amplitude = dap_lib_db_to_magnitude(dap_smooth2_next(&r->glide_high_gain));
  r->gliding = dap_smooth2_moving(&r->glide_wet) || dap_smooth2_moving(&r->glide_low_gain) ||
               dap_smooth2_moving(&r->glide_high_gain);
}

/* The prologue of Reverb::processWithInput for one 64-sample block, with the parameters latched now. */
DAP_INLINE void dap_reverb_begin(dap_reverb *r) {
  const dap_reverb_params *n = &r->next;
  const int started = r->started; /* before this block */
  int moved;
  (void)started; /* unused in the build with Vital's changes */
  const float tick_increment = 1.0f / (float)DAP_REVERB_BLOCK;
  const float pi = DAP_LIB_PI;
  const float sample_rate = (float)(int32_t)r->sample_rate;
  const float ratio = r->sample_rate_ratio;
  for (int i = 0; i < 16; ++i) { /* wrapFeedbackBuffer */
    float *b = r->feedback_memories[i];
    b[0] = b[r->max_feedback_size];
    b[r->max_feedback_size + 1u] = b[1];
    b[r->max_feedback_size + 2u] = b[2];
    b[r->max_feedback_size + 3u] = b[3];
  }

  r->cur_dry = r->dry;
  r->cur_wet = r->wet;
  r->cur_low_pre = r->low_pre_coefficient;
  r->cur_high_pre = r->high_pre_coefficient;
  r->cur_low = r->low_coefficient;
  r->cur_low_amplitude = r->low_amplitude;
  r->cur_high = r->high_coefficient;
  r->cur_high_amplitude = r->high_amplitude;

  /* Each value below comes from its glide, which at rest gives the latched value itself. Wet and the shelves' gains
     glide per sample (dap_reverb_glide_sample), their ramps 0 meanwhile; the cutoffs and the decay step once per block
     (dap_reverb_glide), the values Vital ramps per block ramping as there and those it takes one block late ramping
     across the blocks their glides move in. */
  int glide_wet = dap_reverb_latch(&r->glide_wet, dap_lib_clamp(n->wet, 0.0f, 1.0f));
  int glide_low_gain = dap_reverb_latch(&r->glide_low_gain, dap_lib_clamp(n->low_gain, -24.0f, 0.0f));
  int glide_high_gain = dap_reverb_latch(&r->glide_high_gain, dap_lib_clamp(n->high_gain, -24.0f, 0.0f));
  r->gliding = glide_wet || glide_low_gain || glide_high_gain;
  if (glide_wet) {
    r->d_wet = r->d_dry = 0.0f;
  } else {
    float wet_in = r->glide_wet.value;
    r->wet = dap_lib_f_equal_power_fade(wet_in);
    r->dry = dap_lib_f_equal_power_fade_inverse(wet_in);
    r->d_wet = (r->wet - r->cur_wet) * tick_increment;
    r->d_dry = (r->dry - r->cur_dry) * tick_increment;
  }

  float note = dap_reverb_glide(&r->glide_pre_low, dap_lib_clamp(n->pre_low_cutoff, 0.0f, 130.0f), &moved);
  r->low_pre_coefficient = dap_lib_one_pole_coefficient(dap_lib_midi_note_to_frequency(note), sample_rate);
  r->d_low_pre = moved ? (r->low_pre_coefficient - r->cur_low_pre) * tick_increment : 0.0f;
  note = dap_reverb_glide(&r->glide_pre_high, dap_lib_clamp(n->pre_high_cutoff, 0.0f, 130.0f), &moved);
  r->high_pre_coefficient = dap_lib_one_pole_coefficient(dap_lib_midi_note_to_frequency(note), sample_rate);
  r->d_high_pre = moved ? (r->high_pre_coefficient - r->cur_high_pre) * tick_increment : 0.0f;
  note = dap_reverb_glide(&r->glide_low, dap_lib_clamp(n->low_cutoff, 0.0f, 130.0f), &moved);
  r->low_coefficient = dap_lib_one_pole_coefficient(dap_lib_midi_note_to_frequency(note), sample_rate);
  r->d_low = moved ? (r->low_coefficient - r->cur_low) * tick_increment : 0.0f;
  note = dap_reverb_glide(&r->glide_high, dap_lib_clamp(n->high_cutoff, 0.0f, 130.0f), &moved);
  r->high_coefficient = dap_lib_one_pole_coefficient(dap_lib_midi_note_to_frequency(note), sample_rate);
  r->d_high = (r->high_coefficient - r->cur_high) * tick_increment;

  if (!glide_low_gain) r->low_amplitude = 1.0f - dap_lib_db_to_magnitude(r->glide_low_gain.value);
  if (glide_high_gain) {
    r->d_high_amplitude = 0.0f;
  } else {
    r->high_amplitude = dap_lib_db_to_magnitude(r->glide_high_gain.value);
    r->d_high_amplitude = (r->high_amplitude - r->cur_high_amplitude) * tick_increment;
  }

  float size = dap_lib_clamp(n->size, 0.0f, 1.0f);
#if !DAP_REVERB_VITAL_CHANGES
  /* A size change crossfades from the lines' current read positions to the new ones over fade_length samples; a
     change during a crossfade waits for its end. */
  if (started && r->fade == 0 && size != r->size) {
    for (int k = 0; k < 4; ++k)
      for (int l = 0; l < 4; ++l) r->delay_from[k][l] = r->delay[k][l];
    for (int l = 0; l < 4; ++l) r->chorus_from[l] = r->cur_chorus_amount[l];
    r->fade = r->fade_length;
    r->size = size;
  } else if (!started) {
    r->size = size;
  }
  size = r->size;
#endif
  r->started = 1;
  float size_mult = dap_lib_f_pow(2.0f, size * 4.0f + -3.0f); /* kSizePowerRange, kMinSizePower */
  float decay_samples = dap_lib_clamp(n->decay, 0.1f, 100.0f) * (float)DAP_REVERB_BASE_SAMPLE_RATE;
  float decay_period = size_mult / decay_samples;
  /* The decay glides in 1 / decay, in which every line's gain moves linearly in dB. */
  float rate = dap_reverb_glide(&r->glide_decay, 1.0f / dap_lib_clamp(n->decay, 0.1f, 100.0f), &moved);
  if (moved) decay_period = size_mult * rate / (float)DAP_REVERB_BASE_SAMPLE_RATE;
  for (int k = 0; k < 4; ++k)
    for (int l = 0; l < 4; ++l) {
      r->cur_decay[k][l] = r->decays[k][l];
      r->decays[k][l] = dap_lib_pow(0.001f, dap_reverb_feedback_delays[k][l] * decay_period); /* kT60Amplitude */
      r->d_decay[k][l] = (r->decays[k][l] - r->cur_decay[k][l]) * tick_increment;
    }

  /* (delay * scale * 4 + (4, 3, 2, 1)) with the lanes of each stereo pair swapped (swapStereo). */
  static const uint32_t delay_offset[4] = { 4u, 3u, 2u, 1u };
  for (int k = 0; k < 4; ++k)
    for (int l = 0; l < 4; ++l) {
      int s = l ^ 1;
      r->allpass_offset[k][l] = (uint32_t)(dap_reverb_allpass_delays[k][s] * r->buffer_scale * 4) + delay_offset[s];
    }

  float chorus_frequency = dap_lib_clamp(n->chorus_frequency, 0.0f, 16.0f); /* kMaxChorusFrequency */
  float chorus_phase_increment = chorus_frequency / sample_rate;
  float network_offset = 2.0f * pi / 16.0f;
  float container_phase[4];
  for (int l = 0; l < 4; ++l) container_phase[l] = (float)l * network_offset + r->chorus_phase * 2.0f * pi;
  r->chorus_phase += (float)DAP_REVERB_BLOCK * chorus_phase_increment;
  r->chorus_phase -= floorf(r->chorus_phase);
  r->chorus_increment_real = dap_lib_cos(chorus_phase_increment * (2.0f * pi));
  r->chorus_increment_imaginary = dap_lib_sin(chorus_phase_increment * (2.0f * pi));
  for (int l = 0; l < 4; ++l) {
    r->chorus_real[l] = dap_lib_cos(container_phase[l]);
    r->chorus_imaginary[l] = dap_lib_sin(container_phase[l]);
  }

  for (int k = 0; k < 4; ++k)
    for (int l = 0; l < 4; ++l) r->delay[k][l] = size_mult * dap_reverb_feedback_delays[k][l] * ratio;

  float chorus_amount = dap_reverb_glide(&r->chorus, n->chorus_amount, &moved);
  float chorus_target = dap_lib_clamp(chorus_amount, 0.0f, 1.0f) * 2500.0f * ratio; /* kMaxChorusDrift */
  for (int l = 0; l < 4; ++l) {
    float amount = chorus_target;
    for (int k = 0; k < 4; ++k) amount = dap_lib_min(amount, r->delay[k][l] - 32.0f);
    r->cur_chorus_amount[l] = r->chorus_amount[l];
    r->chorus_amount[l] = amount;
#if DAP_REVERB_VITAL_CHANGES
    r->d_chorus_amount[l] = (amount - r->cur_chorus_amount[l]) * tick_increment;
#else /* the ramp runs from the last depth to this one, both times size_mult (Vital scales only its start) */
    r->d_chorus_amount[l] = (amount * size_mult - r->cur_chorus_amount[l] * size_mult) * tick_increment;
#endif
    r->cur_chorus_amount[l] = r->cur_chorus_amount[l] * size_mult;
  }

  float target_delay = dap_lib_clamp(n->delay * sample_rate, DAP_REVERB_MIN_DELAY, r->max_delay);
#if !DAP_REVERB_VITAL_CHANGES
  /* A predelay change crossfades from the read Vital's glide moves, which runs on to the old target meanwhile, to a
     read at the new target; at the crossfade's end the glide's read takes the new one's place, at rest there
     (dap_reverb_pre_fade). A change during a crossfade waits for its end. The first block takes the target as Vital
     does, the glide running to it from where the predelay is. */
  if (!started) {
    r->delay_target = target_delay;
  } else if (r->pre_fade == 0 && target_delay != r->delay_target) {
    r->pre_to = target_delay;
    r->pre_fade = r->pre_fade_length;
  }
  target_delay = r->delay_target;
#endif
  r->cur_sample_delay = r->sample_delay;
  r->cur_delay_increment = r->sample_delay_increment;
  float end_target = r->cur_sample_delay + r->cur_delay_increment * (float)DAP_REVERB_BLOCK;
  target_delay = dap_lib_interpolate(r->sample_delay, target_delay, 0.05f); /* kSampleDelayMultiplier */
  float makeup_delay = target_delay - end_target;
  r->d_delay_increment = makeup_delay / (0.5f * (float)DAP_REVERB_BLOCK * (float)DAP_REVERB_BLOCK) * 0.05f;
}

/* readFeedback for one lane: 4-point Lagrange interpolation `offset` samples behind the write index. */
DAP_INLINE float dap_reverb_read_feedback(const dap_reverb *r, const float *lookup, float offset) {
  float write_offset = (float)(int32_t)r->write_index - offset;
  float floored_offset = dap_lib_floor(write_offset);
  float t = write_offset - floored_offset;
  float w[4];
  dap_lib_polynomial_weights(t, w);
  uint32_t index = (uint32_t)dap_lib_to_int(floored_offset) & r->feedback_mask;
  return dap_lib_weighted_sum(w, lookup + index);
}

/* The new read positions' share during a size crossfade, a smoothstep from 0 to 1 over fade_length samples: 3 t^2 -
   2 t^3 at t = (samples done, this one included) / fade_length, so the fade starts and ends with zero slope. */
DAP_INLINE float dap_reverb_fade_gain(const dap_reverb *r) {
  float t = (float)(r->fade_length - r->fade + 1u) / (float)r->fade_length;
  return t * t * (3.0f - 2.0f * t);
}

/* A predelay crossfade's sample: the glide's reads (left, right) faded into the reads at the new position, old +
   g (new - old), g a smoothstep over pre_fade_length samples as in dap_reverb_fade_gain. After its last sample the
   glide reads at the new position, at rest there. Not inlined, like dap_reverb4_fade_read. */
static inline __attribute__((noinline)) void dap_reverb_pre_fade(dap_reverb *r, float *left, float *right) {
  float t = (float)(r->pre_fade_length - r->pre_fade + 1u) / (float)r->pre_fade_length, g = t * t * (3.0f - 2.0f * t);
  float to_l = dap_lib_memory_get(&r->memory[0], r->pre_to), to_r = dap_lib_memory_get(&r->memory[1], r->pre_to);
  *left = *left + g * (to_l - *left);
  *right = *right + g * (to_r - *right);
  if (--r->pre_fade == 0) {
    r->cur_sample_delay = r->delay_target = r->pre_to;
    r->cur_delay_increment = r->d_delay_increment = 0.0f;
  }
}

/* (a + b + c + d) in poly_float::sum's order. */
DAP_INLINE float dap_reverb_sum(const float v[4]) { return (v[0] + v[1]) + (v[2] + v[3]); }

/* The end of a sample: the network's left and right sums into the predelay, the dry/wet mix with the input, then the
   per-sample ramps. */
DAP_INLINE void dap_reverb_finish(dap_reverb *r, float total_l, float total_r, float dry_l, float dry_r, float *out_l,
                                  float *out_r) {
  dap_lib_memory_push(&r->memory[0], total_l);
  dap_lib_memory_push(&r->memory[1], total_r);
  float wet_l = dap_lib_memory_get(&r->memory[0], r->cur_sample_delay);
  float wet_r = dap_lib_memory_get(&r->memory[1], r->cur_sample_delay);
  if (r->pre_fade) dap_reverb_pre_fade(r, &wet_l, &wet_r);
  *out_l = r->cur_wet * wet_l + r->cur_dry * dry_l;
  *out_r = r->cur_wet * wet_r + r->cur_dry * dry_r;

  r->cur_delay_increment += r->d_delay_increment;
  r->cur_sample_delay += r->cur_delay_increment;
  r->cur_sample_delay = dap_lib_clamp(r->cur_sample_delay, DAP_REVERB_MIN_DELAY, r->max_delay);
  r->cur_dry += r->d_dry;
  r->cur_wet += r->d_wet;
  r->cur_high += r->d_high;
  r->cur_high_amplitude += r->d_high_amplitude;
  r->cur_low_pre += r->d_low_pre;
  r->cur_high_pre += r->d_high_pre;
  r->cur_low += r->d_low;
}

DAP_INLINE void dap_reverb_tick(dap_reverb *r, float in_l, float in_r, float *out_l, float *out_r) {
  if (r->phase == 0) dap_reverb_begin(r);
  if (r->gliding) dap_reverb_glide_sample(r);
  float feedback_read[4][4], allpass_out[4][4], write[4][4], store[4][4];
  for (int l = 0; l < 4; ++l) r->cur_chorus_amount[l] += r->d_chorus_amount[l];
  for (int l = 0; l < 4; ++l) {
    float real = r->chorus_real[l] * r->chorus_increment_real - r->chorus_imaginary[l] * r->chorus_increment_imaginary;
    r->chorus_real[l] = real;
    r->chorus_imaginary[l] = r->chorus_imaginary[l] * r->chorus_increment_real + real * r->chorus_increment_imaginary;
  }
  for (int l = 0; l < 4; ++l) {
    float real = r->chorus_real[l] * r->cur_chorus_amount[l];
    float imaginary = r->chorus_imaginary[l] * r->cur_chorus_amount[l];
    float offsets[4] = { r->delay[0][l] + real, r->delay[1][l] - real, r->delay[2][l] + imaginary,
                         r->delay[3][l] - imaginary };
    for (int k = 0; k < 4; ++k)
      feedback_read[k][l] = dap_reverb_read_feedback(r, r->feedback_memories[4 * k + l] + 1, offsets[k]);
  }
  if (r->fade) { /* the old read positions, faded out */
    float g = dap_reverb_fade_gain(r);
    for (int l = 0; l < 4; ++l) {
      float real = r->chorus_real[l] * r->chorus_from[l];
      float imaginary = r->chorus_imaginary[l] * r->chorus_from[l];
      float offsets[4] = { r->delay_from[0][l] + real, r->delay_from[1][l] - real, r->delay_from[2][l] + imaginary,
                           r->delay_from[3][l] - imaginary };
      for (int k = 0; k < 4; ++k) {
        float from = dap_reverb_read_feedback(r, r->feedback_memories[4 * k + l] + 1, offsets[k]);
        feedback_read[k][l] = from + g * (feedback_read[k][l] - from);
      }
    }
    r->fade--;
  }

  /* input = (L, R, 0, 0) + swapVoices of it; the pre-filters run on lanes 0 and 1, which lanes 2 and 3 repeat. */
  float input[4] = { in_l + 0.0f, in_r + 0.0f, 0.0f + in_l, 0.0f + in_r };
  float scaled_input[4];
  for (int c = 0; c < 2; ++c) {
    float high = dap_lib_one_pole_tick_basic(&r->high_pre[c], input[c], r->cur_high_pre);
    float filtered = dap_lib_one_pole_tick_basic(&r->low_pre[c], input[c], r->cur_low_pre) - high;
    scaled_input[c] = scaled_input[c + 2] = filtered * 0.25f;
  }

  uint32_t allpass_write_index = r->write_index & r->poly_allpass_mask;
  for (int k = 0; k < 4; ++k) {
    float *lookup = r->allpass[k];
    for (int l = 0; l < 4; ++l) {
      float allpass_read = lookup[(r->write_index * 4u - r->allpass_offset[k][l]) & r->allpass_mask];
      float allpass_delay_input = feedback_read[k][l] - allpass_read * 0.6f; /* kAllpassFeedback */
      lookup[4u * allpass_write_index + (uint32_t)l] = dap_flush(scaled_input[l] + allpass_delay_input);
      allpass_out[k][l] = allpass_read + allpass_delay_input * 0.6f;
    }
  }

  float total_rows[4];
  for (int l = 0; l < 4; ++l)
    total_rows[l] = ((allpass_out[0][l] + allpass_out[1][l]) + allpass_out[2][l]) + allpass_out[3][l];
  float rows_quarter = dap_reverb_sum(total_rows) * 0.25f;
  for (int k = 0; k < 4; ++k) {
    float adjacent = (((allpass_out[k][0] + allpass_out[k][1]) + allpass_out[k][2]) + allpass_out[k][3]) * -0.5f;
    for (int l = 0; l < 4; ++l) {
      float other_feedback = dap_lib_mul_add(rows_quarter, total_rows[l], -0.5f);
      float w = other_feedback + allpass_out[k][l];
      w += adjacent;
      float high_filtered = dap_lib_one_pole_tick_basic(&r->high_shelf[k][l], w, r->cur_high);
      w = high_filtered + r->cur_high_amplitude * (w - high_filtered);
      float low_filtered = dap_lib_one_pole_tick_basic(&r->low_shelf[k][l], w, r->cur_low);
      w -= low_filtered * r->cur_low_amplitude;
      write[k][l] = w;
      r->cur_decay[k][l] += r->d_decay[k][l];
      store[k][l] = dap_flush(r->cur_decay[k][l] * w);
      r->feedback_memories[4 * k + l][1u + r->write_index] = store[k][l];
    }
  }
  r->write_index = (r->write_index + 1u) & r->feedback_mask;

  float total_allpass[4];
  for (int l = 0; l < 4; ++l) total_allpass[l] = ((store[0][l] + store[1][l]) + store[2][l]) + store[3][l];
  float allpass_quarter = dap_reverb_sum(total_allpass) * 0.25f;
  float total[4], forward[4];
  for (int l = 0; l < 4; ++l) {
    total[l] = ((write[0][l] + write[1][l]) + write[2][l]) + write[3][l];
    forward[l] = 0.0f;
  }
  for (int k = 0; k < 4; ++k) {
    float adjacent = (((store[k][0] + store[k][1]) + store[k][2]) + store[k][3]) * -0.5f;
    for (int l = 0; l < 4; ++l) {
      float feed_forward = dap_lib_mul_add(allpass_quarter, total_allpass[l], -0.5f) + store[k][l];
      feed_forward += adjacent;
      float term = feed_forward * r->cur_decay[k][l];
      forward[l] = k == 0 ? term : forward[l] + term;
    }
  }
  for (int l = 0; l < 4; ++l) total[l] += forward[l] * 0.125f;

  dap_reverb_finish(r, total[0] + total[2], total[1] + total[3], input[0], input[1], out_l, out_r);

  if (++r->phase == DAP_REVERB_BLOCK) {
    r->sample_delay_increment = r->cur_delay_increment;
    r->sample_delay = r->cur_sample_delay;
    for (int c = 0; c < 2; ++c) {
      dap_lib_one_pole_flush(&r->low_pre[c]);
      dap_lib_one_pole_flush(&r->high_pre[c]);
    }
    for (int k = 0; k < 4; ++k)
      for (int l = 0; l < 4; ++l) {
        dap_lib_one_pole_flush(&r->low_shelf[k][l]);
        dap_lib_one_pole_flush(&r->high_shelf[k][l]);
      }
    r->phase = 0;
  }
}

#ifdef __wasm_simd128__
#include "../lib/simd.h"

/* The 16 lines as Vital computes them: four f32x4, one per container k, lane l of vector k being line 4 k + l (the
   [k][l] of the scalar tick). dap_reverb_process loads the network's state into this struct at its start and stores it
   back at its end, so dap_reverb keeps its layout and dap_reverb_tick its scalar path for glue code. The pre-filters
   run on (L, R, L, R): lanes 2 and 3 repeat lanes 0 and 1, as in the scalar tick. Lane l of every value computes what
   the scalar tick computes for [k][l], operation for operation (c/lib/simd.h); feedback and allpass reads and the
   feedback writes go to 16 separate memories and stay per lane, and the predelay and the mix stay scalar.
   VERIFIED: tests/lib/simd.test.ts renders every parameter, a reset and a 7 s tail down to exact zeros through this
   path and through the scalar one (the module built without -msimd128), in random block splits: equal bit for bit.
   VERIFIED (scripts/ab.mjs against main's scalar build, 2026-12-04, Apple M5 Max, 40 rounds of 1 s after 20 s of
   warm-up, median ns per sample, stereo): Node 26.13.1 45.4 -> 24.6 (x0.54), Bun 1.4.3 52.2 -> 26.4 (x0.51). */
typedef struct {
  dap_lib4_one_pole low_shelf[4], high_shelf[4], low_pre, high_pre;
  dap_f32x4 cur_decay[4], d_decay[4], delay[4];
  v128_t allpass_offset[4];
  dap_f32x4 cur_chorus_amount, d_chorus_amount, chorus_real, chorus_imaginary;
  dap_f32x4 delay_from[4], chorus_from; /* during a size crossfade */
} dap_reverb4;

/* The running block's values, which dap_reverb_begin sets in r. */
DAP_INLINE void dap_reverb4_load_block(dap_reverb4 *v, const dap_reverb *r) {
  for (int k = 0; k < 4; ++k) {
    v->cur_decay[k] = dap_lib4_load(r->cur_decay[k]);
    v->d_decay[k] = dap_lib4_load(r->d_decay[k]);
    v->delay[k] = dap_lib4_load(r->delay[k]);
    v->allpass_offset[k] = wasm_v128_load(r->allpass_offset[k]);
  }
  v->cur_chorus_amount = dap_lib4_load(r->cur_chorus_amount);
  v->d_chorus_amount = dap_lib4_load(r->d_chorus_amount);
  v->chorus_real = dap_lib4_load(r->chorus_real);
  v->chorus_imaginary = dap_lib4_load(r->chorus_imaginary);
  if (r->fade) {
    for (int k = 0; k < 4; ++k) v->delay_from[k] = dap_lib4_load(r->delay_from[k]);
    v->chorus_from = dap_lib4_load(r->chorus_from);
  }
}

DAP_INLINE void dap_reverb4_load(dap_reverb4 *v, const dap_reverb *r) {
  for (int k = 0; k < 4; ++k) {
    const dap_lib_one_pole *lo = r->low_shelf[k], *hi = r->high_shelf[k];
    dap_lib4_one_pole_gather(&v->low_shelf[k], &lo[0], &lo[1], &lo[2], &lo[3]);
    dap_lib4_one_pole_gather(&v->high_shelf[k], &hi[0], &hi[1], &hi[2], &hi[3]);
  }
  dap_lib4_one_pole_gather(&v->low_pre, &r->low_pre[0], &r->low_pre[1], &r->low_pre[0], &r->low_pre[1]);
  dap_lib4_one_pole_gather(&v->high_pre, &r->high_pre[0], &r->high_pre[1], &r->high_pre[0], &r->high_pre[1]);
  if (r->phase) dap_reverb4_load_block(v, r); /* at phase 0 the next tick begins a block and loads it */
  else v->cur_chorus_amount = dap_lib4_load(r->cur_chorus_amount); /* the depth reached, which that tick stores back */
}

DAP_INLINE void dap_reverb4_store(const dap_reverb4 *v, dap_reverb *r) {
  for (int k = 0; k < 4; ++k)
    for (int l = 0; l < 4; ++l) {
      dap_lib4_one_pole_scatter(&v->low_shelf[k], &r->low_shelf[k][l], l);
      dap_lib4_one_pole_scatter(&v->high_shelf[k], &r->high_shelf[k][l], l);
    }
  for (int c = 0; c < 2; ++c) {
    dap_lib4_one_pole_scatter(&v->low_pre, &r->low_pre[c], c);
    dap_lib4_one_pole_scatter(&v->high_pre, &r->high_pre[c], c);
  }
  for (int k = 0; k < 4; ++k) dap_lib4_store(r->cur_decay[k], v->cur_decay[k]);
  dap_lib4_store(r->cur_chorus_amount, v->cur_chorus_amount);
  dap_lib4_store(r->chorus_real, v->chorus_real);
  dap_lib4_store(r->chorus_imaginary, v->chorus_imaginary);
}

/* dap_reverb_read_feedback for the four lines of container k: one 4-float load per line, transposed so that vector p
   holds point p of every line (Vital's getValueMatrix and transpose). */
DAP_INLINE dap_f32x4 dap_reverb4_read_feedback(const dap_reverb *r, int k, float write_index, dap_f32x4 offset) {
  dap_f32x4 write_offset = write_index - offset;
  dap_f32x4 floored_offset = dap_lib4_floor(write_offset);
  dap_f32x4 t = write_offset - floored_offset;
  dap_f32x4 w[4], p[4];
  dap_lib4_polynomial_weights(t, w);
  v128_t index = wasm_v128_and(dap_lib4_to_int(floored_offset), wasm_i32x4_splat((int32_t)r->feedback_mask));
  float *const *lines = r->feedback_memories + 4 * k;
  p[0] = dap_lib4_load(lines[0] + 1 + (uint32_t)wasm_i32x4_extract_lane(index, 0));
  p[1] = dap_lib4_load(lines[1] + 1 + (uint32_t)wasm_i32x4_extract_lane(index, 1));
  p[2] = dap_lib4_load(lines[2] + 1 + (uint32_t)wasm_i32x4_extract_lane(index, 2));
  p[3] = dap_lib4_load(lines[3] + 1 + (uint32_t)wasm_i32x4_extract_lane(index, 3));
  dap_lib4_transpose(&p[0], &p[1], &p[2], &p[3]);
  return dap_lib4_weighted_sum(w, p);
}

/* One container's read during a size crossfade: the old positions' read faded into `read`. Not inlined: inside the
   tick, the crossfade's branch made every sample 20% slower in Bun 1.4.3 (JSC), fading or not; here it costs a call
   per container while a crossfade runs (scripts/ab.mjs, 2026-12-06). */
static inline __attribute__((noinline)) dap_f32x4 dap_reverb4_fade_read(const dap_reverb *r, int k, float write_index,
                                                                       dap_f32x4 old_offset, dap_f32x4 read, float g) {
  dap_f32x4 from = dap_reverb4_read_feedback(r, k, write_index, old_offset);
  return from + dap_lib4_splat(g) * (read - from);
}

/* Lane k of v in all lanes, for k = 0 to 3. */
DAP_INLINE void dap_reverb4_broadcasts(dap_f32x4 v, dap_f32x4 out[4]) {
  out[0] = dap_lib4_broadcast(v, 0);
  out[1] = dap_lib4_broadcast(v, 1);
  out[2] = dap_lib4_broadcast(v, 2);
  out[3] = dap_lib4_broadcast(v, 3);
}

/* dap_reverb_tick on four vectors. */
DAP_INLINE void dap_reverb4_tick(dap_reverb *r, dap_reverb4 *v, float in_l, float in_r, float *out_l, float *out_r) {
  if (r->phase == 0) {
    dap_lib4_store(r->cur_chorus_amount, v->cur_chorus_amount); /* the depth reached, where a crossfade starts */
    dap_reverb_begin(r);
    dap_reverb4_load_block(v, r);
  }
  if (r->gliding) dap_reverb_glide_sample(r);
  dap_f32x4 feedback_read[4], allpass_out[4], write[4], store[4], adjacent[4];
  v->cur_chorus_amount += v->d_chorus_amount;
  dap_f32x4 real = v->chorus_real * r->chorus_increment_real - v->chorus_imaginary * r->chorus_increment_imaginary;
  v->chorus_real = real;
  v->chorus_imaginary = v->chorus_imaginary * r->chorus_increment_real + real * r->chorus_increment_imaginary;
  dap_f32x4 real_amount = v->chorus_real * v->cur_chorus_amount;
  dap_f32x4 imaginary_amount = v->chorus_imaginary * v->cur_chorus_amount;
  float write_index = (float)(int32_t)r->write_index;
  feedback_read[0] = dap_reverb4_read_feedback(r, 0, write_index, v->delay[0] + real_amount);
  feedback_read[1] = dap_reverb4_read_feedback(r, 1, write_index, v->delay[1] - real_amount);
  feedback_read[2] = dap_reverb4_read_feedback(r, 2, write_index, v->delay[2] + imaginary_amount);
  feedback_read[3] = dap_reverb4_read_feedback(r, 3, write_index, v->delay[3] - imaginary_amount);
  if (r->fade) { /* the old read positions, faded out */
    float g = dap_reverb_fade_gain(r);
    dap_f32x4 real_from = v->chorus_real * v->chorus_from, imaginary_from = v->chorus_imaginary * v->chorus_from;
    feedback_read[0] = dap_reverb4_fade_read(r, 0, write_index, v->delay_from[0] + real_from, feedback_read[0], g);
    feedback_read[1] = dap_reverb4_fade_read(r, 1, write_index, v->delay_from[1] - real_from, feedback_read[1], g);
    feedback_read[2] = dap_reverb4_fade_read(r, 2, write_index, v->delay_from[2] + imaginary_from, feedback_read[2], g);
    feedback_read[3] = dap_reverb4_fade_read(r, 3, write_index, v->delay_from[3] - imaginary_from, feedback_read[3], g);
    r->fade--;
  }

  dap_f32x4 input = dap_lib4_make(in_l, in_r, in_l, in_r) + 0.0f;
  dap_f32x4 high = dap_lib4_one_pole_tick_basic(&v->high_pre, input, dap_lib4_splat(r->cur_high_pre));
  dap_f32x4 filtered = dap_lib4_one_pole_tick_basic(&v->low_pre, input, dap_lib4_splat(r->cur_low_pre)) - high;
  dap_f32x4 scaled_input = filtered * 0.25f;

  uint32_t allpass_write_index = r->write_index & r->poly_allpass_mask;
  v128_t allpass_base = wasm_i32x4_splat((int32_t)(r->write_index * 4u));
  v128_t allpass_mask = wasm_i32x4_splat((int32_t)r->allpass_mask);
  for (int k = 0; k < 4; ++k) {
    float *lookup = r->allpass[k];
    v128_t index = wasm_v128_and(wasm_i32x4_sub(allpass_base, v->allpass_offset[k]), allpass_mask);
    dap_f32x4 allpass_read = dap_lib4_make(lookup[(uint32_t)wasm_i32x4_extract_lane(index, 0)],
                                             lookup[(uint32_t)wasm_i32x4_extract_lane(index, 1)],
                                             lookup[(uint32_t)wasm_i32x4_extract_lane(index, 2)],
                                             lookup[(uint32_t)wasm_i32x4_extract_lane(index, 3)]);
    dap_f32x4 allpass_delay_input = feedback_read[k] - allpass_read * 0.6f; /* kAllpassFeedback */
    dap_lib4_store(lookup + 4u * allpass_write_index, dap_lib4_flush(scaled_input + allpass_delay_input));
    allpass_out[k] = allpass_read + allpass_delay_input * 0.6f;
  }

  dap_f32x4 total_rows = ((allpass_out[0] + allpass_out[1]) + allpass_out[2]) + allpass_out[3];
  dap_f32x4 other_feedback = dap_lib4_mul_add(dap_lib4_splat(dap_lib4_sum(total_rows) * 0.25f), total_rows,
                                                dap_lib4_splat(-0.5f));
  dap_f32x4 t0 = allpass_out[0], t1 = allpass_out[1], t2 = allpass_out[2], t3 = allpass_out[3];
  dap_lib4_transpose(&t0, &t1, &t2, &t3);
  dap_reverb4_broadcasts((((t0 + t1) + t2) + t3) * -0.5f, adjacent);
  dap_f32x4 cur_high = dap_lib4_splat(r->cur_high), cur_low = dap_lib4_splat(r->cur_low);
  uint32_t feedback_write = 1u + r->write_index;
  for (int k = 0; k < 4; ++k) {
    dap_f32x4 w = other_feedback + allpass_out[k];
    w += adjacent[k];
    dap_f32x4 high_filtered = dap_lib4_one_pole_tick_basic(&v->high_shelf[k], w, cur_high);
    w = high_filtered + r->cur_high_amplitude * (w - high_filtered);
    dap_f32x4 low_filtered = dap_lib4_one_pole_tick_basic(&v->low_shelf[k], w, cur_low);
    w -= low_filtered * r->cur_low_amplitude;
    write[k] = w;
    v->cur_decay[k] += v->d_decay[k];
    store[k] = dap_lib4_flush(v->cur_decay[k] * w);
    float *const *lines = r->feedback_memories + 4 * k;
    lines[0][feedback_write] = dap_lib4_lane(store[k], 0);
    lines[1][feedback_write] = dap_lib4_lane(store[k], 1);
    lines[2][feedback_write] = dap_lib4_lane(store[k], 2);
    lines[3][feedback_write] = dap_lib4_lane(store[k], 3);
  }
  r->write_index = (r->write_index + 1u) & r->feedback_mask;

  dap_f32x4 total_allpass = ((store[0] + store[1]) + store[2]) + store[3];
  dap_f32x4 other_feedback_allpass = dap_lib4_mul_add(dap_lib4_splat(dap_lib4_sum(total_allpass) * 0.25f),
                                                        total_allpass, dap_lib4_splat(-0.5f));
  dap_f32x4 total = ((write[0] + write[1]) + write[2]) + write[3];
  t0 = store[0], t1 = store[1], t2 = store[2], t3 = store[3];
  dap_lib4_transpose(&t0, &t1, &t2, &t3);
  dap_reverb4_broadcasts((((t0 + t1) + t2) + t3) * -0.5f, adjacent);
  dap_f32x4 forward = dap_lib4_splat(0.0f);
  for (int k = 0; k < 4; ++k) {
    dap_f32x4 feed_forward = other_feedback_allpass + store[k];
    feed_forward += adjacent[k];
    dap_f32x4 term = feed_forward * v->cur_decay[k];
    forward = k == 0 ? term : forward + term;
  }
  total += forward * 0.125f;

  dap_reverb_finish(r, dap_lib4_lane(total, 0) + dap_lib4_lane(total, 2),
                    dap_lib4_lane(total, 1) + dap_lib4_lane(total, 3), dap_lib4_lane(input, 0),
                    dap_lib4_lane(input, 1), out_l, out_r);

  if (++r->phase == DAP_REVERB_BLOCK) {
    r->sample_delay_increment = r->cur_delay_increment;
    r->sample_delay = r->cur_sample_delay;
    dap_lib4_one_pole_flush(&v->low_pre);
    dap_lib4_one_pole_flush(&v->high_pre);
    for (int k = 0; k < 4; ++k) {
      dap_lib4_one_pole_flush(&v->low_shelf[k]);
      dap_lib4_one_pole_flush(&v->high_shelf[k]);
    }
    r->phase = 0;
  }
}
#endif

DAP_INLINE void dap_reverb_process(dap_reverb *r, const float *in_l, const float *in_r, float *out_l, float *out_r,
                                   uint32_t frames) {
  dap_reverb s = *r;
#ifdef __wasm_simd128__
  dap_reverb4 v;
  dap_reverb4_load(&v, &s);
  for (uint32_t i = 0; i < frames; i++) dap_reverb4_tick(&s, &v, in_l[i], in_r[i], &out_l[i], &out_r[i]);
  dap_reverb4_store(&v, &s);
#else
  for (uint32_t i = 0; i < frames; i++) dap_reverb_tick(&s, in_l[i], in_r[i], &out_l[i], &out_r[i]);
#endif
  *r = s;
}

#endif
