/* SPDX-License-Identifier: GPL-3.0-or-later
   Tempo detection: the beat rate (BPM) of a recording with a steady tempo, the time of its first beat and a
   confidence, from two onset envelopes at about 100 frames per second. Streaming front end (dap_tempo_push), estimate
   over the envelopes so far (dap_tempo_estimate), which a stream may call at any time.

   Envelopes. Mono input at its own rate. Frames of n samples (the power of two nearest to 46 ms: 2,048 at 44.1 and
   48 kHz, 512 at 8 kHz, 8,192 at 192 kHz) every hop = round(rate / 100) samples, centered: frame t covers samples
   [t hop - n / 2, t hop + n / 2), zeros before the start and after the end, so frame t belongs to time t / fps with
   fps = rate / hop. Periodic Hann window, real FFT (PFFFT, c/analysis/fft.h), magnitudes m scaled by 2 / sum(window)
   (a full-scale sine reads 1).
   - Onset envelope: the bins from 30 Hz to min(16 kHz, 0.9 Nyquist) fall into logarithmic bands, 12 per octave, each
     bin in exactly one band, empty bands dropped (below about 360 Hz at n = 2,048 every bin is its own band). A band
     reads log(1 + 1000 x mean m of its bins) (the compression of Tzanetakis and Percival, step 5); a frame's onset
     strength is the sum over bands of the increase since the previous frame, decreases counted as zero: the
     logarithmic filtered spectral flux of S. Böck, F. Krebs and M. Schedl ("Evaluating the online capabilities of
     onset detection methods", ISMIR 2012), with madmom's band layout. Why bands: a sum over bins weighs an octave by
     its bin count, so the few hundred bins of a hi-hat above 5 kHz would count far more than the dozen of a kick;
     logarithmic bands weigh every octave alike.
   - Kick envelope: the increases of m summed over the bins from 30 to 150 Hz, without the logarithm. It only places
     the beat (step 6).

   Estimate (dap_tempo_estimate), on N frames:
   1. Smoothing and high-pass: each envelope smoothed by a Gaussian of 20 ms (D. Ellis, "Beat Tracking by Dynamic
      Programming", JNMR 36(1), 2007, smooths his onset envelope alike), minus its mean over the frames within 0.5 s
      (a 1 s centered box), giving e(t). Without the smoothing, a beat that is not a whole number of frames samples
      alternate beats at different sub-frame positions; in a probe a 174 BPM loop's half tempo then scored 0.97 of it.
   2. Autocorrelation r(L) = sum_t e(t) e(t + L), L up to the period of `min` BPM.
   3. Candidates: the local maxima of w(bpm) r(L) / r(0) over the lags of [min, max] BPM, the ten largest, each
      refined by a parabola through its lag and both neighbours; with each its double and half tempo when inside
      [min, max]. w is the log-Gaussian tempo prior exp(-0.5 log2(bpm / prior)^2), one octave wide (the prior of
      librosa's tempo estimate, std_bpm = 1), centered by default at 128 BPM, a common house and trance tempo.
   4. Lag refinement: the autocorrelation peak near m L for m = 2, 4, 8, ... (the largest r within 3 frames of the
      prediction, parabolic) gives L = peak / m while m L stays within N / 2, so the error of one parabola shrinks by
      m. It stops at a peak on the edge of its window, where the tempo drifts.
   5. Octave decision: each candidate scores w(bpm) p(L) max_phi S(phi) / sqrt(K), with p(L) = r(L) / r(0) (linear
      interpolation between whole lags, negative read as 0) and S(phi) the sum of e at the K pulse times phi + k L
      inside the envelope (linear interpolation), phi over whole frames in [0, L). S is the pulse-train
      cross-correlation of G. Tzanetakis and G. Percival ("An effective, simple tempo estimation method based on
      self-similarity and regularity", ICASSP 2013; streamlined in IEEE/ACM TASLP 22(12), 2014), whose trains have four
      pulses at phi + k P plus pulses of weight 0.5 at multiples of 2P and 1.5P over 6 s windows; here one train spans
      the recording. Dividing by sqrt(K) makes S measure how far the pulses stand out of the zero-mean envelope, since a
      sum of K unrelated values grows as sqrt(K): half the true tempo hits the same peaks with half the pulses and
      scores 1 / sqrt(2) as much, which the autocorrelation alone cannot do (r(L) and r(2L) are equal for a periodic
      envelope); double the tempo adds pulses between the beats, which score only when the off-beats carry onsets of
      their own; p(L) removes a tempo whose pulses fall on onsets that do not repeat at that period (one pluck a second
      read at 120 BPM). Tzanetakis and Percival pick between a tempo and its double by a threshold (68 BPM) that a
      decision tree learned from annotated collections; without training data this file uses the prior and p(L).
   6. Phase: the best whole-frame phase of the pulse train on the kick envelope when it repeats at the beat (p(L) of
      the kick envelope at least 0.5), else on the onset envelope, both unsmoothed (smoothing delays the peak of an
      onset that rises faster than it falls), then a parabola through it and its neighbours. Why the kick: on a
      four-on-the-floor loop the off-beat hats and bass raise the onset envelope more than the kick does, and the beat
      would land on the off-beats. The beat offset phi / fps is the time of the first beat, in [-1/8, 7/8) of a period:
      a beat estimated up to an eighth of a period before the start counts as the first one.
   Confidence: p(L) at the chosen period, clamped to [0, 1]: near 1 for an envelope that repeats every beat, near 0 for
   none. S. Böck, F. Krebs and G. Widmer ("Accurate tempo estimation based on recurrent neural networks and resonating
   comb filters", ISMIR 2015) report octave errors as the main failure of tempo estimators on real music; this file
   states only what its tests measure on synthesized loops and the docs groove.

   Parameters of dap_tempo_estimate: min and max BPM (30 to 300, min < max), prior BPM (30 to 300). A silent or
   constant envelope, or one shorter than two periods of `max` plus two frames, gives no tempo (returns 0).
   Units: input full scale 1; BPM; seconds.
   Memory: dap_tempo_bytes(rate, block) of caller memory for the front end; the estimate needs dap_tempo_scratch(N,
   fps, min) doubles of caller scratch.
   VERIFIED: tests/analysis/tempo_detect.test.ts checks both envelopes against a double-precision DFT of the equations
   above (within 2e-3 relative); synthesized four-on-the-floor loops (kick on every beat, hats on the off-beats, a
   bass line on the off-beats or on every eighth) at 120, 128, 138 and 174 BPM, 30 s at 44.1 and 48 kHz, read within
   0.1 BPM with no octave error and the first beat within 15 ms; with the prior centered between a tempo and its half,
   the pulse trains pick the tempo and score the half between 0.6 and 0.8 of it; docs/audio/groove.wav (100 BPM, first
   beat at 0) reads within 0.1 BPM and its first beat within 15 ms; any split of the input gives the same envelope;
   silence, a constant and a too short input give no tempo. Mutations it catches: the phase taken from the onset
   envelope alone (16 loop cases fail their first beat), pulse scores divided by K instead of sqrt(K) (the
   prior-centered octave case fails). */
