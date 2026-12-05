/* SPDX-License-Identifier: GPL-3.0-or-later
   Spectral chord evidence: the front end of the chord ranker (c/analysis/chord_decoder.h). It turns one audio gesture
   at 22,050 Hz into three pitch-class evidences, peak chroma, NNLS note templates and their fusion. Ported from the
   defuss chord-ranking lab (plans/defuss-chord-ranking/chords.py: decode_wave's resampling, clip_bounds,
   spectral_basis, spectral, analyze), whose notice reads: Copyright (c) 2026 defuss chord-ranking contributors, MIT
   License.

   Rate: the lab analyses at 22,050 Hz and converts other rates with scipy.signal.resample_poly(x, up, down), up/down =
   22,050/rate in lowest terms. This file ports that conversion: the FIR of scipy's firwin(2 h + 1, 1 / max(up, down),
   window=('kaiser', 5.0)) with h = 10 max(up, down), designed in double, rounded to float32 and scaled by up, then
   upfirdn's polyphase sum in float32, tap by tap in ascending input order, without fused multiply-adds (Wasm has none).
   It runs as a stream: an output is computed once the inputs it spans have arrived, so any split of the input gives
   the same samples. With Wasm SIMD, four outputs that share their taps (consecutive ones when up = 1, outputs up
   apart otherwise) run in the four lanes, each in the scalar order.
   Why not the package's resampler (c/utilities/resampler.h, a Kaiser-windowed sinc with its own passband): the plan's
   rate contract chose by the lab's corpora, and only the port keeps every ranking. VERIFIED: scripts/chords-eval.mjs
   (2026-12-05, Bun 1.4.3) with utilities/resampler changed 124 (fast) and 119 (high) of 25,920 GuitarSet rows, in 79
   and 77 of 2,160 events, and one of 443 Cantoria rows, and moved four GuitarSet totals by one; with this port no row
   differs. A port also keeps the lab's conversion lengths, ceil(n up / down).
   Gesture (chords.py clip_bounds, analyze): 10 ms blocks of 220 samples, block RMS in float32 as numpy computes it
   (pairwise sums), the gesture runs from the first to the last block above max(0.00015, 0.09 x the loudest block);
   up to five slices of min(12,128, length) samples (round(0.55 SR)) at round(linspace(0, length - width, 5)), unique;
   each slice weighs sqrt(rms / max rms) (chord_decoder.h's dap_chord_slice_weights), or one slice from the start.
   Spectrum of a slice (chords.py spectral): a periodic Hann window of 4,096 samples every 512 samples (zero-padded
   to 4,096 when shorter), an FFT of 8,192 points (PFFFT, c/analysis/fft.h, in float32), the mean magnitude per bin
   over the frames, bins 22-2,006 (57-5,400 Hz). Weighted spectrum: magnitude times (f / 250)^0.3 clipped to
   [0.7, 2], normalized.
   NNLS: a dictionary D of 54 harmonic atoms, MIDI 36-89, each the sum over harmonics h = 1..12 of h^-0.95 Gaussians at
   h f0 with width hypot(0.65 SR / 4,096, 0.004 h f0) Hz, times the band weight, normalized. FISTA (A. Beck and
   M. Teboulle, SIAM J. Imaging Sciences 2(1), 2009) minimizes |D'a - w|^2 / 2 + 0.035 max(D w) sum(a) over a >= 0 for
   the weighted spectrum w: 52 iterations from zero, step 1 / L with L the largest eigenvalue of the Gram matrix D D'
   (cyclic Jacobi here, LAPACK's eigvalsh in the lab). The activations fold to pitch classes (chord_decoder.h), after
   the NNLS chroma of M. Mauch and S. Dixon (ISMIR 2010).
   Peak chroma: bins equal to the maximum of their 7-bin neighbourhood (scipy's maximum_filter1d, whose reflected edge
   equals a truncated window for a maximum) and above zero add their weighted magnitude to the pitch class of their
   nearest MIDI note; peaks below 330 Hz also add weighted magnitude x 110 / f to the bass. Fusion: the equal blend.

   Why this design: one STFT feeds both the peak chroma, which is cheap but counts harmonics as notes, and the NNLS
   fit, which explains harmonics by their fundamentals; the lab measured each and their blend (REPORT.md). Arithmetic
   is the lab's in double except two stages. The FFT runs in float32 (PFFFT, the package's SIMD FFT; numpy's is
   float64). The time-domain stages that numpy runs in float32 (the conversion, block and slice RMS, slice weights)
   are replayed in float32 in numpy's summation order, so they match numpy bit for bit. HYPOTHESIS: a float64 FFT
   would move the evidence closer to the lab's (now within 1.5e-8) without changing a ranking; falsifier: a corpus
   row that differs from the lab's, which none does.

   Units: input samples are full scale 1 at 22,050 Hz; frequencies in Hz; evidences unit-norm or zero.
   Memory: dap_chord_spectral_bytes() caller-owned (the dictionary, 54 x 1,985 doubles, 0.86 MB, and the FFT);
   the resampler's design, taps and history dap_chord_resampler_bytes(rate, block).
   VERIFIED: tests/analysis/chords.test.ts finds the conversion of c-major.wav (44.1 kHz) and of noise from 48, 16, 32
   and 88.2 kHz equal to a plain float32 replay of resample_poly bit for bit, and within one float32 ulp of the lab's
   scipy build, which fuses some multiply-adds on arm64; the bounds, slice starts, RMS and weights equal numpy's bit for
   bit; the Lipschitz constant equals eigvalsh's within 2.4e-15 relative; every slice's and both timings' evidence
   within 1.5e-8 and all 240 scores within 1.0e-8 of the lab's; the full orders of both palettes and every rank.py
   ranking of c-major.wav equal. scripts/chords-eval.mjs (2026-12-05) found all 1,764 isolated, 443 Cantoria and
   25,920 GuitarSet rows of the lab's results equal, and every total.
   VERIFIED: interleaved A/B in one process (tmp builds, 2026-12-05, load average near 8): the SIMD lanes convert 6 s
   from 44.1 kHz in 0.64 ms against 1.36 ms scalar (Node 26.13.1; Bun 1.4.3 0.65 against 1.41), from 48 kHz in
   1.02 against 1.50 ms (Bun 1.29 against 1.56), with identical output; the two-atom f64x2 Gram product cut the
   analysis of c-major.wav from 0.97 to 0.91 ms (Node; Bun 0.98 to 0.93), with identical evidence. */
