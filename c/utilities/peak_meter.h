/* Level meter, ported from Vital (vendor/vital/src/synthesis/utilities/peak_meter.cpp, PeakMeter, Copyright 2013-2019
   Matt Tytel, GPL-3.0-or-later). Per channel it reports three readings: the peak, which decays by 8095/8096 per sample;
   the RMS over an exponential window of 8096 samples; and the remembered peak, which holds for 50,000 samples (rounded
   up to whole 64-sample blocks) after it was last reached and then decays by 19999/20000 per sample. The constants
   are in samples, as in Vital, where the meter runs at the host rate: at 48 kHz the peak and RMS time constant is
   0.169 s and the hold 1.04 s.

   Vital computes the readings once per process() call (a control-rate output). The port does that every 64 samples
   counted from the stream start: the peak of a block is its largest |x|, compared after the decay, as in Vital. The
   readings change on the last sample of each block and hold until the next block ends, so they include every sample
   up to that one. A reset clears the readings and the meter's state at its sample; the 64-sample grid stays.
   VERIFIED: tests/utilities/peak_meter.test.ts matches Vital's readings block for block on a sine, noise, a burst
   followed by 1.3 s of silence and an impulse, bit for bit; a steady 0.5 sine reads RMS 0.354 within 1e-3, and the
   peak's decay and the remembered peak's hold follow the constants above. */
#ifndef DAP_PEAK_METER_H
#define DAP_PEAK_METER_H

#include "../vital/utils.h"

enum { DAP_PEAK_METER_PARAMS = 0 };
#define DAP_PEAK_METER_BLOCK 64u

typedef struct {
  float mult, remembered_mult, rms_scale;
  float peak;            /* decaying peak, the current_peak of Vital's block loop */
  float block_peak;      /* largest |x| of the current block */
  float remembered;      /* decaying remembered peak within a block */
  float remembered_peak; /* the remembered-peak reading */
  float square_sum;
  uint32_t since; /* samples since the remembered peak was last reached */
  uint32_t phase; /* samples into the current 64-sample block */
  float level, rms; /* the peak and RMS readings */
} dap_peak_meter;

DAP_INLINE void dap_peak_meter_reset(dap_peak_meter *m) {
  m->peak = m->block_peak = m->remembered = m->remembered_peak = m->square_sum = m->level = m->rms = 0.0f;
  m->since = 0;
}

DAP_INLINE void dap_peak_meter_init(dap_peak_meter *m, float sample_rate) {
  (void)sample_rate;
  const float samples = 8096.0f, remembered_samples = 20000.0f;
  m->mult = (samples - 1.0f) / samples;
  m->remembered_mult = (remembered_samples - 1.0f) / remembered_samples;
  m->rms_scale = 1.0f / samples;
  m->phase = 0;
  dap_peak_meter_reset(m);
}

DAP_INLINE void dap_peak_meter_set(dap_peak_meter *m, uint32_t param, float value) {
  (void)m, (void)param, (void)value;
}

/* The end of PeakMeter::process for one lane. */
DAP_INLINE void dap_peak_meter_end_block(dap_peak_meter *m) {
  const uint32_t hold_samples = 50000u;
  m->level = m->peak = dap_flush(dap_vital_max(m->peak, m->block_peak));
  m->since += DAP_PEAK_METER_BLOCK;
  if (!(m->peak < m->remembered)) m->since = 0;
  m->remembered = dap_vital_mask_load(m->remembered, m->remembered_peak, m->since < hold_samples);
  m->remembered = m->remembered_peak = dap_flush(dap_vital_max(m->peak, m->remembered));
  m->square_sum = dap_flush(m->square_sum);
  m->rms = dap_vital_sqrt(m->square_sum * m->rms_scale);
  m->block_peak = 0.0f;
}

DAP_INLINE void dap_peak_meter_tick(dap_peak_meter *m, float x) {
  m->block_peak = dap_vital_max(dap_vital_max(m->block_peak, x), -x);
  m->peak *= m->mult;
  m->remembered *= m->remembered_mult;
  m->square_sum *= m->mult;
  m->square_sum += x * x;
  if (++m->phase == DAP_PEAK_METER_BLOCK) {
    m->phase = 0;
    dap_peak_meter_end_block(m);
  }
}

/* Writes the three readings per sample: peak, rms and the remembered peak. */
DAP_INLINE void dap_peak_meter_process(dap_peak_meter *m, const float *in, float *peak, float *rms, float *memory,
                                       uint32_t frames) {
  dap_peak_meter s = *m;
  for (uint32_t i = 0; i < frames; i++) {
    dap_peak_meter_tick(&s, in[i]);
    peak[i] = s.level;
    rms[i] = s.rms;
    memory[i] = s.remembered_peak;
  }
  *m = s;
}

#endif
