/* Fractional delay line with 4-point Hermite interpolation. The buffer is caller-owned memory whose length is a power
   of two, so indexing is a mask.

   A time change crossfades: the read stays where it was while a second read starts at the new time, and the output is
   old + g (new - old) for 10 ms (DAP_DELAY_LINE_FADE, 480 samples at 48 kHz), g a smoothstep, 3 t^2 - 2 t^3, which
   starts and ends with zero slope; a change during a crossfade starts its own when that one ends, toward the latest
   time. Before the first processed sample, or after a reset, a time applies at once.
   Why a crossfade rather than a glide: the time spans 1 sample to 60 s, and a glide reaches a time seconds away only
   by reading the line many times faster than it is written. The 50 ms one-pole glide this line had before read it at
   up to 50 times its speed after a jump from 0.25 to 2.7 s (tests/click.ts scored it 1979.9); a glide bounded to a
   musical bend, say an octave, would take as long as the change itself, 2.5 s for that jump and 45 s for a jump of
   45 s, so the knob's effect would lag its position by the size of the move. A crossfade reaches any time in 10 ms and
   leaves the pitch alone. The cost: a modulated time no longer bends the pitch (Doppler); effects/chorus and
   effects/flanger are the modulated delays. Why the amplitude-complementary fade rather than an equal-power one: a
   short jump reads two copies of nearly the same signal, which old + g (new - old) passes at its level, where an
   equal-power fade would raise it by up to 3 dB; uncorrelated reads dip by up to 3 dB at g = 1/2 instead.
   VERIFIED: tests/effects/delay_line.test.ts: whole-sample times delay exactly; a change from 375 to 750 samples
   follows old + g (new - old) within 1e-6 and then delays by 750 exactly; a change during the crossfade starts at its
   end; click scores below 3 for jumps from 0.25 s to 15 s, 45 s (held at the 2.73 s capacity), 1 ms and 0.26 s.
   VERIFIED (2026-12-06): this build renders bit for bit what 5c848f2 renders at the default and at times held at 15
   and 45 s, noise at 0.7 with a 0.25 s tail, 360,000 samples, through 5c848f2's wasm/effects/delay_line.wasm (render()
   with the spec's wasm overridden): without a change the read sits where the glide had come to rest.
   VERIFIED (scripts/ab.mjs against 5c848f2's build, 2026-12-06, Apple M5 Max under other agents' load (load average 8
   to 13), 20 rounds of 1 s after 20 s of warm-up, median ns per sample, stereo noise, no events, Node 26.13.1 / Bun
   1.4.3): 2.64 -> 2.06 / 2.51 -> 2.23 (x0.78 / x0.89): the glide's
   one-pole and its test per sample are gone; a crossfade adds a second read for 10 ms. */
#ifndef DAP_DELAY_LINE_H
#define DAP_DELAY_LINE_H

#include "../dap.h"
#include "../lib/smooth.h"

enum { DAP_DELAY_LINE_TIME = 0, DAP_DELAY_LINE_PARAMS = 1 };
#define DAP_DELAY_LINE_FADE DAP_SMOOTH_SECONDS /* s: the crossfade from the old read position to the new one */

typedef struct {
  float *buf;
  uint32_t mask, w, fresh;
  float sample_rate, max_samples;
  float target, cur;          /* delay in samples: the latest setting, and where the read is (or fades to) */
  float from;                 /* during a crossfade: the old read's delay */
  uint32_t fade, fade_length; /* samples left of the crossfade, and its length */
} dap_delay_line;

/* Buffer length in floats for max_seconds of delay at sample_rate. */
DAP_INLINE uint32_t dap_delay_line_length(float sample_rate, float max_seconds) {
  return dap_pow2((uint32_t)ceilf(dap_clamp(max_seconds, 0.0f, 600.0f) * sample_rate) + 4u);
}

/* Time in seconds, clamped to [1 sample, capacity]. Before the first processed sample it applies at once. */
DAP_INLINE void dap_delay_line_set(dap_delay_line *d, uint32_t param, float value) {
  if (param != DAP_DELAY_LINE_TIME) return;
  d->target = dap_clamp(value * d->sample_rate, 1.0f, d->max_samples);
  if (d->fresh) d->cur = d->target;
}

/* Clears the line; the time applies at once, and a crossfade under way ends. */
DAP_INLINE void dap_delay_line_reset(dap_delay_line *d) {
  for (uint32_t i = 0; i <= d->mask; i++) d->buf[i] = 0.0f;
  d->cur = d->target;
  d->fade = 0;
  d->fresh = 1;
}

/* buf holds `length` floats, length = dap_delay_line_length(...). */
DAP_INLINE void dap_delay_line_init(dap_delay_line *d, float sample_rate, float *buf, uint32_t length) {
  d->buf = buf;
  d->mask = length - 1;
  d->w = 0;
  d->sample_rate = sample_rate;
  d->max_samples = (float)(length - 4);
  d->fade_length = (uint32_t)lroundf(DAP_DELAY_LINE_FADE * sample_rate);
  if (d->fade_length < 1) d->fade_length = 1;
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
  if (d->fade == 0 && d->cur != d->target) { /* a new time: fade from where the read is to it */
    d->from = d->cur;
    d->cur = d->target;
    d->fade = d->fade_length;
  }
  float y = dap_delay_line_read(d, d->cur);
  if (d->fade) { /* old + g (new - old), g a smoothstep 3 t^2 - 2 t^3 over the fade's samples */
    float t = (float)(d->fade_length - d->fade + 1u) / (float)d->fade_length, g = t * t * (3.0f - 2.0f * t);
    float old = dap_delay_line_read(d, d->from);
    y = old + g * (y - old);
    d->fade--;
  }
  return y;
}

DAP_INLINE void dap_delay_line_process(dap_delay_line *d, const float *in, float *out, uint32_t n) {
  dap_delay_line s = *d;
  for (uint32_t i = 0; i < n; i++) out[i] = dap_delay_line_tick(&s, in[i]);
  s.fresh = n == 0 && s.fresh;
  *d = s;
}

#endif