#ifndef DAP_CHORD_SPECTRAL_H
#define DAP_CHORD_SPECTRAL_H

#include <string.h>
#include "../dap.h"
#include "chord_decoder.h"
#include "fft.h"
#ifdef __wasm_simd128__
#include <wasm_simd128.h>
#endif

#pragma STDC FP_CONTRACT OFF

#define DAP_CHORD_RATE 22050u
#define DAP_CHORD_WINDOW 4096u
#define DAP_CHORD_FFT 8192u
#define DAP_CHORD_HOP 512u
#define DAP_CHORD_SLICE 12128u  /* round(0.55 * 22050), Python's round half to even */
#define DAP_CHORD_SLICES 5u
#define DAP_CHORD_BLOCK 220u    /* 22050 // 100: the 10 ms RMS block */
#define DAP_CHORD_BIN0 22u      /* first bin >= 57 Hz */
#define DAP_CHORD_BINS 1985u    /* bins 22..2006, the last <= 5,400 Hz */
#define DAP_CHORD_ATOMS 54u     /* MIDI 36..89 */
#define DAP_CHORD_LOW_MIDI 36u
#define DAP_CHORD_ITERATIONS 52u

enum { DAP_CHORD_CHROMA = 0, DAP_CHORD_NNLS = 1, DAP_CHORD_FUSION = 2, DAP_CHORD_ENGINES = 3 };

typedef struct {
  dap_fft fft;
  float *frame;       /* FFT input: the windowed frame, then zeros to 8,192 */
  float *bins;        /* FFT output */
  double *dictionary; /* 54 atoms x 1,985 bins */
  uint32_t first[DAP_CHORD_ATOMS], last[DAP_CHORD_ATOMS]; /* each atom's nonzero bins */
  uint32_t low;       /* bins below 330 Hz: [0, low) */
  double window[DAP_CHORD_WINDOW];
  double hz[DAP_CHORD_BINS], weight[DAP_CHORD_BINS];
  uint8_t pitch[DAP_CHORD_BINS];
  double gram[DAP_CHORD_ATOMS * DAP_CHORD_ATOMS], lipschitz;
  double bass_weight[DAP_CHORD_ATOMS];
  float pad[DAP_CHORD_WINDOW];
  double spectrum[DAP_CHORD_BINS], weighted[DAP_CHORD_BINS];
} dap_chord_spectral;

DAP_INLINE size_t dap_chord_spectral_bytes(void) {
  return dap_fft_bytes(DAP_CHORD_FFT) + 2u * DAP_CHORD_FFT * sizeof(float) +
         (size_t)DAP_CHORD_ATOMS * DAP_CHORD_BINS * sizeof(double);
}

