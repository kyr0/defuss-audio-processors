/* Loudness meter in 'EBU Mode' (EBU R 128; EBU Tech 3341 V4 and Tech 3342 V4, November 2023; ITU-R BS.1770-4,
   10/2015). Stereo in, seven held readings out:
     0 momentary loudness M (LUFS): the last 400 ms, ungated;
     1 short-term loudness S (LUFS): the last 3 s, ungated;
     2 integrated loudness I (LUFS): every 400 ms gating block since the reset, 75% overlap, gated at -70 LUFS absolute
       and 10 LU below the absolute-gated loudness (BS.1770-4 equations 4 to 7);
     3 loudness range LRA (LU): Tech 3342, the 95th minus the 10th percentile of the short-term values (one per 100 ms,
       complete 3 s windows only) gated at -70 LUFS absolute and 20 LU below their absolute-gated power mean, with the
       percentile ranks of Tech 3342's MATLAB code, round((n - 1) p / 100 + 1);
     4 maximum true peak (dBTP) of both channels since the reset (c/lib/true_peak.h, BS.1770-4 Annex 2; its
       interpolator lags 6 samples, so a step's reading covers the waveform up to 6 samples before the step's end);
     5 maximum momentary and 6 maximum short-term loudness since the reset (LUFS), which Tech 3341 section 2.1 asks an
       EBU Mode meter to display; they are tracked every 5 ms.
   Loudness is -0.691 + 10 log10(z_L + z_R), z the mean square of the K-weighted channel (c/lib/k_weighting.h), both
   channel weights 1. Readings below DAP_LOUDNESS_FLOOR (-120), silence included, read -120; the integrated loudness
   reads -120 until a gating block passes the gates, the loudness range 0 until a short-term value does.

   Timing. The readings change every 100 ms (step = round(sample_rate / 10) samples, counted from the stream start or
   the last reset) on the last sample of the step, and hold until the next step ends. A gating block is four steps,
   which is 400 ms within 2 samples at every rate (exact where sample_rate / 10 is whole). M and S read zeros before
   the reset as silence. Each step is split into 20 sub-blocks (5 ms) whose K-weighted energies sit in a 3 s ring; M
   and S are sums over the last 80 and 600 sub-blocks, so the maxima see windows that end every 5 ms: a 400 ms burst
   misses its best-aligned window by at most 2.5 ms, an under-read of at most 0.03 LU, where windows every 100 ms
   would miss by up to 50 ms (0.6 LU) and fail Tech 3341 cases 13 and 14. The window sums are kept running and
   recomputed from the ring at every step, so rounding cannot accumulate.

   Gating without a block list. A live meter must regate every stored block at each update (Tech 3341 section 2.3),
   and a block list grows without bound. Instead, each gated quantity keeps a histogram of 10,000 bins of 0.01 LU
   from -70 to +30 LUFS (louder values share the top bin), each bin holding its count and the exact sum of its
   blocks' powers. A gated mean is then exact except for the bin the relative threshold falls in, whose blocks lie
   within 0.01 LU of the threshold and are kept or dropped together by their mean; a percentile reads the mean
   loudness of its bin, exact when the bin holds one level and within 0.01 LU otherwise. Tech 3342 allows any
   implementation within its tolerance (+-1 LU); Tech 3341's +-0.1 LU leaves ten times the bin width.

   Parameter: running (0 stand-by, 1 running; default 1), Tech 3341 section 2.2's start/pause/continue: in stand-by no
   gating block or short-term value enters I and LRA; M, S, the maxima and the true peak go on. A reset clears all
   state and readings and restarts the 100 ms grid at its sample.
   VERIFIED: tests/analysis/loudness_meter.test.ts passes EBU Tech 3341 cases 1 to 5 and 9 to 23 and Tech 3342 cases 1
   to 4 within their tolerances (synthesized from their text; cases 6 to 8 of 3341 and 5 and 6 of 3342 need 5.0 audio or
   the EBU's recordings). Measured at 48 kHz: cases 1 to 5 read -22.99, -32.99, -23.01, -23.01, -22.98 LUFS (1 kHz
   reads 0.007 LU above 997 Hz); case 9's S and case 12's M stay at -22.99 and -22.96; the maxima of cases 10, 11, 13
   and 14 are within 0.007 LU, and case 13 shifted by the worst 2.5 ms reads -23.02 LUFS; Tech 3342 cases 1 to 4 read
   10.00, 5.00, 20.00 and 15.00 LU; case 1 reads -22.99 LUFS from 44.1 to 192 kHz. On noise in level steps with
   silence, M and S equal a double-precision BS.1770 reference that keeps every block within 3e-6 LU, I within 3e-7 LU
   and LRA (25.0 LU) within 0.0015 LU, the bin width at work. */