#ifndef DAP_TEMPO_DETECT_H
#define DAP_TEMPO_DETECT_H

#include <string.h>
#include "../dap.h"
#include "fft.h"

#define DAP_TEMPO_MIN_RATE 8000u
#define DAP_TEMPO_MAX_RATE 192000u
#define DAP_TEMPO_BANDS 128u      /* 12 per octave from 30 Hz to 16 kHz: at most 109 */
#define DAP_TEMPO_LOW_HZ 30.0
#define DAP_TEMPO_HIGH_HZ 16000.0
#define DAP_TEMPO_GAIN 1000.0     /* log(1 + 1000 m) */
#define DAP_TEMPO_PEAKS 10u       /* autocorrelation peaks kept */
#define DAP_TEMPO_CANDIDATES 30u  /* peaks with their double and half */
#define DAP_TEMPO_MIN_BPM 30.0
#define DAP_TEMPO_MAX_BPM 300.0
#define DAP_TEMPO_KICK_HZ 150.0   /* the kick envelope's upper edge */
#define DAP_TEMPO_LOW_BINS 32u
#define DAP_TEMPO_KICK_PERIODIC 0.5
#define DAP_TEMPO_SMOOTH 0.02       /* Gaussian smoothing of the envelopes, seconds */
#define DAP_TEMPO_SMOOTH_TAPS 41u   /* up to 3 sigma either side */

typedef struct {
  double bpm, score;
} dap_tempo_candidate;

