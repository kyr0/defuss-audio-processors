/* Sample-rate converter: bandlimited interpolation with a Kaiser-windowed sinc, for any ratio of two rates from 1 kHz
   to 768 kHz, rational or not. It is a tool, not a processor: the engine keeps one output frame per input frame, so
   src/utilities/resampler.ts converts a whole recording through its own Wasm module.

   Method: Smith and Gossett's bandlimited interpolation (J. O. Smith and P. Gossett, "A flexible sampling-rate
   conversion method", ICASSP 1984; J. O. Smith, "Digital Audio Resampling Home Page", CCRMA). Output sample k is the
   input signal at time t = k * fs_in / fs_out (in input samples), so the first output sample sits on the first input
   sample and the two recordings cover the same time:
     y[k] = rho * sum_n x[n] g(rho * |n - t|),   rho = min(1, fs_out / fs_in),
   where g is the lowpass kernel on the scale of the lower of the two rates, so one kernel serves upsampling (image
   rejection) and downsampling (anti-aliasing). Samples before the first and after the last input sample count as 0.
   g(u) = 2 fc sinc(2 fc u) I0(beta sqrt(1 - (u / half)^2)) / I0(beta) for |u| <= half, else 0: a sinc with the cutoff
   fc (cycles per sample of the lower rate) under a Kaiser window (J. F. Kaiser, "Nonrecursive digital filter design
   using the I0-sinh window function", ISCAS 1974), whose beta and length follow from Kaiser's formulas for the
   attenuation A and the transition width df: beta = 0.1102 (A - 8.7), half = ceil((A - 7.95) / (14.36 df) / 2).
   The kernel is stored once per quality as a table of `phases` points per sample of the lower rate, the polyphase
   bank, and read with linear interpolation between neighboring phases, so the table does not depend on the ratio and
   an irrational ratio costs what a rational one does. The positions and the sum run in double; the table and the
   input and output are float.

   Qualities, as fractions of the lower rate's Nyquist frequency fN = min(fs_in, fs_out) / 2:
     fast: passband to 0.80 fN, stopband from fN, A = 80 dB:  half = 26 (52 taps of the lower rate), 512 phases.
     high: passband to 0.90 fN, stopband from fN, A = 120 dB: half = 79 (158 taps), 2048 phases.
   The stopband starts at fN, so a conversion down folds nothing above fN back below it, and a conversion up leaves no
   image above the input's Nyquist frequency, both by at least A. The window method gives about the same ripple in
   both bands: the continuous kernel's response, computed on 2026-12-04, deviates by at most 6.8e-4 dB (fast) and
   6.2e-6 dB (high) in the passband and stays below -80.4 and -120.9 dB from fN up. The phase count keeps the error
   of the table's linear interpolation 30 to 40 dB below the stopband.

   Why this design: an exact polyphase bank, one filter per output phase, needs a rational ratio with a small
   denominator (147 phases for 48 to 44.1 kHz, none for an irrational ratio) and its table depends on the ratio. The
   interpolated table handles every ratio with one table per quality, at about four times the operations per tap of a
   plain dot product. A shorter filter (linear or cubic interpolation of the samples) would alias far above -80 dB.

   Streaming: the caller writes the input in blocks and reads the outputs that the written input completes; the
   history keeps the `reach` samples on each side that the kernel spans. The latency of a stream is thus `reach`
   input samples, but outputs are aligned to the input's time, not delayed: the last outputs need zeros written past
   the end. Memory: the table and a history sized for the widest kernel (a 768:1 conversion down) live in
   caller-owned memory. No state needs dap_flush: nothing is recursive.

   VERIFIED: per tests/utilities/resampler.test.ts, on noise peaking at 0.5, from 48 to 44.1, 44.1 to 48, 48 to 96 and
   96 to 44.1 kHz and from 44.1 kHz by the irrational factor sqrt(2), the output equals a double-precision reference
   of this kernel within 1.4e-5 (fast) and 1.2e-7 (high), and at the extremes, 768 kHz to 1 kHz and back up, within
   3e-5. Sines measure a passband ripple of 4.7e-4 dB (fast) and 2.2e-6 dB (high) up to the passband edge, and the
   aliases (down) and images (up) of tones between the passband and the Nyquist frequencies at -80.4 dB and -125.7 dB
   at most. A 997 Hz and a 15 kHz sine of 0.5 converted between 44.1, 48 and 96 kHz differ from the ideal sine at the
   new rate, frequency and phase included, by at most 3.4e-5 (fast) and 1.8e-7 (high). 48 kHz to 44.1 kHz and back
   returns a sum of sines up to 17 kHz with an error of -83 dB (fast) and -130 dB (high). Lengths follow
   round(frames * fs_out / fs_in). Dropping five samples of history too early fails the reference test. */
