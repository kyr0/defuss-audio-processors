/* Stereo feedback delay, ported from Vital (vendor/vital/src/synthesis/effects/delay.cpp and delay.h, Delay with
   StereoMemory, Copyright 2013-2019 Matt Tytel, GPL-3.0-or-later). This is Vital's delay effect; effects/delay_line
   is this library's plain fractional delay line and stays separate. Each channel reads its memory (c/lib/memory.h,
   Catmull-Rom interpolation) `period` samples back, writes the input plus the read times `feedback` through a
   saturator and a filter, and outputs an equal-power crossfade of the input and the read.

   The time is set as a frequency, as in Vital: the echo repeats `frequency` times per second. Its period in samples,
   rate / frequency, reaches the read through two smoothers: the frequency glides toward its target with a 20 ms
   half-life (one step per 64-sample block), and the period then moves half the remaining way per block. An echo
   arrives period + 1 samples after its input: the read happens before the write, one sample behind the newest. The
   memory holds a power of two of at least `capacity` seconds (Vital's size rounding), and the period is clamped to
   [3, that size - 3] samples. Why a frequency: Vital's tempo sync hands the delay a rate, and gliding in frequency
   makes a time change sweep the pitch of the repeats evenly; a time parameter would need a reciprocal per block
   (effects/delay_line takes seconds and glides the time itself).

   Styles (Vital's enum Style; the port numbers them 0 to 6, skipping Vital's kNumStyles = 4):
   0 mono (Vital 0) and 1 stereo (1): each channel delays itself; stereo times the right channel by frequencyAux.
   2 pingPong (Vital kPingPong = 2): the input is summed to mono, (L + R) / sqrt 2, and written crosswise into the
     right line; each line's read is written into the other, the right one's at feedback 1 (forced), so the echoes
     alternate right, left, right with `feedback` per round trip.
   3 midPingPong (Vital kMidPingPong = 3): each input feeds its own line, the lines swap on every pass, and the left
     period is the sum of both channels' periods.
   These four filter the written signal through a band of two one-poles from (filterCutoff - 96 filterSpread) to
   (filterCutoff + 96 filterSpread) notes, gain-compensated by 1 + (lower corner / upper corner), after saturating
   it with futils::hardTanh at 8 times the level (saturateLarge).
   4 clampedDampened (Vital 5): saturateLarge, then one lowpass at note 60 + 76 damping.
   5 clampedUnfiltered (Vital 6; also Vital 4): saturated by futils::hardTanh, no filter.
   6 unclampedUnfiltered (Vital 7): neither saturated nor filtered.

   Parameters, in Vital's input order and units: wet 0 to 1 (equal-power crossfade, futils::equalPowerFade); frequency
   and frequencyAux in Hz (frequencyAux is the right channel's in the stereo and both ping-pong styles); feedback -1 to
   1; damping 0 to 1; style as above; filterCutoff in MIDI notes; filterSpread 0 to 1 (the band's half-width in units of
   8 octaves).
   VERIFIED: the defaults and most ranges are Vital's delay parameters in vendor/vital/src/common/synth_parameters.cpp,
   which DelayModule passes on unscaled (all linear but the frequencies): delay_dry_wet 0 to 1, default 0.3334;
   delay_feedback -1 to 1, default 0.5; delay_filter_cutoff 8 to 136 notes, default 60; delay_filter_spread 0 to 1,
   default 1; delay_style 0 to 3, default 0. The frequencies are delay_frequency and delay_aux_frequency, -2 to 9,
   default 2, exponential: ExponentialScale clamps them and computes 2^x Hz, so 0.25 to 512 Hz, default 4 Hz
   (futils::pow gives 4.0000014). Vital's default patch syncs them instead (delay_sync 1, delay_tempo 9: 2 cycles per
   beat), which at the default 120 bpm is 4 Hz too. Three ranges stay wider, explicitly, because Vital's Delay
   processor gets more than the delay parameters give it: the frequencies span 0.01 to 20,000 Hz, since tempo sync
   reaches down to 1/72 Hz (dotted 1/16 cycle per beat at 20 bpm) and Vital's flanger drives this delay up to its
   kMaxFrequency of 20,000 Hz; styles 4 to 6 are Delay's own (the flanger uses kClampedUnfiltered); and damping, 0 to
   1, has no parameter at all (no module plugs Delay::kDamping, so Vital runs it at 0, the default here).
   Vital ramps wet, dry, feedback, period and the filter coefficients across each process() call; the port does that per
   64-sample block counted from the stream start, with the parameters latched at the block's start. The state after init
   is Vital's after construction: the frequency starts at 2 Hz (so a target of 2 Hz does not glide, and the default of 4
   Hz glides in from it, as in Vital), the period at 100 samples, wet and dry at 0. A reset is Vital's hardReset: it
   clears the memory and the filters; the time smoothers keep their values. Values written to the memory and the filter
   states below 1e-20 become 0 (Wasm has no flush-to-zero mode).
   Time changes crossfade, this port's deliberate deviation. In Vital a new frequency glides (20 ms half-life, then the
   period halves its distance per block), which reads the memory far faster than it is written: a jump from 4 to
   5000 Hz moves the read 6,000 samples in the first block, and tests/click.ts scored it 1876.4 (2008.9 for 15 kHz).
   Here a change of a channel's period target (frequency, frequencyAux, or a style that changes which one a channel
   takes) after the first block crossfades: the reads stay where they are, new reads start at the targets, which the
   glides then hold, and each channel's read is old + g (new - old) for 480 samples at 48 kHz (DAP_DELAY_FADE, 10 ms),
   g a smoothstep, 3 t^2 - 2 t^3, which starts and ends with zero slope; the faded read is what is fed back and what is
   heard. A change during a crossfade waits for its end. The glide from Vital's initial 2 Hz toward the frequencies set
   before the first block stays Vital's (its first blocks read a still empty memory). Why a crossfade rather than a
   gentler glide: the times span 50 us to 100 s, and a glide that reads the line at a musical speed (an octave up
   reads it twice as fast) takes at least as long as the change itself, seconds for a tempo-synced switch from a
   quarter to an eighth note at a slow tempo, while a crossfade reaches any time in 10 ms without bending the echoes'
   pitch. The tape-like bend is the cost; chorus and flanger run their delays through dap_multi_delay below, whose
   glides follow their LFOs; the flanger crossfades there too when its center or phase offset changes
   (dap_multi_delay_fade). Why the amplitude-
   complementary fade: the read is fed back, and old + g (new - old) never exceeds the larger read, so the loop gain
   stays at or below Vital's. While a crossfade runs, its samples take the scalar path (dap_delay_sample), which
   computes the same bits as the vector one; a reset ends a crossfade.
   VERIFIED: tests/effects/delay.test.ts measures click scores below 3 for frequency jumps to 25% and 75% of the range
   and both ends, frequencyAux in the stereo and ping-pong styles, and style changes (at most 1.17, to 0.01 Hz); and a
   change from 2 to 4 Hz that follows old + g (new - old) within 1e-6 and then delays by 12,001 samples exactly; a
   change in the first block after a crossfade starts its own at once. Vital's recordings glide, so the fixture tests
   replay them through a build with DAP_DELAY_VITAL_CHANGES 1, which keeps Vital's glide on every change; the impulse
   case, whose glide comes from the initial 2 Hz alone, also runs through the shipped module, and without time changes
   both builds give the same bits in every style.
   VERIFIED (2026-12-06): this build renders bit for bit what 5c848f2 renders at the defaults and with each parameter
   held at 25% and 75% of its range (styles 0 to 6), stereo noise at 0.7 with a 0.25 s tail, 2,640,000 samples,
   through 5c848f2's wasm/effects/delay.wasm (render() with the spec's wasm overridden); wasm/effects/chorus.wasm and
   flanger.wasm compile to the same bytes as 5c848f2's.
   VERIFIED (scripts/ab.mjs against 5c848f2's build, 2026-12-06, Apple M5 Max under other agents' load (load average 8
   to 13), 20 rounds of 1 s after 20 s of warm-up, median ns per sample, stereo noise, no events, Node 26.13.1 / Bun
   1.4.3): 5.46 -> 5.75 / 5.10 -> 5.12 (x1.05 / x1.00; an earlier run of the same code but one per-block
   line gave x0.96 / x1.05, so within the runs' noise). With the crossfade's scalar stretch inline in
   dap_delay_process Bun ran x1.23 to x1.26; in a noinline function (dap_delay_fade_run) x1.00 to x1.05.
   VERIFIED (2026-12-07): wasm/effects/delay.wasm compiles to the same bytes as 3d87fea's (cmp) after the chorus's and
   flanger's glides and crossfades were added to this header: dap_delay is unchanged. Its click scores stay below 3
   (scripts/click-scores.ts: wet 2.96, the rest 1.01 at most).
   VERIFIED: per tests/effects/delay.test.ts, the port equals Vital's output bit for bit on noise, a burst and a sine
   across all seven styles with parameter steps, and on an impulse through a frequency glide up to the flushed tail (at
   most 6.7e-22 apart).
   VERIFIED: per the same tests, at 2 Hz, Vital's initial frequency, an impulse returns exactly 24,001 samples later
   with gain 1, then -0.5 and 0.25 at feedback -0.5; after the glide to 8 Hz the echo peaks at 6,001 samples (above
   0.999). A capacity of 0.1 s at 48 kHz gets 8,192 samples and a longest delay of 8,190. Ping-pong puts the first echo
   of a left impulse on the right at gain 1 / sqrt 2, the second on the left, the third on the right at half. */
