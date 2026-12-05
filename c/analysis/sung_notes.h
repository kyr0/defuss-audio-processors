/* SPDX-License-Identifier: GPL-3.0-or-later */
/* Sung-note accumulator: one singer spells a chord note by note while a chord slot is held, and this core returns the
   stable notes, each with its MIDI number, first and last frame time, mean deviation in cents and mean YIN confidence,
   for the symbolic chord ranker. New design for this library: the chord-ranking prototype (plans/defuss-chord-ranking,
   MIT) has no such component, and its REPORT.md ("Which algorithm fits each input?") states only the intent: track one
   fundamental, collect stable notes until the slot is released, keep a breath or a slide inside the gesture.

   Frames. The YIN detector of c/analysis/yin.h (de Cheveigne and Kawahara, JASA 2002; threshold 0.1 as there) analyzes
   a window of n samples, the power of two at or above both 40 ms and two periods of fmin (so the comparison window
   W = n - sample_rate / fmin holds a period at the largest lag), every `hop` (10 ms) once the window is full. Frame k
   is dated at its window's center, (n / 2 + k hop) / sample_rate. A frame is voiced when its frequency lies in
   [fmin, fmax], its confidence 1 - d'(tau) reaches `voicing` (0.6) and its window's RMS reaches `floor` (-60 dBFS); its
   pitch is m = 69 + 12 log2(f / tuning) semitones. dap_sung_track also takes frames from another tracker.

   Rules, each with its reason and its check (tests/analysis/sung_notes.test.ts unless named otherwise):
   - Voicing. Below a confidence of 0.6 YIN finds no lag under its threshold and falls back to the lowest d' over all
     lags, which on a noisy voice is as often twice the period. VERIFIED: a 150 Hz tone in white noise at 0 to -10 dB
     SNR (confidence 0.54 to 0.15) gives no note; with voicing 0, 11 of 12 such signals give a wrong note, mostly the
     octave below. White and lowpass noise read at most 0.38, a tone at 10 dB SNR at least 0.91 (probe, 2026-12-05).
   - Floor. A hum or a bleed far below the voice is periodic and would pass the voicing test. VERIFIED: a 110 Hz sine
     at -70 dBFS RMS gives no note, and note 45 with floor -80.
   - Smoothing. For frame k, the voiced pitches of the `smoothing` span centered on it (17 frames, 170 ms) give a median
     M and the mean S of the pitches within 1.5 semitones of M (a trimmed mean). A boxcar mean over L seconds scales a
     vibrato of f Hz by sinc(f L): for L = 0.17 s at most 0.17 between 5 and 7 Hz, so a +-50 cent vibrato leaves +-8.5
     cents in S. A median alone would leave up to 0.29 of the depth when the span is not a whole number of vibrato
     periods (15 cents at 7 Hz). The trimming keeps S where a plain mean is not robust: a slip of YIN to 2f or f/2, or
     the far side of a leap, lies more than 1.5 semitones from M. VERIFIED: +-50 cents at 5, 6 and 7 Hz on a note sung
     20 cents sharp gives the note with cents within 5 of 20; +-100 cents at 5 to 7 Hz gives the note, and per-frame
     rounding (smoothing 0) gives nothing there, because every swing past +-60 cents counts for a neighbor.
   - Note frames. Frame k counts for note N = round(S) when it is voiced, its own pitch lies within 1.5 semitones of M
     (a slip frame never counts), at least half the span plus one frame are such inliers (a stray voiced frame in a
     breath counts for nothing, so a voiced stretch needs 90 ms to count at all), and |S - N| <= `band` (40 cents). The
     band makes a glide pass each semitone in 2 band / slope seconds, and leaves a dead zone of 2 (50 - band) cents
     between neighbors, so S must move 20 cents past the midpoint before a frame counts for the next semitone.
     VERIFIED: a linear glide over two semitones at 8 semitones per second adds no note in the 40-cent band and one in
     a 50-cent band; one stray voiced frame in a breath does not cut two 100 ms pieces of a note apart; runs of 1 to 11
     frames at 2f, f/2 or 3f add no note, split nothing and leave cents unchanged.
   - Runs. Frames for the same N form a run; a frame for another note ends it. Unvoiced, slip and out-of-band frames end
     nothing, so a breath, a consonant or a vibrato peak stays inside the note. VERIFIED: a note, 0.6 s of breath noise
     and the same note give one note spanning both.
   - Acceptance. A run becomes a note when it holds `minDuration` (120 ms) of counted frames. A glide slower than
     2 band / minDuration (6.7 semitones per second by default) stops on notes. VERIFIED: a 70 ms note between glides
     (100 ms of frames in its band) is dropped, and kept at minDuration 0.06 s. HYPOTHESIS: scoops and portamenti of
     real singers are faster than 6.7 semitones per second; falsifier: notes the pYIN and CREPE references never show in
     scripts/sung-eval.mjs, of which the 1 and 2 s Cantoria windows held none.
   - Repeated notes. An accepted run of the same note as the last accepted one merges into it, and the runs of other
     notes too short to count in between are dropped: a repeated pitch adds no chord tone, while the order of distinct
     notes is kept for display. VERIFIED: C, an 80 ms D, C gives one C spanning all; C E C gives three notes.
   A note's start and end are the times of its first and last counted frame; cents is the mean of 100 (m - N), and
   confidence the mean YIN confidence, over its counted frames; `voiced` is its counted frames times the hop.

   VERIFIED (tests/analysis/sung_notes.test.ts): bass, tenor and soprano phrases (E2 to A5) with vibrato, glides, a
   scoop and breath noise at 22.05, 44.1 and 48 kHz give exactly their notes and lowest note, starts and ends within
   45 ms of the held segments (test bound 50 ms), cents within 7; silence, white noise and breath noise give none; any
   split of the input gives the same notes. VERIFIED (scripts/sung-eval.mjs, 2026-12-05): on the 58 stable 300 ms
   windows of Cantoria's single-voice stems, all 232 part-windows give exactly the reference note, the four parts give
   exactly the reference pitch-class set in 58 of 58 and the reference bass as the lowest note in 58 of 58.

   Why this beats a plausible alternative: a note HMM over pYIN's pitch candidates (Mauch et al., Tony, 2015) decodes
   onsets and transitions with Viterbi over the whole track and has transition and emission parameters to set; these
   rules have one stated reason and check each, run in constant memory and time per frame, and judge a frame 8 hops
   (80 ms) after it, so current() can show a note while the slot is held.

   Units: Hz, seconds, cents (band), dBFS (floor), semitones (MIDI pitch). Memory: dap_yin_bytes(n) of caller memory for
   YIN, plus the struct (about 1.1 KiB of frames); no allocation. Output rows: DAP_SUNG_ROW doubles per note. */