/* The largest eigenvalue of the symmetric n x n matrix a (destroyed), by cyclic Jacobi rotations until the
   off-diagonal mass is 1e-32 of the diagonal's (W. H. Press et al., Numerical Recipes, 3rd ed., section 11.1). */
static double dap_chord_max_eigenvalue(double *a, uint32_t n) {
  for (int sweep = 0; sweep < 64; sweep++) {
    double off = 0.0, diag = 0.0;
    for (uint32_t p = 0; p < n; p++) {
      diag += a[p * n + p] * a[p * n + p];
      for (uint32_t q = p + 1; q < n; q++) off += a[p * n + q] * a[p * n + q];
    }
    if (off <= 1e-32 * diag) break;
    for (uint32_t p = 0; p < n; p++)
      for (uint32_t q = p + 1; q < n; q++) {
        double apq = a[p * n + q];
        if (apq == 0.0) continue;
        double app = a[p * n + p], aqq = a[q * n + q];
        double theta = (aqq - app) / (2.0 * apq);
        double t = 1.0 / (fabs(theta) + sqrt(theta * theta + 1.0));
        if (theta < 0.0) t = -t;
        double c = 1.0 / sqrt(t * t + 1.0), s = t * c;
        for (uint32_t k = 0; k < n; k++) {
          if (k == p || k == q) continue;
          double akp = a[k * n + p], akq = a[k * n + q];
          a[k * n + p] = a[p * n + k] = c * akp - s * akq;
          a[k * n + q] = a[q * n + k] = s * akp + c * akq;
        }
        a[p * n + p] = app - t * apq;
        a[q * n + q] = aqq + t * apq;
        a[p * n + q] = a[q * n + p] = 0.0;
      }
  }
  double top = a[0];
  for (uint32_t p = 1; p < n; p++) top = a[p * n + p] > top ? a[p * n + p] : top;
  return top;
}

/* Builds the basis (chords.py spectral_basis) in `memory` (dap_chord_spectral_bytes(), 16-byte aligned). Returns 0,
   or -1 when the FFT cannot be set up. Uses libm (exp, pow, log2, cos) once here, never per gesture. */
static int dap_chord_spectral_init(dap_chord_spectral *s, void *memory) {
  char *m = (char *)memory;
  if (dap_fft_init(&s->fft, DAP_CHORD_FFT, m)) return -1;
  m += dap_fft_bytes(DAP_CHORD_FFT);
  s->frame = (float *)m, m += DAP_CHORD_FFT * sizeof(float);
  s->bins = (float *)m, m += DAP_CHORD_FFT * sizeof(float);
  s->dictionary = (double *)m;
  /* scipy's hann(4096, sym=False): 0.5 + 0.5 cos(linspace(-pi, pi, 4097)[n]). */
  double step = 2.0 * DAP_PI / 4096.0;
  for (uint32_t n = 0; n < DAP_CHORD_WINDOW; n++) s->window[n] = 0.5 + 0.5 * cos((double)n * step + -DAP_PI);
  /* numpy's rfftfreq(8192, 1 / 22050): k * (1 / (8192 * (1 / 22050))). */
  double val = 1.0 / (8192.0 * (1.0 / 22050.0));
  s->low = 0;
  for (uint32_t b = 0; b < DAP_CHORD_BINS; b++) {
    double hz = (double)(DAP_CHORD_BIN0 + b) * val;
    s->hz[b] = hz;
    double w = pow(hz / 250.0, 0.30);
    s->weight[b] = w < 0.7 ? 0.7 : w > 2.0 ? 2.0 : w;
    s->pitch[b] = (uint8_t)((int)rint(69.0 + 12.0 * log2(hz / 440.0)) % 12);
    if (hz < 330.0) s->low = b + 1;
  }
  for (uint32_t a = 0; a < DAP_CHORD_ATOMS; a++) {
    double *atom = s->dictionary + (size_t)a * DAP_CHORD_BINS;
    uint32_t midi = DAP_CHORD_LOW_MIDI + a;
    double fund = 440.0 * pow(2.0, ((double)midi - 69.0) / 12.0);
    s->bass_weight[a] = dap_chord_bass_weight(midi);
    for (uint32_t b = 0; b < DAP_CHORD_BINS; b++) atom[b] = 0.0;
    for (int h = 1; h <= 12; h++) {
      double center = (double)h * fund, width = hypot(0.65 * 22050.0 / 4096.0, center * 0.004);
      double gain = pow((double)h, -0.95);
      for (uint32_t b = 0; b < DAP_CHORD_BINS; b++) {
        double z = (s->hz[b] - center) / width, arg = -0.5 * (z * z);
        /* exp() of anything below -746 is 0 in double, so skipping it adds exactly what numpy adds. */
        if (arg > -746.0) atom[b] += gain * exp(arg);
      }
    }
    s->first[a] = DAP_CHORD_BINS, s->last[a] = 0;
    for (uint32_t b = 0; b < DAP_CHORD_BINS; b++) {
      atom[b] *= s->weight[b];
      if (atom[b] != 0.0) {
        if (s->first[a] == DAP_CHORD_BINS) s->first[a] = b;
        s->last[a] = b + 1;
      }
    }
    dap_chord_norm(atom, DAP_CHORD_BINS);
  }
  for (uint32_t i = 0; i < DAP_CHORD_ATOMS; i++)
    for (uint32_t j = 0; j <= i; j++) {
      const double *x = s->dictionary + (size_t)i * DAP_CHORD_BINS, *y = s->dictionary + (size_t)j * DAP_CHORD_BINS;
      double dot = 0.0;
      for (uint32_t b = 0; b < DAP_CHORD_BINS; b++) dot += x[b] * y[b];
      s->gram[i * DAP_CHORD_ATOMS + j] = s->gram[j * DAP_CHORD_ATOMS + i] = dot;
    }
  /* The eigenvalue search destroys its matrix: it runs on a copy in the FFT frame (8,192 floats of untyped caller
     memory), which is cleared afterwards, because the frame's second half must stay zero. */
  double *scratch = (double *)s->frame;
  _Static_assert(DAP_CHORD_FFT * sizeof(float) >= DAP_CHORD_ATOMS * DAP_CHORD_ATOMS * sizeof(double), "Jacobi scratch");
  memcpy(scratch, s->gram, sizeof s->gram);
  s->lipschitz = dap_chord_max_eigenvalue(scratch, DAP_CHORD_ATOMS);
  memset(s->frame, 0, 2u * DAP_CHORD_FFT * sizeof(float));
  return 0;
}