typedef struct {
  dap_fft fft;
  float *frame, *bins, *window, *buffer;
  uint16_t *band; /* band of bins first..last, from first */
  uint32_t n, hop, block, held, pos, first, last, bands;
  double fps, scale;
  double inverse[DAP_TEMPO_BANDS]; /* 1 / bins per band */
  double previous[DAP_TEMPO_BANDS];
  double sum[DAP_TEMPO_BANDS];
  uint32_t low;                          /* bins first..low lie below DAP_TEMPO_KICK_HZ */
  double magnitude[DAP_TEMPO_LOW_BINS]; /* their magnitudes in the previous frame */
} dap_tempo;

/* Frame length for a rate: the power of two nearest to 46 ms (2,048 at 44.1 kHz), 0 outside 8-192 kHz. */
DAP_INLINE uint32_t dap_tempo_size(uint32_t rate) {
  if (rate < DAP_TEMPO_MIN_RATE || rate > DAP_TEMPO_MAX_RATE) return 0;
  /* Thresholds at 44,100 x 2^(k + 1/2): log2(rate / 44,100) rounded. */
  return rate < 15592u ? 512u : rate < 31183u ? 1024u : rate < 62367u ? 2048u : rate < 124734u ? 4096u : 8192u;
}

DAP_INLINE uint32_t dap_tempo_hop(uint32_t rate) { return (rate + 50u) / 100u; }

/* Bytes of caller memory for the front end at `rate`, fed in blocks of at most `block` samples; 0 for a bad rate. */
DAP_INLINE size_t dap_tempo_bytes(uint32_t rate, uint32_t block) {
  uint32_t n = dap_tempo_size(rate);
  if (!n) return 0;
  size_t fft = dap_fft_bytes(n);
  return fft + (3u * (size_t)n + ((size_t)n + (size_t)n / 2u + block + 4u)) * sizeof(float) +
         (((size_t)n / 2u + 1u) * sizeof(uint16_t) + 15u) / 16u * 16u + 64u;
}

/* Starts a stream: the first frame is centered on the first sample, so the buffer begins with n / 2 zeros. */
DAP_INLINE void dap_tempo_reset(dap_tempo *s) {
  memset(s->buffer, 0, (s->n / 2u) * sizeof(float));
  s->held = s->n / 2u, s->pos = 0;
  for (uint32_t b = 0; b < s->bands; b++) s->previous[b] = 0.0;
  for (uint32_t j = 0; j < DAP_TEMPO_LOW_BINS; j++) s->magnitude[j] = 0.0;
}

/* Sets up the front end for `rate` in `memory` (dap_tempo_bytes(rate, block), 16-byte aligned). Returns 0, or -1. */
static int dap_tempo_init(dap_tempo *s, uint32_t rate, uint32_t block, void *memory) {
  uint32_t n = dap_tempo_size(rate);
  if (!n || !block) return -1;
  char *m = (char *)memory;
  if (dap_fft_init(&s->fft, n, m)) return -1;
  m += dap_fft_bytes(n);
  s->frame = (float *)m, m += n * sizeof(float);
  s->bins = (float *)m, m += n * sizeof(float);
  s->window = (float *)m, m += n * sizeof(float);
  s->buffer = (float *)m, m += ((size_t)n + n / 2u + block + 4u) * sizeof(float);
  s->band = (uint16_t *)(((uintptr_t)m + 15u) & ~(uintptr_t)15u);
  s->n = n, s->hop = dap_tempo_hop(rate), s->block = block;
  s->fps = (double)rate / (double)s->hop;
  double sum = 0.0;
  for (uint32_t i = 0; i < n; i++) {
    double w = 0.5 - 0.5 * cos(2.0 * DAP_PI * (double)i / (double)n);
    s->window[i] = (float)w;
    sum += (double)s->window[i];
  }
  s->scale = 2.0 / sum;
  /* Band k holds the bins with 30 2^(k / 12) <= f < 30 2^((k + 1) / 12); empty bands are dropped. */
  double df = (double)rate / (double)n, top = 0.45 * (double)rate;
  if (top > DAP_TEMPO_HIGH_HZ) top = DAP_TEMPO_HIGH_HZ;
  s->first = (uint32_t)ceil(DAP_TEMPO_LOW_HZ / df);
  if (s->first < 1) s->first = 1;
  s->last = (uint32_t)ceil(top / df) - 1u; /* the last bin below `top` */
  if (s->last > n / 2u - 1u) s->last = n / 2u - 1u;
  int previous = -1;
  uint32_t bands = 0, count[DAP_TEMPO_BANDS] = {0};
  for (uint32_t j = s->first; j <= s->last; j++) {
    int k = (int)floor(12.0 * log2((double)j * df / DAP_TEMPO_LOW_HZ));
    if (k != previous) previous = k, bands++;
    s->band[j - s->first] = (uint16_t)(bands - 1u);
    count[bands - 1u]++;
  }
  s->bands = bands;
  for (uint32_t b = 0; b < bands; b++) s->inverse[b] = 1.0 / (double)count[b];
  s->low = (uint32_t)ceil(DAP_TEMPO_KICK_HZ / df) - 1u; /* the last bin below 150 Hz */
  if (s->low > s->last) s->low = s->last;
  if (s->low - s->first + 1u > DAP_TEMPO_LOW_BINS) s->low = s->first + DAP_TEMPO_LOW_BINS - 1u;
  dap_tempo_reset(s);
  return 0;
}

