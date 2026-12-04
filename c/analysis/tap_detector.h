/* Tap detector: finds the contacts of a finger or a stick on a table in a mono microphone signal and dates each one to
   about 1 ms, derived from defuss-drum-machine's tapping code (src/tapping/detector.ts and calibration.ts; AGPL-3.0-only
   there, relicensed by its author to GPL-3.0-or-later for this port, plans/2026-12-04_23-09_tapping.md decision 1). Its
   rules, constants and arithmetic are the original's, in double precision, operation for operation; only the band
   powers it reads (c/analysis/tap_spectrum.h) come from another FFT.

   Per hop of features (tap_spectrum.h) it works on band levels L = 10 log10(max(power, 1e-14)) dB against a profile
   (a calibrated floor F and spread s per band, measured on room tone; optionally templates and thresholds learned
   from example taps):
   - Candidate. Per band, excess max(0, L - F - s) and growth max(0, L - max(F, L two hops ago)); the smaller of the
     two times the band's weight (trained: 0.65 + 0.35 clamp(band SNR / 18 dB, 0, 1); room only: 1 for the three low
     bands, 0.86 above) is its evidence, and novelty = (largest + 0.5 second largest) / 1.5. A candidate opens when
     novelty >= 4 dB, the largest excess reaches 7 dB and 55 ms passed since the last tap. This is positive spectral
     change (Böck and Widmer, SuperFlux, DAFx 2013) against an explicitly measured floor (adaptive whitening, Stowell
     and Plumbley, ICMC 2007), pooled over the two strongest bands so that one strong band can still propose a tap.
   - Identity. Over half a window plus 8 ms after the candidate, the per-band maxima of L form the peak spectrum. Its
     largest excess is the tap's SNR, and its signature, the unit vector of max(0, P - F)^0.33 per band (P, F as
     powers), is compared by dot product with the learned tap templates and with the unwanted-sound templates when
     there are any (Stefanakis, Mastorakis and Mouchtaris, ICMC/SMC 2014: learn the struck object's resonances from
     training sounds). A trained profile needs SNR >= its minimum, similarity >= its floor and, when the best unwanted
     template reaches 0.9, a margin of 0.008 above it; a room-only profile needs SNR >= 13 dB.
   - Time. Four time-domain energies per hop (1 ms at 4 ms hops) go into a ring of 256. The search runs from the latest
     of 0, 50 ms after the last tap and 0.72 windows before the candidate, to the earlier of the closing hop and 17 ms
     after the candidate. The tap's frame is the first slice there at or above max(3.1 ambient, 0.009 peak) that is
     twice that or is followed by another above it; ambient is the largest of the calibrated fast floor, the 60th
     percentile of the 45 ms before the search and 1e-14. A peak below 3.6 ambient rejects the candidate, and so does
     a frame less than 55 ms after the last tap's.
   - Adaptation. When no candidate is open, more than 200 ms passed since the last tap, novelty < 2.8 dB and the largest
     excess < 9 dB, each floor moves by 0.0015 times its distance to the level, that distance clamped to 3 dB either
     way, and stays within 8 dB of the calibrated floor.
   Each tap reports its frame (the attack), the frame of the decision (the hop that closed the candidate), a MIDI
   velocity from its level between the learned soft and firm levels (room only: from its SNR), its SNR, its similarity
   and its low (< 200 Hz) to high band power ratio above the floor in dB.

   Why this design: a table rings after the contact, so a low-band level peak dates the ringing; on the original's first
   held-out strike it peaked 28 ms after the waveform mark (TAPPING.md). Novelty over all seven bands against a
   calibrated floor proposes taps of any color, the templates reject sounds unlike the user's taps, and backtracking on
   1 ms energies dates the contact. VERIFIED: per tests/fixtures/analysis/tapping/reference.json (the
   original's evaluation, which this port reproduces), it finds 397 of 400 composite contacts with 3 extras, against 259 with 99 for a
   low-band peak picker and 387 with 16 for the positive kurtosis change of Hanna and Robine (ICASSP 2009).

   The arithmetic stays in double, as in the original, because the decisions compare dB sums against fixed thresholds
   and the floors integrate steps of a few thousandths of a dB. log10 runs once per band per hop and pow only when a
   candidate closes. VERIFIED: a build whose dB levels skipped log10 (and so found no taps) ran x0.944 (Node 26.13.1)
   and x0.955 (Bun 1.4.3) of the time on the 16 composite takes (interleaved A/B, 2026-12-05): the log10 calls, which
   the original's decisions need, cost about 5%. Latency: a tap is reported when its candidate closes, half a window plus 8 ms after it opened; VERIFIED: the
   95th percentile from attack to report is 46 ms on the composite takes at 24 kHz (reference.json, p95DecisionMs).
   Memory: the struct itself (about 8 KiB with 32 + 32 templates); no allocation.

   VERIFIED: per tests/analysis/tapping.test.ts, on every recorded case of the original's evaluation and unit tests, 86
   tap lists with 1,817 taps, plus the original's example take with its saved profile, the frames, decision frames
   and velocities equal the original's; SNR, similarity and low/high ratio differ by at most 2.5e-6 dB, 2.3e-8 and
   3.6e-6 dB, which the FFT's rounding explains (tap_spectrum.h). Any split of the input into blocks gives the same
   taps. */