#ifndef DAP_LOUDNESS_METER_H
#define DAP_LOUDNESS_METER_H

#include <string.h>
#include "../lib/k_weighting.h"
#include "../lib/true_peak.h"

enum { DAP_LOUDNESS_METER_RUNNING, DAP_LOUDNESS_METER_PARAMS };
enum {
  DAP_LM_MOMENTARY, DAP_LM_SHORT_TERM, DAP_LM_INTEGRATED, DAP_LM_RANGE, DAP_LM_TRUE_PEAK, DAP_LM_MAX_MOMENTARY,
  DAP_LM_MAX_SHORT_TERM, DAP_LM_READINGS
};

#define DAP_LOUDNESS_FLOOR -120.0
#define DAP_LM_SUBS 20u   /* sub-blocks per 100 ms step */
#define DAP_LM_M_SUBS 80u /* 400 ms */
#define DAP_LM_S_SUBS 600u /* 3 s */
#define DAP_LM_BINS 10000u /* 0.01 LU from -70 LUFS */

/* A histogram of loudness values: per bin, the count and the sum of the powers; totals over all bins. */
typedef struct {
  uint32_t *count;
  double *power;
  uint32_t n, top; /* values; one past the highest bin in use */
  double sum;
} dap_lm_histogram;

typedef struct {
  dap_k_weighting kw;
  dap_kw_state ks[2];
  dap_true_peak tp[2];
  dap_lm_histogram blocks, short_terms;
  double ring[DAP_LM_S_SUBS]; /* K-weighted energy of the last 600 sub-blocks */
  double acc, msum, ssum, max_m, max_s;
  float peak;
  uint32_t step, phase, sub, sub_end, pos, steps, running;
  float reading[DAP_LM_READINGS];
} dap_loudness_meter;

/* Bytes of caller memory a meter needs (its two histograms). */
DAP_INLINE size_t dap_loudness_meter_bytes(void) { return 2u * DAP_LM_BINS * (sizeof(uint32_t) + sizeof(double)); }

DAP_INLINE double dap_lm_lufs(double power) { return DAP_KW_OFFSET + 10.0 * log10(power); }

DAP_INLINE float dap_lm_floor(double value) { return (float)(value > DAP_LOUDNESS_FLOOR ? value : DAP_LOUDNESS_FLOOR); }

DAP_INLINE void dap_lm_add(dap_lm_histogram *h, double power) {
  double lufs = dap_lm_lufs(power);
  if (!(lufs >= -70.0)) return;
  double k = floor((lufs + 70.0) * 100.0);
  uint32_t i = k < (double)(DAP_LM_BINS - 1) ? (uint32_t)k : DAP_LM_BINS - 1;
  h->count[i]++;
  h->power[i] += power;
  if (i >= h->top) h->top = i + 1;
  h->n++;
  h->sum += power;
}

/* First bin above `gate` (LUFS): the bin that holds the gate counts when its mean loudness is above the gate (or equal
   to it, with `inclusive`). Returns DAP_LM_BINS when no bin qualifies. */
DAP_INLINE uint32_t dap_lm_first(const dap_lm_histogram *h, double gate, int inclusive) {
  double k = floor((gate + 70.0) * 100.0);
  if (!(k >= 0.0)) return 0;
  uint32_t i = k < (double)(DAP_LM_BINS - 1) ? (uint32_t)k : DAP_LM_BINS - 1;
  if (h->count[i]) {
    double mean = dap_lm_lufs(h->power[i] / h->count[i]);
    if (inclusive ? mean >= gate : mean > gate) return i;
  }
  return i + 1;
}

/* BS.1770-4 equations 6 and 7 over the block histogram. */
DAP_INLINE double dap_lm_integrated(const dap_lm_histogram *h) {
  if (!h->n) return DAP_LOUDNESS_FLOOR;
  double sum = 0.0;
  uint32_t n = 0;
  for (uint32_t i = dap_lm_first(h, dap_lm_lufs(h->sum / h->n) - 10.0, 0); i < h->top; i++) {
    sum += h->power[i];
    n += h->count[i];
  }
  return n ? dap_lm_lufs(sum / n) : DAP_LOUDNESS_FLOOR;
}