/* Onset strength and kick strength of the frame at x[0..n), written to out[0] and out[1]. */
static void dap_tempo_frame(dap_tempo *s, const float *x, float *out) {
  const uint32_t n = s->n;
  for (uint32_t i = 0; i < n; i++) s->frame[i] = x[i] * s->window[i];
  dap_fft_forward(&s->fft, s->frame, s->bins);
  for (uint32_t b = 0; b < s->bands; b++) s->sum[b] = 0.0;
  for (uint32_t j = s->first; j <= s->last; j++) {
    double re = s->bins[2u * j], im = s->bins[2u * j + 1u];
    s->sum[s->band[j - s->first]] += sqrt(re * re + im * im);
  }
  double flux = 0.0, kick = 0.0;
  for (uint32_t b = 0; b < s->bands; b++) {
    double y = log(1.0 + DAP_TEMPO_GAIN * s->scale * s->sum[b] * s->inverse[b]);
    double d = y - s->previous[b];
    flux += d > 0.0 ? d : 0.0;
    s->previous[b] = y;
  }
  for (uint32_t j = s->first; j <= s->low; j++) {
    double re = s->bins[2u * j], im = s->bins[2u * j + 1u], m = s->scale * sqrt(re * re + im * im);
    double d = m - s->magnitude[j - s->first];
    kick += d > 0.0 ? d : 0.0;
    s->magnitude[j - s->first] = m;
  }
  out[0] = (float)flux, out[1] = (float)kick;
}

/* Frames that `n` more input samples can complete (an upper bound). */
DAP_INLINE uint32_t dap_tempo_room(const dap_tempo *s, uint32_t n) { return (s->held + n) / s->hop + 2u; }

/* Feeds x[0..count), count <= block; writes the onset and kick strengths of the frames it completes to out (two
   floats per frame) and returns their number. */
static uint32_t dap_tempo_push(dap_tempo *s, const float *x, uint32_t count, float *out) {
  memcpy(s->buffer + s->held, x, count * sizeof(float));
  s->held += count;
  uint32_t w = 0;
  while (s->pos + s->n <= s->held) {
    dap_tempo_frame(s, s->buffer + s->pos, out + 2u * w++);
    s->pos += s->hop;
  }
  /* Keep the samples from pos on; pos may lie past the end when the hop exceeds what is held. */
  uint32_t keep = s->pos < s->held ? s->held - s->pos : 0, drop = s->held - keep;
  memmove(s->buffer, s->buffer + drop, keep * sizeof(float));
  s->held = keep, s->pos -= drop;
  return w;
}

/* Ends the stream: the frames centered on the last samples, with zeros after the end. Returns their number. */
static uint32_t dap_tempo_finish(dap_tempo *s, float *out) {
  uint32_t half = s->n / 2u, w = 0;
  memset(s->buffer + s->held, 0, half * sizeof(float));
  /* Frames whose center lies before the end: pos + n / 2 < held. */
  uint32_t end = s->held;
  s->held += half;
  while (s->pos + half < end && s->pos + s->n <= s->held) {
    dap_tempo_frame(s, s->buffer + s->pos, out + 2u * w++);
    s->pos += s->hop;
  }
  return w;
}

/* ---- estimate ---- */

/* Doubles of scratch the estimate needs for N frames and a slowest tempo of `min` BPM. */
DAP_INLINE size_t dap_tempo_scratch(uint32_t frames, double fps, double min_bpm) {
  return 3u * (size_t)frames + (size_t)(60.0 * fps / min_bpm) + 8u;
}