#ifndef DAP_TAP_DETECTOR_H
#define DAP_TAP_DETECTOR_H

#include "tap_spectrum.h"

#define DAP_TAP_TEMPLATES 32 /* at most, of each kind */
#define DAP_TAP_FAST 256     /* the ring of 1 ms energies */

/* A calibration as the original's profile JSON holds it; templates and thresholds count only when `trained`. */
typedef struct {
  double floor_db[DAP_TAP_BANDS], spread_db[DAP_TAP_BANDS], fast_floor;
  int trained;
  double band_snr_db[DAP_TAP_BANDS], similarity_floor, min_snr_db, soft_db, firm_db;
  uint32_t templates, distractors;
  double template_shape[DAP_TAP_TEMPLATES][DAP_TAP_BANDS], distractor_shape[DAP_TAP_TEMPLATES][DAP_TAP_BANDS];
} dap_tap_profile;

typedef struct {
  double frame;          /* the attack, in samples since the stream start */
  double reported_frame; /* the end of the hop that decided it */
  double velocity;       /* 1-127 */
  double snr_db;
  double similarity;     /* best template affinity; NaN for a room-only profile */
  double low_high_db;    /* power below 200 Hz over power above, above the floor, dB */
} dap_tap;

typedef struct {
  dap_tap_profile profile;
  double weight[DAP_TAP_BANDS];
  double floor[DAP_TAP_BANDS];      /* the working floor, adapted in quiet hops */
  double history[2][DAP_TAP_BANDS]; /* the levels of the last two hops; history[older] is two hops back */
  uint32_t older;
  double last_hit;                  /* frame of the last tap; -inf before the first */
  int pending;
  double pending_start, pending_level, pending_db[DAP_TAP_BANDS];
  double fast_time[DAP_TAP_FAST], fast_power[DAP_TAP_FAST];
  uint32_t count;
  double rate, hop, size;
} dap_tap_detector;

/* 10 log10(max(power, 1e-14)): a band level in dB. */
DAP_INLINE double dap_tap_db(double power) { return 10 * log10(power > 1e-14 ? power : 1e-14); }
/* 10^(db / 10). */
DAP_INLINE double dap_tap_power(double db) { return pow(10.0, db / 10); }
/* min(hi, max(lo, x)), as the original's clamp. */
DAP_INLINE double dap_tap_clamp(double x, double lo, double hi) {
  double y = x > lo ? x : lo;
  return y < hi ? y : hi;
}

/* sqrt(sum v^2) as V8 computes Math.hypot: scaled by the largest magnitude, Kahan-compensated, 0 when all are 0. */
DAP_INLINE double dap_tap_hypot(const double *v, uint32_t count) {
  double max = 0, sum = 0, compensation = 0;
  for (uint32_t i = 0; i < count; i++) max = fabs(v[i]) > max ? fabs(v[i]) : max;
  if (max == 0) return 0;
  for (uint32_t i = 0; i < count; i++) {
    double x = fabs(v[i]) / max, summand = x * x - compensation, preliminary = sum + summand;
    compensation = (preliminary - sum) - summand;
    sum = preliminary;
  }
  return sqrt(sum) * max;
}

/* The signature of a peak spectrum over a floor (both dB): the unit vector of max(0, P - F)^0.33 per band. */
DAP_INLINE void dap_tap_signature(const double *peak_db, const double *floor_db, double *shape) {
  for (int b = 0; b < DAP_TAP_BANDS; b++) {
    double excess = dap_tap_power(peak_db[b]) - dap_tap_power(floor_db[b]);
    shape[b] = pow(excess > 0 ? excess : 0, 0.33);
  }
  double length = dap_tap_hypot(shape, DAP_TAP_BANDS);
  if (length == 0) length = 1;
  for (int b = 0; b < DAP_TAP_BANDS; b++) shape[b] /= length;
}