#ifndef DAP_DELAY_H
#define DAP_DELAY_H

#include "../lib/futils.h"
#include "../lib/memory.h"
#include "../lib/one_pole.h"
#include "../lib/smooth.h"

/* Test builds set DAP_DELAY_VITAL_CHANGES to 1: parameter changes then apply as in Vital's recordings, to replay them:
   a time change of the delay glides, the chorus's and flanger's parameter glides take no time (DAP_DELAY_GLIDE_SECONDS)
   and the flanger's time changes glide instead of crossfading. */
#ifndef DAP_DELAY_VITAL_CHANGES
#define DAP_DELAY_VITAL_CHANGES 0
#endif
#define DAP_DELAY_FADE DAP_SMOOTH_SECONDS /* s: the crossfade from the old read positions to the new ones */
#if DAP_DELAY_VITAL_CHANGES
#define DAP_DELAY_GLIDE_SECONDS 0.0f
#else
#define DAP_DELAY_GLIDE_SECONDS DAP_SMOOTH_SECONDS /* the two-stage glides of chorus and flanger parameters */
#endif

enum {
  DAP_DELAY_WET = 0,           /* 0 to 1 */
  DAP_DELAY_FREQUENCY = 1,     /* Hz */
  DAP_DELAY_FREQUENCY_AUX = 2, /* Hz, the right channel's in the stereo and ping-pong styles */
  DAP_DELAY_FEEDBACK = 3,      /* -1 to 1 */
  DAP_DELAY_DAMPING = 4,       /* 0 to 1, clampedDampened only */
  DAP_DELAY_STYLE = 5,         /* 0 to 6, see above */
  DAP_DELAY_FILTER_CUTOFF = 6, /* MIDI note */
  DAP_DELAY_FILTER_SPREAD = 7, /* 0 to 1 */
  DAP_DELAY_PARAMS = 8
};
enum { DAP_DELAY_MONO, DAP_DELAY_STEREO, DAP_DELAY_PING_PONG, DAP_DELAY_MID_PING_PONG, DAP_DELAY_CLAMPED_DAMPENED,
       DAP_DELAY_CLAMPED_UNFILTERED, DAP_DELAY_UNCLAMPED_UNFILTERED, DAP_DELAY_STYLES };
#define DAP_DELAY_BLOCK 64u
#define DAP_DELAY_MIN_SAMPLES 64 /* the port's smallest memory request, whatever the capacity */

typedef struct {
  float wet, frequency, frequency_aux, feedback, damping, filter_cutoff, filter_spread;
  uint32_t style;
} dap_delay_params;

typedef struct {
  float sample_rate;
  dap_delay_params next; /* set since the last block boundary */
  dap_lib_memory memory[2];
  /* Delay's members: the latest block's targets. */
  float last_frequency[2], feedback[2], period[2], wet, dry, filter_gain, low_coefficient, high_coefficient;
  dap_lib_one_pole low_pass[2], high_pass[2];
  /* The running block: its style, current values and their steps. */
  uint32_t style;
  float cur_feedback[2], cur_period[2], cur_wet, cur_dry, cur_filter_gain, cur_low, cur_high;
  float d_feedback[2], d_period[2], d_wet, d_dry, d_filter_gain, d_low, d_high;
  uint32_t phase; /* samples into the current 64-sample block */
  /* A time change's crossfade, this port's: each channel's period target without the glides as of the last block, the
     old read positions while the crossfade runs, its samples left and its length. */
  float target_period[2], from[2];
  uint32_t fade, fade_length;
  int started; /* a block has begun since init */
} dap_delay;

/* The memory request in samples for `capacity` seconds, as Vital's DelayModule computes it (kMaxDelayTime *
   sample rate, truncated), and never below DAP_DELAY_MIN_SAMPLES. */
DAP_INLINE int32_t dap_delay_request(float sample_rate, float capacity) {
  int32_t size = (int32_t)(dap_clamp(capacity, 0.0f, 600.0f) * sample_rate);
  return size > DAP_DELAY_MIN_SAMPLES ? size : DAP_DELAY_MIN_SAMPLES;
}

/* A two-stage glide (c/lib/smooth.h) stepped per sample and read once per 64-sample block of a Vital port: its value
   after the block's samples, which the port's per-block ramp then reaches at the block's end. At rest it costs one
   dap_smooth2_next and gives the target itself. */
DAP_INLINE float dap_delay_glide_block(dap_smooth2 *s) {
  float v = dap_smooth2_next(s);
  for (uint32_t i = 1; i < DAP_DELAY_BLOCK && dap_smooth2_moving(s); ++i) v = dap_smooth2_next(s);
  return v;
}

/* Floats of caller memory dap_delay_init needs: both channels' memories. */
DAP_INLINE uint32_t dap_delay_floats(float sample_rate, float capacity) {
  return 2u * dap_lib_memory_floats(dap_delay_request(sample_rate, capacity));
}

DAP_INLINE void dap_delay_set(dap_delay *d, uint32_t param, float value) {
  dap_delay_params *n = &d->next;
  switch (param) {
    case DAP_DELAY_WET: n->wet = dap_clamp(value, 0.0f, 1.0f); break;
    case DAP_DELAY_FREQUENCY: n->frequency = dap_clamp(value, 0.01f, 20000.0f); break;
    case DAP_DELAY_FREQUENCY_AUX: n->frequency_aux = dap_clamp(value, 0.01f, 20000.0f); break;
    case DAP_DELAY_FEEDBACK: n->feedback = dap_clamp(value, -1.0f, 1.0f); break;
    case DAP_DELAY_DAMPING: n->damping = dap_clamp(value, 0.0f, 1.0f); break;
    case DAP_DELAY_STYLE: n->style = (uint32_t)(dap_clamp(value, 0.0f, (float)(DAP_DELAY_STYLES - 1)) + 0.5f); break;
    case DAP_DELAY_FILTER_CUTOFF: n->filter_cutoff = dap_clamp(value, 8.0f, 136.0f); break;
    case DAP_DELAY_FILTER_SPREAD: n->filter_spread = dap_clamp(value, 0.0f, 1.0f); break;
    default: break;
  }
}