/* out[t] = x[stride t] smoothed by a Gaussian of `sigma` frames (truncated at 3 sigma, renormalized at the ends),
   minus the mean of x over the frames within h of t (a centered box, cut at the ends). */
static void dap_tempo_highpass(const float *x, uint32_t stride, uint32_t frames, double sigma, uint32_t h,
                               double *out) {
  double g[DAP_TEMPO_SMOOTH_TAPS];
  int radius = sigma > 0.0 ? (int)ceil(3.0 * sigma) : 0;
  if (radius > (int)DAP_TEMPO_SMOOTH_TAPS / 2) radius = (int)DAP_TEMPO_SMOOTH_TAPS / 2;
  for (int j = -radius; j <= radius; j++)
    g[j + radius] = radius ? exp(-0.5 * ((double)j / sigma) * ((double)j / sigma)) : 1.0;
  double run = 0.0;
  uint32_t a = 0, b = 0; /* the box holds frames a..b-1 */
  for (uint32_t t = 0; t < frames; t++) {
    uint32_t want_a = t > h ? t - h : 0, want_b = t + h + 1u < frames ? t + h + 1u : frames;
    while (b < want_b) run += x[stride * b++];
    while (a < want_a) run -= x[stride * a++];
    double sum = 0.0, weight = 0.0;
    for (int j = -radius; j <= radius; j++) {
      int64_t i = (int64_t)t + j;
      if (i < 0 || i >= (int64_t)frames) continue;
      sum += g[j + radius] * (double)x[stride * (uint32_t)i], weight += g[j + radius];
    }
    out[t] = sum / weight - run / (double)(b - a);
  }
}

DAP_INLINE double dap_tempo_prior(double bpm, double center) {
  double o = log2(bpm / center);
  return exp(-0.5 * o * o);
}

/* r(L) for integer L. */
static double dap_tempo_acf(const double *e, uint32_t frames, uint32_t lag) {
  double r = 0.0;
  for (uint32_t t = 0; t + lag < frames; t++) r += e[t] * e[t + lag];
  return r;
}

/* r(L) / r0 at a fractional lag, linear interpolation between the two whole lags around it. */
static double dap_tempo_periodicity(const double *e, uint32_t frames, double lag, double r0) {
  uint32_t l = (uint32_t)lag;
  double a = dap_tempo_acf(e, frames, l), b = dap_tempo_acf(e, frames, l + 1u);
  return r0 > 0.0 ? (a + (lag - (double)l) * (b - a)) / r0 : 0.0;
}

/* e at fractional frame x, 0 <= x <= frames - 1, linear interpolation. */
DAP_INLINE double dap_tempo_at(const double *e, uint32_t frames, double x) {
  uint32_t i = (uint32_t)x;
  if (i + 1u >= frames) return e[frames - 1u];
  double f = x - (double)i;
  return e[i] + f * (e[i + 1u] - e[i]);
}

/* sum of e at phi + k L inside the envelope, divided by sqrt of the pulse count. */
static double dap_tempo_pulses(const double *e, uint32_t frames, double lag, double phi) {
  double sum = 0.0, last = (double)(frames - 1u);
  uint32_t k = 0;
  for (double x = phi; x <= last; x = phi + (double)(++k) * lag) sum += dap_tempo_at(e, frames, x);
  return k ? sum / sqrt((double)k) : 0.0;
}

/* Best whole-frame phase of a pulse train of period lag; writes the score and returns the phase. */
static uint32_t dap_tempo_phase(const double *e, uint32_t frames, double lag, double *score) {
  uint32_t best = 0, count = (uint32_t)ceil(lag);
  double top = -INFINITY;
  for (uint32_t p = 0; p < count && p < frames; p++) {
    double v = dap_tempo_pulses(e, frames, lag, (double)p);
    if (v > top) top = v, best = p;
  }
  *score = top;
  return best;
}

/* The vertex offset (-0.5..0.5 when y0 is a maximum) of the parabola through (-1, a), (0, b), (1, c). */
DAP_INLINE double dap_tempo_vertex(double a, double b, double c) {
  double d = a - 2.0 * b + c;
  return d < 0.0 ? 0.5 * (a - c) / d : 0.0;
}

