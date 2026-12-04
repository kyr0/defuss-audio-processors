/* Feedback-delay-network reverb, ported from Vital (vendor/vital/src/synthesis/effects/reverb.cpp and reverb.h, Reverb,
   Copyright 2013-2019 Matt Tytel, GPL-3.0-or-later). This is Vital's reverb; effects/plate is this library's Dattorro
   plate and stays separate. Stereo in, stereo out.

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
   decayed, remixed values, as Vital has it) per stereo channel, passes a predelay (`delay`, gliding to its target) and
   is crossfaded with the dry input at equal power (`wet`).
   Why an FDN over the plate's figure-of-eight: 16 lines with a dense mixing matrix build echo density fast and decay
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
   64-sample boundary. Kept as Vital has it: the pre-filters, the low-shelf coefficient and its gain take a new value
   one block late (Vital computes their ramps but never steps them), the chorus depth's ramp starts from the previous
   target times 2^(4 size - 3), and the predelay glides by a second-order ramp toward 5% of the way to its target per
   block. Deviations, both deliberate: the predelay memory holds a power of two of at least `capacity` seconds (Vital
   allocates 192,000 samples) and the predelay is clamped to [3, min(192,000, that size - 3)] samples; a reset also
   clears the predelay memory, which Vital's hardReset leaves. Values written to the lines and recursive filter states
   below 1e-20 become 0 (Wasm has no flush-to-zero mode).
   One more of Vital's quirks follows from the late pre-filters: the first block runs both on their initial
   coefficient 0.1, whose difference is 0, so the first 64 input samples never reach the network.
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

#include "../vital/futils.h"
#include "../vital/memory.h"
#include "../vital/one_pole.h"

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
  dap_vital_memory memory[2];   /* the predelay, left and right */
  uint32_t max_feedback_size, max_allpass_size, feedback_mask, allpass_mask, poly_allpass_mask;
  float max_delay;
  /* Reverb's members. */
  float decays[4][4];
  dap_vital_one_pole low_shelf[4][4], high_shelf[4][4], low_pre[2], high_pre[2];
  float low_pre_coefficient, high_pre_coefficient, low_coefficient, low_amplitude, high_coefficient, high_amplitude;
  float chorus_phase, chorus_amount[4];
  float sample_delay, sample_delay_increment, dry, wet;
  uint32_t write_index;
  /* The running block. */
  float cur_decay[4][4], d_decay[4][4], delay[4][4];
  uint32_t allpass_offset[4][4];
  float cur_dry, d_dry, cur_wet, d_wet;
  float cur_low_pre, cur_high_pre, cur_low, cur_low_amplitude, cur_high, d_high, cur_high_amplitude, d_high_amplitude;
  float cur_chorus_amount[4], d_chorus_amount[4], chorus_real[4], chorus_imaginary[4];
  float chorus_increment_real, chorus_increment_imaginary;
  float cur_sample_delay, cur_delay_increment, d_delay_increment;
  uint32_t phase; /* samples into the current 64-sample block */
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
  return 16u * feedback + 4u * allpass + 2u * dap_vital_memory_floats(dap_reverb_request(sample_rate, capacity));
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
  for (int c = 0; c < 2; ++c) {
    dap_vital_one_pole_reset(&r->low_pre[c]);
    dap_vital_one_pole_reset(&r->high_pre[c]);
    dap_vital_memory_clear_all(&r->memory[c]);
  }
  float chorus_amount = dap_vital_clamp(r->next.chorus_amount, 0.0f, 1.0f) * 2500.0f; /* kMaxChorusDrift */
  for (int k = 0; k < 4; ++k) {
    r->chorus_amount[k] = chorus_amount;
    for (int l = 0; l < 4; ++l) {
      dap_vital_one_pole_reset(&r->low_shelf[k][l]);
      dap_vital_one_pole_reset(&r->high_shelf[k][l]);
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
  dap_vital_memory_init(&r->memory[0], mem, size);
  dap_vital_memory_init(&r->memory[1], mem + dap_vital_memory_floats(size), size);
  r->max_delay = dap_vital_min(DAP_REVERB_MAX_SAMPLE_RATE, (float)dap_vital_memory_max_period(&r->memory[0]));
  r->low_pre_coefficient = r->high_pre_coefficient = r->low_coefficient = r->high_coefficient = 0.1f;
  r->low_amplitude = r->high_amplitude = 0.0f;
  r->chorus_phase = 0.0f;
  r->sample_delay = DAP_REVERB_MIN_DELAY;
  r->sample_delay_increment = 0.0f;
  r->write_index = 0;
  r->phase = 0;
  dap_reverb_reset(r);
  for (int k = 0; k < 4; ++k) r->chorus_amount[k] = 0.0f; /* the constructor's 0, not hardReset's value */
}

/* The prologue of Reverb::processWithInput for one 64-sample block, with the parameters latched now. */
DAP_INLINE void dap_reverb_begin(dap_reverb *r) {
  const dap_reverb_params *n = &r->next;
  const float tick_increment = 1.0f / (float)DAP_REVERB_BLOCK;
  const float pi = DAP_VITAL_PI;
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

  float wet_in = dap_vital_clamp(n->wet, 0.0f, 1.0f);
  r->wet = dap_vital_f_equal_power_fade(wet_in);
  r->dry = dap_vital_f_equal_power_fade_inverse(wet_in);
  r->d_wet = (r->wet - r->cur_wet) * tick_increment;
  r->d_dry = (r->dry - r->cur_dry) * tick_increment;

  float note = dap_vital_clamp(n->pre_low_cutoff, 0.0f, 130.0f);
  r->low_pre_coefficient = dap_vital_one_pole_coefficient(dap_vital_midi_note_to_frequency(note), sample_rate);
  note = dap_vital_clamp(n->pre_high_cutoff, 0.0f, 130.0f);
  r->high_pre_coefficient = dap_vital_one_pole_coefficient(dap_vital_midi_note_to_frequency(note), sample_rate);
  note = dap_vital_clamp(n->low_cutoff, 0.0f, 130.0f);
  r->low_coefficient = dap_vital_one_pole_coefficient(dap_vital_midi_note_to_frequency(note), sample_rate);
  note = dap_vital_clamp(n->high_cutoff, 0.0f, 130.0f);
  r->high_coefficient = dap_vital_one_pole_coefficient(dap_vital_midi_note_to_frequency(note), sample_rate);
  r->d_high = (r->high_coefficient - r->cur_high) * tick_increment;

  r->low_amplitude = 1.0f - dap_vital_db_to_magnitude(dap_vital_clamp(n->low_gain, -24.0f, 0.0f));
  r->high_amplitude = dap_vital_db_to_magnitude(dap_vital_clamp(n->high_gain, -24.0f, 0.0f));
  r->d_high_amplitude = (r->high_amplitude - r->cur_high_amplitude) * tick_increment;

  float size = dap_vital_clamp(n->size, 0.0f, 1.0f);
  float size_mult = dap_vital_f_pow(2.0f, size * 4.0f + -3.0f); /* kSizePowerRange, kMinSizePower */
  float decay_samples = dap_vital_clamp(n->decay, 0.1f, 100.0f) * (float)DAP_REVERB_BASE_SAMPLE_RATE;
  float decay_period = size_mult / decay_samples;
  for (int k = 0; k < 4; ++k)
    for (int l = 0; l < 4; ++l) {
      r->cur_decay[k][l] = r->decays[k][l];
      r->decays[k][l] = dap_vital_pow(0.001f, dap_reverb_feedback_delays[k][l] * decay_period); /* kT60Amplitude */
      r->d_decay[k][l] = (r->decays[k][l] - r->cur_decay[k][l]) * tick_increment;
    }

  /* (delay * scale * 4 + (4, 3, 2, 1)) with the lanes of each stereo pair swapped (swapStereo). */
  static const uint32_t delay_offset[4] = { 4u, 3u, 2u, 1u };
  for (int k = 0; k < 4; ++k)
    for (int l = 0; l < 4; ++l) {
      int s = l ^ 1;
      r->allpass_offset[k][l] = (uint32_t)(dap_reverb_allpass_delays[k][s] * r->buffer_scale * 4) + delay_offset[s];
    }

  float chorus_frequency = dap_vital_clamp(n->chorus_frequency, 0.0f, 16.0f); /* kMaxChorusFrequency */
  float chorus_phase_increment = chorus_frequency / sample_rate;
  float network_offset = 2.0f * pi / 16.0f;
  float container_phase[4];
  for (int l = 0; l < 4; ++l) container_phase[l] = (float)l * network_offset + r->chorus_phase * 2.0f * pi;
  r->chorus_phase += (float)DAP_REVERB_BLOCK * chorus_phase_increment;
  r->chorus_phase -= floorf(r->chorus_phase);
  r->chorus_increment_real = dap_vital_cos(chorus_phase_increment * (2.0f * pi));
  r->chorus_increment_imaginary = dap_vital_sin(chorus_phase_increment * (2.0f * pi));
  for (int l = 0; l < 4; ++l) {
    r->chorus_real[l] = dap_vital_cos(container_phase[l]);
    r->chorus_imaginary[l] = dap_vital_sin(container_phase[l]);
  }

  for (int k = 0; k < 4; ++k)
    for (int l = 0; l < 4; ++l) r->delay[k][l] = size_mult * dap_reverb_feedback_delays[k][l] * ratio;

  float chorus_target = dap_vital_clamp(n->chorus_amount, 0.0f, 1.0f) * 2500.0f * ratio; /* kMaxChorusDrift */
  for (int l = 0; l < 4; ++l) {
    float amount = chorus_target;
    for (int k = 0; k < 4; ++k) amount = dap_vital_min(amount, r->delay[k][l] - 32.0f);
    r->cur_chorus_amount[l] = r->chorus_amount[l];
    r->chorus_amount[l] = amount;
    r->d_chorus_amount[l] = (amount - r->cur_chorus_amount[l]) * tick_increment;
    r->cur_chorus_amount[l] = r->cur_chorus_amount[l] * size_mult;
  }

  r->cur_sample_delay = r->sample_delay;
  r->cur_delay_increment = r->sample_delay_increment;
  float end_target = r->cur_sample_delay + r->cur_delay_increment * (float)DAP_REVERB_BLOCK;
  float target_delay = dap_vital_clamp(n->delay * sample_rate, DAP_REVERB_MIN_DELAY, r->max_delay);
  target_delay = dap_vital_interpolate(r->sample_delay, target_delay, 0.05f); /* kSampleDelayMultiplier */
  float makeup_delay = target_delay - end_target;
  r->d_delay_increment = makeup_delay / (0.5f * (float)DAP_REVERB_BLOCK * (float)DAP_REVERB_BLOCK) * 0.05f;
}

/* readFeedback for one lane: 4-point Lagrange interpolation `offset` samples behind the write index. */
DAP_INLINE float dap_reverb_read_feedback(const dap_reverb *r, const float *lookup, float offset) {
  float write_offset = (float)(int32_t)r->write_index - offset;
  float floored_offset = dap_vital_floor(write_offset);
  float t = write_offset - floored_offset;
  float w[4];
  dap_vital_polynomial_weights(t, w);
  uint32_t index = (uint32_t)dap_vital_to_int(floored_offset) & r->feedback_mask;
  return dap_vital_weighted_sum(w, lookup + index);
}

/* (a + b + c + d) in poly_float::sum's order. */
DAP_INLINE float dap_reverb_sum(const float v[4]) { return (v[0] + v[1]) + (v[2] + v[3]); }

DAP_INLINE void dap_reverb_tick(dap_reverb *r, float in_l, float in_r, float *out_l, float *out_r) {
  if (r->phase == 0) dap_reverb_begin(r);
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

  /* input = (L, R, 0, 0) + swapVoices of it; the pre-filters run on lanes 0 and 1, which lanes 2 and 3 repeat. */
  float input[4] = { in_l + 0.0f, in_r + 0.0f, 0.0f + in_l, 0.0f + in_r };
  float scaled_input[4];
  for (int c = 0; c < 2; ++c) {
    float high = dap_vital_one_pole_tick_basic(&r->high_pre[c], input[c], r->cur_high_pre);
    float filtered = dap_vital_one_pole_tick_basic(&r->low_pre[c], input[c], r->cur_low_pre) - high;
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
      float other_feedback = dap_vital_mul_add(rows_quarter, total_rows[l], -0.5f);
      float w = other_feedback + allpass_out[k][l];
      w += adjacent;
      float high_filtered = dap_vital_one_pole_tick_basic(&r->high_shelf[k][l], w, r->cur_high);
      w = high_filtered + r->cur_high_amplitude * (w - high_filtered);
      float low_filtered = dap_vital_one_pole_tick_basic(&r->low_shelf[k][l], w, r->cur_low);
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
      float feed_forward = dap_vital_mul_add(allpass_quarter, total_allpass[l], -0.5f) + store[k][l];
      feed_forward += adjacent;
      float term = feed_forward * r->cur_decay[k][l];
      forward[l] = k == 0 ? term : forward[l] + term;
    }
  }
  for (int l = 0; l < 4; ++l) total[l] += forward[l] * 0.125f;

  dap_vital_memory_push(&r->memory[0], total[0] + total[2]);
  dap_vital_memory_push(&r->memory[1], total[1] + total[3]);
  *out_l = r->cur_wet * dap_vital_memory_get(&r->memory[0], r->cur_sample_delay) + r->cur_dry * input[0];
  *out_r = r->cur_wet * dap_vital_memory_get(&r->memory[1], r->cur_sample_delay) + r->cur_dry * input[1];

  r->cur_delay_increment += r->d_delay_increment;
  r->cur_sample_delay += r->cur_delay_increment;
  r->cur_sample_delay = dap_vital_clamp(r->cur_sample_delay, DAP_REVERB_MIN_DELAY, r->max_delay);
  r->cur_dry += r->d_dry;
  r->cur_wet += r->d_wet;
  r->cur_high += r->d_high;
  r->cur_high_amplitude += r->d_high_amplitude;

  if (++r->phase == DAP_REVERB_BLOCK) {
    r->sample_delay_increment = r->cur_delay_increment;
    r->sample_delay = r->cur_sample_delay;
    for (int c = 0; c < 2; ++c) {
      dap_vital_one_pole_flush(&r->low_pre[c]);
      dap_vital_one_pole_flush(&r->high_pre[c]);
    }
    for (int k = 0; k < 4; ++k)
      for (int l = 0; l < 4; ++l) {
        dap_vital_one_pole_flush(&r->low_shelf[k][l]);
        dap_vital_one_pole_flush(&r->high_shelf[k][l]);
      }
    r->phase = 0;
  }
}

DAP_INLINE void dap_reverb_process(dap_reverb *r, const float *in_l, const float *in_r, float *out_l, float *out_r,
                                   uint32_t frames) {
  dap_reverb s = *r;
  for (uint32_t i = 0; i < frames; i++) dap_reverb_tick(&s, in_l[i], in_r[i], &out_l[i], &out_r[i]);
  *r = s;
}

#endif