#ifndef DAP_SUNG_NOTES_H
#define DAP_SUNG_NOTES_H

#include <math.h>
#include "yin.h"

#if DAP_YIN_DIRECT
#error "sung_notes.h reads the window energy that yin.h's FFT path computes"
#endif

/* Parameters, in the order of the parameter buffer, with their defaults and ranges in dap_sung_clamp. */
enum {
  DAP_SUNG_FMIN,         /* Hz, 60, [40, 800] */
  DAP_SUNG_FMAX,         /* Hz, 1600, [max(200, 2 fmin), 4000] */
  DAP_SUNG_THRESHOLD,    /* YIN's absolute threshold, 0.1, [0.01, 0.5] */
  DAP_SUNG_VOICING,      /* minimum YIN confidence, 0.6, [0, 1] */
  DAP_SUNG_FLOOR,        /* dBFS, -60, [-120, 0] */
  DAP_SUNG_HOP,          /* s, 0.01, [0.005, 0.05] */
  DAP_SUNG_SMOOTHING,    /* s, 0.17, [0, 0.5] */
  DAP_SUNG_BAND,         /* cents, 40, [10, 50] */
  DAP_SUNG_MIN_DURATION, /* s, 0.12, [0.02, 2] */
  DAP_SUNG_TUNING,       /* Hz of A4, 440, [400, 480] */
  DAP_SUNG_PARAMS
};

#define DAP_SUNG_ROW 6         /* midi, start s, end s, cents, confidence, voiced s */
#define DAP_SUNG_RING 128u     /* frames held for the smoothing span; a power of two above its largest size */
#define DAP_SUNG_HALF_MAX 50u  /* half span: 0.5 s at the 5 ms hop */
#define DAP_SUNG_TRIM 1.5f     /* semitones around the span's median that count as inliers */

static const float dap_sung_defaults[DAP_SUNG_PARAMS] = {60.0f, 1600.0f, 0.1f, 0.6f, -60.0f,
                                                         0.01f, 0.17f, 40.0f, 0.12f, 440.0f};

