/* Half-band decimator by 2 from two polyphase allpass chains, ported from Vital
   (vendor/vital/src/synthesis/filters/iir_halfband_decimator.cpp, IirHalfbandDecimator, Copyright 2013-2019 Matt
   Tytel, GPL-3.0-or-later). Each pair of input samples (x[2m], x[2m + 1]) gives one output
   y[m] = (A_even(x[2m]) + A_odd(x[2m + 1])) / 2, where each branch is a chain of first-order allpasses
   (a + z^-1) / (1 + a z^-1) running at the low rate. That is the full-rate lowpass
   H(z) = (A_odd(z^2) + z^-1 A_even(z^2)) / 2 evaluated at every odd sample, for one multiply per allpass and output.
   The plain filter has 2 allpasses per branch (order 9), the sharp one 6 (order 25): 5 or 13 multiplies per output,
   where Vital's FIR decimator (filters/fir_halfband_decimator) takes 32 and in exchange is linear-phase. Vital's
   Decimator chains plain stages and ends on a sharp one. From |H(f)| at a 48 kHz input: order 9 stays within 0.01 dB
   to 9.9 kHz, is -3.01 dB at 12 kHz, -24.7 dB at 14 kHz and below -60 dB from 16.4 kHz; order 25 stays within
   0.01 dB to 11.8 kHz and is below -63 dB from 12.4 kHz. What the filter passes above 12 kHz folds into the output
   band. VERIFIED: per tests/filters/iir_halfband_decimator.test.ts, tones from 1 to 14 kHz come out at |H(f)| within
   0.01 dB, or below -100 dB where |H(f)| is.

   Mapping onto this library's frame contract (one output frame per input frame). The output is the decimated signal
   held for two frames, from the frame that completes its pair: out[2m + 1] = out[2m + 2] = y[m], so y[m] is
   out[2m + 1]. Pairs count from the stream start. Why the hold beats the alternatives:
   - Zero-stuffing (y[m] at one frame of each pair, 0 at the other) keeps the same values but halves the level and
     leaves the images as loud as the signal, so the stream cannot be listened to or chained without another filter.
     The hold keeps unity gain at DC and is what Vital's Upsampler does to a low-rate stream: this output is Vital's
     Upsampler applied to y, one frame late, and a following upsampler port (filters/upsampler) at factor 2 passes it
     on unchanged but for one more frame of delay.
   - Emitting y[m] on the earliest frame that has its inputs (2m + 1) gives the lowest latency the pairing allows; a
     hold aligned to pairs (out[2m + 2] = out[2m + 3]) would add a frame.
   - Running the core at its own rate is not possible behind a single-rate engine. Glue code that does run at two
     rates calls dap_iir_halfband_decimate, one pair in, one sample out.

   Parameter: sharp (0 order 9, 1 order 25), Vital's setSharpCutoff. Like every Vital port here it takes effect at the
   next 64-sample boundary counted from the stream start; switching keeps the allpass memories, as in Vital. A reset
   clears the memories, the waiting even sample and the held output at once and keeps the pair phase, so the output
   from then on is what a fresh instance gives for input that was silent until the reset.
   Recursive state passes through dap_flush, which Vital does not do.
   VERIFIED: no Vital parameter feeds sharp (synth_parameters.cpp has none; Decimator sets it on its last stage), so the
   default 0 is this port's.
   VERIFIED: per tests/filters/iir_halfband_decimator.test.ts, every decimated sample equals Vital's on a sweep with
   both filters and on noise across sharp switches, bit for bit; on an order-25 impulse response the flushed tail
   differs by 4.9e-21 at most, from decimated sample 1,764 on. The double-precision formula agrees within 1.9e-7 on
   noise. */
#ifndef DAP_IIR_HALFBAND_DECIMATOR_H
#define DAP_IIR_HALFBAND_DECIMATOR_H

#include "../vital/utils.h"

enum { DAP_IIR_HALFBAND_DECIMATOR_SHARP = 0, DAP_IIR_HALFBAND_DECIMATOR_PARAMS = 1 };
#define DAP_IIR_HALFBAND_TAPS_9 2u
#define DAP_IIR_HALFBAND_TAPS_25 6u
#define DAP_IIR_HALFBAND_DECIMATOR_BLOCK 64u

