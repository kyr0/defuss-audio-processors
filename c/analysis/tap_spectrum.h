/* Tap features: the per-hop analysis of the tap detector (c/analysis/tap_detector.h), derived from defuss-drum-machine's
   tapping code (native/tap_fft.c and src/tapping/spectrum.ts; AGPL-3.0-only there, relicensed by its author to
   GPL-3.0-or-later for this port, plans/2026-12-04_23-09_tapping.md decision 1). Its arithmetic is the original's,
   operation for operation, except the FFT, which is PFFFT (c/analysis/fft.h) instead of the original's radix-2 loop.

   Every hop of round(rate / 250) samples (4 ms) it produces 13 numbers:
     [0..6]   the power in seven bands, 28-65-115-200-450-1,200-3,200-10,000 Hz (dap_tap_band_edges), the top one
              bounded by the Nyquist frequency: the mean square of the signal in that band (full scale 1)
     [7..10]  the mean square of each quarter of the hop, after the DC blocker: four 1 ms slices for the attack search
     [11]     the hop's clip count: input samples with |x| > 0.985, before the DC blocker
     [12]     the hop's peak |x| after the DC blocker
   The input passes an 18 Hz one-pole DC blocker, y = x - d, d += 2 pi 18 / rate (x - d), in float. The band powers
   come from a causal periodic-Hann window over the last n = 2^round(log2(0.042667 rate)) samples, which ends with the
   hop (n = 2,048 at 48 kHz: 42.7 ms, bins of 23.4 Hz). Bin k covers (k - 1/2, k + 1/2) bin widths and goes to every
   band it overlaps with the overlapping fraction as its weight, so an edge bin splits between two bands; the weight
   also holds the power normalization 2 / (sum of window^2 * n) = 2 / (0.375 n^2), under which a sine of amplitude A
   inside a band reads A^2 / 2. Bins from 1 to n/2 count (DC never does; the Nyquist bin as a real bin). Each band
   sums its weighted bins in float from its lowest bin up, the order in which the original's loop adds them.

   Why this design: the bands follow the original's choice for table taps (TAPPING.md): three narrow bands below
   200 Hz, where a desk resonates and which overlap at this window's resolution, and wider ones above, where a
   fingernail's click lives. Seven numbers per hop keep the detector's per-hop work small next to the FFT. A filter per
   band would run seven filters per sample, while one transform per hop gives all seven bands, and the fractional edge
   weights keep a band power continuous while a partial glides across an edge. The original scattered each bin into
   its one or two bands through per-bin band indices; contiguous per-band sums in the same order compute the same
   floats without the indirection. VERIFIED: interleaved A/B of the two builds on the 16 composite takes (2026-12-05):
   35.2 against 40.7 ms in Node 26.13.1 and 35.4 against 41.2 ms in Bun 1.4.3 (x0.86), with every reported number of
   every tap bit for bit the same (compared in Node).

   VERIFIED: per tests/analysis/tapping.test.ts, a sine on a bin centre reads A^2 / 2 times the DC blocker's gain in its
   band within 1e-5 at all five window sizes, 512 to 4,096 samples (16 to 96 kHz), and below 1e-9 of that elsewhere; at
   24 kHz the bin across the 450 Hz edge gives 0.7 of its power to the band below and 0.3 above; a 7 kHz tone at 16 kHz
   reads in the top band; the quarter energies, clip counts and peaks equal a float32 replay of the original's loop bit
   for bit; window size and hop equal the original's formulas at the rates where the size changes. Against the
   original's band powers the only difference is FFT rounding: the detector built on them reports the original's taps.

   Latency: a hop's features cover the samples up to its last one; the window is causal, so a band power trails the
   signal by up to n samples (42.7 ms), which the detector's backtracking (tap_detector.h) undoes for the tap times.
   Memory: dap_tap_spectrum_bytes(rate), caller-owned, 16-byte aligned (n = 4,096 at 96 kHz). Rates 16-96 kHz. */
#ifndef DAP_TAP_SPECTRUM_H
#define DAP_TAP_SPECTRUM_H

#include <string.h>
#include "../dap.h"
#include "fft.h"

#define DAP_TAP_BANDS 7
#define DAP_TAP_FEATURES 13 /* bands, 4 quarter powers, clip count, peak */
#define DAP_TAP_MIN_RATE 16000u
#define DAP_TAP_MAX_RATE 96000u

static const double dap_tap_band_edges[DAP_TAP_BANDS + 1] = {28, 65, 115, 200, 450, 1200, 3200, 10000};