/* Clamps p[0..DAP_SUNG_PARAMS) in place; NaN goes to the lower bound, like every dap parameter. */
DAP_INLINE void dap_sung_clamp(float *p) {
  p[DAP_SUNG_FMIN] = dap_clamp(p[DAP_SUNG_FMIN], 40.0f, 800.0f);
  p[DAP_SUNG_FMAX] = dap_clamp(p[DAP_SUNG_FMAX], fmaxf(200.0f, 2.0f * p[DAP_SUNG_FMIN]), 4000.0f);
  p[DAP_SUNG_THRESHOLD] = dap_clamp(p[DAP_SUNG_THRESHOLD], 0.01f, 0.5f);
  p[DAP_SUNG_VOICING] = dap_clamp(p[DAP_SUNG_VOICING], 0.0f, 1.0f);
  p[DAP_SUNG_FLOOR] = dap_clamp(p[DAP_SUNG_FLOOR], -120.0f, 0.0f);
  p[DAP_SUNG_HOP] = dap_clamp(p[DAP_SUNG_HOP], 0.005f, 0.05f);
  p[DAP_SUNG_SMOOTHING] = dap_clamp(p[DAP_SUNG_SMOOTHING], 0.0f, 0.5f);
  p[DAP_SUNG_BAND] = dap_clamp(p[DAP_SUNG_BAND], 10.0f, 50.0f);
  p[DAP_SUNG_MIN_DURATION] = dap_clamp(p[DAP_SUNG_MIN_DURATION], 0.02f, 2.0f);
  p[DAP_SUNG_TUNING] = dap_clamp(p[DAP_SUNG_TUNING], 400.0f, 480.0f);
}

/* ---- The accumulator over frames (pure; no audio) ---- */

typedef struct {
  int midi;
  uint32_t first, last, frames; /* frame indices and the count of counted frames */
  double cents, confidence;     /* sums over the counted frames */
} dap_sung_run;

typedef struct {
  float fmin, fmax, voicing, band, tuning; /* band in semitones */
  uint32_t half, min_frames;
  double t0, dt;                  /* time of frame 0 and the frame spacing, s */
  float pitch[DAP_SUNG_RING];     /* semitones; NaN when unvoiced */
  float confidence[DAP_SUNG_RING];
  uint32_t frames, labeled;       /* frames received; frames labeled (the oldest unlabeled one) */
  dap_sung_run run, held;         /* the open run; the last accepted note, not yet emitted */
  int has_run, has_held;
} dap_sung_track;

/* p: clamped parameters (dap_sung_clamp); dt: seconds between frames; t0: time of frame 0. */
DAP_INLINE void dap_sung_track_init(dap_sung_track *t, const float *p, double t0, double dt) {
  t->fmin = p[DAP_SUNG_FMIN], t->fmax = p[DAP_SUNG_FMAX], t->voicing = p[DAP_SUNG_VOICING];
  t->band = 0.01f * p[DAP_SUNG_BAND], t->tuning = p[DAP_SUNG_TUNING];
  double span = p[DAP_SUNG_SMOOTHING] / dt;
  int half = (int)floor((span - 1.0) * 0.5 + 0.5);
  t->half = half < 0 ? 0u : half > (int)DAP_SUNG_HALF_MAX ? DAP_SUNG_HALF_MAX : (uint32_t)half;
  double frames = floor(p[DAP_SUNG_MIN_DURATION] / dt + 0.5);
  t->min_frames = frames < 1.0 ? 1u : (uint32_t)frames;
  t->t0 = t0, t->dt = dt;
  t->frames = t->labeled = 0;
  t->has_run = t->has_held = 0;
}

/* Writes a note row: midi, start, end, cents, confidence, voiced seconds. */
DAP_INLINE void dap_sung_row(const dap_sung_track *t, const dap_sung_run *r, double *out) {
  out[0] = r->midi;
  out[1] = t->t0 + r->first * t->dt;
  out[2] = t->t0 + r->last * t->dt;
  out[3] = r->cents / r->frames;
  out[4] = r->confidence / r->frames;
  out[5] = r->frames * t->dt;
}

DAP_INLINE void dap_sung_merge(dap_sung_run *into, const dap_sung_run *r) {
  into->last = r->last;
  into->frames += r->frames;
  into->cents += r->cents;
  into->confidence += r->confidence;
}