#ifndef DAP_RESAMPLER_H
#define DAP_RESAMPLER_H

#include "../dap.h"

enum { DAP_RESAMPLER_FAST = 0, DAP_RESAMPLER_HIGH = 1, DAP_RESAMPLER_QUALITIES = 2 };
#define DAP_RESAMPLER_MIN_RATE 1000.0
#define DAP_RESAMPLER_MAX_RATE 768000.0

typedef struct {
  double pass, stop, attenuation; /* fractions of fN, dB */
  uint32_t phases;
} dap_resampler_quality;

static const dap_resampler_quality dap_resampler_qualities[DAP_RESAMPLER_QUALITIES] = {
  {0.80, 1.0, 80.0, 512},
  {0.90, 1.0, 120.0, 2048},
};

typedef struct {
  const float *table;
  uint32_t half, phases;
  double limit; /* half * phases: the table position of the window's end */
  /* The stream. */
  double step;    /* input samples per output sample */
  double scale;   /* table positions per input sample: rho * phases */
  double gain;    /* rho */
  uint32_t reach; /* input samples the kernel spans on each side: floor(half / rho) + 1 */
  float *history;
  uint32_t capacity, count;
  int64_t base;  /* stream index of history[0]; the stream's first sample is 0 */
  uint64_t next; /* index of the next output sample */
} dap_resampler;

/* A quality index; anything out of range means high, in every function, so sizes and init agree. */
DAP_INLINE uint32_t dap_resampler_quality_index(uint32_t quality) {
  return quality < DAP_RESAMPLER_QUALITIES ? quality : DAP_RESAMPLER_HIGH;
}

/* Kaiser's half length in samples of the lower rate. */
DAP_INLINE uint32_t dap_resampler_half(uint32_t quality) {
  const dap_resampler_quality *q = &dap_resampler_qualities[dap_resampler_quality_index(quality)];
  double df = 0.5 * (q->stop - q->pass);
  return (uint32_t)ceil((q->attenuation - 7.95) / (14.36 * df) / 2.0);
}

/* Floats of the table: the kernel at u = i / phases for i = 0 .. half * phases, and one zero past the end. */
DAP_INLINE uint32_t dap_resampler_table_floats(uint32_t quality) {
  return dap_resampler_half(quality) * dap_resampler_qualities[dap_resampler_quality_index(quality)].phases + 2u;
}

/* History floats for blocks of up to `block` input samples at any ratio between the rate limits. */
DAP_INLINE uint32_t dap_resampler_history_floats(uint32_t quality, uint32_t block) {
  double reach = floor(dap_resampler_half(quality) * (DAP_RESAMPLER_MAX_RATE / DAP_RESAMPLER_MIN_RATE)) + 1.0;
  return block + 2u * (uint32_t)reach + 2u;
}

/* Modified Bessel function of the first kind, order 0, by its power series. */
DAP_INLINE double dap_resampler_i0(double x) {
  double sum = 1.0, term = 1.0, q = 0.25 * x * x;
  for (int k = 1; k < 500 && term > 1e-17 * sum; k++) {
    term *= q / ((double)k * (double)k);
    sum += term;
  }
  return sum;
}

/* g(u) for 0 <= u <= half. */
DAP_INLINE double dap_resampler_kernel(uint32_t quality, double u) {
  const dap_resampler_quality *q = &dap_resampler_qualities[dap_resampler_quality_index(quality)];
  double fc = 0.25 * (q->pass + q->stop), beta = 0.1102 * (q->attenuation - 8.7), half = dap_resampler_half(quality);
  double r = u / half, x = 2.0 * DAP_PI * fc * u;
  double sinc = u == 0.0 ? 1.0 : sin(x) / x;
  return 2.0 * fc * sinc * dap_resampler_i0(beta * sqrt(fmax(0.0, 1.0 - r * r))) / dap_resampler_i0(beta);
}

/* table: dap_resampler_table_floats(quality) floats; history: `capacity` floats, at least
   dap_resampler_history_floats(quality, block) for the blocks the caller writes. */