typedef struct {
  dap_fft fft;
  float *ring;   /* the last n samples after the DC blocker; ring[head] is the oldest */
  float *window; /* periodic Hann */
  float *frame;  /* the windowed ring, then its spectrum in dap_fft_forward's order */
  float *power;  /* per bin: re^2 + im^2 */
  float *weight; /* per band, its bins' weights from band_start[b] on, at band_offset[b] */
  uint32_t band_start[DAP_TAP_BANDS], band_stop[DAP_TAP_BANDS], band_offset[DAP_TAP_BANDS];
  uint32_t n, hop, head, fill;
  uint32_t first, last;  /* the bins that reach any band */
  uint32_t quarter[5];   /* quarter q of a hop spans samples [quarter[q], quarter[q + 1]) */
  float dc, dc_rate;
  double end;            /* samples consumed when the last hop completed: that hop's end */
  float features[DAP_TAP_FEATURES];
} dap_tap_spectrum;

DAP_INLINE size_t dap_tap_spectrum_align(size_t bytes) { return (bytes + 15u) & ~(size_t)15u; }

/* Window length for a rate: 2^round(log2(0.042667 rate)), the power of two n with n / sqrt(2) <= 0.042667 rate <
   n sqrt(2), found by comparing squares (no libm): 512 at 16 kHz, 1,024 at 24 kHz, 2,048 at 44.1 and 48 kHz, 4,096 at
   96 kHz; 0 for a rate outside 16-96 kHz. */
DAP_INLINE uint32_t dap_tap_spectrum_size(uint32_t rate) {
  if (rate < DAP_TAP_MIN_RATE || rate > DAP_TAP_MAX_RATE) return 0;
  double x = rate * 0.042667;
  uint32_t n = 1;
  while (x * x >= 2.0 * n * n) n <<= 1;
  return n;
}

/* Hop for a rate: round(rate / 250), halves up. */
DAP_INLINE uint32_t dap_tap_spectrum_hop(uint32_t rate) { return (rate + 125u) / 250u; }

/* Bytes of memory a spectrum at `rate` needs; 0 for an unsupported rate. */
DAP_INLINE size_t dap_tap_spectrum_bytes(uint32_t rate) {
  uint32_t n = dap_tap_spectrum_size(rate), bins = n / 2 + 1;
  if (!n) return 0;
  return dap_tap_spectrum_align(dap_fft_bytes(n)) + 3 * dap_tap_spectrum_align(n * sizeof(float)) +
         dap_tap_spectrum_align(bins * sizeof(float)) + dap_tap_spectrum_align((bins + DAP_TAP_BANDS) * sizeof(float));
}

/* Back to a fresh state: an empty ring, a settled-at-zero DC blocker, no samples consumed. */
DAP_INLINE void dap_tap_spectrum_reset(dap_tap_spectrum *s) {
  memset(s->ring, 0, s->n * sizeof(float));
  memset(s->features, 0, sizeof s->features);
  s->head = s->fill = 0;
  s->dc = 0.0f;
  s->end = 0.0;
}

/* rate: 16,000-96,000 Hz; memory: dap_tap_spectrum_bytes(rate) bytes, 16-byte aligned. Returns 0 or -1. */
DAP_INLINE int dap_tap_spectrum_init(dap_tap_spectrum *s, uint32_t rate, void *memory) {
  uint32_t n = dap_tap_spectrum_size(rate), hop = dap_tap_spectrum_hop(rate), bins = n / 2 + 1;
  char *p = (char *)memory;
  if (!n || dap_fft_init(&s->fft, n, p)) return -1;
  p += dap_tap_spectrum_align(dap_fft_bytes(n));
  s->ring = (float *)p, p += dap_tap_spectrum_align(n * sizeof(float));
  s->window = (float *)p, p += dap_tap_spectrum_align(n * sizeof(float));
  s->frame = (float *)p, p += dap_tap_spectrum_align(n * sizeof(float));
  s->power = (float *)p, p += dap_tap_spectrum_align(bins * sizeof(float));
  s->weight = (float *)p;
  s->n = n;
  s->hop = hop;
  s->dc_rate = (float)(2 * DAP_PI * 18 / rate);
  for (uint32_t q = 0; q <= 4; q++) s->quarter[q] = (q * hop + 3) / 4; /* the first i with 4 i / hop >= q */
  for (uint32_t i = 0; i < n; i++) s->window[i] = (float)(.5 - .5 * cos(2 * DAP_PI * i / n));
  /* The original's weights: bin k covers (k - 1/2, k + 1/2) bin widths, and each band it overlaps gets the
     overlapping fraction of the bin times the power normalization, rounded to float. A band's bins are contiguous. */
  uint32_t used = 0;
  s->first = bins, s->last = 0;
  for (int b = 0; b < DAP_TAP_BANDS; b++) {
    uint32_t start = 0, stop = 0;
    for (uint32_t k = 1; k < bins; k++) {
      double width = (double)rate / n, a = (k - .5) * width, z = a + width;
      double lo = a > dap_tap_band_edges[b] ? a : dap_tap_band_edges[b];
      double hi = z < dap_tap_band_edges[b + 1] ? z : dap_tap_band_edges[b + 1];
      if (hi <= lo) continue;
      if (!stop) start = k;
      s->weight[used + k - start] = (float)((hi - lo) / width * 2.0 / (0.375 * n * n));
      stop = k + 1;
    }
    s->band_start[b] = start, s->band_stop[b] = stop, s->band_offset[b] = used;
    used += stop - start;
    if (stop && start < s->first) s->first = start;
    if (stop && stop - 1 > s->last) s->last = stop - 1;
  }
  dap_tap_spectrum_reset(s);
  return 0;
}