/* Vital's kTaps9 and kTaps25: {even branch, odd branch} allpass coefficients per section. */
static const float dap_iir_halfband_taps_9[DAP_IIR_HALFBAND_TAPS_9][2] = {
  { 0.167135116548925f, 0.0413554705262319f },
  { 0.742130012538075f, 0.3878932830211427f },
};
static const float dap_iir_halfband_taps_25[DAP_IIR_HALFBAND_TAPS_25][2] = {
  { 0.093022421467960f, 0.024388383731296f },
  { 0.312318050871736f, 0.194029987625265f },
  { 0.548379093159427f, 0.433855675727187f },
  { 0.737198546150414f, 0.650124972769370f },
  { 0.872234992057129f, 0.810418671775866f },
  { 0.975497791832324f, 0.925979700943193f },
};

/* One Vital stage: the allpass memories of both branches. */
typedef struct {
  float in_memory[DAP_IIR_HALFBAND_TAPS_25][2], out_memory[DAP_IIR_HALFBAND_TAPS_25][2];
  uint32_t sharp;
} dap_iir_halfband;

DAP_INLINE void dap_iir_halfband_reset(dap_iir_halfband *h) {
  for (uint32_t k = 0; k < DAP_IIR_HALFBAND_TAPS_25; k++)
    h->in_memory[k][0] = h->in_memory[k][1] = h->out_memory[k][0] = h->out_memory[k][1] = 0.0f;
}

/* Vital's loop body for one output: the even sample through the even branch, the odd one through the odd branch,
   then the mean. Each allpass is new = in_memory + a (x - out_memory), in Vital's order. */
DAP_INLINE float dap_iir_halfband_decimate(dap_iir_halfband *h, float even, float odd) {
  const float (*taps)[2] = h->sharp ? dap_iir_halfband_taps_25 : dap_iir_halfband_taps_9;
  uint32_t n = h->sharp ? DAP_IIR_HALFBAND_TAPS_25 : DAP_IIR_HALFBAND_TAPS_9;
  float r0 = even, r1 = odd;
  for (uint32_t k = 0; k < n; k++) {
    float n0 = dap_flush(dap_vital_mul_add(h->in_memory[k][0], taps[k][0], r0 - h->out_memory[k][0]));
    float n1 = dap_flush(dap_vital_mul_add(h->in_memory[k][1], taps[k][1], r1 - h->out_memory[k][1]));
    h->in_memory[k][0] = r0;
    h->in_memory[k][1] = r1;
    h->out_memory[k][0] = r0 = n0;
    h->out_memory[k][1] = r1 = n1;
  }
  return (r0 + r1) * 0.5f;
}

typedef struct {
  dap_iir_halfband stage;
  uint32_t next_sharp; /* set since the last 64-sample boundary */
  uint32_t phase;      /* frames into the current 64-frame block; its low bit is the pair phase */
  float even, held;
} dap_iir_halfband_decimator;

DAP_INLINE void dap_iir_halfband_decimator_set(dap_iir_halfband_decimator *d, uint32_t param, float value) {
  if (param == DAP_IIR_HALFBAND_DECIMATOR_SHARP) d->next_sharp = dap_clamp(value, 0.0f, 1.0f) >= 0.5f;
}

DAP_INLINE void dap_iir_halfband_decimator_reset(dap_iir_halfband_decimator *d) {
  dap_iir_halfband_reset(&d->stage);
  d->even = d->held = 0.0f;
}

DAP_INLINE void dap_iir_halfband_decimator_init(dap_iir_halfband_decimator *d, float sample_rate) {
  (void)sample_rate;
  d->stage.sharp = d->next_sharp = 0;
  d->phase = 0;
  dap_iir_halfband_decimator_reset(d);
}

DAP_INLINE float dap_iir_halfband_decimator_tick(dap_iir_halfband_decimator *d, float x) {
  if (d->phase == 0) d->stage.sharp = d->next_sharp;
  if (d->phase & 1u) d->held = dap_iir_halfband_decimate(&d->stage, d->even, x);
  else d->even = x;
  d->phase = (d->phase + 1u) % DAP_IIR_HALFBAND_DECIMATOR_BLOCK;
  return d->held;
}

DAP_INLINE void dap_iir_halfband_decimator_process(dap_iir_halfband_decimator *d, const float *in, float *out,
                                                   uint32_t frames) {
  dap_iir_halfband_decimator s = *d;
  for (uint32_t i = 0; i < frames; i++) out[i] = dap_iir_halfband_decimator_tick(&s, in[i]);
  *d = s;
}

#endif