/* Delay::hardReset. */
DAP_INLINE void dap_delay_reset(dap_delay *d) {
  for (int c = 0; c < 2; ++c) {
    dap_lib_memory_clear_all(&d->memory[c]);
    dap_lib_one_pole_reset(&d->low_pass[c]);
    dap_lib_one_pole_reset(&d->high_pass[c]);
  }
  d->filter_gain = 0.0f;
  d->fade = 0; /* a crossfade between two reads of a cleared memory would add nothing */
}

/* mem: dap_delay_floats(sample_rate, capacity) floats. */
DAP_INLINE void dap_delay_init(dap_delay *d, float sample_rate, float *mem, float capacity) {
  int32_t size = dap_delay_request(sample_rate, capacity);
  d->sample_rate = sample_rate;
  d->next = (dap_delay_params){ .wet = 0.3334f, .frequency = 4.0f, .frequency_aux = 4.0f, .feedback = 0.5f,
                                .damping = 0.0f, .filter_cutoff = 60.0f, .filter_spread = 1.0f,
                                .style = DAP_DELAY_MONO };
  dap_lib_memory_init(&d->memory[0], mem, size);
  dap_lib_memory_init(&d->memory[1], mem + dap_lib_memory_floats(size), size);
  for (int c = 0; c < 2; ++c) {
    d->last_frequency[c] = 2.0f;
    d->feedback[c] = 0.0f;
    d->period[c] = dap_lib_min(100.0f, (float)(size - 1)); /* kDefaultPeriod */
    d->cur_feedback[c] = d->cur_period[c] = d->d_feedback[c] = d->d_period[c] = 0.0f;
  }
  d->wet = d->dry = d->low_coefficient = d->high_coefficient = 0.0f;
  d->cur_wet = d->cur_dry = d->cur_filter_gain = d->cur_low = d->cur_high = 0.0f;
  d->d_wet = d->d_dry = d->d_filter_gain = d->d_low = d->d_high = 0.0f;
  d->style = DAP_DELAY_MONO;
  d->phase = 0;
  d->started = 0;
  d->fade_length = (uint32_t)lroundf(DAP_DELAY_FADE * sample_rate);
  if (d->fade_length < 1u) d->fade_length = 1u;
  dap_delay_reset(d);
}

/* Vital's style code for the port's. */
DAP_INLINE int dap_delay_vital_style(uint32_t style) { return style < 4u ? (int)style : (int)style + 1; }

/* The prologue of Delay::processWithInput for one 64-sample block, with the parameters latched now. */
DAP_INLINE void dap_delay_begin(dap_delay *d) {
  const dap_delay_params *n = &d->next;
  const float tick_increment = 1.0f / (float)DAP_DELAY_BLOCK;
  const float sample_rate = d->sample_rate;
  d->style = n->style;
  d->cur_wet = d->wet;
  d->cur_dry = d->dry;
  d->cur_filter_gain = d->filter_gain;
  d->cur_low = d->low_coefficient;
  d->cur_high = d->high_coefficient;
  for (int c = 0; c < 2; ++c) {
    d->cur_feedback[c] = d->feedback[c];
    d->cur_period[c] = d->period[c];
  }

  uint32_t s = d->style;
  int aux = s == DAP_DELAY_STEREO || s == DAP_DELAY_PING_PONG || s == DAP_DELAY_MID_PING_PONG;
  float target[2] = { n->frequency, aux ? n->frequency_aux : n->frequency };
  float decay = dap_lib_f_exp_half((float)DAP_DELAY_BLOCK / (0.02f * sample_rate)); /* kDelayHalfLife */
  float max_period = (float)dap_lib_memory_max_period(&d->memory[0]);
#if !DAP_DELAY_VITAL_CHANGES
  /* The periods the targets ask for, without the glides. A change of them after the first block crossfades: the reads
     stay where they are (from), new ones start at the targets, which the glides then hold; during a crossfade the
     reads hold still, and a change waits for its end. */
  float wanted[2] = { sample_rate / target[0], sample_rate / target[1] };
  if (s == DAP_DELAY_MID_PING_PONG) wanted[0] += wanted[1];
  for (int c = 0; c < 2; ++c) wanted[c] = dap_lib_clamp(wanted[c], 3.0f, max_period);
  int hold = d->fade != 0;
  if (!hold) {
    if (d->started && (wanted[0] != d->target_period[0] || wanted[1] != d->target_period[1])) {
      for (int c = 0; c < 2; ++c) {
        d->from[c] = d->cur_period[c];
        d->last_frequency[c] = target[c];
        d->cur_period[c] = d->period[c] = wanted[c];
      }
      d->fade = d->fade_length;
      hold = 1;
    }
    for (int c = 0; c < 2; ++c) d->target_period[c] = wanted[c];
  }
  d->started = 1;
#else
  const int hold = 0;
#endif
  float samples[2];
  for (int c = 0; c < 2; ++c) {
    if (hold) break;
    d->last_frequency[c] = dap_lib_interpolate(target[c], d->last_frequency[c], decay);
    samples[c] = sample_rate / d->last_frequency[c];
  }
  float wet = dap_lib_clamp(n->wet, 0.0f, 1.0f);
  d->wet = dap_lib_f_equal_power_fade(wet);
  d->dry = dap_lib_f_equal_power_fade_inverse(wet);
  d->feedback[0] = d->feedback[1] = dap_lib_clamp(n->feedback, -1.0f, 1.0f);
  if (s == DAP_DELAY_PING_PONG) d->cur_feedback[1] = d->feedback[1] = 1.0f;
  if (!hold) {
    if (s == DAP_DELAY_MID_PING_PONG) samples[0] += samples[1];
    for (int c = 0; c < 2; ++c) {
      d->period[c] = dap_lib_clamp(samples[c], 3.0f, max_period);
      d->period[c] = dap_lib_interpolate(d->cur_period[c], d->period[c], 0.5f);
    }
  } else {
    for (int c = 0; c < 2; ++c) d->period[c] = d->cur_period[c];
  }

  float radius = dap_lib_max(n->filter_spread * 8.0f * DAP_LIB_NOTES_PER_OCTAVE, 0.0f); /* getFilterRadius */
  float min_nyquist = sample_rate * 0.45351473923f;                                         /* kMinNyquistMult */
  float low_frequency = dap_lib_midi_note_to_frequency(n->filter_cutoff + radius);
  low_frequency = dap_lib_clamp(low_frequency, 1.0f, min_nyquist);
  d->low_coefficient = dap_lib_one_pole_coefficient(low_frequency, sample_rate);
  float high_frequency = dap_lib_midi_note_to_frequency(n->filter_cutoff - radius);
  high_frequency = dap_lib_clamp(high_frequency, 1.0f, min_nyquist);
  d->high_coefficient = dap_lib_one_pole_coefficient(high_frequency, sample_rate);
  d->filter_gain = high_frequency / low_frequency + 1.0f;
  if (s == DAP_DELAY_CLAMPED_DAMPENED) {
    float damping = dap_lib_clamp(n->damping, 0.0f, 1.0f);
    float damping_note = dap_lib_interpolate(60.0f, 136.0f, damping); /* kMinDampNote, kMaxDampNote */
    float damping_frequency = dap_lib_clamp(dap_lib_midi_note_to_frequency(damping_note), 1.0f, min_nyquist);
    d->low_coefficient = dap_lib_one_pole_coefficient(damping_frequency, sample_rate);
  }

  d->d_wet = (d->wet - d->cur_wet) * tick_increment;
  d->d_dry = (d->dry - d->cur_dry) * tick_increment;
  for (int c = 0; c < 2; ++c) {
    d->d_feedback[c] = (d->feedback[c] - d->cur_feedback[c]) * tick_increment;
    d->d_period[c] = (d->period[c] - d->cur_period[c]) * tick_increment;
  }
  d->d_filter_gain = (d->filter_gain - d->cur_filter_gain) * tick_increment;
  d->d_low = (d->low_coefficient - d->cur_low) * tick_increment;
  d->d_high = (d->high_coefficient - d->cur_high) * tick_increment;
}

