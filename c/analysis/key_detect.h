/* SPDX-License-Identifier: GPL-3.0-or-later
   Key detection: the global key of a recording, ranked over the 24 major and minor keys, from its pitch-class profile
   (chroma) correlated with rotated key profiles. Streaming: dap_key_feed takes the recording at 22,050 Hz (the chord
   ranker's resampler converts other rates, wasm/analysis/key_detect.c) in any split.

   Chroma. The recording is cut into segments of 16 frames of the chord ranker's spectral front end
   (c/analysis/chord_spectral.h: periodic Hann window of 4,096 samples every 512, 8,192-point FFT, 57-5,400 Hz): a
   segment spans 11,776 samples (0.53 s) and the next one starts 8,192 samples later, so every frame of the
   recording's 512-sample grid is analyzed exactly once; the last partial segment is analyzed when it holds at least
   one whole frame (or when it is all there is, zero-padded). Each segment gives the front end's three unit-norm
   chromas: peak (spectral peaks to their nearest pitch class), NNLS (note templates fitted by non-negative least
   squares, after M. Mauch and S. Dixon, "Approximate note transcription for the improved identification of difficult
   chords", ISMIR 2010) and their equal blend, the fusion. The recording's chroma is their sum weighted by each
   segment's RMS, so silence adds nothing and loud passages count more, as summing unnormalized frame chromas does
   (Faraldo's edmkey sums its HPCP frames unnormalized in its AES 2017 settings).
   Why the fusion by default: NNLS reads docs/audio/keys.wav (C Am F G on an FM electric piano) as F major, its F at
   0.85 of its C (HYPOTHESIS: the fit explains chord tones by a lower note whose harmonics they are; falsifier: no F
   atom active in the C chord's segments), and the peak chroma counts harmonics as notes; on synthesized progressions
   (I-vi-IV-V, I-IV-V-I, I-V-vi-IV, i-iv-v-i in 12 keys, 4 and 12 harmonics) the fusion ranked the key first in 96 of
   96 with every profile, NNLS in 48 with Temperley's profiles, the peak chroma in 82 with EDMA (a probe, 2026-12-05).
   Why reuse the chord front end: it is tested against the chord-ranking lab bit for bit, and a segment of 16 frames is
   about the 0.55 s slice its settings were tuned on; the cost is a frame hop of 23 ms, finer than a global key needs.

   Ranking. score(key) = Pearson correlation of the chroma (12 bins from C) with the key's profile rotated to its
   tonic, in [-1, 1] (E. Gómez, "Tonal description of polyphonic audio for music content processing", INFORMS J. on
   Computing 18(3), 2006, as Essentia and Faraldo's code compute it). Profiles, from the tonic up in semitones:
   - EDMA (default): major and minor medians of the averaged chromagrams of 925 EDM tracks, Á. Faraldo, E. Gómez,
     S. Jordà and P. Herrera, "Key Estimation in Electronic Dance Music", ECIR 2016 (LNCS 9626, pp. 335-347), as
     printed, divided by their maximum, in Figure 6.5 of Faraldo's thesis ("Tonality Estimation in Electronic Dance
     Music", UPF 2017, zenodo.org/records/1154586). The authors' code (github.com/angelfaraldo/edmkey, branch ECIR2016)
     holds them at eight digits; divided by their maximum they agree with the figure within 0.01.
   - BGATE: Faraldo, Jordà and Herrera, "A Multi-Profile Method for Key Estimation in EDM", AES Conference on
     Semantic Audio 2017: medians of 600 Beatport tracks, half major, with the non-diatonic degrees set to 0; thesis
     Figure 6.12, equal to the edmkey code's (branch AES2017). The thesis's binary BGATE2 method of its Table 6.2; the
     paper's extra 'majmin' and 'other' labels are not ranked here.
   - Krumhansl: the probe-tone ratings of C. L. Krumhansl and E. J. Kessler, "Tracing the dynamic changes in perceived
     tonal organization in a spatial representation of musical keys", Psychological Review 89(4), 1982 (as printed in
     Faraldo's thesis, Figure 3.1).
   - Temperley: the Kostka-Payne corpus profiles of D. Temperley, "Music and Probability", MIT Press 2007 (thesis
     Figure 3.7 at two decimals; three decimals as distributed by music21's TemperleyKostkaPayne, BSD-3-Clause).

   Units: input full scale 1 at 22,050 Hz; chroma in the front end's units (weighted sums of unit vectors, divided by
   the total weight); scores dimensionless.
   Memory: the front end (dap_chord_spectral_bytes(), 0.86 MB) and dap_key_pending_bytes(n) of caller memory for a
   feed of up to n samples at a time.
   A global chroma cannot tell keys that share their pitch classes and their weighting: A minor played as Am F C G has
   the chroma of C major played as C Am F G, so one of them reads as its relative key. No tuning correction: in a probe,
   cadences detuned by -30 to +40 cents kept their key in 24 of 24, by 50 cents in 4 and 6.
   VERIFIED: tests/analysis/key_detect.test.ts checks the profiles against the printed figures, the scores against a
   double-precision Pearson correlation of the returned chroma, that I-IV-V-I cadences of additive tones rank their
   key first in all 24 keys with every profile and chroma (minor with a harmonic-minor V), that docs/audio/keys.wav
   reads C major with EDMA, BGATE and Krumhansl, and that any split of the input gives the same ranking. Measured
   (probe): Temperley's profiles read keys.wav as F major, C major second. Mutation the tests catch: the profile
   rotated the wrong way (five of the ten fail). */