/* Loudness of the value of rank `rank` (1-based) counted from bin `from` upward: its bin's mean loudness. */
DAP_INLINE double dap_lm_rank(const dap_lm_histogram *h, uint32_t from, uint32_t rank) {
  uint32_t seen = 0, i = from;
  for (; i + 1 < h->top; i++)
    if ((seen += h->count[i]) >= rank) break;
  return dap_lm_lufs(h->power[i] / h->count[i]);
}

/* EBU Tech 3342 over the short-term histogram. */
DAP_INLINE double dap_lm_range(const dap_lm_histogram *h) {
  if (!h->n) return 0.0;
  uint32_t from = dap_lm_first(h, dap_lm_lufs(h->sum / h->n) - 20.0, 1), n = 0;
  for (uint32_t i = from; i < h->top; i++) n += h->count[i];
  if (!n) return 0.0;
  uint32_t low = (uint32_t)floor((n - 1) * 0.10 + 1.5), high = (uint32_t)floor((n - 1) * 0.95 + 1.5);
  return dap_lm_rank(h, from, high) - dap_lm_rank(h, from, low);
}

DAP_INLINE void dap_loudness_meter_reset(dap_loudness_meter *m) {
  for (uint32_t c = 0; c < 2; c++) {
    dap_kw_reset(&m->ks[c]);
    dap_true_peak_reset(&m->tp[c]);
  }
  dap_lm_histogram *hs[2] = {&m->blocks, &m->short_terms};
  for (uint32_t k = 0; k < 2; k++) {
    memset(hs[k]->count, 0, DAP_LM_BINS * sizeof(uint32_t));
    memset(hs[k]->power, 0, DAP_LM_BINS * sizeof(double));
    hs[k]->n = hs[k]->top = 0;
    hs[k]->sum = 0.0;
  }
  memset(m->ring, 0, sizeof m->ring);
  m->acc = m->msum = m->ssum = m->max_m = m->max_s = 0.0;
  m->peak = 0.0f;
  m->phase = m->sub = m->pos = m->steps = 0;
  m->sub_end = m->step / DAP_LM_SUBS;
  for (uint32_t r = 0; r < DAP_LM_READINGS; r++) m->reading[r] = (float)DAP_LOUDNESS_FLOOR;
  m->reading[DAP_LM_RANGE] = 0.0f;
}

DAP_INLINE void dap_loudness_meter_set(dap_loudness_meter *m, uint32_t param, float value) {
  if (param == DAP_LOUDNESS_METER_RUNNING) m->running = dap_clamp(value, 0.0f, 1.0f) >= 0.5f;
}

/* memory: dap_loudness_meter_bytes() bytes, 8-byte aligned. */
DAP_INLINE void dap_loudness_meter_init(dap_loudness_meter *m, float sample_rate, void *memory) {
  char *p = (char *)memory;
  m->blocks.power = (double *)p;
  m->short_terms.power = (double *)(p + DAP_LM_BINS * sizeof(double));
  m->blocks.count = (uint32_t *)(p + 2u * DAP_LM_BINS * sizeof(double));
  m->short_terms.count = m->blocks.count + DAP_LM_BINS;
  dap_k_weighting_init(&m->kw, sample_rate);
  for (uint32_t c = 0; c < 2; c++) dap_true_peak_init(&m->tp[c], sample_rate);
  m->step = (uint32_t)(sample_rate / 10.0f + 0.5f);
  m->running = 1;
  dap_loudness_meter_reset(m);
}