/* chords.py spectral(): the three evidences of one slice of n samples (any n >= 0; shorter than 4,096 is
   zero-padded). out[DAP_CHORD_CHROMA], out[DAP_CHORD_NNLS], out[DAP_CHORD_FUSION]. */
static void dap_chord_spectral_run(dap_chord_spectral *s, const float *x, uint32_t n, dap_chord_evidence *out) {
  if (n < DAP_CHORD_WINDOW) {
    for (uint32_t i = 0; i < DAP_CHORD_WINDOW; i++) s->pad[i] = i < n ? x[i] : 0.0f;
    x = s->pad, n = DAP_CHORD_WINDOW;
  }
  uint32_t frames = (n - DAP_CHORD_WINDOW) / DAP_CHORD_HOP + 1;
  double *spectrum = s->spectrum, *weighted = s->weighted;
  for (uint32_t b = 0; b < DAP_CHORD_BINS; b++) spectrum[b] = 0.0;
  for (uint32_t f = 0; f < frames; f++) {
    const float *src = x + (size_t)f * DAP_CHORD_HOP;
    for (uint32_t i = 0; i < DAP_CHORD_WINDOW; i++) s->frame[i] = (float)((double)src[i] * s->window[i]);
    dap_fft_forward(&s->fft, s->frame, s->bins);
    const float *c = s->bins + 2u * DAP_CHORD_BIN0;
    for (uint32_t b = 0; b < DAP_CHORD_BINS; b++) {
      double re = c[2 * b], im = c[2 * b + 1];
      spectrum[b] += sqrt(re * re + im * im);
    }
  }
  for (uint32_t b = 0; b < DAP_CHORD_BINS; b++) {
    spectrum[b] /= (double)frames;
    weighted[b] = spectrum[b] * s->weight[b];
  }
  dap_chord_norm(weighted, DAP_CHORD_BINS);

  /* NNLS by FISTA. */
  double target[DAP_CHORD_ATOMS], x0[DAP_CHORD_ATOMS], y[DAP_CHORD_ATOMS], next[DAP_CHORD_ATOMS];
  double top = -INFINITY;
  for (uint32_t a = 0; a < DAP_CHORD_ATOMS; a++) {
    const double *atom = s->dictionary + (size_t)a * DAP_CHORD_BINS;
    double dot = 0.0;
    for (uint32_t b = s->first[a]; b < s->last[a]; b++) dot += atom[b] * weighted[b];
    target[a] = dot;
    top = dot > top ? dot : top;
    x0[a] = y[a] = 0.0;
  }
  double penalty = 0.035 * top, momentum = 1.0;
  for (uint32_t it = 0; it < DAP_CHORD_ITERATIONS; it++) {
    double gy[DAP_CHORD_ATOMS];
#ifdef __wasm_simd128__
    /* (G y)[a] for two atoms per lane pair, each lane summing over j in order as the scalar loop does; the Gram
       matrix is symmetric, so column j's entries a and a + 1 are adjacent in row j. */
    for (uint32_t a = 0; a < DAP_CHORD_ATOMS; a += 2) {
      v128_t acc = wasm_f64x2_splat(0.0);
      for (uint32_t j = 0; j < DAP_CHORD_ATOMS; j++)
        acc = wasm_f64x2_add(acc, wasm_f64x2_mul(wasm_v128_load(s->gram + j * DAP_CHORD_ATOMS + a), wasm_f64x2_splat(y[j])));
      wasm_v128_store(gy + a, acc);
    }
#else
    for (uint32_t a = 0; a < DAP_CHORD_ATOMS; a++) {
      const double *g = s->gram + a * DAP_CHORD_ATOMS;
      gy[a] = 0.0;
      for (uint32_t j = 0; j < DAP_CHORD_ATOMS; j++) gy[a] += g[j] * y[j];
    }
#endif
    for (uint32_t a = 0; a < DAP_CHORD_ATOMS; a++) {
      double v = y[a] + (target[a] - gy[a] - penalty) / s->lipschitz;
      next[a] = v > 0.0 ? v : 0.0;
    }
    double following = 0.5 * (1.0 + sqrt(1.0 + 4.0 * (momentum * momentum)));
    double beta = (momentum - 1.0) / following;
    for (uint32_t a = 0; a < DAP_CHORD_ATOMS; a++) {
      y[a] = next[a] + beta * (next[a] - x0[a]);
      x0[a] = next[a];
    }
    momentum = following;
  }
  dap_chord_fold(x0, s->bass_weight, DAP_CHORD_LOW_MIDI, DAP_CHORD_ATOMS, &out[DAP_CHORD_NNLS]);

  /* Peak chroma. */
  dap_chord_evidence *raw = &out[DAP_CHORD_CHROMA];
  for (int p = 0; p < 12; p++) raw->chroma[p] = raw->bass[p] = 0.0;
  for (uint32_t b = 0; b < DAP_CHORD_BINS; b++) {
    double v = spectrum[b];
    if (!(v > 0.0)) continue;
    uint32_t lo = b >= 3 ? b - 3 : 0, hi = b + 3 < DAP_CHORD_BINS ? b + 3 : DAP_CHORD_BINS - 1;
    int peak = 1;
    for (uint32_t j = lo; j <= hi && peak; j++) peak = spectrum[j] <= v;
    if (!peak) continue;
    raw->chroma[s->pitch[b]] += weighted[b];
    if (b < s->low) raw->bass[s->pitch[b]] += weighted[b] * 110.0 / s->hz[b];
  }
  dap_chord_norm(raw->chroma, 12);
  dap_chord_norm(raw->bass, 12);
  static const double half[2] = {0.5, 0.5};
  dap_chord_blend(out, half, 2, &out[DAP_CHORD_FUSION]);
}