/* saturateLarge: futils::hardTanh at 8 times the level. */
DAP_INLINE float dap_delay_saturate_large(float value) { return dap_lib_f_hard_tanh(value * 0.125f) * 8.0f; }

/* The band filter of the filtered styles for one channel: the value to write. */
DAP_INLINE float dap_delay_band(dap_delay *d, int c, float write_raw) {
  float low_pass_result = dap_lib_one_pole_tick_basic(&d->low_pass[c], write_raw * d->cur_filter_gain, d->cur_low);
  float second_pass_result = dap_lib_one_pole_tick_basic(&d->high_pass[c], low_pass_result, d->cur_high);
  return low_pass_result - second_pass_result;
}

/* One stereo sample of a begun block: the tick of the block's style, with Vital's ramps stepped around it. */
DAP_INLINE void dap_delay_sample(dap_delay *d, float in_l, float in_r, float *out_l, float *out_r) {
  const float in[2] = { in_l, in_r };
  uint32_t s = d->style;
  int filtered = s <= DAP_DELAY_MID_PING_PONG;
  for (int c = 0; c < 2; ++c) d->cur_feedback[c] += d->d_feedback[c];
  d->cur_wet += d->d_wet;
  d->cur_dry += d->d_dry;
  if (filtered) d->cur_filter_gain += d->d_filter_gain, d->cur_high += d->d_high;
  if (filtered || s == DAP_DELAY_CLAMPED_DAMPENED) d->cur_low += d->d_low;

  float read[2], write[2];
  for (int c = 0; c < 2; ++c) read[c] = dap_lib_memory_get(&d->memory[c], d->cur_period[c]);
  if (d->fade) { /* old + g (new - old), g a smoothstep 3 t^2 - 2 t^3 over the crossfade's samples */
    float t = (float)(d->fade_length - d->fade + 1u) / (float)d->fade_length, g = t * t * (3.0f - 2.0f * t);
    for (int c = 0; c < 2; ++c) {
      float old = dap_lib_memory_get(&d->memory[c], d->from[c]);
      read[c] = old + g * (read[c] - old);
    }
    d->fade--;
  }
  switch (s) {
    case DAP_DELAY_UNCLAMPED_UNFILTERED:
      for (int c = 0; c < 2; ++c) write[c] = in[c] + read[c] * d->cur_feedback[c];
      break;
    case DAP_DELAY_CLAMPED_UNFILTERED:
      for (int c = 0; c < 2; ++c) write[c] = dap_lib_f_hard_tanh(in[c] + read[c] * d->cur_feedback[c]);
      break;
    case DAP_DELAY_CLAMPED_DAMPENED:
      for (int c = 0; c < 2; ++c) {
        float write_raw = dap_delay_saturate_large(in[c] + read[c] * d->cur_feedback[c]);
        write[c] = dap_lib_one_pole_tick_basic(&d->low_pass[c], write_raw, d->cur_low);
      }
      break;
    case DAP_DELAY_PING_PONG: { /* Vital's tickMonoPingPong */
      float mono_in = (in[0] + in[1]) * (1.0f / 1.41421356237309504880f); /* 1 / kSqrt2 */
      float raw_l = dap_delay_saturate_large(mono_in + read[0] * d->cur_feedback[0]);
      float raw_r = dap_delay_saturate_large(0.0f + read[1] * d->cur_feedback[1]);
      write[0] = dap_delay_band(d, 0, raw_r);
      write[1] = dap_delay_band(d, 1, raw_l);
      break;
    }
    case DAP_DELAY_MID_PING_PONG: { /* Vital's tickPingPong */
      float raw_l = dap_delay_saturate_large(in[0] + read[0] * d->cur_feedback[0]);
      float raw_r = dap_delay_saturate_large(in[1] + read[1] * d->cur_feedback[1]);
      write[0] = dap_delay_band(d, 0, raw_r);
      write[1] = dap_delay_band(d, 1, raw_l);
      break;
    }
    default: /* mono, stereo: Vital's tick */
      for (int c = 0; c < 2; ++c)
        write[c] = dap_delay_band(d, c, dap_delay_saturate_large(in[c] + read[c] * d->cur_feedback[c]));
      break;
  }
  for (int c = 0; c < 2; ++c) {
    dap_lib_memory_push(&d->memory[c], dap_flush(write[c]));
    d->cur_period[c] += d->d_period[c];
  }
  *out_l = d->cur_dry * in[0] + d->cur_wet * read[0];
  *out_r = d->cur_dry * in[1] + d->cur_wet * read[1];
  if (++d->phase == DAP_DELAY_BLOCK) {
    for (int c = 0; c < 2; ++c) {
      dap_lib_one_pole_flush(&d->low_pass[c]);
      dap_lib_one_pole_flush(&d->high_pass[c]);
    }
    d->phase = 0;
  }
}

DAP_INLINE void dap_delay_tick(dap_delay *d, float in_l, float in_r, float *out_l, float *out_r) {
  if (d->phase == 0) dap_delay_begin(d);
  dap_delay_sample(d, in_l, in_r, out_l, out_r);
}

#ifdef __wasm_simd128__
#include "../lib/simd.h"

/* memory.h's dap_lib_memory_get on four memories of one size and write offset, lane l from buffer[l]. */
DAP_INLINE dap_f32x4 dap_delay4_memory_get(const float *const buffer[4], uint32_t offset, uint32_t bitmask,
                                           dap_f32x4 past) {
  v128_t past_index = dap_lib4_to_int(past);
  dap_f32x4 t = dap_lib4_to_float(past_index) - past + 1.0f;
  dap_f32x4 w[4], p[4];
  dap_lib4_catmull_weights(t, w);
  v128_t index = wasm_v128_and(wasm_i32x4_sub(wasm_i32x4_splat((int32_t)(offset - 2u)), past_index),
                               wasm_i32x4_splat((int32_t)bitmask));
  p[0] = dap_lib4_load(buffer[0] + (uint32_t)wasm_i32x4_extract_lane(index, 0));
  p[1] = dap_lib4_load(buffer[1] + (uint32_t)wasm_i32x4_extract_lane(index, 1));
  p[2] = dap_lib4_load(buffer[2] + (uint32_t)wasm_i32x4_extract_lane(index, 2));
  p[3] = dap_lib4_load(buffer[3] + (uint32_t)wasm_i32x4_extract_lane(index, 3));
  dap_lib4_transpose(&p[0], &p[1], &p[2], &p[3]);
  return dap_lib4_weighted_sum(w, p);
}

DAP_INLINE dap_f32x4 dap_delay4_saturate_large(dap_f32x4 value) {
  return dap_lib4_f_hard_tanh(value * 0.125f) * 8.0f;
}

/* The vector path of dap_delay: left and right in lanes 0 and 1 of one f32x4, lanes 2 and 3 repeating them (their reads
   and filters run, their writes are dropped), for `frames` samples of one 64-sample block in `style`, which the caller
   passes as a constant so each style gets its own loop. Lane c computes what dap_delay_tick computes for channel c,
   operation for operation (c/lib/simd.h); the ping-pong styles swap lanes where the scalar tick swaps channels.
   VERIFIED: tests/effects/delay_simd.test.ts renders all seven styles, parameter steps and two resets in random block
   splits through this path and through the scalar one (the module built without -msimd128): equal bit for bit.
   VERIFIED: per scripts/ab.mjs against main's scalar build, 2026-12-04, Apple M5 Max, 20 rounds of 1 s after 20 s of
   warm-up, median ns per sample, stereo, Node 26.13.1 / Bun 1.4.3, mono 7.78 -> 4.53 (x0.58) / 5.98 -> 4.58 (x0.77),
   pingPong 7.93 -> 4.56 (x0.58) / 6.16 -> 4.75 (x0.77), clampedUnfiltered 6.41 -> 3.42 (x0.53) / 4.61 -> 3.42
   (x0.74). The module grows from 13.9 to 20.0 KB (one loop per style). */
