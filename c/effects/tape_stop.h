/* Tape stop: a read head on a circular buffer of the input, whose rate falls from 1 to 0 over `stopTime` when `stop`
   turns on and rises back to 1 over `startTime` when it turns off, read with 4-point cubic Hermite interpolation
   (dap_hermite) at a fractional position; then the output crossfades from the head to the live input. The rate never
   exceeds 1, so the pitch never rises above the original, as with a real tape or turntable. All channels share one
   transport.

   States: play, slowdown, stopped, spin-up, crossfade. In play the output is the input, copied without touching the
   buffer path, so it passes bit for bit with no latency; the input is still written into the buffer. Stopped outputs
   0. During a ramp the head lags the write head by lag samples (the newest input sample has lag 0) and the output is
   rate * read(lag): the playback level follows the tape speed, as with a velocity-sensitive transducer (a magnetic
   playback head or a phono cartridge), so the output reaches 0 together with the rate and leaves 0 with it. Why: a
   head that slows to rate 0 at full level rests on one sample, a DC value that steps to 0 when the stop completes.

   Ramp shape: with q = 4^|curve|, f(u) = u^q for curve >= 0 and f(u) = 1 - (1 - u)^q for curve < 0, and its integral
   F(u) from 0 (u^(q+1) / (q + 1), or u - (1 - (1 - u)^(q+1)) / (q + 1)). F(1) = 1 / (p + 1) in both cases, p = 4^curve.

   Slowdown, N = max(1, round(stopTime * fs)) samples, from rate r0 and lag l0 (r0 = 1, l0 = 0 from play). On its k-th
   sample, k = 0 on the sample of the event, u = k / N and
     rate(u) = r0 (1 - f(u)),  lag(u) = l0 + N (u - r0 (u - F(u))),
   so the lag is l0 plus the sum of 1 - rate: the write head moves 1 per sample, the read head `rate`. curve 0 is a
   linear fall of the rate (constant deceleration), curve 1 (u^4) keeps the speed long and slows late, like a heavy
   platter, curve -1 (a rate of (1 - u)^4 from play) slows early. From sample N on the output is 0 (stopped). From
   play, the stop ends N F(1) = N / (p + 1) samples behind the write head.

   Spin-up from rate r0 and lag l0 (r0 = 0, l0 = 0 from stopped: the head starts at the write head, on the live input
   of that moment), M = round(startTime * fs * (1 - r0)) samples, so the rate rises at the same pace from any start:
     rate(u) = r0 + (1 - r0) f(u),  lag(u) = l0 + M (1 - r0) (u - F(u)).
   The change of rate follows f in both directions, so the same curve means the same inertia: curve 1 stays slow
   long and speeds up late, as a heavy platter resists both changes, curve -1 changes early. The rate stays in [r0, 1].
   The spin-up ends L = l0 + M (1 - r0) p / (p + 1) samples behind the write head; from stopped L = M p / (p + 1)
   (M / 2 at curve 0: 0.125 s at the default startTime of 0.25 s).

   Why curves below 0 use 1 - (1 - u)^q, the curve above 0 turned end for end: f must start with a finite slope. u^p
   with p < 1, the shape before 2026-12-07, has an infinite slope at u = 0, so a ramp's first sample stepped the rate,
   and the level that follows it, by (1/N)^p: 0.068 at curve -1 and N = 48,000, an audible click on every stop and
   start. The turned shape starts with slope q <= 4, keeps F(1), so the lags and the buffer bound below stay as they
   were, and stays in closed form, which a glide of the rate (dap_smooth2 on the rate) would not: the lag would no
   longer be the sum the equations give, and every lag above would need a running sum instead. 1 - f is computed as
   (1 - u)^q itself, not as 1 - f: in double, 1 - (1 - 3e-18) is 0, which silenced a slowdown's last samples early.

   Crossfade, X = max(1, round(0.02 * fs)) samples, from the head (moving on at the rate the spin-up ended with,
   normally 1, at that rate as its gain) to the live input, equal-power: on its j-th sample, v = (j + 0.5) / X,
     out = cos(pi v / 2) * rate * read(lag) + sin(pi v / 2) * x,
   and from sample X on the output is the input again, bit for bit. The crossfade skips the L samples of material the
   head was behind: they are never played. Why a crossfade: a head that never runs faster than the tape cannot catch
   up with the input, so it either jumps to it or keeps L as latency (Kilohearts Tape Stop reports a fixed 1 s); a
   catch-up above rate 1 would raise the pitch above the original. Why 20 ms: it spans a full period of 50 Hz, so the
   bass crosses without a step, and it stays below the 30 ms in which two copies of a sound fuse into one, so a
   transient that both sides carry is not heard twice. Why equal power: the two sides are L apart (0.125 s by
   default), long enough to be uncorrelated for most material, so equal power keeps the level where equal gain would
   dip 3 dB; for short lags on sustained low tones the sides correlate and the middle rises by up to 3 dB.

   Interruptions: a start during a slowdown begins a spin-up from the slowdown's rate and lag at that sample: the head
   keeps its place, the rate rises from where it is, and the crossfade skips the slowdown's lag plus the spin-up's. A
   stop during a spin-up begins a slowdown from the spin-up's rate and lag at that sample. A stop during the crossfade
   waits for its end (at most 20 ms) and then slows down from play; a start before then cancels it. A stop while
   stopped or slowing, or a start while playing, spinning up or crossfading, changes nothing. startTime 0 restarts
   at once: the crossfade begins on the event's sample from the head as it is (silent from stopped, so the input
   fades in over 20 ms). stopTime, startTime and curve are read when a ramp begins; a change applies to the next
   ramp. Before the first sample after init or a reset, `stop` sets the state without a ramp (1 starts stopped).

   Buffer: per channel the smallest power of two >= 6.4 s * fs + 4 samples (524,288 at 48 kHz, 2 MiB): a full
   slowdown lags at most N / (p + 1) <= 0.8 N (3.2 s at stopTime 4 and curve -1), a spin-up from stopped at most
   M p / (p + 1) <= 0.8 M (3.2 s), and a start during a slowdown adds the two. Further interruptions can ask for more;
   the lag then stays at length - 4 samples and the head moves at rate 1 until the ramp asks for less. Reads with lag
   below 1 need the sample after the newest one, which does not exist yet: the Hermite read takes the linear
   extrapolation 2 x[n] - x[n-1] for it. A reset clears the buffer.

   Parameters: stop (0 play, 1 stop; a switch, values round at 0.5), stopTime (s, 0.05 to 4), startTime (s, 0 to 4),
   curve (-1 to 1). No latency: play is a copy.

   VERIFIED: per tests/effects/tape_stop.test.ts, play passes noise bit for bit, before a stop and from M + X samples
   after a start on, not one sample earlier. A stop at curves -1, 0 and 1 and stop times 0.05, 0.5 and 1.3 s follows a
   double-precision model of the equations above within 1e-6, outputs the input sample itself on the event's sample,
   and is exactly 0 from N samples after the event on, not one sample earlier. A spin-up from stopped at curves -1, 0
   and 1 and startTime 0.01, 0.25 and 2 s is 0 on the event's sample and follows the model through the crossfade. A
   linear ramp input, which the Hermite read reproduces exactly, reads back as rate * (n - lag) within 0.05 samples of
   the model's lag through stops, starts and a stop during a spin-up (curves -1 and 0.5), and the crossfade after a
   spin-up from stopped starts L = M p / (p + 1) samples behind the input, within 0.05 samples. In spin-ups of a 1 kHz
   sine at curves -1, 0 and 1, no period between zero crossings is shorter than 1 / 1.001 kHz wherever the rate is
   above 0.05 (the pitch never rises), and the slowdowns follow rate * 1 kHz within 1%. A start
   halfway through a slowdown, a stop halfway through that spin-up, and a stop during the crossfade (deferred to its
   end) follow the model and end on the input bit for bit, or in silence on time. startTime 0 fades the input in as
   sin(pi v / 2) * x within 1e-7 over X samples and passes it bit for bit from then on; two channels follow one
   transport. Ending the spin-up on the
   input without the crossfade, or shaping the spin-up rate as 1 - (1 - u)^p at curve 1, fails these tests.

   VERIFIED (2026-12-07): the docs card's default adds no click. Rendered offline as the card does (the groove
   recording, stopTime 1, startTime 0.5, curve 0, a stop at 1 s and a start 1.5 s later every 4 s), the largest
   second differences are 1.3e-6 within 200 samples of the stop's end and 1e-5 of the start, against 0.015 to 0.37 in
   the input there; in 1 ms windows above 2 kHz, no window of a slowdown, stop or spin-up rises more than 12 dB over
   the median of its 18 neighbours, except where the head plays the recording's own step at 5.3 s (a kick cut off at
   10% of its level) at rate 0.63. The other steps in that render are the recording's own, which play passes bit for bit.
   VERIFIED (2026-12-07): on a 220 Hz sine at 0.5 with the card's times and events on the sine's peaks, the largest
   second difference stays below 3 times the sine's own at curves -1, -0.5, 0 and 1 (tests/effects/tape_stop.test.ts);
   the u^(1/4) shape reached 32 times at curve -1 and 2.6 at -0.5. In 30 random stop and start sequences of 24 s each
   (stopTime 0.05 to 2 s, startTime 0 or 0.05 to 1.55 s, interruptions, buffer wraps) it stays within 1.7 times the
   sine's own at curves -1, -0.5 and -0.2 (the old shape: 128, 18 and 2.4 times) and 1.8 at curve 0, unchanged.
   VERIFIED (2026-12-07): renders bit for bit what 7981963 renders without events (the defaults; stop 1; stopTime 0.05,
   1 and 4; startTime 0, 1 and 4; curve -1, -0.3, 0.5 and 1), with stops and starts at curves 0, 0.25 and 1, and for
   the card's default; only ramps at curves below 0 differ. Speed (scripts/ab.mjs, 20 interleaved rounds, stereo
   noise): at rest 0.49 vs 0.48 ns/sample in Node 26, 0.50 vs 0.52 in Bun 1.4; with ramps on 7 of every 8 samples,
   11.7 vs 12.0 and 13.3 vs 12.9 (Node, curve 0), 11.9 vs 11.4 and 11.1 vs 11.5 (Bun), 11.7 vs 11.6 (Node) and 11.2 vs
   11.6 (Bun) at curve -1: within run-to-run noise. */