/* Closes the open run: accepted, it merges into the held note of the same pitch or replaces the held note, which is
   then emitted to `out`. Returns the rows written (0 or 1). */
DAP_INLINE uint32_t dap_sung_close(dap_sung_track *t, double *out) {
  uint32_t rows = 0;
  if (!t->has_run) return 0;
  t->has_run = 0;
  if (t->run.frames < t->min_frames) return 0;
  if (t->has_held && t->held.midi == t->run.midi) {
    dap_sung_merge(&t->held, &t->run);
    return 0;
  }
  if (t->has_held) dap_sung_row(t, &t->held, out), rows = 1;
  t->held = t->run;
  t->has_held = 1;
  return rows;
}

/* Labels frame k from the frames within half a span of it that exist: returns the MIDI note it counts for, or -1. */
static int dap_sung_label(const dap_sung_track *t, uint32_t k) {
  const uint32_t mask = DAP_SUNG_RING - 1;
  float m = t->pitch[k & mask];
  if (m != m) return -1;
  uint32_t lo = k >= t->half ? k - t->half : 0, hi = k + t->half < t->frames ? k + t->half : t->frames - 1, c = 0;
  float w[2 * DAP_SUNG_HALF_MAX + 1];
  for (uint32_t j = lo; j <= hi; j++) {
    float v = t->pitch[j & mask];
    if (v != v) continue;
    uint32_t i = c++;
    for (; i > 0 && w[i - 1] > v; i--) w[i] = w[i - 1];
    w[i] = v;
  }
  float median = c & 1 ? w[c / 2] : 0.5f * (w[c / 2 - 1] + w[c / 2]);
  if (fabsf(m - median) > DAP_SUNG_TRIM) return -1;
  float sum = 0.0f;
  uint32_t inliers = 0;
  for (uint32_t i = 0; i < c; i++)
    if (fabsf(w[i] - median) <= DAP_SUNG_TRIM) sum += w[i], inliers++;
  if (inliers < t->half + 1) return -1;
  float s = sum / (float)inliers, n = floorf(s + 0.5f);
  return fabsf(s - n) <= t->band ? (int)n : -1;
}

/* Labels the oldest unlabeled frame and adds it to the runs; returns the rows written to `out` (0 or 1). */
DAP_INLINE uint32_t dap_sung_step(dap_sung_track *t, double *out) {
  uint32_t k = t->labeled++, rows = 0;
  int midi = dap_sung_label(t, k);
  if (midi < 0) return 0;
  if (!t->has_run || t->run.midi != midi) {
    rows = dap_sung_close(t, out);
    t->run.midi = midi, t->run.first = k, t->run.frames = 0;
    t->run.cents = t->run.confidence = 0.0;
    t->has_run = 1;
  }
  const uint32_t mask = DAP_SUNG_RING - 1;
  t->run.last = k;
  t->run.frames++;
  t->run.cents += 100.0 * (t->pitch[k & mask] - (float)midi);
  t->run.confidence += t->confidence[k & mask];
  return rows;
}

/* Adds one frame (frequency in Hz, 0 or NaN when the tracker found none; confidence in [0, 1]). Labels the frame half
   a span back, whose window is now complete. Returns the rows written to `out` (0 or 1). */
DAP_INLINE uint32_t dap_sung_track_frame(dap_sung_track *t, float hz, float confidence, double *out) {
  const uint32_t mask = DAP_SUNG_RING - 1;
  int voiced = hz >= t->fmin && hz <= t->fmax && confidence >= t->voicing;
  t->pitch[t->frames & mask] = voiced ? 69.0f + 12.0f * log2f(hz / t->tuning) : NAN;
  t->confidence[t->frames & mask] = confidence;
  t->frames++;
  return t->frames > t->half ? dap_sung_step(t, out) : 0;
}

/* Writes the notes so far that are not yet emitted, for display: the held note and the open run when it is already
   long enough (merged when they are the same note). Changes nothing. Returns the rows written (0 to 2). */
DAP_INLINE uint32_t dap_sung_track_current(const dap_sung_track *t, double *out) {
  uint32_t rows = 0;
  int run = t->has_run && t->run.frames >= t->min_frames;
  if (t->has_held) {
    dap_sung_run h = t->held;
    if (run && t->run.midi == h.midi) dap_sung_merge(&h, &t->run), run = 0;
    dap_sung_row(t, &h, out), rows++;
  }
  if (run) dap_sung_row(t, &t->run, out + DAP_SUNG_ROW * rows), rows++;
  return rows;
}