DAP_INLINE void dap_delay4_run(dap_delay *d, const float *in_l, const float *in_r, float *out_l, float *out_r,
                               uint32_t frames, uint32_t style) {
  const int filtered = style <= DAP_DELAY_MID_PING_PONG, dampened = style == DAP_DELAY_CLAMPED_DAMPENED;
  float *buffer_l = d->memory[0].buffer, *buffer_r = d->memory[1].buffer;
  const float *read_buffer[4] = { buffer_l, buffer_r, buffer_l, buffer_r };
  uint32_t offset = d->memory[0].offset, bitmask = d->memory[0].bitmask, size = d->memory[0].size;
  dap_f32x4 cur_period = dap_lib4_make(d->cur_period[0], d->cur_period[1], d->cur_period[0], d->cur_period[1]);
  dap_f32x4 d_period = dap_lib4_make(d->d_period[0], d->d_period[1], d->d_period[0], d->d_period[1]);
  dap_f32x4 cur_feedback = dap_lib4_make(d->cur_feedback[0], d->cur_feedback[1], d->cur_feedback[0],
                                         d->cur_feedback[1]);
  dap_f32x4 d_feedback = dap_lib4_make(d->d_feedback[0], d->d_feedback[1], d->d_feedback[0], d->d_feedback[1]);
  dap_lib4_one_pole low_pass, high_pass;
  dap_lib4_one_pole_gather(&low_pass, &d->low_pass[0], &d->low_pass[1], &d->low_pass[0], &d->low_pass[1]);
  dap_lib4_one_pole_gather(&high_pass, &d->high_pass[0], &d->high_pass[1], &d->high_pass[0], &d->high_pass[1]);
  float cur_wet = d->cur_wet, cur_dry = d->cur_dry, cur_filter_gain = d->cur_filter_gain;
  float cur_low = d->cur_low, cur_high = d->cur_high;

  for (uint32_t i = 0; i < frames; ++i) {
    cur_feedback += d_feedback;
    cur_wet += d->d_wet;
    cur_dry += d->d_dry;
    if (filtered) cur_filter_gain += d->d_filter_gain, cur_high += d->d_high;
    if (filtered || dampened) cur_low += d->d_low;
    dap_f32x4 read = dap_delay4_memory_get(read_buffer, offset, bitmask, cur_period);
    dap_f32x4 in = dap_lib4_make(in_l[i], in_r[i], in_l[i], in_r[i]);
    dap_f32x4 write;
    if (style == DAP_DELAY_UNCLAMPED_UNFILTERED) {
      write = in + read * cur_feedback;
    } else if (style == DAP_DELAY_CLAMPED_UNFILTERED) {
      write = dap_lib4_f_hard_tanh(in + read * cur_feedback);
    } else if (dampened) {
      write = dap_lib4_one_pole_tick_basic(&low_pass, dap_delay4_saturate_large(in + read * cur_feedback),
                                           dap_lib4_splat(cur_low));
    } else {
      dap_f32x4 raw;
      if (style == DAP_DELAY_PING_PONG) { /* Vital's tickMonoPingPong: (mono, 0) in, written crosswise */
        float mono_in = (in_l[i] + in_r[i]) * (1.0f / 1.41421356237309504880f); /* 1 / kSqrt2 */
        raw = dap_delay4_saturate_large(dap_lib4_make(mono_in, 0.0f, mono_in, 0.0f) + read * cur_feedback);
      } else {
        raw = dap_delay4_saturate_large(in + read * cur_feedback);
      }
      if (style == DAP_DELAY_PING_PONG || style == DAP_DELAY_MID_PING_PONG)
        raw = __builtin_shufflevector(raw, raw, 1, 0, 3, 2);
      dap_f32x4 low_pass_result = dap_lib4_one_pole_tick_basic(&low_pass, raw * cur_filter_gain,
                                                               dap_lib4_splat(cur_low));
      write = low_pass_result - dap_lib4_one_pole_tick_basic(&high_pass, low_pass_result, dap_lib4_splat(cur_high));
    }
    write = dap_lib4_flush(write);
    offset = (offset + 1u) & bitmask;
    float write_l = dap_lib4_lane(write, 0), write_r = dap_lib4_lane(write, 1);
    buffer_l[offset] = write_l;
    buffer_l[offset + size] = write_l;
    buffer_r[offset] = write_r;
    buffer_r[offset + size] = write_r;
    cur_period += d_period;
    out_l[i] = cur_dry * in_l[i] + cur_wet * dap_lib4_lane(read, 0);
    out_r[i] = cur_dry * in_r[i] + cur_wet * dap_lib4_lane(read, 1);
  }

  d->memory[0].offset = d->memory[1].offset = offset;
  for (int c = 0; c < 2; ++c) {
    d->cur_period[c] = c == 0 ? dap_lib4_lane(cur_period, 0) : dap_lib4_lane(cur_period, 1);
    d->cur_feedback[c] = c == 0 ? dap_lib4_lane(cur_feedback, 0) : dap_lib4_lane(cur_feedback, 1);
    dap_lib4_one_pole_scatter(&low_pass, &d->low_pass[c], c);
    dap_lib4_one_pole_scatter(&high_pass, &d->high_pass[c], c);
  }
  d->cur_wet = cur_wet;
  d->cur_dry = cur_dry;
  d->cur_filter_gain = cur_filter_gain;
  d->cur_low = cur_low;
  d->cur_high = cur_high;
}
#endif

/* A crossfade's stretch, through the scalar path. Not inlined: inside dap_delay_process it made every sample 23% slower
   in Bun 1.4.3 (JSC), fading or not (scripts/ab.mjs, 2026-12-06). */
static inline __attribute__((noinline)) void dap_delay_fade_run(dap_delay *s, const float *a, const float *b, float *y,
                                                                float *z, uint32_t n) {
  for (uint32_t k = 0; k < n; k++) dap_delay_sample(s, a[k], b[k], &y[k], &z[k]);
}

DAP_INLINE void dap_delay_process(dap_delay *d, const float *in_l, const float *in_r, float *out_l, float *out_r,
                                  uint32_t frames) {
  dap_delay s = *d;
#ifdef __wasm_simd128__
  for (uint32_t i = 0; i < frames;) {
    if (s.phase == 0) dap_delay_begin(&s);
    uint32_t n = frames - i < DAP_DELAY_BLOCK - s.phase ? frames - i : DAP_DELAY_BLOCK - s.phase;
    const float *a = in_l + i, *b = in_r + i;
    float *y = out_l + i, *z = out_r + i;
    if (s.fade) { /* a crossfade's stretch runs through the scalar path, which computes the same bits */
      dap_delay_fade_run(&s, a, b, y, z, n);
      i += n;
      continue;
    }
    switch (s.style) {
      case DAP_DELAY_MONO: dap_delay4_run(&s, a, b, y, z, n, DAP_DELAY_MONO); break;
      case DAP_DELAY_STEREO: dap_delay4_run(&s, a, b, y, z, n, DAP_DELAY_STEREO); break;
      case DAP_DELAY_PING_PONG: dap_delay4_run(&s, a, b, y, z, n, DAP_DELAY_PING_PONG); break;
      case DAP_DELAY_MID_PING_PONG: dap_delay4_run(&s, a, b, y, z, n, DAP_DELAY_MID_PING_PONG); break;
      case DAP_DELAY_CLAMPED_DAMPENED: dap_delay4_run(&s, a, b, y, z, n, DAP_DELAY_CLAMPED_DAMPENED); break;
      case DAP_DELAY_CLAMPED_UNFILTERED: dap_delay4_run(&s, a, b, y, z, n, DAP_DELAY_CLAMPED_UNFILTERED); break;
      default: dap_delay4_run(&s, a, b, y, z, n, DAP_DELAY_UNCLAMPED_UNFILTERED); break;
    }
    i += n;
    s.phase += n;
    if (s.phase == DAP_DELAY_BLOCK) {
      for (int c = 0; c < 2; ++c) {
        dap_lib_one_pole_flush(&s.low_pass[c]);
        dap_lib_one_pole_flush(&s.high_pass[c]);
      }
      s.phase = 0;
    }
  }
#else
  for (uint32_t i = 0; i < frames; i++) dap_delay_tick(&s, in_l[i], in_r[i], &out_l[i], &out_r[i]);
#endif
  *d = s;
}