#ifndef DAP_TAPE_STOP_H
#define DAP_TAPE_STOP_H

#include "../dap.h"

enum {
  DAP_TAPE_STOP_STOP = 0,
  DAP_TAPE_STOP_STOP_TIME = 1,
  DAP_TAPE_STOP_START_TIME = 2,
  DAP_TAPE_STOP_CURVE = 3,
  DAP_TAPE_STOP_PARAMS = 4
};
enum { DAP_TAPE_STOP_PLAY, DAP_TAPE_STOP_SLOW, DAP_TAPE_STOP_STOPPED, DAP_TAPE_STOP_SPIN, DAP_TAPE_STOP_FADE };
#define DAP_TAPE_STOP_MAX_SECONDS 6.4f
#define DAP_TAPE_STOP_FADE_SECONDS 0.02

typedef struct {
  float sample_rate, stop_time, start_time, curve;
  uint32_t stop, state, fresh, pending; /* pending: a stop during the crossfade */
  uint32_t early;                       /* the running ramp's shape: 1 - (1 - u)^p (curve < 0), else u^p */
  uint32_t k, n;                        /* sample of the running ramp or crossfade, its length */
  double lag0, rate0, p;                /* its start lag and rate, and the curve's exponent 4^|curve| */
  float *buf;                           /* channels * (mask + 1) floats */
  uint32_t mask, w, channels;
  double max_lag;
} dap_tape_stop;