DAP_INLINE void dap_resampler_init(dap_resampler *r, uint32_t quality, float *table, float *history, uint32_t capacity) {
  quality = dap_resampler_quality_index(quality);
  r->half = dap_resampler_half(quality);
  r->phases = dap_resampler_qualities[quality].phases;
  r->limit = (double)r->half * (double)r->phases;
  uint32_t n = r->half * r->phases;
  for (uint32_t i = 0; i <= n; i++) table[i] = (float)dap_resampler_kernel(quality, (double)i / r->phases);
  table[n + 1] = 0.0f;
  r->table = table;
  r->history = history;
  r->capacity = capacity;
  r->step = r->scale = r->gain = 1.0;
  r->reach = r->count = 0;
  r->base = 0;
  r->next = 0;
}

/* Starts a stream from in_rate to out_rate (Hz, each from 1 kHz to 768 kHz). Returns 0, or -1 for rates out of range
   or a history too small for the kernel. */
DAP_INLINE int dap_resampler_start(dap_resampler *r, double in_rate, double out_rate) {
  if (!(in_rate >= DAP_RESAMPLER_MIN_RATE && in_rate <= DAP_RESAMPLER_MAX_RATE && out_rate >= DAP_RESAMPLER_MIN_RATE &&
        out_rate <= DAP_RESAMPLER_MAX_RATE))
    return -1;
  r->step = in_rate / out_rate;
  r->gain = out_rate < in_rate ? out_rate / in_rate : 1.0;
  r->scale = r->gain * r->phases;
  r->reach = (uint32_t)floor(r->half / r->gain) + 1u;
  if (2u * r->reach + 2u > r->capacity) return -1;
  for (uint32_t i = 0; i < r->reach; i++) r->history[i] = 0.0f;
  r->count = r->reach;
  r->base = -(int64_t)r->reach;
  r->next = 0;
  return 0;
}

/* Drops history the next output no longer needs; returns the room for new input samples. */
DAP_INLINE uint32_t dap_resampler_room(dap_resampler *r) {
  int64_t oldest = (int64_t)((double)r->next * r->step) - (int64_t)r->reach + 1;
  int64_t drop = oldest - r->base;
  if (drop > (int64_t)r->count) drop = r->count;
  if (drop > 0) {
    for (uint32_t i = (uint32_t)drop; i < r->count; i++) r->history[i - drop] = r->history[i];
    r->count -= (uint32_t)drop;
    r->base += drop;
  }
  return r->capacity - r->count;
}

/* Appends up to `frames` input samples; returns how many it took (the room limits it). */
DAP_INLINE uint32_t dap_resampler_write(dap_resampler *r, const float *in, uint32_t frames) {
  uint32_t room = dap_resampler_room(r);
  if (frames > room) frames = room;
  for (uint32_t i = 0; i < frames; i++) r->history[r->count + i] = in[i];
  r->count += frames;
  return frames;
}

/* Computes up to `max` output samples that the written input completes; returns how many. */
DAP_INLINE uint32_t dap_resampler_read(dap_resampler *r, float *out, uint32_t max) {
  const float *table = r->table;
  const double scale = r->scale, limit = r->limit;
  const int64_t end = r->base + (int64_t)r->count;
  uint32_t produced = 0;
  while (produced < max) {
    double t = (double)r->next * r->step;
    int64_t n0 = (int64_t)t;
    if (n0 + (int64_t)r->reach >= end) break;
    const float *x = r->history + (n0 - r->base);
    double frac = t - (double)n0, acc = 0.0;
    /* Left of t: x[0], x[-1], ... at distances frac, frac + 1, ...; right: x[1], x[2], ... at 1 - frac, 2 - frac, ... */
    int32_t j = 0;
    for (double pos = frac * scale; pos <= limit; pos += scale, j--) {
      uint32_t i = (uint32_t)pos;
      double w = pos - (double)i;
      acc += (double)x[j] * ((double)table[i] + w * ((double)table[i + 1] - (double)table[i]));
    }
    j = 1;
    for (double pos = (1.0 - frac) * scale; pos <= limit; pos += scale, j++) {
      uint32_t i = (uint32_t)pos;
      double w = pos - (double)i;
      acc += (double)x[j] * ((double)table[i] + w * ((double)table[i + 1] - (double)table[i]));
    }
    out[produced++] = (float)(acc * r->gain);
    r->next++;
  }
  return produced;
}

#endif