#ifndef DAP_KEY_DETECT_H
#define DAP_KEY_DETECT_H

#include "chord_spectral.h"

#define DAP_KEY_SEGMENT (DAP_CHORD_WINDOW + 15u * DAP_CHORD_HOP) /* 11,776 samples: 16 frames */
#define DAP_KEY_STRIDE (16u * DAP_CHORD_HOP)                     /* 8,192 */

enum { DAP_KEY_EDMA, DAP_KEY_BGATE, DAP_KEY_KRUMHANSL, DAP_KEY_TEMPERLEY, DAP_KEY_PROFILES };

/* [profile][major, minor][degree above the tonic]. */
static const double dap_key_profiles[DAP_KEY_PROFILES][2][12] = {
  {{1.00, 0.29, 0.50, 0.40, 0.60, 0.56, 0.32, 0.80, 0.32, 0.45, 0.42, 0.39},
   {1.00, 0.31, 0.44, 0.58, 0.33, 0.49, 0.29, 0.78, 0.43, 0.29, 0.53, 0.32}},
  {{1.00, 0.00, 0.42, 0.00, 0.53, 0.37, 0.00, 0.77, 0.00, 0.38, 0.21, 0.30},
   {1.00, 0.00, 0.36, 0.39, 0.00, 0.38, 0.00, 0.74, 0.27, 0.00, 0.42, 0.23}},
  {{6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88},
   {6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17}},
  {{0.748, 0.060, 0.488, 0.082, 0.670, 0.460, 0.096, 0.715, 0.104, 0.366, 0.057, 0.400},
   {0.712, 0.084, 0.474, 0.618, 0.049, 0.460, 0.105, 0.747, 0.404, 0.067, 0.133, 0.330}},
};

typedef struct {
  dap_chord_spectral *spectral;
  float *pending;          /* samples from the next segment's start on */
  uint32_t held, capacity; /* samples in pending, its size */
  uint32_t segments;       /* segments analyzed */
  double sum[DAP_CHORD_ENGINES][12], weight;
} dap_key;

/* Bytes of the pending buffer for feeds of up to n samples. */
DAP_INLINE size_t dap_key_pending_bytes(uint32_t n) { return ((size_t)DAP_KEY_SEGMENT + n) * sizeof(float); }

DAP_INLINE void dap_key_reset(dap_key *k) {
  k->held = 0, k->segments = 0, k->weight = 0.0;
  for (int e = 0; e < DAP_CHORD_ENGINES; e++)
    for (int p = 0; p < 12; p++) k->sum[e][p] = 0.0;
}