/* Dot product, summed from the first band up. */
DAP_INLINE double dap_tap_affinity(const double *a, const double *b) {
  double s = 0;
  for (int i = 0; i < DAP_TAP_BANDS; i++) s += a[i] * b[i];
  return s;
}

/* A fresh stream with profile `p` (copied): floors at the calibrated ones, no history of taps. */
DAP_INLINE void dap_tap_detector_init(dap_tap_detector *d, const dap_tap_profile *p, uint32_t rate) {
  d->profile = *p;
  d->rate = rate;
  d->hop = dap_tap_spectrum_hop(rate);
  d->size = dap_tap_spectrum_size(rate);
  for (int b = 0; b < DAP_TAP_BANDS; b++) {
    d->weight[b] = p->trained ? 0.65 + 0.35 * dap_tap_clamp(p->band_snr_db[b] / 18, 0, 1) : b < 3 ? 1 : 0.86;
    d->floor[b] = d->history[0][b] = d->history[1][b] = p->floor_db[b];
  }
  d->older = 0;
  d->last_hit = -INFINITY;
  d->pending = 0;
  d->count = 0;
}

/* The q quantile of v[0..count) (count >= 1), interpolated between order statistics as the original's quantile();
   sorts v (insertion sort: the background holds at most 256 values, about 45 in practice). */
DAP_INLINE double dap_tap_quantile(double *v, uint32_t count, double q) {
  for (uint32_t i = 1; i < count; i++) {
    double x = v[i];
    uint32_t j = i;
    for (; j > 0 && v[j - 1] > x; j--) v[j] = v[j - 1];
    v[j] = x;
  }
  double k = q * (count - 1);
  uint32_t i = (uint32_t)floor(k), up = i + 1 < count ? i + 1 : count - 1;
  return v[i] + (k - i) * (v[up] - v[i]);
}

/* The attack frame of a candidate opened at `start` and closed at `end`, or -1. */
DAP_INLINE double dap_tap_detector_attack(const dap_tap_detector *d, double start, double end) {
  double left = 0, right = end < start + d->rate * 0.017 ? end : start + d->rate * 0.017;
  if (d->last_hit + d->rate * 0.05 > left) left = d->last_hit + d->rate * 0.05;
  if (start - d->size * 0.72 > left) left = start - d->size * 0.72;
  double times[DAP_TAP_FAST], energy[DAP_TAP_FAST], background[DAP_TAP_FAST];
  uint32_t found = 0, quiet = 0;
  for (uint32_t i = d->count > DAP_TAP_FAST ? d->count - DAP_TAP_FAST : 0; i < d->count; i++) {
    double t = d->fast_time[i & (DAP_TAP_FAST - 1)], p = d->fast_power[i & (DAP_TAP_FAST - 1)];
    if (t >= left - 0.045 * d->rate && t < left) background[quiet++] = p;
    else if (t >= left && t <= right) times[found] = t, energy[found++] = p;
  }
  if (!found) return -1;
  double ambient = d->profile.fast_floor, peak = energy[0];
  double recent = quiet ? dap_tap_quantile(background, quiet, 0.6) : 0;
  if (recent > ambient) ambient = recent;
  if (1e-14 > ambient) ambient = 1e-14;
  for (uint32_t i = 1; i < found; i++) peak = energy[i] > peak ? energy[i] : peak;
  double threshold = ambient * 3.1 > peak * 0.009 ? ambient * 3.1 : peak * 0.009;
  if (peak < ambient * 3.6) return -1;
  for (uint32_t i = 0; i < found; i++)
    if (energy[i] >= threshold && (energy[i] >= 2 * threshold || (i + 1 < found ? energy[i + 1] : 0) >= threshold)) return times[i];
  return -1;
}

/* Feeds the features `f` of the hop that ends at frame `end` (tap_spectrum.h). Returns 1 and fills *tap when the hop
   closes a candidate that passes, else 0. */