/* Refines a period by the autocorrelation peaks near its multiples 2, 4, 8, ... (step 4 of the header). */
static double dap_tempo_refine(const double *e, uint32_t frames, double lag) {
  for (uint32_t m = 2; (double)m * lag + 4.0 <= 0.5 * (double)frames; m *= 2u) {
    int64_t at = (int64_t)floor((double)m * lag + 0.5);
    double r[9];
    for (int i = 0; i < 9; i++) r[i] = dap_tempo_acf(e, frames, (uint32_t)(at - 4 + i));
    int best = 1;
    for (int i = 2; i <= 7; i++)
      if (r[i] > r[best]) best = i;
    if (best == 1 || best == 7 || !(r[best] > 0.0)) break; /* no peak inside the window: the tempo drifts */
    double peak = (double)(at - 4 + best) + dap_tempo_vertex(r[best - 1], r[best], r[best + 1]);
    lag = peak / (double)m;
  }
  return lag;
}

typedef struct {
  double bpm, confidence, offset; /* offset: seconds of the first beat */
  double kick;                    /* the kick envelope's autocorrelation at the beat lag over lag 0 */
  uint32_t count;                 /* candidates written, best first */
} dap_tempo_result;

/* Estimates the tempo of the envelope env[0..2 frames) (onset and kick strength per frame, as dap_tempo_push writes
   them) at fps frames per second (steps 1-6 of the header) into *out and cand (DAP_TEMPO_CANDIDATES entries).
   Returns the number of candidates, 0 for no tempo. scratch: dap_tempo_scratch() doubles. */
