/* SPDX-License-Identifier: GPL-3.0-or-later
   Chord decoder: ranks 240 chord names (12 roots by 20 qualities) from a gesture's pitch-class evidence, a
   normalized 12-bin chroma and a normalized 12-bin bass vector. Ported from the defuss chord-ranking lab
   (plans/defuss-chord-ranking/chords.py: CHORDS, KEYS, TONES, PENALTY, fold, blend, scores, order), whose notice
   reads: Copyright (c) 2026 defuss chord-ranking contributors, MIT License. Its arithmetic is the prototype's, in
   double, operation for operation; only the order of the sums inside numpy's BLAS calls (TONES @ chroma, the norms)
   may differ, by an ulp.

   Keys: index = quality * 12 + root, quality-major as in chords.py's KEYS, so the first 24 keys are the major and the
   minor triads (the 24-label palette) and all 240 the full palette. Roots count semitones from C.
   Templates: a unit-norm 12-vector per key with 1 on the root, 0.78 on the fifth and 0.9 on every other chord tone.
   Score: template . chroma + 0.065 bass[root] - 0.02 max(0, tones - 3); a small cost per tone beyond a triad keeps an
   extension from winning on a triad's evidence. Order: descending score, ties by key index (numpy's stable argsort of
   the negated scores).
   Evidence from notes (fold): an activation per MIDI note adds to its pitch class in the chroma and, weighted by
   2^(-(midi - 40) / 8), in the bass vector, which favors the low register; both are then normalized. Slices pool by
   blend: the weighted sum of their normalized vectors, normalized again.

   Why this design: the decoder is a dot product per key, 240 x at most 5 multiplies, so any front end (spectral, Basic
   Pitch's note activations) reuses it, and the scores stay comparable across front ends. A trained classifier would
   need labelled audio per front end; the templates need none, and the lab measured them (REPORT.md).

   Units: chroma and bass are dimensionless and unit-norm (or all zero for no evidence); scores are relative template
   similarities, not probabilities.
   VERIFIED: tests/analysis/chords.test.ts compares with the lab's output on tests/fixtures/analysis/chords/c-major.wav
   (scripts/chords-reference.py), both timings: for the three spectral engines all 240 scores within 1.0e-8 (the
   evidence differs by the float32 FFT) and both palettes' full orders exactly; for the fold of the lab's own Basic
   Pitch note activations the evidence and scores within 2.2e-16 and both full orders exactly; key names and masks
   exactly. */
#ifndef DAP_CHORD_DECODER_H
#define DAP_CHORD_DECODER_H

#include "../dap.h"

#define DAP_CHORD_KEYS 240u
#define DAP_CHORD_QUALITIES 20u
#define DAP_CHORD_PALETTE_TRIADS 24u

typedef struct {
  double chroma[12], bass[12];
} dap_chord_evidence;

/* chords.py's CHORDS, in its order: the count of intervals, then the intervals in semitones above the root. */
static const uint8_t dap_chord_intervals[DAP_CHORD_QUALITIES][6] = {
  {3, 0, 4, 7},     /* maj */
  {3, 0, 3, 7},     /* min */
  {2, 0, 7},        /* 5 */
  {3, 0, 2, 7},     /* sus2 */
  {3, 0, 5, 7},     /* sus4 */
  {3, 0, 3, 6},     /* dim */
  {3, 0, 4, 8},     /* aug */
  {4, 0, 4, 7, 10}, /* 7 */
  {4, 0, 4, 7, 11}, /* maj7 */
  {4, 0, 3, 7, 10}, /* min7 */
  {4, 0, 3, 6, 10}, /* hdim7 */
  {4, 0, 3, 6, 9},  /* dim7 */
  {4, 0, 3, 7, 11}, /* minmaj7 */
  {4, 0, 4, 7, 9},  /* maj6 */
  {4, 0, 3, 7, 9},  /* min6 */
  {4, 0, 2, 4, 7},  /* add9 */
  {4, 0, 2, 3, 7},  /* madd9 */
  {5, 0, 2, 4, 7, 10}, /* 9 */
  {5, 0, 2, 4, 7, 11}, /* maj9 */
  {5, 0, 2, 3, 7, 10}, /* min9 */
};

typedef struct {
  double tones[DAP_CHORD_KEYS][12]; /* unit-norm templates */
  double penalty[DAP_CHORD_KEYS];
  uint16_t mask[DAP_CHORD_KEYS];    /* bit p: pitch class p is a chord tone */
  uint8_t root[DAP_CHORD_KEYS];
} dap_chord_decoder;