/* Closes a 100 ms step: exact window sums, the gated histograms, then every reading. */
DAP_INLINE void dap_lm_end_step(dap_loudness_meter *m) {
  double msum = 0.0, ssum = 0.0;
  for (uint32_t k = 1; k <= DAP_LM_S_SUBS; k++) {
    double e = m->ring[(m->pos + DAP_LM_S_SUBS - k) % DAP_LM_S_SUBS];
    ssum += e;
    if (k == DAP_LM_M_SUBS) msum = ssum;
  }
  m->msum = msum;
  m->ssum = ssum;
  if (m->steps < 0xffffffffu) m->steps++;
  double pm = msum / (4.0 * m->step), ps = ssum / (30.0 * m->step);
  if (m->running && m->steps >= 4) dap_lm_add(&m->blocks, pm);
  if (m->running && m->steps >= 30) dap_lm_add(&m->short_terms, ps);
  m->reading[DAP_LM_MOMENTARY] = dap_lm_floor(dap_lm_lufs(pm));
  m->reading[DAP_LM_SHORT_TERM] = dap_lm_floor(dap_lm_lufs(ps));
  m->reading[DAP_LM_INTEGRATED] = dap_lm_floor(dap_lm_integrated(&m->blocks));
  m->reading[DAP_LM_RANGE] = (float)dap_lm_range(&m->short_terms);
  m->reading[DAP_LM_TRUE_PEAK] = dap_lm_floor(20.0 * log10(m->peak));
  m->reading[DAP_LM_MAX_MOMENTARY] = dap_lm_floor(dap_lm_lufs(m->max_m / (4.0 * m->step)));
  m->reading[DAP_LM_MAX_SHORT_TERM] = dap_lm_floor(dap_lm_lufs(m->max_s / (30.0 * m->step)));
}

/* Closes a 5 ms sub-block: the ring, the running window sums and the maxima. */
DAP_INLINE void dap_lm_end_sub(dap_loudness_meter *m) {
  uint32_t mpos = (m->pos + DAP_LM_S_SUBS - DAP_LM_M_SUBS) % DAP_LM_S_SUBS;
  m->ssum += m->acc - m->ring[m->pos];
  m->msum += m->acc - m->ring[mpos];
  m->ring[m->pos] = m->acc;
  m->pos = m->pos + 1 == DAP_LM_S_SUBS ? 0u : m->pos + 1;
  m->acc = 0.0;
  if (m->msum > m->max_m) m->max_m = m->msum;
  if (m->ssum > m->max_s) m->max_s = m->ssum;
  if (++m->sub == DAP_LM_SUBS) {
    dap_lm_end_step(m);
    m->sub = m->phase = 0;
  }
  m->sub_end = (m->sub + 1) * m->step / DAP_LM_SUBS;
}

DAP_INLINE void dap_loudness_meter_tick(dap_loudness_meter *m, float left, float right) {
  double yl = dap_kw_tick(&m->kw, &m->ks[0], left), yr = dap_kw_tick(&m->kw, &m->ks[1], right);
  m->acc += yl * yl + yr * yr;
#ifdef __wasm_simd128__
  /* Each channel's four true-peak phases in the lanes of an f32x4 (c/lib/true_peak.h). VERIFIED: tests/lib/
     true_peak_simd.test.ts renders 44.1 to 192 kHz with standby, running and a reset in random block splits through
     this path and through the scalar one (the module built without -msimd128): equal bit for bit. VERIFIED
     (scripts/ab.mjs against main's scalar build, 2026-12-04, Apple M5 Max, 20 rounds of 1 s after 20 s of warm-up,
     median ns per sample, stereo, 48 kHz): Node 26.13.1 10.36 -> 6.11 (x0.59), Bun 1.4.3 10.55 -> 6.85 (x0.65), with
     identical output; the module grows from 15.9 to 17.3 KB. Both channels' K-weighting in the lanes of f64x2 on top
     measured x0.97 / x0.97 (30 rounds), inside the A/B's self-noise, and was left out; so was filling the readings
     a run at a time (x1.00 / x1.01). */
  m->peak = fmaxf(m->peak, fmaxf(dap_true_peak4_tick(&m->tp[0], left), dap_true_peak4_tick(&m->tp[1], right)));
#else
  m->peak = fmaxf(m->peak, fmaxf(dap_true_peak_tick(&m->tp[0], left), dap_true_peak_tick(&m->tp[1], right)));
#endif
  if (++m->phase == m->sub_end) dap_lm_end_sub(m);
}

/* out: DAP_LM_READINGS arrays; each sample gets the readings as of that sample. */
DAP_INLINE void dap_loudness_meter_process(dap_loudness_meter *m, const float *left, const float *right, float *const *out,
                                           uint32_t frames) {
  for (uint32_t i = 0; i < frames; i++) {
    dap_loudness_meter_tick(m, left[i], right[i]);
    for (uint32_t r = 0; r < DAP_LM_READINGS; r++) out[r][i] = m->reading[r];
  }
}

#endif