/* ---- dap_multi_delay: Vital's Delay with a frequency per lane ----
   Vital's MultiDelay (Delay<Memory>, delay.h) is the delay above on the four lanes of a poly_float, and each lane's
   period follows that lane of the frequency input. ChorusModule, its only user, drives four of them in style kMono
   with a different frequency in every lane; FlangerModule drives a StereoDelay in style kClampedUnfiltered with a
   different frequency per channel. dap_delay takes one frequency for both channels outside its stereo and ping-pong
   styles, so those two modules use this core: up to four lanes, each with dap_delay's arithmetic, in the two styles the
   modules plug (filtered: Vital's tick, saturateLarge and the band; clamped unfiltered: tickUnfiltered, hardTanh).
   Vital's lanes interact only through the masks and swaps of the stereo and ping-pong styles, so a lane here computes
   what the same lane of a MultiDelay or StereoDelay computes in these styles. The lanes share wet, feedback and the
   filter, as the modules plug them (mono controls); only the frequency, period, memory and filter states are per lane.

   The caller owns the 64-sample block: dap_multi_delay_begin with the block's frequencies (Delay::processWithInput's
   prologue, which also applies the 20 ms frequency glide), dap_multi_delay_tick for each sample, dap_multi_delay_end
   after the block's last sample (flushes the filter states). Memory: `size` samples per lane as Vital's constructor
   takes them (dap_lib_memory_size rounds up to a power of two), the period clamped to [3, that size - 3]. Init gives
   Vital's state after construction: frequency 2 Hz, period min(100, size - 1), wet, dry, feedback and filter gain 0, so
   the first block ramps in from silence. A reset is Delay::hardReset: memories and filters cleared, filter gain 0; the
   frequency, period and gain glides keep their values. Values written to the memory and the filter states below 1e-20
   become 0.
   VERIFIED: the chorus and flanger, which run their delays through this core, equal Vital's MultiDelays and
   StereoDelay driven as the modules drive them bit for bit on all six recorded cases (tests/effects/chorus.test.ts,
   tests/effects/flanger.test.ts). dap_delay above is unchanged: wasm/effects/delay.wasm compiled to the same bytes
   with and without this addition (2026-12-04).
   A crossfade, this port's (dap_multi_delay_fade, called by the flanger when its center or phase offset changes): the
   lanes' glide state is kept as the old reads' and run on toward the old targets (dap_multi_delay_begin_old, each block
   of the crossfade), the new reads start from it scaled by the change of the clamped target periods, and each lane's
   read is old + g (new - old) for DAP_DELAY_FADE, g = 3 t^2 - 2 t^3, its samples through dap_multi_delay_tick_fade.
   The old reads move on rather than hold still, as dap_delay's do, because the modules' LFOs sweep the delay all the
   time; see flanger.h for why and for the measurements. A reset ends a crossfade. */
#define DAP_MULTI_DELAY_LANES 4u
enum { DAP_MULTI_DELAY_FILTERED, DAP_MULTI_DELAY_CLAMPED_UNFILTERED };

typedef struct {
  float sample_rate;
  uint32_t lanes, style;
  dap_lib_memory memory[DAP_MULTI_DELAY_LANES];
  dap_lib_one_pole low_pass[DAP_MULTI_DELAY_LANES], high_pass[DAP_MULTI_DELAY_LANES];
  /* Delay's members: the latest block's targets. */
  float last_frequency[DAP_MULTI_DELAY_LANES], period[DAP_MULTI_DELAY_LANES];
  float feedback, wet, dry, filter_gain, low_coefficient, high_coefficient;
  /* The running block: current values and their steps. */
  float cur_period[DAP_MULTI_DELAY_LANES], d_period[DAP_MULTI_DELAY_LANES];
  float cur_feedback, cur_wet, cur_dry, cur_filter_gain, cur_low, cur_high;
  float d_feedback, d_wet, d_dry, d_filter_gain, d_low, d_high;
  /* A crossfade (dap_multi_delay_fade): the glide state the reads had when it started, run on toward the old targets,
     its samples left and its length. */
  float old_last_frequency[DAP_MULTI_DELAY_LANES], old_period[DAP_MULTI_DELAY_LANES];
  float old_cur_period[DAP_MULTI_DELAY_LANES], old_d_period[DAP_MULTI_DELAY_LANES];
  uint32_t fade, fade_length;
} dap_multi_delay;

/* Floats between one lane's memory and the next: one 64-byte cache line. The memories are powers of two and every lane
   writes at the same offset, so without it all lanes' writes and mirror writes fall into one cache set, which holds
   8 to 12 lines; the chorus's 16 lanes write 32 lines there per sample. VERIFIED: per scripts/ab.mjs, 2026-12-04, 10 to
   20 rounds, Node 26.13.1 / Bun 1.4.3, the scalar chorus ran 81.1 -> 55.3 ns per sample (x0.68) / 79.7 -> 52.3
   (x0.66) with it, its vector path 51.8 -> 20.9 (x0.40) at four pairs and 30.2 -> 10.7 (x0.35) at two; unpadded, one
   pair (8 lines) ran 6.2. Pads of 16 to 4,112 floats measured alike. */
#define DAP_MULTI_DELAY_PAD 16u

/* Floats of caller memory for one lane of `size` samples, and for `lanes` lanes. */
DAP_INLINE uint32_t dap_multi_delay_lane_floats(int32_t size) { return dap_lib_memory_floats(size) + DAP_MULTI_DELAY_PAD; }
DAP_INLINE uint32_t dap_multi_delay_floats(int32_t size, uint32_t lanes) {
  return lanes * dap_multi_delay_lane_floats(size);
}

/* Delay::hardReset. */
DAP_INLINE void dap_multi_delay_reset(dap_multi_delay *d) {
  for (uint32_t l = 0; l < d->lanes; ++l) {
    dap_lib_memory_clear_all(&d->memory[l]);
    dap_lib_one_pole_reset(&d->low_pass[l]);
    dap_lib_one_pole_reset(&d->high_pass[l]);
  }
  d->filter_gain = 0.0f;
  d->fade = 0; /* a crossfade between two reads of a cleared memory would add nothing */
}

/* mem: dap_multi_delay_floats(size, lanes) floats; lanes 1 to 4; style DAP_MULTI_DELAY_FILTERED or
   DAP_MULTI_DELAY_CLAMPED_UNFILTERED. */
DAP_INLINE void dap_multi_delay_init(dap_multi_delay *d, float sample_rate, float *mem, int32_t size, uint32_t lanes,
                                     uint32_t style) {
  *d = (dap_multi_delay){ .sample_rate = sample_rate, .lanes = lanes, .style = style };
  d->fade_length = (uint32_t)lroundf(DAP_DELAY_FADE * sample_rate);
  if (d->fade_length < 1u) d->fade_length = 1u;
  for (uint32_t l = 0; l < lanes; ++l) {
    dap_lib_memory_init(&d->memory[l], mem + l * dap_multi_delay_lane_floats(size), size);
    d->last_frequency[l] = 2.0f;
    d->period[l] = dap_lib_min(100.0f, (float)(size - 1)); /* kDefaultPeriod */
  }
  dap_multi_delay_reset(d);
}