static uint32_t dap_tempo_estimate(const float *env, uint32_t frames, double fps, double min_bpm, double max_bpm,
                                   double prior_bpm, double *scratch, dap_tempo_result *out,
                                   dap_tempo_candidate *cand) {
  out->bpm = out->confidence = out->offset = out->kick = 0.0, out->count = 0;
  if (!(min_bpm >= DAP_TEMPO_MIN_BPM) || !(max_bpm <= DAP_TEMPO_MAX_BPM) || !(min_bpm < max_bpm) ||
      !(prior_bpm >= DAP_TEMPO_MIN_BPM && prior_bpm <= DAP_TEMPO_MAX_BPM))
    return 0;
  double lo = 60.0 * fps / max_bpm, hi = 60.0 * fps / min_bpm; /* lag range in frames */
  if (frames < 8u || 2.0 * lo + 2.0 > (double)frames) return 0;
  double *e = scratch, *kick = scratch + frames, *r = scratch + 2u * frames;
  /* 1. High-pass by a 1 s centered box. */
  uint32_t h = (uint32_t)floor(0.5 * fps + 0.5);
  double sigma = DAP_TEMPO_SMOOTH * fps;
  dap_tempo_highpass(env, 2u, frames, sigma, h, e);
  dap_tempo_highpass(env + 1, 2u, frames, sigma, h, kick);
  /* 2. Autocorrelation up to the slowest lag (and one beyond, for the parabolas). */
  uint32_t top = (uint32_t)ceil(hi) + 1u;
  if (top > frames - 1u) top = frames - 1u;
  for (uint32_t lag = 0; lag <= top; lag++) r[lag] = dap_tempo_acf(e, frames, lag);
  if (!(r[0] > 0.0)) return 0;
  /* 3. Prior-weighted peaks over [lo, hi]. */
  double peak_lag[DAP_TEMPO_PEAKS], peak_value[DAP_TEMPO_PEAKS];
  uint32_t peaks = 0;
  uint32_t from = (uint32_t)ceil(lo), to = (uint32_t)floor(hi);
  if (from < 2) from = 2;
  if (to > top - 1u) to = top - 1u;
  for (uint32_t lag = from; lag <= to; lag++) {
    double s0 = r[lag - 1] * dap_tempo_prior(60.0 * fps / (double)(lag - 1), prior_bpm);
    double s1 = r[lag] * dap_tempo_prior(60.0 * fps / (double)lag, prior_bpm);
    double s2 = r[lag + 1] * dap_tempo_prior(60.0 * fps / (double)(lag + 1), prior_bpm);
    if (!(s1 > 0.0 && s1 > s0 && s1 >= s2)) continue;
    double v = s1 / r[0];
    uint32_t slot;
    if (peaks < DAP_TEMPO_PEAKS) slot = peaks++;
    else if (v > peak_value[DAP_TEMPO_PEAKS - 1u]) slot = DAP_TEMPO_PEAKS - 1u;
    else continue;
    peak_lag[slot] = (double)lag + dap_tempo_vertex(r[lag - 1], r[lag], r[lag + 1]), peak_value[slot] = v;
    for (uint32_t i = slot; i > 0 && peak_value[i] > peak_value[i - 1]; i--) {
      double tl = peak_lag[i], tv = peak_value[i];
      peak_lag[i] = peak_lag[i - 1], peak_value[i] = peak_value[i - 1];
      peak_lag[i - 1] = tl, peak_value[i - 1] = tv;
    }
  }
  if (!peaks) return 0;
  /* With their double and half tempo; refined; duplicates (within 1%) dropped. */
  double lags[DAP_TEMPO_CANDIDATES];
  uint32_t count = 0;
  for (uint32_t p = 0; p < peaks; p++)
    for (int o = 0; o < 3; o++) {
      double lag = o == 0 ? peak_lag[p] : o == 1 ? 0.5 * peak_lag[p] : 2.0 * peak_lag[p];
      if (lag < lo * 0.999 || lag > hi * 1.001 || 2.0 * lag + 2.0 > (double)frames) continue;
      lag = dap_tempo_refine(e, frames, lag);
      int dup = 0;
      for (uint32_t i = 0; i < count && !dup; i++) dup = fabs(lags[i] - lag) < 0.01 * lag;
      if (!dup && count < DAP_TEMPO_CANDIDATES) lags[count++] = lag;
    }
  /* 5. Pulse-train scores. */
  double best_score = -INFINITY, best_lag = lags[0];
  for (uint32_t i = 0; i < count; i++) {
    double s;
    dap_tempo_phase(e, frames, lags[i], &s);
    double bpm = 60.0 * fps / lags[i], p = dap_tempo_periodicity(e, frames, lags[i], r[0]);
    s *= dap_tempo_prior(bpm, prior_bpm) * (p > 0.0 ? p : 0.0);
    cand[i].bpm = bpm, cand[i].score = s;
    if (s > best_score) best_score = s, best_lag = lags[i];
  }
  /* Best first (insertion sort; at most 30). */
  for (uint32_t i = 1; i < count; i++)
    for (uint32_t j = i; j > 0 && cand[j].score > cand[j - 1].score; j--) {
      dap_tempo_candidate t = cand[j];
      cand[j] = cand[j - 1], cand[j - 1] = t;
    }
  double conf = dap_tempo_periodicity(e, frames, best_lag, r[0]);
  /* 6. Phase: from the kick envelope when it repeats at the beat (its autocorrelation one beat apart is at least
     DAP_TEMPO_KICK_PERIODIC of its value at lag 0), otherwise from the onset envelope; then a parabola through the
     best whole-frame phase. Both envelopes unsmoothed here: smoothing delays the peak of an onset that rises faster
     than it falls. */
  double periodic = dap_tempo_periodicity(kick, frames, best_lag, dap_tempo_acf(kick, frames, 0));
  out->kick = periodic;
  const double *c = periodic >= DAP_TEMPO_KICK_PERIODIC ? kick : e;
  dap_tempo_highpass(env + (c == kick), 2u, frames, 0.0, h, c == kick ? kick : e);
  double ignored;
  uint32_t best_phase = dap_tempo_phase(c, frames, best_lag, &ignored);
  double phi = (double)best_phase;
  {
    uint32_t span = (uint32_t)ceil(best_lag);
    double here = dap_tempo_pulses(c, frames, best_lag, phi);
    double before = dap_tempo_pulses(c, frames, best_lag, best_phase ? phi - 1.0 : phi - 1.0 + best_lag);
    double after = dap_tempo_pulses(c, frames, best_lag, best_phase + 1u < span ? phi + 1.0 : phi + 1.0 - best_lag);
    phi += dap_tempo_vertex(before, here, after);
    /* A beat up to an eighth of a period before the start counts as the first beat: a recording that starts on the
       beat may place it a few milliseconds early. */
    while (phi >= 0.875 * best_lag) phi -= best_lag;
    while (phi < -0.125 * best_lag) phi += best_lag;
  }
  out->bpm = 60.0 * fps / best_lag;
  out->confidence = conf < 0.0 ? 0.0 : conf > 1.0 ? 1.0 : conf;
  out->offset = phi / fps;
  out->count = count;
  return count;
}

#endif