DAP_INLINE int dap_tap_detector_update(dap_tap_detector *d, double end, const float *f, dap_tap *tap) {
  const dap_tap_profile *p = &d->profile;
  for (uint32_t q = 0; q < 4; q++) {
    uint32_t slot = d->count++ & (DAP_TAP_FAST - 1);
    d->fast_time[slot] = end - d->hop + ceil((q * d->hop) / 4);
    d->fast_power[slot] = f[DAP_TAP_BANDS + q];
  }
  double db[DAP_TAP_BANDS], snr_max = -INFINITY, first = 0, second = 0;
  double *prev = d->history[d->older];
  for (int b = 0; b < DAP_TAP_BANDS; b++) {
    db[b] = dap_tap_db(f[b]);
    double snr = db[b] - d->floor[b] - p->spread_db[b];
    double base = prev[b] > d->floor[b] ? prev[b] : d->floor[b];
    double growth = db[b] - base > 0 ? db[b] - base : 0, excess = snr > 0 ? snr : 0;
    double evidence = (excess < growth ? excess : growth) * d->weight[b];
    if (evidence > first) second = first, first = evidence;
    else if (evidence > second) second = evidence;
    if (snr > snr_max) snr_max = snr;
  }
  for (int b = 0; b < DAP_TAP_BANDS; b++) prev[b] = db[b];
  d->older ^= 1;
  double novelty = (first + 0.5 * second) / 1.5;
  if (!d->pending && end - d->last_hit >= 0.055 * d->rate && novelty >= 4.0 && snr_max >= 7) {
    d->pending = 1;
    d->pending_start = end;
    d->pending_level = -140;
    for (int b = 0; b < DAP_TAP_BANDS; b++) d->pending_db[b] = db[b];
  }
  if (!d->pending) {
    if (end - d->last_hit > 0.2 * d->rate && novelty < 2.8 && snr_max < 9)
      for (int b = 0; b < DAP_TAP_BANDS; b++)
        d->floor[b] = dap_tap_clamp(d->floor[b] + 0.0015 * dap_tap_clamp(db[b] - d->floor[b], -3, 3), p->floor_db[b] - 8, p->floor_db[b] + 8);
    return 0;
  }
  double total = 0;
  for (int b = 0; b < DAP_TAP_BANDS; b++) {
    if (db[b] > d->pending_db[b]) d->pending_db[b] = db[b];
    total += f[b];
  }
  double level = dap_tap_db(total);
  if (level > d->pending_level) d->pending_level = level;
  if (end - d->pending_start < d->size * 0.5 + 0.008 * d->rate) return 0;

  d->pending = 0;
  double peak_snr = -INFINITY, shape[DAP_TAP_BANDS], match = NAN, rival = 0;
  for (int b = 0; b < DAP_TAP_BANDS; b++) {
    double snr = d->pending_db[b] - d->floor[b] - p->spread_db[b];
    if (snr > peak_snr) peak_snr = snr;
  }
  dap_tap_signature(d->pending_db, d->floor, shape);
  if (p->trained) {
    match = -INFINITY;
    for (uint32_t t = 0; t < p->templates; t++) {
      double a = dap_tap_affinity(shape, p->template_shape[t]);
      if (a > match) match = a;
    }
    for (uint32_t t = 0; t < p->distractors; t++) {
      double a = dap_tap_affinity(shape, p->distractor_shape[t]);
      if (a > rival) rival = a;
    }
  }
  double frame = dap_tap_detector_attack(d, d->pending_start, end);
  if (!(frame >= 0 && frame - d->last_hit >= 0.055 * d->rate && peak_snr >= (p->trained ? p->min_snr_db : 13) &&
        (!p->trained || (match >= p->similarity_floor && (rival < 0.9 || match > rival + 0.008)))))
    return 0;
  double low = 0, high = 0;
  for (int b = 0; b < DAP_TAP_BANDS; b++) {
    double power = dap_tap_power(d->pending_db[b]) - dap_tap_power(d->floor[b]);
    power = power > 0 ? power : 0;
    if (b < 3) low += power;
    else high += power;
  }
  double scaled = p->trained ? dap_tap_clamp((d->pending_level - p->soft_db) / (p->firm_db - p->soft_db), -0.45, 1.35)
                             : dap_tap_clamp((peak_snr - 12) / 32, 0, 1);
  tap->frame = frame;
  tap->reported_frame = end;
  tap->velocity = round(dap_tap_clamp(52 + 55 * scaled, 1, 127));
  tap->snr_db = peak_snr;
  tap->similarity = match;
  tap->low_high_db = dap_tap_db(low) - dap_tap_db(high);
  d->last_hit = frame;
  return 1;
}

#endif