/* The period glide of Delay::processWithInput for one block, on one set of glide states: the frequency moves toward
   frequency[l] with a 20 ms half-life, the period half the remaining way, and the block ramps it there. */
DAP_INLINE void dap_multi_delay_glide(const dap_multi_delay *d, const float *frequency, float *last_frequency,
                                      float *period, float *cur_period, float *d_period) {
  const float tick_increment = 1.0f / (float)DAP_DELAY_BLOCK;
  const float sample_rate = d->sample_rate;
  float decay = dap_lib_f_exp_half((float)DAP_DELAY_BLOCK / (0.02f * sample_rate)); /* kDelayHalfLife */
  float max_period = (float)dap_lib_memory_max_period(&d->memory[0]);
  for (uint32_t l = 0; l < d->lanes; ++l) {
    cur_period[l] = period[l];
    last_frequency[l] = dap_lib_interpolate(frequency[l], last_frequency[l], decay);
    float samples = sample_rate / last_frequency[l];
    period[l] = dap_lib_clamp(samples, 3.0f, max_period);
    period[l] = dap_lib_interpolate(cur_period[l], period[l], 0.5f);
    d_period[l] = (period[l] - cur_period[l]) * tick_increment;
  }
}

/* A time change's crossfade, this port's (Vital glides the period, which for a large change reads the memory many
   times faster than it is written; see flanger.h): before dap_multi_delay_begin of a block, with the lanes' targets
   before the change (old_frequency) and after it (frequency). The reads go on as they were, their glide state run on
   toward the old targets (dap_multi_delay_begin_old, every block of the crossfade); new reads start from that state
   scaled by the change of the targets, so they keep the glide's lag behind the targets, and each lane's read is
   old + g (new - old) for DAP_DELAY_FADE, g a smoothstep, 3 t^2 - 2 t^3, which starts and ends with zero slope. The
   faded read is what is fed back and what is heard; the crossfade's samples take dap_multi_delay_tick_fade. */
DAP_INLINE void dap_multi_delay_fade(dap_multi_delay *d, const float *old_frequency, const float *frequency) {
  const float sample_rate = d->sample_rate;
  float max_period = (float)dap_lib_memory_max_period(&d->memory[0]);
  for (uint32_t l = 0; l < d->lanes; ++l) {
    d->old_last_frequency[l] = d->last_frequency[l];
    d->old_period[l] = d->period[l];
    /* The periods scale by the clamped targets' ratio, so a period held at the clamp maps onto the new target. */
    float from = dap_lib_clamp(sample_rate / old_frequency[l], 3.0f, max_period);
    float to = dap_lib_clamp(sample_rate / frequency[l], 3.0f, max_period);
    d->last_frequency[l] *= frequency[l] / old_frequency[l];
    d->period[l] = dap_lib_clamp(d->period[l] * (to / from), 3.0f, max_period);
  }
  d->fade = d->fade_length;
}

/* The old reads' glide for one block of a crossfade, toward old_frequency. */
DAP_INLINE void dap_multi_delay_begin_old(dap_multi_delay *d, const float *old_frequency) {
  dap_multi_delay_glide(d, old_frequency, d->old_last_frequency, d->old_period, d->old_cur_period, d->old_d_period);
}

/* The prologue of Delay::processWithInput for one 64-sample block: frequency[l] is lane l's target in Hz. The filter
   settings are read only in the filtered style. */
DAP_INLINE void dap_multi_delay_begin(dap_multi_delay *d, const float *frequency, float wet, float feedback,
                                      float filter_cutoff, float filter_spread) {
  const float tick_increment = 1.0f / (float)DAP_DELAY_BLOCK;
  const float sample_rate = d->sample_rate;
  d->cur_wet = d->wet;
  d->cur_dry = d->dry;
  d->cur_feedback = d->feedback;
  d->cur_filter_gain = d->filter_gain;
  d->cur_low = d->low_coefficient;
  d->cur_high = d->high_coefficient;

  dap_multi_delay_glide(d, frequency, d->last_frequency, d->period, d->cur_period, d->d_period);
  float w = dap_lib_clamp(wet, 0.0f, 1.0f);
  d->wet = dap_lib_f_equal_power_fade(w);
  d->dry = dap_lib_f_equal_power_fade_inverse(w);
  d->feedback = dap_lib_clamp(feedback, -1.0f, 1.0f);

  if (d->style == DAP_MULTI_DELAY_FILTERED) {
    float radius = dap_lib_max(filter_spread * 8.0f * DAP_LIB_NOTES_PER_OCTAVE, 0.0f); /* getFilterRadius */
    float min_nyquist = sample_rate * 0.45351473923f;                                 /* kMinNyquistMult */
    float low_frequency = dap_lib_midi_note_to_frequency(filter_cutoff + radius);
    low_frequency = dap_lib_clamp(low_frequency, 1.0f, min_nyquist);
    d->low_coefficient = dap_lib_one_pole_coefficient(low_frequency, sample_rate);
    float high_frequency = dap_lib_midi_note_to_frequency(filter_cutoff - radius);
    high_frequency = dap_lib_clamp(high_frequency, 1.0f, min_nyquist);
    d->high_coefficient = dap_lib_one_pole_coefficient(high_frequency, sample_rate);
    d->filter_gain = high_frequency / low_frequency + 1.0f;
  }

  d->d_wet = (d->wet - d->cur_wet) * tick_increment;
  d->d_dry = (d->dry - d->cur_dry) * tick_increment;
  d->d_feedback = (d->feedback - d->cur_feedback) * tick_increment;
  d->d_filter_gain = (d->filter_gain - d->cur_filter_gain) * tick_increment;
  d->d_low = (d->low_coefficient - d->cur_low) * tick_increment;
  d->d_high = (d->high_coefficient - d->cur_high) * tick_increment;
}

/* One sample of every lane: in[l] to out[l]. */
DAP_INLINE void dap_multi_delay_tick(dap_multi_delay *d, const float *in, float *out) {
  int filtered = d->style == DAP_MULTI_DELAY_FILTERED;
  d->cur_feedback += d->d_feedback;
  d->cur_wet += d->d_wet;
  d->cur_dry += d->d_dry;
  if (filtered) d->cur_filter_gain += d->d_filter_gain, d->cur_low += d->d_low, d->cur_high += d->d_high;
  for (uint32_t l = 0; l < d->lanes; ++l) {
    float read = dap_lib_memory_get(&d->memory[l], d->cur_period[l]);
    float write;
    if (filtered) {
      float write_raw = dap_delay_saturate_large(in[l] + read * d->cur_feedback);
      float low_pass_result = dap_lib_one_pole_tick_basic(&d->low_pass[l], write_raw * d->cur_filter_gain, d->cur_low);
      float second_pass_result = dap_lib_one_pole_tick_basic(&d->high_pass[l], low_pass_result, d->cur_high);
      write = low_pass_result - second_pass_result;
    } else {
      write = dap_lib_f_hard_tanh(in[l] + read * d->cur_feedback);
    }
    dap_lib_memory_push(&d->memory[l], dap_flush(write));
    out[l] = d->cur_dry * in[l] + d->cur_wet * read;
    d->cur_period[l] += d->d_period[l];
  }
}

/* dap_multi_delay_tick during a crossfade, and on to the end of its block once it is over: each lane's read is
   old + g (new - old) while the crossfade lasts. */