/* Ends the gesture: labels the last frames over the frames that exist, closes the run and emits every remaining note,
   then starts over. Returns the rows written (at most half + 2). */
DAP_INLINE uint32_t dap_sung_track_finish(dap_sung_track *t, double *out) {
  uint32_t rows = 0;
  while (t->labeled < t->frames) rows += dap_sung_step(t, out + DAP_SUNG_ROW * rows);
  rows += dap_sung_close(t, out + DAP_SUNG_ROW * rows);
  if (t->has_held) dap_sung_row(t, &t->held, out + DAP_SUNG_ROW * rows), rows++;
  t->frames = t->labeled = 0;
  t->has_run = t->has_held = 0;
  return rows;
}

/* ---- The YIN front end ---- */

typedef struct {
  dap_yin yin;
  dap_sung_track track;
  float p[DAP_SUNG_PARAMS]; /* clamped */
  float floor;              /* mean square of the floor */
  uint32_t due;             /* samples until the next analysis */
} dap_sung_notes;

/* Window length for fmin at sample_rate: the power of two at or above 40 ms and two periods of fmin. */
DAP_INLINE uint32_t dap_sung_notes_size(float sample_rate, float fmin) {
  float a = 0.04f * sample_rate, b = 2.0f * sample_rate / dap_clamp(fmin, 40.0f, 800.0f);
  return dap_pow2((uint32_t)ceilf(a > b ? a : b));
}

/* p: parameters, clamped in place; memory: dap_yin_bytes(n) bytes for n = dap_sung_notes_size(sample_rate, p[FMIN]),
   16-byte aligned. Returns 0 or -1. */
DAP_INLINE int dap_sung_notes_init(dap_sung_notes *s, float sample_rate, float *p, void *memory) {
  dap_sung_clamp(p);
  uint32_t n = dap_sung_notes_size(sample_rate, p[DAP_SUNG_FMIN]);
  if (dap_yin_init(&s->yin, sample_rate, n, memory)) return -1;
  dap_yin_set(&s->yin, DAP_YIN_FMIN, p[DAP_SUNG_FMIN]);
  dap_yin_set(&s->yin, DAP_YIN_FMAX, p[DAP_SUNG_FMAX]);
  dap_yin_set(&s->yin, DAP_YIN_THRESHOLD, p[DAP_SUNG_THRESHOLD]);
  dap_yin_set(&s->yin, DAP_YIN_HOP, p[DAP_SUNG_HOP]);
  for (int i = 0; i < DAP_SUNG_PARAMS; i++) s->p[i] = p[i];
  s->floor = expf(0.2302585093f * p[DAP_SUNG_FLOOR]);
  s->due = n;
  dap_sung_track_init(&s->track, p, 0.5 * n / sample_rate, (double)s->yin.hop / sample_rate);
  return 0;
}

/* Ends the gesture (dap_sung_track_finish) and starts the next one with the same parameters. */
DAP_INLINE uint32_t dap_sung_notes_finish(dap_sung_notes *s, double *out) {
  uint32_t rows = dap_sung_track_finish(&s->track, out);
  dap_yin_reset(&s->yin);
  s->due = s->yin.n;
  return rows;
}

/* Feeds `frames` samples; analyzes every hop once the window is full. Returns the rows written to `out`, at most one
   per analysis. */
DAP_INLINE uint32_t dap_sung_notes_push(dap_sung_notes *s, const float *in, uint32_t frames, double *out) {
  dap_yin *y = &s->yin;
  uint32_t rows = 0;
  for (uint32_t i = 0; i < frames;) {
    uint32_t run = frames - i < s->due ? frames - i : s->due;
    for (uint32_t left = run; left;) {
      uint32_t part = y->n - y->write < left ? y->n - y->write : left;
      memcpy(y->ring + y->write, in + i, part * sizeof(float));
      y->write = (y->write + part) & (y->n - 1);
      i += part, left -= part;
    }
    s->due -= run;
    if (s->due) continue;
    s->due = y->hop;
    dap_yin_analyze(y);
    float level = (float)(y->energy[y->n] / y->n);
    float hz = level >= s->floor ? y->frequency : 0.0f;
    rows += dap_sung_track_frame(&s->track, hz, y->confidence, out + DAP_SUNG_ROW * rows);
  }
  return rows;
}

#endif
