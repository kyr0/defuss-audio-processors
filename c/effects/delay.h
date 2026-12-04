/* Stereo feedback delay, ported from Vital (vendor/vital/src/synthesis/effects/delay.cpp and delay.h, Delay with
   StereoMemory, Copyright 2013-2019 Matt Tytel, GPL-3.0-or-later). This is Vital's delay effect; effects/delay_line
   is this library's plain fractional delay line and stays separate. Each channel reads its memory (c/vital/memory.h,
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
   VERIFIED: per tests/effects/delay.test.ts, the port equals Vital's output bit for bit on noise, a burst and a sine
   across all seven styles with parameter steps, and on an impulse through a frequency glide up to the flushed tail (at
   most 6.7e-22 apart).
   VERIFIED: per the same tests, at 2 Hz, Vital's initial frequency, an impulse returns exactly 24,001 samples later
   with gain 1, then -0.5 and 0.25 at feedback -0.5; after the glide to 8 Hz the echo peaks at 6,001 samples (above
   0.999). A capacity of 0.1 s at 48 kHz gets 8,192 samples and a longest delay of 8,190. Ping-pong puts the first echo
   of a left impulse on the right at gain 1 / sqrt 2, the second on the left, the third on the right at half. */
#ifndef DAP_DELAY_H
#define DAP_DELAY_H

#include "../vital/futils.h"
#include "../vital/memory.h"
#include "../vital/one_pole.h"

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
  dap_vital_memory memory[2];
  /* Delay's members: the latest block's targets. */
  float last_frequency[2], feedback[2], period[2], wet, dry, filter_gain, low_coefficient, high_coefficient;
  dap_vital_one_pole low_pass[2], high_pass[2];
  /* The running block: its style, current values and their steps. */
  uint32_t style;
  float cur_feedback[2], cur_period[2], cur_wet, cur_dry, cur_filter_gain, cur_low, cur_high;
  float d_feedback[2], d_period[2], d_wet, d_dry, d_filter_gain, d_low, d_high;
  uint32_t phase; /* samples into the current 64-sample block */
} dap_delay;

/* The memory request in samples for `capacity` seconds, as Vital's DelayModule computes it (kMaxDelayTime *
   sample rate, truncated), and never below DAP_DELAY_MIN_SAMPLES. */
DAP_INLINE int32_t dap_delay_request(float sample_rate, float capacity) {
  int32_t size = (int32_t)(dap_clamp(capacity, 0.0f, 600.0f) * sample_rate);
  return size > DAP_DELAY_MIN_SAMPLES ? size : DAP_DELAY_MIN_SAMPLES;
}

/* Floats of caller memory dap_delay_init needs: both channels' memories. */
DAP_INLINE uint32_t dap_delay_floats(float sample_rate, float capacity) {
  return 2u * dap_vital_memory_floats(dap_delay_request(sample_rate, capacity));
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
    dap_vital_memory_clear_all(&d->memory[c]);
    dap_vital_one_pole_reset(&d->low_pass[c]);
    dap_vital_one_pole_reset(&d->high_pass[c]);
  }
  d->filter_gain = 0.0f;
}

