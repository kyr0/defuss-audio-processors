/* Tap detection module: one tap analyzer at one sample rate (c/analysis/tap_spectrum.h, tap_detector.h and
   tap_calibration.h) with an input buffer, a profile buffer and an output buffer at addresses that never move. It is a
   tool, not a processor (it turns audio into events, not into audio), so it skips the processor ABI and shares only
   module.h, like the FFT module. One instance serves one stream at a time: tapping_start begins it, and the export
   that feeds it picks what it computes, taps, features, room rows or one example tap. src/analysis/tapping.ts
   drives it.

   Profile buffer, doubles: [0..6] floor dB, [7..13] spread dB, [14] fast floor, [15] trained (0 or 1), [16..22] band
   SNR dB, [23] similarity floor, [24] minimum SNR dB, [25] soft level dB, [26] firm level dB, [27] templates,
   [28] distractors, then 32 templates and 32 distractors of 7 doubles each. Compiled with c/pffft/pffft.c.
   VERIFIED: tests/analysis/tapping.test.ts drives every export, and tests/runtime.test.ts checks that the module
   imports nothing. */
#include "../../c/analysis/tap_calibration.h"
#include "../module.h"

#define BLOCK 4096u
#define PROFILE_DOUBLES (29u + 2u * DAP_TAP_TEMPLATES * DAP_TAP_BANDS)
#define TAP_DOUBLES 6u
#define FEATURE_ROW (1u + DAP_TAP_FEATURES)              /* end, then the features */
#define ROWS (BLOCK / (DAP_TAP_MIN_RATE / 250u) + 1u)    /* hops a full input buffer can complete */

static dap_tap_spectrum spectrum;
static dap_tap_detector detector;
static dap_tap_observer observer;
static float *input_buf;
static double *profile_buf, *output_buf;
static uint32_t rate;

/* rate: 16,000-96,000 Hz. Returns a DAP_* status. */
DAP_EXPORT(tapping_init) int tapping_init(uint32_t sample_rate) {
  if (rate) return DAP_E_AGAIN;
  size_t bytes = dap_tap_spectrum_bytes(sample_rate);
  if (!bytes) return DAP_E_ARGS;
  dap_heap = (uintptr_t)&__heap_base;
  void *memory = dap_alloc(bytes);
  if (!memory || !(input_buf = dap_alloc(BLOCK * sizeof(float))) || !(profile_buf = dap_alloc(PROFILE_DOUBLES * sizeof(double))) ||
      !(output_buf = dap_alloc(ROWS * FEATURE_ROW * sizeof(double))))
    return DAP_E_MEMORY;
  if (dap_tap_spectrum_init(&spectrum, sample_rate, memory)) return DAP_E_ARGS;
  rate = sample_rate;
  return DAP_OK;
}

DAP_EXPORT(tapping_input) float *tapping_input(void) { return input_buf; }
DAP_EXPORT(tapping_profile) double *tapping_profile(void) { return profile_buf; }
DAP_EXPORT(tapping_output) double *tapping_output(void) { return output_buf; }
DAP_EXPORT(tapping_block) uint32_t tapping_block(void) { return BLOCK; }
DAP_EXPORT(tapping_size) uint32_t tapping_size(void) { return spectrum.n; }
DAP_EXPORT(tapping_hop) uint32_t tapping_hop(void) { return spectrum.hop; }

/* The index of the first sample of input[0..n) that is not finite, or n. The first pass ORs an integer test over all
   samples, which the compiler vectorizes; only a block with a bad sample is searched. */
DAP_EXPORT(tapping_finite) uint32_t tapping_finite(uint32_t n) {
  const uint32_t *bits = (const uint32_t *)input_buf;
  uint32_t bad = 0;
  if (n > BLOCK) n = BLOCK;
  for (uint32_t i = 0; i < n; i++) bad |= (bits[i] & 0x7f800000u) == 0x7f800000u;
  if (bad)
    for (uint32_t i = 0; i < n; i++)
      if ((bits[i] & 0x7f800000u) == 0x7f800000u) return i;
  return n;
}