/* numpy's pairwise sum of the float32 squares of x[0..n) (add.reduce of x**2): eight accumulators per block of at
   most 128, halves rounded to multiples of 8 above. */
static float dap_chord_sum_squares(const float *x, uint32_t n) {
  if (n < 8) {
    float r = 0.0f;
    for (uint32_t i = 0; i < n; i++) r += x[i] * x[i];
    return r;
  }
  if (n <= 128) {
    float r[8];
    uint32_t i;
    for (int j = 0; j < 8; j++) r[j] = x[j] * x[j];
    for (i = 8; i < n - n % 8; i += 8)
      for (int j = 0; j < 8; j++) r[j] += x[i + j] * x[i + j];
    float res = ((r[0] + r[1]) + (r[2] + r[3])) + ((r[4] + r[5]) + (r[6] + r[7]));
    for (; i < n; i++) res += x[i] * x[i];
    return res;
  }
  uint32_t half = n / 2;
  half -= half % 8;
  return dap_chord_sum_squares(x, half) + dap_chord_sum_squares(x + half, n - half);
}

/* sqrt(mean(x**2)) in float32, as numpy computes it for a float32 array (n >= 1). */
DAP_INLINE float dap_chord_rms(const float *x, uint32_t n) {
  return sqrtf((0.0f + dap_chord_sum_squares(x, n)) / (float)n);
}