/* mem: dap_delay_floats(sample_rate, capacity) floats. */
DAP_INLINE void dap_delay_init(dap_delay *d, float sample_rate, float *mem, float capacity) {
  int32_t size = dap_delay_request(sample_rate, capacity);
  d->sample_rate = sample_rate;
  d->next = (dap_delay_params){ .wet = 0.3334f, .frequency = 4.0f, .frequency_aux = 4.0f, .feedback = 0.5f,
                                .damping = 0.0f, .filter_cutoff = 60.0f, .filter_spread = 1.0f,
                                .style = DAP_DELAY_MONO };
  dap_vital_memory_init(&d->memory[0], mem, size);
  dap_vital_memory_init(&d->memory[1], mem + dap_vital_memory_floats(size), size);
  for (int c = 0; c < 2; ++c) {
    d->last_frequency[c] = 2.0f;
    d->feedback[c] = 0.0f;
    d->period[c] = dap_vital_min(100.0f, (float)(size - 1)); /* kDefaultPeriod */
    d->cur_feedback[c] = d->cur_period[c] = d->d_feedback[c] = d->d_period[c] = 0.0f;
  }
  d->wet = d->dry = d->low_coefficient = d->high_coefficient = 0.0f;
  d->cur_wet = d->cur_dry = d->cur_filter_gain = d->cur_low = d->cur_high = 0.0f;
  d->d_wet = d->d_dry = d->d_filter_gain = d->d_low = d->d_high = 0.0f;
  d->style = DAP_DELAY_MONO;
  d->phase = 0;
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
  float decay = dap_vital_f_exp_half((float)DAP_DELAY_BLOCK / (0.02f * sample_rate)); /* kDelayHalfLife */
  float samples[2];
  for (int c = 0; c < 2; ++c) {
    d->last_frequency[c] = dap_vital_interpolate(target[c], d->last_frequency[c], decay);
    samples[c] = sample_rate / d->last_frequency[c];
  }
  float wet = dap_vital_clamp(n->wet, 0.0f, 1.0f);
  d->wet = dap_vital_f_equal_power_fade(wet);
  d->dry = dap_vital_f_equal_power_fade_inverse(wet);
  d->feedback[0] = d->feedback[1] = dap_vital_clamp(n->feedback, -1.0f, 1.0f);
  if (s == DAP_DELAY_MID_PING_PONG) samples[0] += samples[1];
  if (s == DAP_DELAY_PING_PONG) d->cur_feedback[1] = d->feedback[1] = 1.0f;
  float max_period = (float)dap_vital_memory_max_period(&d->memory[0]);
  for (int c = 0; c < 2; ++c) {
    d->period[c] = dap_vital_clamp(samples[c], 3.0f, max_period);
    d->period[c] = dap_vital_interpolate(d->cur_period[c], d->period[c], 0.5f);
  }

  float radius = dap_vital_max(n->filter_spread * 8.0f * DAP_VITAL_NOTES_PER_OCTAVE, 0.0f); /* getFilterRadius */
  float min_nyquist = sample_rate * 0.45351473923f;                                         /* kMinNyquistMult */
  float low_frequency = dap_vital_midi_note_to_frequency(n->filter_cutoff + radius);
  low_frequency = dap_vital_clamp(low_frequency, 1.0f, min_nyquist);
  d->low_coefficient = dap_vital_one_pole_coefficient(low_frequency, sample_rate);
  float high_frequency = dap_vital_midi_note_to_frequency(n->filter_cutoff - radius);
  high_frequency = dap_vital_clamp(high_frequency, 1.0f, min_nyquist);
  d->high_coefficient = dap_vital_one_pole_coefficient(high_frequency, sample_rate);
  d->filter_gain = high_frequency / low_frequency + 1.0f;
  if (s == DAP_DELAY_CLAMPED_DAMPENED) {
    float damping = dap_vital_clamp(n->damping, 0.0f, 1.0f);
    float damping_note = dap_vital_interpolate(60.0f, 136.0f, damping); /* kMinDampNote, kMaxDampNote */
    float damping_frequency = dap_vital_clamp(dap_vital_midi_note_to_frequency(damping_note), 1.0f, min_nyquist);
    d->low_coefficient = dap_vital_one_pole_coefficient(damping_frequency, sample_rate);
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
DAP_INLINE float dap_delay_saturate_large(float value) { return dap_vital_f_hard_tanh(value * 0.125f) * 8.0f; }

/* The band filter of the filtered styles for one channel: the value to write. */
DAP_INLINE float dap_delay_band(dap_delay *d, int c, float write_raw) {
  float low_pass_result = dap_vital_one_pole_tick_basic(&d->low_pass[c], write_raw * d->cur_filter_gain, d->cur_low);
  float second_pass_result = dap_vital_one_pole_tick_basic(&d->high_pass[c], low_pass_result, d->cur_high);
  return low_pass_result - second_pass_result;
}

/* One stereo sample: the tick of the block's style, with Vital's ramps stepped around it. */
DAP_INLINE void dap_delay_tick(dap_delay *d, float in_l, float in_r, float *out_l, float *out_r) {
  if (d->phase == 0) dap_delay_begin(d);
  const float in[2] = { in_l, in_r };
  uint32_t s = d->style;
  int filtered = s <= DAP_DELAY_MID_PING_PONG;
  for (int c = 0; c < 2; ++c) d->cur_feedback[c] += d->d_feedback[c];
  d->cur_wet += d->d_wet;
  d->cur_dry += d->d_dry;
  if (filtered) d->cur_filter_gain += d->d_filter_gain, d->cur_high += d->d_high;
  if (filtered || s == DAP_DELAY_CLAMPED_DAMPENED) d->cur_low += d->d_low;

  float read[2], write[2];
  for (int c = 0; c < 2; ++c) read[c] = dap_vital_memory_get(&d->memory[c], d->cur_period[c]);
  switch (s) {
    case DAP_DELAY_UNCLAMPED_UNFILTERED:
      for (int c = 0; c < 2; ++c) write[c] = in[c] + read[c] * d->cur_feedback[c];
      break;
    case DAP_DELAY_CLAMPED_UNFILTERED:
      for (int c = 0; c < 2; ++c) write[c] = dap_vital_f_hard_tanh(in[c] + read[c] * d->cur_feedback[c]);
      break;
    case DAP_DELAY_CLAMPED_DAMPENED:
      for (int c = 0; c < 2; ++c) {
        float write_raw = dap_delay_saturate_large(in[c] + read[c] * d->cur_feedback[c]);
        write[c] = dap_vital_one_pole_tick_basic(&d->low_pass[c], write_raw, d->cur_low);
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
    dap_vital_memory_push(&d->memory[c], dap_flush(write[c]));
    d->cur_period[c] += d->d_period[c];
  }
  *out_l = d->cur_dry * in[0] + d->cur_wet * read[0];
  *out_r = d->cur_dry * in[1] + d->cur_wet * read[1];
  if (++d->phase == DAP_DELAY_BLOCK) {
    for (int c = 0; c < 2; ++c) {
      dap_vital_one_pole_flush(&d->low_pass[c]);
      dap_vital_one_pole_flush(&d->high_pass[c]);
    }
    d->phase = 0;
  }
}

DAP_INLINE void dap_delay_process(dap_delay *d, const float *in_l, const float *in_r, float *out_l, float *out_r,
                                  uint32_t frames) {
  dap_delay s = *d;
  for (uint32_t i = 0; i < frames; i++) dap_delay_tick(&s, in_l[i], in_r[i], &out_l[i], &out_r[i]);
  *d = s;
}

#endif