/* Floats per channel of the buffer. */
DAP_INLINE uint32_t dap_tape_stop_length(float sample_rate) {
  return dap_pow2((uint32_t)ceilf(DAP_TAPE_STOP_MAX_SECONDS * sample_rate) + 4u);
}

/* Lag and rate on sample k of the running slowdown, spin-up or crossfade. */
DAP_INLINE void dap_tape_stop_at(const dap_tape_stop *t, uint32_t k, double *lag, double *rate) {
  double n = (double)t->n, u = (double)k / n;
  if (t->state == DAP_TAPE_STOP_FADE) {
    *rate = t->rate0;
    *lag = t->lag0 + (double)k * (1.0 - t->rate0);
    return;
  }
  double f, h, g; /* the shape f(u), 1 - f(u) (not rounded to 0 near u = 1), and u minus the integral of f */
  if (t->early) {
    double v = 1.0 - u;
    h = v > 0.0 ? exp(t->p * log(v)) : 0.0; /* (1 - u)^q */
    f = 1.0 - h;
    g = (1.0 - v * h) / (t->p + 1.0);
  } else {
    f = u > 0.0 ? exp(t->p * log(u)) : 0.0; /* u^p */
    h = 1.0 - f;
    g = u - u * f / (t->p + 1.0);
  }
  if (t->state == DAP_TAPE_STOP_SLOW) {
    *rate = t->rate0 * h;
    *lag = t->lag0 + n * (u - t->rate0 * g);
  } else {
    *rate = t->rate0 + (1.0 - t->rate0) * f;
    *lag = t->lag0 + n * (1.0 - t->rate0) * g;
  }
}