/* chords.py clip_bounds: [start, stop) of the gesture within x[0..n). */
static void dap_chord_clip_bounds(const float *x, uint32_t n, uint32_t *start, uint32_t *stop) {
  uint32_t groups = n / DAP_CHORD_BLOCK;
  *start = 0, *stop = n;
  if (!groups) return;
  float top = dap_chord_rms(x, DAP_CHORD_BLOCK);
  for (uint32_t g = 1; g < groups; g++) {
    float r = dap_chord_rms(x + (size_t)g * DAP_CHORD_BLOCK, DAP_CHORD_BLOCK);
    top = r > top ? r : top;
  }
  float threshold = 0.09f * top;
  if (!(threshold > 0.00015f)) threshold = 0.00015f;
  uint32_t first = groups, last = 0;
  for (uint32_t g = 0; g < groups; g++)
    if (dap_chord_rms(x + (size_t)g * DAP_CHORD_BLOCK, DAP_CHORD_BLOCK) > threshold) {
      if (first == groups) first = g;
      last = g;
    }
  if (first < groups) *start = first * DAP_CHORD_BLOCK, *stop = (last + 1) * DAP_CHORD_BLOCK;
}

/* chords.py analyze's slices of a gesture of n >= 1 samples: their count (1 to 5), common width and starts. */
DAP_INLINE uint32_t dap_chord_slices(uint32_t n, int pooled, uint32_t *width, uint32_t *starts) {
  *width = n < DAP_CHORD_SLICE ? n : DAP_CHORD_SLICE;
  if (!pooled) {
    starts[0] = 0;
    return 1;
  }
  double step = (double)(n - *width) / 4.0;
  uint32_t count = 0;
  for (int i = 0; i < 5; i++) {
    uint32_t at = i == 4 ? n - *width : (uint32_t)rint((double)i * step);
    if (!count || at != starts[count - 1]) starts[count++] = at;
  }
  return count;
}

/* chords.py analyze(): the pooled (or first-slice) evidences of the gesture x[0..n), n >= 1, for all three engines;
   writes the slice count, width, starts and float32 RMS. */
static uint32_t dap_chord_analyze(dap_chord_spectral *s, const float *x, uint32_t n, int pooled, dap_chord_evidence *out,
                                  uint32_t *width, uint32_t *starts, float *rms, double *weight) {
  dap_chord_evidence slices[DAP_CHORD_SLICES][DAP_CHORD_ENGINES], per[DAP_CHORD_SLICES];
  uint32_t count = dap_chord_slices(n, pooled, width, starts);
  for (uint32_t i = 0; i < count; i++) {
    dap_chord_spectral_run(s, x + starts[i], *width, slices[i]);
    rms[i] = dap_chord_rms(x + starts[i], *width);
  }
  dap_chord_slice_weights(rms, count, weight);
  for (int e = 0; e < DAP_CHORD_ENGINES; e++) {
    for (uint32_t i = 0; i < count; i++) per[i] = slices[i][e];
    dap_chord_blend(per, weight, count, &out[e]);
  }
  return count;
}

/* ---- resample_poly to 22,050 Hz ---- */

typedef struct {
  float *taps;    /* scipy's h after h = float32(h); h *= up */
  float *history; /* inputs from stream index base on */
  uint64_t base, received, produced;
  uint32_t length, up, down, pre, remove, held, capacity;
} dap_chord_resampler;

DAP_INLINE uint32_t dap_chord_gcd(uint32_t a, uint32_t b) {
  while (b) {
    uint32_t t = a % b;
    a = b, b = t;
  }
  return a;
}

/* numpy's pairwise sum of n doubles (np.sum), the structure of dap_chord_sum_squares. */
static double dap_chord_sum(const double *x, uint32_t n) {
  if (n < 8) {
    double r = 0.0;
    for (uint32_t i = 0; i < n; i++) r += x[i];
    return r;
  }
  if (n <= 128) {
    double r[8];
    uint32_t i;
    for (int j = 0; j < 8; j++) r[j] = x[j];
    for (i = 8; i < n - n % 8; i += 8)
      for (int j = 0; j < 8; j++) r[j] += x[i + j];
    double res = ((r[0] + r[1]) + (r[2] + r[3])) + ((r[4] + r[5]) + (r[6] + r[7]));
    for (; i < n; i++) res += x[i];
    return res;
  }
  uint32_t half = n / 2;
  half -= half % 8;
  return dap_chord_sum(x, half) + dap_chord_sum(x + half, n - half);
}

/* The modified Bessel function I0 by its power series, sum (x^2 / 4)^k / k!^2 (x <= 5 here: 22 terms). */
DAP_INLINE double dap_chord_i0(double x) {
  double q = 0.25 * x * x, term = 1.0, sum = 1.0;
  for (int k = 1; k < 200 && term > 1e-18 * sum; k++) {
    term *= q / ((double)k * (double)k);
    sum += term;
  }
  return sum;
}