DAP_INLINE void dap_chord_decoder_init(dap_chord_decoder *d) {
  for (uint32_t k = 0; k < DAP_CHORD_KEYS; k++) {
    const uint8_t *q = dap_chord_intervals[k / 12];
    uint32_t root = k % 12;
    double *t = d->tones[k];
    for (int p = 0; p < 12; p++) t[p] = 0.0;
    d->mask[k] = 0;
    for (int i = 1; i <= q[0]; i++) {
      uint32_t p = (root + q[i]) % 12;
      t[p] = q[i] == 0 ? 1.0 : q[i] == 7 ? 0.78 : 0.9;
      d->mask[k] |= (uint16_t)(1u << p);
    }
    double sum = 0.0;
    for (int p = 0; p < 12; p++) sum += t[p] * t[p];
    double norm = sqrt(sum);
    for (int p = 0; p < 12; p++) t[p] /= norm;
    d->penalty[k] = 0.020 * (double)(q[0] > 3 ? q[0] - 3 : 0);
    d->root[k] = (uint8_t)root;
  }
}

/* chords.py's norm: v / max(|v|, 1e-12), so an all-zero vector stays zero. */
DAP_INLINE void dap_chord_norm(double *v, uint32_t n) {
  double sum = 0.0;
  for (uint32_t i = 0; i < n; i++) sum += v[i] * v[i];
  double norm = sqrt(sum);
  if (!(norm >= 1e-12)) norm = 1e-12;
  for (uint32_t i = 0; i < n; i++) v[i] /= norm;
}

/* chords.py's fold: evidence from activation[i] of MIDI note first + i (count notes); bass_weight[i] is
   2^(-(first + i - 40) / 8). */
DAP_INLINE void dap_chord_fold(const double *activation, const double *bass_weight, uint32_t first, uint32_t count,
                               dap_chord_evidence *e) {
  for (int p = 0; p < 12; p++) e->chroma[p] = e->bass[p] = 0.0;
  for (uint32_t i = 0; i < count; i++) {
    uint32_t p = (first + i) % 12;
    e->chroma[p] += activation[i];
    e->bass[p] += activation[i] * bass_weight[i];
  }
  dap_chord_norm(e->chroma, 12);
  dap_chord_norm(e->bass, 12);
}

/* The bass weight of MIDI note `midi`, 2^(-(midi - 40) / 8). */
DAP_INLINE double dap_chord_bass_weight(uint32_t midi) { return pow(2.0, (40.0 - (double)midi) / 8.0); }

/* chords.py's blend: the normalized weighted sum of n evidences, accumulated in slice order. */
DAP_INLINE void dap_chord_blend(const dap_chord_evidence *e, const double *weight, uint32_t n, dap_chord_evidence *out) {
  dap_chord_evidence acc;
  for (int p = 0; p < 12; p++) acc.chroma[p] = acc.bass[p] = 0.0;
  for (uint32_t s = 0; s < n; s++)
    for (int p = 0; p < 12; p++) {
      acc.chroma[p] += weight[s] * e[s].chroma[p];
      acc.bass[p] += weight[s] * e[s].bass[p];
    }
  dap_chord_norm(acc.chroma, 12);
  dap_chord_norm(acc.bass, 12);
  *out = acc;
}

/* chords.py's analyze weights: per slice sqrt(rms / max rms) in float32, as numpy computes them from float32 RMS
   values, divided by their float32 sum; all ones over n (in double) when every slice is silent. */
DAP_INLINE void dap_chord_slice_weights(const float *rms, uint32_t n, double *weight) {
  float top = rms[0];
  for (uint32_t s = 1; s < n; s++) top = rms[s] > top ? rms[s] : top;
  double floor = (double)top;
  if (!(floor >= 1e-12)) floor = 1e-12; /* max(float(rms.max()), 1e-12) */
  float divisor = (float)floor, w[8], sum = 0.0f;
  for (uint32_t s = 0; s < n; s++) {
    w[s] = sqrtf(rms[s] / divisor);
    sum += w[s];
  }
  for (uint32_t s = 0; s < n; s++) weight[s] = sum == 0.0f ? 1.0 / (double)n : (double)(w[s] / sum);
}

/* chords.py's scores for all 240 keys. */
DAP_INLINE void dap_chord_scores(const dap_chord_decoder *d, const dap_chord_evidence *e, double *score) {
  for (uint32_t k = 0; k < DAP_CHORD_KEYS; k++) {
    double dot = 0.0;
    for (int p = 0; p < 12; p++) dot += d->tones[k][p] * e->chroma[p];
    score[k] = dot + 0.065 * e->bass[d->root[k]] - d->penalty[k];
  }
}

/* chords.py's order: the first `palette` keys by descending score, equal scores in key order (a stable insertion
   sort; 240 keys need at most 28,680 comparisons). */
DAP_INLINE void dap_chord_order(const double *score, uint32_t palette, uint32_t *order) {
  for (uint32_t i = 0; i < palette; i++) {
    uint32_t j = i;
    while (j > 0 && score[order[j - 1]] < score[i]) {
      order[j] = order[j - 1];
      j--;
    }
    order[j] = i;
  }
}

/* Index of the first maximum of v[0..12), as numpy's argmax. */
DAP_INLINE uint32_t dap_chord_argmax(const double *v) {
  uint32_t best = 0;
  for (uint32_t p = 1; p < 12; p++)
    if (v[p] > v[best]) best = p;
  return best;
}

#endif