DAP_INLINE void dap_tape_stop_begin(dap_tape_stop *t, uint32_t state, double lag, double rate) {
  t->state = state;
  t->k = 0;
  t->lag0 = lag;
  t->rate0 = rate;
  t->pending = 0;
  double fs = (double)t->sample_rate;
  t->early = t->curve < 0.0f;
  t->p = exp((double)(t->early ? -t->curve : t->curve) * 1.3862943611198906); /* 4^|curve| */
  if (state == DAP_TAPE_STOP_SLOW) t->n = (uint32_t)((double)t->stop_time * fs + 0.5);
  if (state == DAP_TAPE_STOP_SPIN) t->n = (uint32_t)((double)t->start_time * fs * (1.0 - rate) + 0.5);
  if (state == DAP_TAPE_STOP_SPIN && !t->n) t->state = state = DAP_TAPE_STOP_FADE; /* startTime 0: fade at once */
  if (state == DAP_TAPE_STOP_FADE) t->n = (uint32_t)(DAP_TAPE_STOP_FADE_SECONDS * fs + 0.5);
  if (t->n < 1) t->n = 1;
}

DAP_INLINE void dap_tape_stop_set(dap_tape_stop *t, uint32_t param, float value) {
  switch (param) {
    case DAP_TAPE_STOP_STOP: {
      uint32_t stop = dap_clamp(value, 0.0f, 1.0f) >= 0.5f;
      if (stop == t->stop) return;
      t->stop = stop;
      double lag, rate;
      if (t->fresh) {
        t->state = stop ? DAP_TAPE_STOP_STOPPED : DAP_TAPE_STOP_PLAY;
      } else if (t->state == DAP_TAPE_STOP_FADE) {
        t->pending = stop;
      } else if (stop && t->state == DAP_TAPE_STOP_PLAY) {
        dap_tape_stop_begin(t, DAP_TAPE_STOP_SLOW, 0.0, 1.0);
      } else if (stop && t->state == DAP_TAPE_STOP_SPIN) {
        dap_tape_stop_at(t, t->k, &lag, &rate);
        dap_tape_stop_begin(t, DAP_TAPE_STOP_SLOW, lag, rate);
      } else if (!stop && t->state == DAP_TAPE_STOP_STOPPED) {
        dap_tape_stop_begin(t, DAP_TAPE_STOP_SPIN, 0.0, 0.0);
      } else if (!stop && t->state == DAP_TAPE_STOP_SLOW) {
        dap_tape_stop_at(t, t->k, &lag, &rate);
        dap_tape_stop_begin(t, DAP_TAPE_STOP_SPIN, lag, rate);
      }
      return;
    }
    case DAP_TAPE_STOP_STOP_TIME: t->stop_time = dap_clamp(value, 0.05f, 4.0f); return;
    case DAP_TAPE_STOP_START_TIME: t->start_time = dap_clamp(value, 0.0f, 4.0f); return;
    case DAP_TAPE_STOP_CURVE: t->curve = dap_clamp(value, -1.0f, 1.0f); return;
    default: return;
  }
}

DAP_INLINE void dap_tape_stop_reset(dap_tape_stop *t) {
  uint32_t total = t->channels * (t->mask + 1u);
  for (uint32_t i = 0; i < total; i++) t->buf[i] = 0.0f;
  t->w = 0;
  t->k = t->n = t->pending = 0;
  t->state = t->stop ? DAP_TAPE_STOP_STOPPED : DAP_TAPE_STOP_PLAY;
  t->fresh = 1;
}