/* Taps of the conversion from `rate` (an integer, 1 to 768,000 Hz), 1 when rate is 22,050 Hz (a copy). */
DAP_INLINE uint32_t dap_chord_resampler_taps(uint32_t rate) {
  uint32_t g = dap_chord_gcd(rate, DAP_CHORD_RATE), up = DAP_CHORD_RATE / g, down = rate / g;
  return up == down ? 1u : 20u * (up > down ? up : down) + 1u;
}

/* Bytes of caller memory for the conversion from `rate` fed in blocks of at most `block` samples: the design in
   double, the float32 taps and the history. */
DAP_INLINE size_t dap_chord_resampler_bytes(uint32_t rate, uint32_t block) {
  uint32_t g = dap_chord_gcd(rate, DAP_CHORD_RATE), up = DAP_CHORD_RATE / g, taps = dap_chord_resampler_taps(rate);
  size_t span = (taps - 1) / up + 2u;
  return (size_t)taps * sizeof(double) + ((((size_t)taps + span + block + 4u) * sizeof(float) + 15u) & ~(size_t)15u);
}

/* Designs the conversion from `rate` in `memory` (dap_chord_resampler_bytes(rate, block), 16-byte aligned). */
static void dap_chord_resampler_init(dap_chord_resampler *r, uint32_t rate, uint32_t block, void *memory) {
  uint32_t g = dap_chord_gcd(rate, DAP_CHORD_RATE);
  r->up = DAP_CHORD_RATE / g, r->down = rate / g;
  r->length = dap_chord_resampler_taps(rate);
  uint32_t span = (r->length - 1) / r->up + 2u;
  double *h = (double *)memory; /* the design in double, then the float32 taps after it */
  r->taps = (float *)(h + r->length);
  r->history = r->taps + r->length;
  r->capacity = span + block;
  if (r->up == r->down) {
    r->taps[0] = 1.0f, r->pre = r->remove = 0;
  } else {
    uint32_t max_rate = r->up > r->down ? r->up : r->down, half = 10u * max_rate;
    double cutoff = 1.0 / (double)max_rate, alpha = 0.5 * (double)(r->length - 1);
    double i0beta = dap_chord_i0(5.0);
    for (uint32_t i = 0; i < r->length; i++) {
      /* firwin: cutoff sinc(cutoff m), m = i - alpha, np.sinc(x) = sin(pi x) / (pi x) with x = 0 read as 1e-20;
         times kaiser(length, 5.0): I0(5 sqrt(1 - ((i - alpha) / alpha)^2)) / I0(5). */
      double m = (double)i - alpha, x = cutoff * m, y = DAP_PI * (x == 0.0 ? 1e-20 : x);
      double n = m / alpha, w = dap_chord_i0(5.0 * sqrt(1.0 - n * n)) / i0beta;
      h[i] = cutoff * (sin(y) / y) * w;
    }
    double sum = dap_chord_sum(h, r->length); /* firwin's scale: h /= sum(h cos(0)) */
    float up = (float)r->up;
    for (uint32_t i = 0; i < r->length; i++) r->taps[i] = (float)(h[i] / sum) * up;
    r->pre = r->down - half % r->down;
    r->remove = (half + r->pre) / r->down;
  }
}

DAP_INLINE void dap_chord_resampler_reset(dap_chord_resampler *r) {
  r->base = r->received = r->produced = 0;
  r->held = 0;
}

/* Output k of the stream from the inputs received so far (later ones count as zero). */
DAP_INLINE float dap_chord_resample_at(const dap_chord_resampler *r, uint64_t k) {
  int64_t p = (int64_t)(r->remove + k) * r->down - r->pre, up = r->up;
  int64_t lo = p - (int64_t)(r->length - 1), hi = p / up;
  lo = lo <= 0 ? 0 : (lo + up - 1) / up;
  if (hi > (int64_t)r->received - 1) hi = (int64_t)r->received - 1;
  const float *x = r->history + (lo - (int64_t)r->base);
  float acc = 0.0f;
  for (int64_t i = lo; i <= hi; i++) acc = acc + x[i - lo] * r->taps[p - i * up];
  return acc;
}

/* Upper bound on the outputs that n more inputs can complete. */
DAP_INLINE uint64_t dap_chord_resampler_room(const dap_chord_resampler *r, uint32_t n) {
  return ((r->received + n) * r->up + r->down - 1) / r->down - r->produced + 1u;
}

