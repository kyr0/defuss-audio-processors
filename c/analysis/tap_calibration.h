/* Per-clip passes of the tap detector's calibration, derived from defuss-drum-machine's src/tapping/calibration.ts
   (measureRoom and observe; AGPL-3.0-only there, relicensed by its author to GPL-3.0-or-later for this port,
   plans/2026-12-04_23-09_tapping.md decision 1). Both read the features of c/analysis/tap_spectrum.h; the statistics
   over a whole calibration (quantiles, template coherence, thresholds) stay with the caller, src/analysis/tapping.ts.

   Room tone (dap_tap_room_row): per hop whose window is full (end >= n), the band levels in dB, the four 1 ms
   energies and the clip count; the caller's floor is the median level per band, its spread (90th percentile - median)
   / 1.282 within [1.25, 18] dB, its fast floor the 80th percentile of the energies.

   One example tap (dap_tap_observer): the hop with the most band power (the first of equals) is the tap; the per-band
   maxima of the levels within 14 ms of it form its peak spectrum, whose signature (tap_detector.h) and excess over the
   room give the template, the SNR per band and the level. A clip with more than max(2, 0.0002 length) clipped samples,
   no complete hop, a best excess below 10 dB or an infinite power gives no observation.

   Why streaming: the original keeps every hop of a clip and searches them afterwards. The tap and its body lie within
   14 ms, 3.5 hops, so a ring of the last 8 hops and a running maximum give the same peak spectrum in constant memory,
   which a Wasm module needs, since it allocates only when it starts; a clip may be any length.

   VERIFIED: per tests/analysis/tapping.test.ts, against the original's 25 learned profiles in
   tests/fixtures/analysis/tapping/reference.json, floors, spreads and levels within 1e-4 dB, template components
   within 1e-5 (measured 1.2e-6 relative), fast floors bit for bit, roll models and counts exact. Skipping the ring's
   earlier hops when a new best arrives fails that comparison. The same tests reject a silent, a clipped and a too
   short room recording, and silent, clipped, inconsistent and too few example taps, with the original's messages. */
#ifndef DAP_TAP_CALIBRATION_H
#define DAP_TAP_CALIBRATION_H

#include "tap_detector.h"

#define DAP_TAP_ROOM_ROW (DAP_TAP_BANDS + 5) /* levels, 4 energies, clip count */
#define DAP_TAP_RECENT 8                     /* hops kept for the body before a new best: 14 ms < 8 hops */

/* Writes a room row for the hop of features `f`; returns 0 for a hop whose window is not yet full. */
DAP_INLINE int dap_tap_room_row(double end, uint32_t size, const float *f, double *row) {
  if (end < size) return 0;
  for (int b = 0; b < DAP_TAP_BANDS; b++) row[b] = dap_tap_db(f[b]);
  for (int j = 0; j < 5; j++) row[DAP_TAP_BANDS + j] = f[DAP_TAP_BANDS + j];
  return 1;
}

typedef struct {
  double floor_db[DAP_TAP_BANDS], spread_db[DAP_TAP_BANDS];
  double reach; /* 14 ms in samples */
  uint32_t records;
  double clipped;
  double best_t, best_power, peak_db[DAP_TAP_BANDS];
  double recent_t[DAP_TAP_RECENT], recent_db[DAP_TAP_RECENT][DAP_TAP_BANDS];
} dap_tap_observer;

/* A fresh observation against the room's floor and spread (dB per band). */
DAP_INLINE void dap_tap_observer_start(dap_tap_observer *o, const double *floor_db, const double *spread_db, uint32_t rate) {
  for (int b = 0; b < DAP_TAP_BANDS; b++) o->floor_db[b] = floor_db[b], o->spread_db[b] = spread_db[b];
  o->reach = 0.014 * rate;
  o->records = 0;
  o->clipped = 0;
}

/* Takes the features `f` of the hop that ends at `end`. */
DAP_INLINE void dap_tap_observer_update(dap_tap_observer *o, double end, const float *f) {
  double db[DAP_TAP_BANDS], power = 0;
  for (int b = 0; b < DAP_TAP_BANDS; b++) {
    db[b] = dap_tap_db(f[b]);
    power += f[b];
  }
  o->clipped += f[DAP_TAP_BANDS + 4];
  if (o->records == 0 || power > o->best_power) {
    o->best_t = end;
    o->best_power = power;
    for (int b = 0; b < DAP_TAP_BANDS; b++) o->peak_db[b] = db[b];
    uint32_t kept = o->records < DAP_TAP_RECENT ? o->records : DAP_TAP_RECENT;
    for (uint32_t i = 0; i < kept; i++) {
      uint32_t r = (o->records - 1 - i) % DAP_TAP_RECENT;
      if (fabs(o->recent_t[r] - end) <= o->reach)
        for (int b = 0; b < DAP_TAP_BANDS; b++) o->peak_db[b] = o->recent_db[r][b] > o->peak_db[b] ? o->recent_db[r][b] : o->peak_db[b];
    }
  } else if (fabs(end - o->best_t) <= o->reach) {
    for (int b = 0; b < DAP_TAP_BANDS; b++) o->peak_db[b] = db[b] > o->peak_db[b] ? db[b] : o->peak_db[b];
  }
  uint32_t slot = o->records % DAP_TAP_RECENT;
  o->recent_t[slot] = end;
  for (int b = 0; b < DAP_TAP_BANDS; b++) o->recent_db[slot][b] = db[b];
  o->records++;
}

/* Ends the observation of a clip of `length` samples. Returns 1 and writes the signature, the excess per band (dB, at
   least 0) and the level of the tap's hop (dB) when the clip holds a clear unclipped tap; else 0. */
DAP_INLINE int dap_tap_observer_finish(const dap_tap_observer *o, uint32_t length, double *shape, double *snr, double *level) {
  double limit = 0.0002 * length > 2 ? 0.0002 * length : 2, best = 0;
  if (!o->records || o->clipped > limit) return 0;
  for (int b = 0; b < DAP_TAP_BANDS; b++) {
    double excess = o->peak_db[b] - o->floor_db[b] - o->spread_db[b];
    snr[b] = excess > 0 ? excess : 0;
    best = snr[b] > best ? snr[b] : best;
  }
  if (best < 10 || !isfinite(o->best_power)) return 0;
  dap_tap_signature(o->peak_db, o->floor_db, shape);
  *level = dap_tap_db(o->best_power);
  return 1;
}

#endif