/* buf holds channels * dap_tape_stop_length(sample_rate) floats. */
DAP_INLINE void dap_tape_stop_init(dap_tape_stop *t, float sample_rate, float *buf, uint32_t channels) {
  uint32_t length = dap_tape_stop_length(sample_rate);
  t->sample_rate = sample_rate;
  t->buf = buf;
  t->mask = length - 1u;
  t->channels = channels;
  t->max_lag = (double)(length - 4u);
  t->stop = 0;
  t->stop_time = 0.5f;
  t->start_time = 0.25f;
  t->curve = 0.0f;
  t->lag0 = t->rate0 = 0.0;
  t->p = 1.0;
  t->early = 0;
  dap_tape_stop_reset(t);
}

/* Hermite read `lag` samples behind write index w. */
DAP_INLINE float dap_tape_stop_read(const float *b, uint32_t mask, uint32_t w, double lag) {
  uint32_t i = (uint32_t)lag, r = w - i;
  float t = (float)(lag - (double)i);
  float x0 = b[r & mask], x1 = b[(r - 1u) & mask], x2 = b[(r - 2u) & mask];
  float xm1 = i ? b[(r + 1u) & mask] : 2.0f * x0 - x1;
  return dap_hermite(xm1, x0, x1, x2, t);
}

/* The state after the last sample of a ramp or crossfade. */
DAP_INLINE void dap_tape_stop_next(dap_tape_stop *t) {
  double lag, rate;
  if (t->state == DAP_TAPE_STOP_SLOW) {
    t->state = DAP_TAPE_STOP_STOPPED;
  } else if (t->state == DAP_TAPE_STOP_SPIN) {
    dap_tape_stop_at(t, t->n, &lag, &rate);
    dap_tape_stop_begin(t, DAP_TAPE_STOP_FADE, lag, 1.0);
  } else if (t->pending) {
    dap_tape_stop_begin(t, DAP_TAPE_STOP_SLOW, 0.0, 1.0);
  } else {
    t->state = DAP_TAPE_STOP_PLAY;
  }
}

/* in[c] and out[c] for c < channels (the channels given to init); out may alias in. */
DAP_INLINE void dap_tape_stop_process(dap_tape_stop *t, const float *const *in, float *const *out, uint32_t frames) {
  uint32_t mask = t->mask, length = mask + 1u, chs = t->channels;
  if (frames) t->fresh = 0;
  for (uint32_t i = 0; i < frames;) {
    uint32_t n = frames - i;
    if (t->state == DAP_TAPE_STOP_PLAY || t->state == DAP_TAPE_STOP_STOPPED) {
      for (uint32_t c = 0; c < chs; c++) {
        float *b = t->buf + c * length;
        const float *x = in[c] + i;
        float *y = out[c] + i;
        uint32_t w = t->w;
        for (uint32_t j = 0; j < n; j++) b[++w & mask] = x[j];
        if (t->state == DAP_TAPE_STOP_STOPPED)
          for (uint32_t j = 0; j < n; j++) y[j] = 0.0f;
        else if (y != x)
          for (uint32_t j = 0; j < n; j++) y[j] = x[j];
      }
      t->w += n;
      i += n;
      continue;
    }
    if (n > t->n - t->k) n = t->n - t->k;
    int fade = t->state == DAP_TAPE_STOP_FADE;
    for (uint32_t j = 0; j < n; j++, i++) {
      uint32_t w = ++t->w;
      for (uint32_t c = 0; c < chs; c++) t->buf[c * length + (w & mask)] = in[c][i];
      double lag, rate, head = 1.0, live = 0.0;
      if (fade) {
        double v = 0.5 * DAP_PI * ((double)t->k + 0.5) / (double)t->n;
        head = cos(v);
        live = sin(v);
      }
      dap_tape_stop_at(t, t->k++, &lag, &rate);
      lag = lag > 0.0 ? (lag < t->max_lag ? lag : t->max_lag) : 0.0;
      float gain = (float)(head * rate), dry = (float)live;
      for (uint32_t c = 0; c < chs; c++) {
        float y = gain * dap_tape_stop_read(t->buf + c * length, mask, w, lag);
        out[c][i] = fade ? y + dry * t->buf[c * length + (w & mask)] : y;
      }
    }
    if (t->k == t->n) dap_tape_stop_next(t);
  }
}

#endif
