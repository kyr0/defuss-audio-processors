/* Decimator by 2 with a 32-tap linear-phase FIR lowpass, ported from Vital
   (vendor/vital/src/synthesis/filters/fir_halfband_decimator.cpp, FirHalfbandDecimator, Copyright 2013-2019 Matt
   Tytel, GPL-3.0-or-later). Each pair of input samples gives one output y[m] = sum over k of c[k] x[2m - 30 + k],
   k = 0 to 31: the FIR evaluated at every odd sample only, 32 multiplies per output. Vital sums the even taps and the
   odd taps in two lanes, oldest first, and adds the lanes at the end; this port keeps that order, so it rounds the
   same way. The coefficients are Vital's and symmetric, so the delay is 15.5 input samples at every frequency, where
   the IIR half-band decimator (filters/iir_halfband_decimator) costs 5 or 13 multiplies but is not linear-phase.
   Vital's sound engines use the IIR one, and this FIR does not keep unity gain. From the coefficients, at
   a 48 kHz input: -1.30 dB at DC, +1.1 dB at 2.3 kHz, -3 dB at 8.55 kHz, -14 dB at 10 kHz, -45.7 dB at 12 kHz and
   below -126 dB from 14 kHz.

   Mapping onto this library's frame contract, as for the IIR half-band decimator: the output is y[m] held for two
   frames from the frame that completes its pair, out[2m + 1] = out[2m + 2] = y[m], with pairs counted from the
   stream start. The hold keeps the level and equals Vital's Upsampler applied to the decimated stream, delayed by
   one frame, where zero-stuffing would halve the level and leave full-level images; y[m] appears on the earliest
   frame that has its inputs. Glue code that runs at two rates calls dap_fir_halfband_decimate, one pair in, one
   sample out. No parameters. A reset clears the remembered inputs, the waiting even sample and the held output at
   once and keeps the pair phase, so the output from then on is what a fresh instance gives for input that was silent
   until the reset. There is no recursion, so nothing needs flushing.
   VERIFIED: per tests/filters/fir_halfband_decimator.test.ts, every decimated sample equals Vital's on a sweep, an
   impulse and noise, bit for bit; the sum above in double precision agrees within 7.6e-8 on noise; tones from 100 Hz
   to 11 kHz come out at the coefficients' response within 0.01 dB, and tones from 14 kHz below -100 dB. */
#ifndef DAP_FIR_HALFBAND_DECIMATOR_H
#define DAP_FIR_HALFBAND_DECIMATOR_H

#include "../vital/utils.h"

enum { DAP_FIR_HALFBAND_DECIMATOR_PARAMS = 0 };
#define DAP_FIR_HALFBAND_TAPS 32u

static const float dap_fir_halfband_coefficients[DAP_FIR_HALFBAND_TAPS] = {
  0.000088228877315364f, 0.000487010018128278f, 0.000852264975437944f, -0.001283563593466774f,
  -0.010130591831925894f, -0.025688727779244691f, -0.036346596505004387f, -0.024088355516718698f,
  0.012246773417129486f, 0.040021434054637831f, 0.017771298164062477f, -0.046866403416502632f,
  -0.075597513455990611f, 0.013331126342402619f, 0.202889888191404910f, 0.362615173769444080f,
  0.362615173769444080f, 0.202889888191404910f, 0.013331126342402619f, -0.075597513455990611f,
  -0.046866403416502632f, 0.017771298164062477f, 0.040021434054637831f, 0.012246773417129486f,
  -0.024088355516718698f, -0.036346596505004387f, -0.025688727779244691f, -0.010130591831925894f,
  -0.001283563593466774f, 0.000852264975437944f, 0.000487010018128278f, 0.000088228877315364f,
};

/* The last 32 inputs, each written twice (32 apart), so the window oldest-first is always contiguous. */
typedef struct {
  float history[2 * DAP_FIR_HALFBAND_TAPS];
  uint32_t write; /* where the next pair goes; always even */
} dap_fir_halfband;

DAP_INLINE void dap_fir_halfband_reset(dap_fir_halfband *h) {
  for (uint32_t i = 0; i < 2 * DAP_FIR_HALFBAND_TAPS; i++) h->history[i] = 0.0f;
  h->write = 0;
}

DAP_INLINE float dap_fir_halfband_decimate(dap_fir_halfband *h, float even, float odd) {
  uint32_t w = h->write;
  h->history[w] = h->history[w + DAP_FIR_HALFBAND_TAPS] = even;
  h->history[w + 1] = h->history[w + 1 + DAP_FIR_HALFBAND_TAPS] = odd;
  w = h->write = (w + 2u) % DAP_FIR_HALFBAND_TAPS;
  const float *window = h->history + w; /* oldest first: window[31] is `odd` */
  float sum_even = 0.0f, sum_odd = 0.0f;
  for (uint32_t k = 0; k < DAP_FIR_HALFBAND_TAPS; k += 2) {
    sum_even = dap_vital_mul_add(sum_even, window[k], dap_fir_halfband_coefficients[k]);
    sum_odd = dap_vital_mul_add(sum_odd, window[k + 1], dap_fir_halfband_coefficients[k + 1]);
  }
  return sum_even + sum_odd;
}

typedef struct {
  dap_fir_halfband stage;
  uint32_t phase; /* 0 before the even sample of a pair, 1 before the odd one */
  float even, held;
} dap_fir_halfband_decimator;

DAP_INLINE void dap_fir_halfband_decimator_set(dap_fir_halfband_decimator *d, uint32_t param, float value) {
  (void)d, (void)param, (void)value;
}

DAP_INLINE void dap_fir_halfband_decimator_reset(dap_fir_halfband_decimator *d) {
  dap_fir_halfband_reset(&d->stage);
  d->even = d->held = 0.0f;
}

DAP_INLINE void dap_fir_halfband_decimator_init(dap_fir_halfband_decimator *d, float sample_rate) {
  (void)sample_rate;
  d->phase = 0;
  dap_fir_halfband_decimator_reset(d);
}

DAP_INLINE float dap_fir_halfband_decimator_tick(dap_fir_halfband_decimator *d, float x) {
  if (d->phase) d->held = dap_fir_halfband_decimate(&d->stage, d->even, x);
  else d->even = x;
  d->phase ^= 1u;
  return d->held;
}

DAP_INLINE void dap_fir_halfband_decimator_process(dap_fir_halfband_decimator *d, const float *in, float *out,
                                                   uint32_t frames) {
  dap_fir_halfband_decimator s = *d;
  for (uint32_t i = 0; i < frames; i++) out[i] = dap_fir_halfband_decimator_tick(&s, in[i]);
  *d = s;
}

#endif