/* Feeds in[0..n), n <= block, and writes the outputs it completes to out; returns their count. */
static uint32_t dap_chord_resampler_push(dap_chord_resampler *r, const float *in, uint32_t n, float *out) {
  if (r->up == r->down) {
    memcpy(out, in, n * sizeof(float));
    r->received += n, r->produced += n;
    return n;
  }
  memcpy(r->history + r->held, in, n * sizeof(float));
  r->held += n, r->received += n;
  uint32_t w = 0;
#ifdef __wasm_simd128__
  /* Decimation by an integer (up = 1: 44.1, 88.2, 176.4 kHz): four consecutive outputs whose spans lie inside the
     received input share every tap, so their sums run in the four lanes, each in the scalar order and rounding (Wasm
     SIMD has no fused multiply-add). For down = 2 the lanes' inputs, every second sample, come from two loads and a
     shuffle; the second load may read up to one float past the received input, inside the history's 4-float slack,
     into a lane that is discarded. */
  if (r->up == 1) {
    const int64_t last = (int64_t)r->length - 1, d = r->down;
    for (;;) {
      int64_t p = (int64_t)(r->remove + r->produced) * d - r->pre;
      if (p - last < 0 || p + 3 * d >= (int64_t)r->received) break;
      const float *x = r->history + (p - last - (int64_t)r->base);
      v128_t acc = wasm_f32x4_splat(0.0f);
      for (int64_t j = 0; j <= last; j++) {
        v128_t xv;
        if (d == 2)
          xv = wasm_i32x4_shuffle(wasm_v128_load(x + j), wasm_v128_load(x + j + 4), 0, 2, 4, 6);
        else
          xv = wasm_f32x4_make(x[j], x[j + d], x[j + 2 * d], x[j + 3 * d]);
        acc = wasm_f32x4_add(acc, wasm_f32x4_mul(xv, wasm_f32x4_splat(r->taps[last - j])));
      }
      wasm_v128_store(out + w, acc);
      w += 4, r->produced += 4;
    }
  } else {
    /* Any other ratio: outputs k, k + up, k + 2 up and k + 3 up have the same phase, so the same taps and count,
       over inputs d = down samples apart. A batch takes 4 up outputs once all are inside the received input. */
    const int64_t up = r->up, d = r->down, last = (int64_t)r->length - 1;
    for (;;) {
      int64_t k0 = (int64_t)r->produced, first = (int64_t)(r->remove + k0) * d - r->pre;
      if (first - last < 0 || ((int64_t)r->remove + k0 + 4 * up - 1) * d - r->pre >= up * (int64_t)r->received) break;
      for (int64_t k = 0; k < up; k++) {
        int64_t p = first + k * d, lo = (p - last + up - 1) / up, count = p / up - lo + 1, tap = p - lo * up;
        const float *x = r->history + (lo - (int64_t)r->base);
        v128_t acc = wasm_f32x4_splat(0.0f);
        for (int64_t j = 0; j < count; j++)
          acc = wasm_f32x4_add(acc, wasm_f32x4_mul(wasm_f32x4_make(x[j], x[j + d], x[j + 2 * d], x[j + 3 * d]),
                                                   wasm_f32x4_splat(r->taps[tap - j * up])));
        out[w + k] = wasm_f32x4_extract_lane(acc, 0);
        out[w + up + k] = wasm_f32x4_extract_lane(acc, 1);
        out[w + 2 * up + k] = wasm_f32x4_extract_lane(acc, 2);
        out[w + 3 * up + k] = wasm_f32x4_extract_lane(acc, 3);
      }
      w += 4u * (uint32_t)up, r->produced += 4u * (uint64_t)up;
    }
  }
#endif
  for (;;) {
    int64_t p = (int64_t)(r->remove + r->produced) * r->down - r->pre;
    if (p / (int64_t)r->up >= (int64_t)r->received) break;
    out[w++] = dap_chord_resample_at(r, r->produced++);
  }
  int64_t p = (int64_t)(r->remove + r->produced) * r->down - r->pre - (int64_t)(r->length - 1);
  uint64_t keep = p <= 0 ? 0 : (uint64_t)((p + r->up - 1) / r->up);
  if (keep > r->base) {
    uint64_t drop = keep - r->base < r->held ? keep - r->base : r->held;
    memmove(r->history, r->history + drop, (r->held - drop) * sizeof(float));
    r->held -= (uint32_t)drop, r->base += drop;
  }
  return w;
}

/* Ends the stream: writes its remaining outputs, up to ceil(received * up / down) in all; returns their count. */
static uint32_t dap_chord_resampler_finish(dap_chord_resampler *r, float *out) {
  uint64_t total = (r->received * r->up + r->down - 1) / r->down;
  uint32_t w = 0;
  while (r->produced < total) out[w++] = dap_chord_resample_at(r, r->produced++);
  return w;
}

#endif
