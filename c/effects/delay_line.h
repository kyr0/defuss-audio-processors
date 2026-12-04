/* Fractional delay line with 4-point Hermite interpolation. A time change glides there along a one-pole curve
   (time constant 50 ms) like a tape head, so the read position never jumps and a modulated time sounds as smooth
   Doppler. The buffer is caller-owned memory whose length is a power of two, so indexing is a mask. VERIFIED:
   tests/effects/delay_line.test.ts: whole-sample times delay exactly, and a time jump leaves no step in a tone. */
#ifndef DAP_DELAY_LINE_H
#define DAP_DELAY_LINE_H

#include "../dap.h"

enum { DAP_DELAY_LINE_TIME = 0, DAP_DELAY_LINE_PARAMS = 1 };

typedef struct {
  float *buf;
  uint32_t mask, w, fresh;
  float sample_rate, max_samples;
  float target, cur, glide; /* delay in samples; glide = per-sample smoothing coefficient */
} dap_delay_line;

/* Buffer length in floats for max_seconds of delay at sample_rate. */
DAP_INLINE uint32_t dap_delay_line_length(float sample_rate, float max_seconds) {
  return dap_pow2((uint32_t)ceilf(dap_clamp(max_seconds, 0.0f, 600.0f) * sample_rate) + 4u);
}

/* Time in seconds, clamped to [1 sample, capacity]. Before the first processed sample it applies without a glide. */
DAP_INLINE void dap_delay_line_set(dap_delay_line *d, uint32_t param, float value) {
  if (param != DAP_DELAY_LINE_TIME) return;
  d->target = dap_clamp(value * d->sample_rate, 1.0f, d->max_samples);
  if (d->fresh) d->cur = d->target;
}

DAP_INLINE void dap_delay_line_reset(dap_delay_line *d) {
  for (uint32_t i = 0; i <= d->mask; i++) d->buf[i] = 0.0f;
  d->cur = d->target;
  d->fresh = 1;
}

/* buf holds `length` floats, length = dap_delay_line_length(...). */
DAP_INLINE void dap_delay_line_init(dap_delay_line *d, float sample_rate, float *buf, uint32_t length) {
  d->buf = buf;
  d->mask = length - 1;
  d->w = 0;
  d->sample_rate = sample_rate;
  d->max_samples = (float)(length - 4);
  d->glide = (float)(1.0 - exp(-1.0 / (0.05 * sample_rate)));
  d->fresh = 1;
  d->target = d->cur = 1.0f;
  dap_delay_line_set(d, DAP_DELAY_LINE_TIME, 0.25f);
  dap_delay_line_reset(d);
}

/* Reads `delay` samples (>= 1) behind the newest written sample. */
DAP_INLINE float dap_delay_line_read(const dap_delay_line *d, float delay) {
  uint32_t i = (uint32_t)delay, r = d->w - i, m = d->mask;
  float t = delay - (float)i;
  return dap_hermite(d->buf[(r + 1) & m], d->buf[r & m], d->buf[(r - 1) & m], d->buf[(r - 2) & m], t);
}

DAP_INLINE void dap_delay_line_write(dap_delay_line *d, float x) { d->buf[++d->w & d->mask] = x; }

DAP_INLINE float dap_delay_line_tick(dap_delay_line *d, float x) {
  dap_delay_line_write(d, x);
  d->cur += (d->target - d->cur) * d->glide;
  return dap_delay_line_read(d, d->cur);
}

DAP_INLINE void dap_delay_line_process(dap_delay_line *d, const float *in, float *out, uint32_t n) {
  dap_delay_line s = *d;
  for (uint32_t i = 0; i < n; i++) out[i] = dap_delay_line_tick(&s, in[i]);
  s.fresh = n == 0 && s.fresh;
  *d = s;
}

#endif