/* Completes a hop: quarter means, then the band powers of the window that ends with it. */
DAP_INLINE void dap_tap_spectrum_analyze(dap_tap_spectrum *s) {
  float *f = s->features, *x = s->frame;
  const uint32_t n = s->n, older = n - s->head;
  for (uint32_t q = 0; q < 4; q++) f[DAP_TAP_BANDS + q] /= (float)(s->quarter[q + 1] - s->quarter[q]);
  for (uint32_t i = 0; i < older; i++) x[i] = s->ring[s->head + i] * s->window[i];
  for (uint32_t i = older; i < n; i++) x[i] = s->ring[i - older] * s->window[i];
  dap_fft_forward(&s->fft, x, x);
  /* Per bin re^2 + im^2, in float as the original; the Nyquist bin is real (x[1]). */
  uint32_t top = s->last < n / 2 ? s->last : n / 2 - 1;
  for (uint32_t k = s->first; k <= top; k++) s->power[k] = x[2 * k] * x[2 * k] + x[2 * k + 1] * x[2 * k + 1];
  if (s->last == n / 2) s->power[n / 2] = x[1] * x[1] + 0.0f * 0.0f;
  /* Each band sums its weighted bins in float from its lowest bin up: the original's order for every band. */
  for (uint32_t b = 0; b < DAP_TAP_BANDS; b++) {
    const float *w = s->weight + s->band_offset[b], *v = s->power + s->band_start[b];
    const uint32_t count = s->band_stop[b] - s->band_start[b];
    float sum = 0.0f;
    for (uint32_t j = 0; j < count; j++) sum += w[j] * v[j];
    f[b] = sum;
  }
  s->end += s->hop;
}

/* Takes samples until a hop completes or `count` run out; returns how many it took. When it took the last sample of a
   hop, s->features holds that hop's features and s->end its end, and the next call starts the next hop: a caller
   reads the features whenever s->fill is 0 after a call that took samples. */
DAP_INLINE uint32_t dap_tap_spectrum_write(dap_tap_spectrum *s, const float *in, uint32_t count) {
  uint32_t take = s->hop - s->fill < count ? s->hop - s->fill : count;
  float *f = s->features, dc = s->dc;
  const float rate = s->dc_rate;
  const uint32_t mask = s->n - 1;
  if (s->fill == 0)
    for (uint32_t j = 0; j < DAP_TAP_FEATURES; j++) f[j] = 0.0f;
  for (uint32_t q = 0, i = 0; q < 4 && i < take; q++) {
    uint32_t stop = s->quarter[q + 1] - s->fill;
    if (s->quarter[q + 1] <= s->fill) continue;
    if (stop > take) stop = take;
    float energy = f[DAP_TAP_BANDS + q], clips = f[DAP_TAP_BANDS + 4], peak = f[DAP_TAP_BANDS + 5];
    for (; i < stop; i++) {
      float x = in[i];
      if (x > .985f || x < -.985f) ++clips;
      dc += rate * (x - dc);
      x -= dc;
      s->ring[s->head] = x;
      s->head = (s->head + 1) & mask;
      energy += x * x;
      float a = x < 0 ? -x : x;
      if (a > peak) peak = a;
    }
    f[DAP_TAP_BANDS + q] = energy, f[DAP_TAP_BANDS + 4] = clips, f[DAP_TAP_BANDS + 5] = peak;
  }
  s->dc = dc;
  s->fill += take;
  if (s->fill == s->hop) {
    s->fill = 0;
    dap_tap_spectrum_analyze(s);
  }
  return take;
}

#endif