/* spectral: an initialized front end; pending: dap_key_pending_bytes(n) bytes for feeds of up to n samples. */
DAP_INLINE void dap_key_init(dap_key *k, dap_chord_spectral *spectral, void *pending, uint32_t n) {
  k->spectral = spectral;
  k->pending = (float *)pending;
  k->capacity = DAP_KEY_SEGMENT + n;
  dap_key_reset(k);
}

/* Analyzes x[0..n) as one segment and adds its chromas, weighted by its RMS. */
static void dap_key_segment(dap_key *k, const float *x, uint32_t n) {
  double energy = 0.0;
  for (uint32_t i = 0; i < n; i++) energy += (double)x[i] * (double)x[i];
  double rms = n ? sqrt(energy / (double)n) : 0.0;
  k->segments++;
  if (!(rms > 0.0)) return;
  dap_chord_evidence out[DAP_CHORD_ENGINES];
  dap_chord_spectral_run(k->spectral, x, n, out);
  for (int e = 0; e < DAP_CHORD_ENGINES; e++)
    for (int p = 0; p < 12; p++) k->sum[e][p] += rms * out[e].chroma[p];
  k->weight += rms;
}

/* The space for up to `room` more samples in pending, where a caller (the resampler) writes them before
   dap_key_commit. */
DAP_INLINE float *dap_key_tail(dap_key *k) { return k->pending + k->held; }

/* Takes the n samples written at dap_key_tail() and analyzes every segment they complete. */
static void dap_key_commit(dap_key *k, uint32_t n) {
  k->held += n;
  uint32_t at = 0;
  while (at + DAP_KEY_SEGMENT <= k->held) {
    dap_key_segment(k, k->pending + at, DAP_KEY_SEGMENT);
    at += DAP_KEY_STRIDE;
  }
  if (at) {
    memmove(k->pending, k->pending + at, (k->held - at) * sizeof(float));
    k->held -= at;
  }
}

/* Feeds x[0..n) at 22,050 Hz, n at most the feed size given to dap_key_init. */
DAP_INLINE void dap_key_feed(dap_key *k, const float *x, uint32_t n) {
  memcpy(dap_key_tail(k), x, n * sizeof(float));
  dap_key_commit(k, n);
}

/* Ends the stream: analyzes the last partial segment if it holds a whole frame, or if no segment came before. */
static void dap_key_finish(dap_key *k) {
  if (k->held >= DAP_CHORD_WINDOW || (k->held && !k->segments)) dap_key_segment(k, k->pending, k->held);
  k->held = 0;
}

/* The chroma of engine e so far (DAP_CHORD_CHROMA, DAP_CHORD_NNLS, DAP_CHORD_FUSION): the weighted mean. Returns 0
   when no segment had energy (chroma all zero). */
static int dap_key_chroma(const dap_key *k, int e, double *chroma) {
  for (int p = 0; p < 12; p++) chroma[p] = k->weight > 0.0 ? k->sum[e][p] / k->weight : 0.0;
  return k->weight > 0.0;
}

/* Scores of the 24 keys for `chroma` and `profile`: score[t] major on tonic t (C = 0), score[12 + t] minor. Returns 0
   (scores all 0) when the chroma is constant, so no key correlates with it. */
static int dap_key_scores(const double *chroma, int profile, double *score) {
  double cm = 0.0;
  for (int p = 0; p < 12; p++) cm += chroma[p];
  cm /= 12.0;
  double cc = 0.0;
  for (int p = 0; p < 12; p++) cc += (chroma[p] - cm) * (chroma[p] - cm);
  for (int i = 0; i < 24; i++) score[i] = 0.0;
  if (!(cc > 0.0)) return 0;
  for (int mode = 0; mode < 2; mode++) {
    const double *q = dap_key_profiles[profile][mode];
    double qm = 0.0, qq = 0.0;
    for (int d = 0; d < 12; d++) qm += q[d];
    qm /= 12.0;
    for (int d = 0; d < 12; d++) qq += (q[d] - qm) * (q[d] - qm);
    for (int t = 0; t < 12; t++) {
      double cq = 0.0;
      for (int d = 0; d < 12; d++) cq += (chroma[(t + d) % 12] - cm) * (q[d] - qm);
      score[12 * mode + t] = cq / sqrt(cc * qq);
    }
  }
  return 1;
}

#endif