DAP_INLINE void dap_multi_delay_tick_fade(dap_multi_delay *d, const float *in, float *out) {
  int filtered = d->style == DAP_MULTI_DELAY_FILTERED, fading = d->fade != 0;
  float g = 1.0f;
  if (fading) {
    float t = (float)(d->fade_length - d->fade + 1u) / (float)d->fade_length;
    g = t * t * (3.0f - 2.0f * t);
    d->fade--;
  }
  d->cur_feedback += d->d_feedback;
  d->cur_wet += d->d_wet;
  d->cur_dry += d->d_dry;
  if (filtered) d->cur_filter_gain += d->d_filter_gain, d->cur_low += d->d_low, d->cur_high += d->d_high;
  for (uint32_t l = 0; l < d->lanes; ++l) {
    float read = dap_lib_memory_get(&d->memory[l], d->cur_period[l]);
    if (fading) {
      float old = dap_lib_memory_get(&d->memory[l], d->old_cur_period[l]);
      read = old + g * (read - old);
      d->old_cur_period[l] += d->old_d_period[l];
    }
    float write;
    if (filtered) {
      float write_raw = dap_delay_saturate_large(in[l] + read * d->cur_feedback);
      float low_pass_result = dap_lib_one_pole_tick_basic(&d->low_pass[l], write_raw * d->cur_filter_gain, d->cur_low);
      float second_pass_result = dap_lib_one_pole_tick_basic(&d->high_pass[l], low_pass_result, d->cur_high);
      write = low_pass_result - second_pass_result;
    } else {
      write = dap_lib_f_hard_tanh(in[l] + read * d->cur_feedback);
    }
    dap_lib_memory_push(&d->memory[l], dap_flush(write));
    out[l] = d->cur_dry * in[l] + d->cur_wet * read;
    d->cur_period[l] += d->d_period[l];
  }
}

/* After a block's last sample. */
DAP_INLINE void dap_multi_delay_end(dap_multi_delay *d) {
  for (uint32_t l = 0; l < d->lanes; ++l) {
    dap_lib_one_pole_flush(&d->low_pass[l]);
    dap_lib_one_pole_flush(&d->high_pass[l]);
  }
}

#ifdef __wasm_simd128__
/* ---- dap_multi_delay4: the lanes of a dap_multi_delay in the lanes of one f32x4 ----
   A caller loads a delay's per-lane state into this struct after dap_multi_delay_begin, runs dap_multi_delay4_tick for
   the block's samples and stores the state back before dap_multi_delay_end, so dap_multi_delay keeps its layout and
   dap_multi_delay_tick its scalar path for builds without SIMD. Lane l computes what dap_multi_delay_tick computes for
   lane l, operation for operation (c/lib/simd.h); the shared ramps (feedback, wet, dry, filter) stay scalar in the
   dap_multi_delay and are splatted. The memories stay one per lane: a read loads four values from each lane's memory
   and transposes them (dap_delay4_memory_get), a write stores each active lane's value twice, as memory.h does. Lanes
   at or past d->lanes read lane 0's memory at lane 0's period and are never written back: at period 0 their vector
   load overlapped the float the previous tick had just stored, and the stalled load made the flanger 1.85 times slower
   than its scalar build (scripts/ab.mjs, Node 26.13.1, 2026-12-04).
   VERIFIED: tests/effects/delay_simd.test.ts renders the chorus (voice pairs switched down and up, every parameter,
   two resets) and the flanger in random block splits through this path and through the scalar one: equal bit for
   bit. Speed: chorus.h and flanger.h. */
typedef struct {
  const float *read[4]; /* each lane's memory buffer; lane 0's for unused lanes */
  uint32_t offset, bitmask;
  dap_lib4_one_pole low_pass, high_pass;
  dap_f32x4 cur_period, d_period;
} dap_multi_delay4;

DAP_INLINE void dap_multi_delay4_load(dap_multi_delay4 *v, const dap_multi_delay *d) {
  const dap_lib_one_pole *lp = d->low_pass, *hp = d->high_pass;
  for (uint32_t l = 0; l < 4; ++l) v->read[l] = d->memory[l < d->lanes ? l : 0].buffer;
  v->offset = d->memory[0].offset;
  v->bitmask = d->memory[0].bitmask;
  dap_lib4_one_pole_gather(&v->low_pass, &lp[0], &lp[1], &lp[2], &lp[3]);
  dap_lib4_one_pole_gather(&v->high_pass, &hp[0], &hp[1], &hp[2], &hp[3]);
  /* Unused lanes follow lane 0's period: a read next to the newest sample, which the previous tick stored as a float,
     would stall the vector load that overlaps it. */
  uint32_t n = d->lanes;
  v->cur_period = dap_lib4_make(d->cur_period[0], d->cur_period[n > 1 ? 1 : 0], d->cur_period[n > 2 ? 2 : 0],
                                d->cur_period[n > 3 ? 3 : 0]);
  v->d_period = dap_lib4_make(d->d_period[0], d->d_period[n > 1 ? 1 : 0], d->d_period[n > 2 ? 2 : 0],
                              d->d_period[n > 3 ? 3 : 0]);
}

DAP_INLINE void dap_multi_delay4_store(const dap_multi_delay4 *v, dap_multi_delay *d) {
  for (uint32_t l = 0; l < d->lanes; ++l) {
    d->memory[l].offset = v->offset;
    dap_lib4_one_pole_scatter(&v->low_pass, &d->low_pass[l], (int)l);
    dap_lib4_one_pole_scatter(&v->high_pass, &d->high_pass[l], (int)l);
  }
  float period[4];
  dap_lib4_store(period, v->cur_period);
  for (uint32_t l = 0; l < d->lanes; ++l) d->cur_period[l] = period[l];
}

/* dap_multi_delay_tick on the lanes of `in`; `lanes` (1 to 4) and `filtered` (d->style == DAP_MULTI_DELAY_FILTERED)
   are the delay's, passed as constants so the branches fold. */
DAP_INLINE dap_f32x4 dap_multi_delay4_tick(dap_multi_delay *d, dap_multi_delay4 *v, dap_f32x4 in, uint32_t lanes,
                                           int filtered) {
  d->cur_feedback += d->d_feedback;
  d->cur_wet += d->d_wet;
  d->cur_dry += d->d_dry;
  if (filtered) d->cur_filter_gain += d->d_filter_gain, d->cur_low += d->d_low, d->cur_high += d->d_high;
  dap_f32x4 read = dap_delay4_memory_get(v->read, v->offset, v->bitmask, v->cur_period);
  dap_f32x4 write;
  if (filtered) {
    dap_f32x4 write_raw = dap_delay4_saturate_large(in + read * d->cur_feedback);
    dap_f32x4 low_pass_result = dap_lib4_one_pole_tick_basic(&v->low_pass, write_raw * d->cur_filter_gain,
                                                             dap_lib4_splat(d->cur_low));
    dap_f32x4 second_pass_result = dap_lib4_one_pole_tick_basic(&v->high_pass, low_pass_result,
                                                                dap_lib4_splat(d->cur_high));
    write = low_pass_result - second_pass_result;
  } else {
    write = dap_lib4_f_hard_tanh(in + read * d->cur_feedback);
  }
  write = dap_lib4_flush(write);
  uint32_t offset = v->offset = (v->offset + 1u) & v->bitmask, size = v->bitmask + 1u;
  for (uint32_t l = 0; l < lanes; ++l) {
    float *buffer = d->memory[l].buffer;
    float value = l == 0 ? dap_lib4_lane(write, 0) : l == 1 ? dap_lib4_lane(write, 1)
                : l == 2 ? dap_lib4_lane(write, 2) : dap_lib4_lane(write, 3);
    buffer[offset] = value;
    buffer[offset + size] = value;
  }
  dap_f32x4 out = d->cur_dry * in + d->cur_wet * read;
  v->cur_period += v->d_period;
  return out;
}
#endif

#endif