/* Starts a stream: a fresh spectrum, and for detection a fresh detector with the profile buffer's profile. */
DAP_EXPORT(tapping_start) void tapping_start(void) {
  if (!rate) return;
  const double *b = profile_buf;
  dap_tap_profile p;
  for (int k = 0; k < DAP_TAP_BANDS; k++) {
    p.floor_db[k] = b[k];
    p.spread_db[k] = b[7 + k];
    p.band_snr_db[k] = b[16 + k];
  }
  p.fast_floor = b[14];
  p.trained = b[15] != 0;
  p.similarity_floor = b[23], p.min_snr_db = b[24], p.soft_db = b[25], p.firm_db = b[26];
  p.templates = b[27] >= 0 && b[27] <= DAP_TAP_TEMPLATES ? (uint32_t)b[27] : 0;
  p.distractors = b[28] >= 0 && b[28] <= DAP_TAP_TEMPLATES ? (uint32_t)b[28] : 0;
  for (uint32_t t = 0; t < DAP_TAP_TEMPLATES; t++)
    for (int k = 0; k < DAP_TAP_BANDS; k++) {
      p.template_shape[t][k] = b[29 + t * DAP_TAP_BANDS + k];
      p.distractor_shape[t][k] = b[29 + (DAP_TAP_TEMPLATES + t) * DAP_TAP_BANDS + k];
    }
  dap_tap_spectrum_reset(&spectrum);
  dap_tap_detector_init(&detector, &p, rate);
  dap_tap_observer_start(&observer, p.floor_db, p.spread_db, rate);
}

enum { DETECT, FEATURES, ROOM, OBSERVE };

/* Feeds input[0..n) and hands every completed hop to the mode's consumer; returns the rows it wrote. One loop for all
   modes keeps a single copy of the inlined per-sample code and analysis in the module. */
static uint32_t feed(uint32_t n, int mode) {
  uint32_t rows = 0;
  if (!rate) return 0;
  if (n > BLOCK) n = BLOCK;
  for (uint32_t i = 0; i < n;) {
    i += dap_tap_spectrum_write(&spectrum, input_buf + i, n - i);
    if (spectrum.fill) continue;
    if (mode == DETECT) {
      dap_tap tap;
      if (dap_tap_detector_update(&detector, spectrum.end, spectrum.features, &tap)) {
        double *o = output_buf + TAP_DOUBLES * rows++;
        o[0] = tap.frame, o[1] = tap.reported_frame, o[2] = tap.velocity;
        o[3] = tap.snr_db, o[4] = tap.similarity, o[5] = tap.low_high_db;
      }
    } else if (mode == FEATURES) {
      double *o = output_buf + FEATURE_ROW * rows++;
      o[0] = spectrum.end;
      for (uint32_t j = 0; j < DAP_TAP_FEATURES; j++) o[1 + j] = spectrum.features[j];
    } else if (mode == ROOM) {
      rows += dap_tap_room_row(spectrum.end, spectrum.n, spectrum.features, output_buf + DAP_TAP_ROOM_ROW * rows);
    } else {
      dap_tap_observer_update(&observer, spectrum.end, spectrum.features);
    }
  }
  return rows;
}

/* Detection: feeds input[0..n) and writes each tap it completes to the output buffer as frame, reported frame,
   velocity, SNR dB, similarity (NaN untrained) and low/high dB; returns the number of taps. */
DAP_EXPORT(tapping_detect) uint32_t tapping_detect(uint32_t n) { return feed(n, DETECT); }

/* Features: feeds input[0..n) and writes a row per completed hop: its end, then its 13 features (tap_spectrum.h);
   returns the number of rows. */
DAP_EXPORT(tapping_features) uint32_t tapping_features(uint32_t n) { return feed(n, FEATURES); }

/* Room tone: feeds input[0..n) and writes a room row (tap_calibration.h) per completed hop with a full window;
   returns the number of rows. */
DAP_EXPORT(tapping_room) uint32_t tapping_room(uint32_t n) { return feed(n, ROOM); }

/* One example tap: feeds input[0..n) to the observation that tapping_start began. */
DAP_EXPORT(tapping_observe) void tapping_observe(uint32_t n) { feed(n, OBSERVE); }

/* Ends the observation of a clip of `length` samples: returns 1 and writes the signature (7), the excess per band (7)
   and the level to the output buffer, or returns 0 when the clip holds no clear unclipped tap. */
DAP_EXPORT(tapping_observation) int tapping_observation(uint32_t length) {
  if (!rate) return 0;
  return dap_tap_observer_finish(&observer, length, output_buf, output_buf + DAP_TAP_BANDS, output_buf + 2 * DAP_TAP_BANDS);
}
