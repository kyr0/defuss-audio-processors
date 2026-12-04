/* Loudness match for honest A/B listening: four inputs (reference left, right; signal left, right), two outputs, the
   signal times a gain that makes its K-weighted loudness equal the reference's. Feed the dry source as the reference
   and the processed signal as the signal, and the processed one plays at the dry one's loudness, so a comparison
   judges the processing, not the level.

   Measurement. Both pairs are K-weighted (c/lib/k_weighting.h, ITU-R BS.1770-4) and their energies summed per 10 ms
   sub-block (round(sample_rate / 100) samples). A sub-block counts only when both pairs are above -70 LUFS in it
   (BS.1770's absolute gate, applied to both at once); the rings of the last 30 s keep the counted sub-blocks' energies
   and zeros for the others. At the end of each counted sub-block the target gain becomes sqrt(R / G), with R and G
   the reference's and the signal's energy summed over the counted sub-blocks of the last `window` seconds: the ratio
   of their BS.1770 loudness over the same stretches of time, clamped to +-maxGain. The gain follows the target
   through a one-pole smoother with time constant `smoothing`, per sample, and multiplies the unweighted signal. There
   is no latency: the gain reflects the window that ends at the latest sub-block.

   Silence. At the end of a sub-block in which either pair is at or below -70 LUFS, the target holds its value: a
   silent signal never drives the gain up, a signal that a processor gates does not get boosted for its gaps, and a
   reference that stops (a dry source ending under a processed reverb tail) leaves the tail at the gain it had. The
   gain starts at 0 dB after init and reset, and never leaves +-maxGain.

   Why this design: matching BS.1770 loudness compares what a listener compares, where an RMS or peak match would let
   a processor that adds highs or lows win by loudness alone; a rectangular window of a known length gives a gain that
   settles within that length, which an exponential average only approaches; and gating both pairs on the same
   sub-blocks keeps the ratio a like-for-like comparison: gating each window on its own would let a stopped reference
   drag the gain down for a whole window before any gate saw silence.

   Parameters: window (s, 0.01 to 30, default 3: the short-term window; rounded to whole 10 ms sub-blocks), maxGain
   (dB, 0 to 60, default 24), smoothing (s, 0 to 10, default 0.5; 0 steps every 10 ms), freeze (0 off, 1 on: the
   target holds while on). A window change recomputes the sums over the new length from the rings.
   VERIFIED: tests/utilities/loudness_match.test.ts at 48 kHz with stereo noise: a copy of the reference at -6 dB comes
   out as the reference within 7e-6 of full scale after 5 s; a 2 kHz lowpassed copy, 12.6 LU quieter, comes out within
   0.01 LU of the reference's loudness; a signal at about -116 LUFS keeps the gain at 0 dB; after the reference stops,
   the gain moves 0.014 dB while the K-weighting filters ring out, then holds; a signal gated 1 s on, 1 s off gets
   +6.05 to +6.08 dB for a -6.02 dB copy (ungated, a 3 s window holding 1 or 2 s of it would ask for +7.8 to +10.8
   dB); 40 dB of mismatch gives +-maxGain
   within 1e-5; freeze holds; with smoothing 0 the gain is exact within 2e-6 one window after a level step. */
#ifndef DAP_LOUDNESS_MATCH_H
#define DAP_LOUDNESS_MATCH_H

#include "../lib/k_weighting.h"

enum {
  DAP_LOUDNESS_MATCH_WINDOW, DAP_LOUDNESS_MATCH_MAX_GAIN, DAP_LOUDNESS_MATCH_SMOOTHING, DAP_LOUDNESS_MATCH_FREEZE,
  DAP_LOUDNESS_MATCH_PARAMS
};

#define DAP_LMATCH_SUBS 3000u /* 30 s of 10 ms sub-blocks */
#define DAP_LMATCH_RESUM 100u /* sub-blocks between exact recomputations of the window sums */
/* Mean square at -70 LUFS: -0.691 + 10 log10(p) = -70. */
#define DAP_LMATCH_GATE 1.1724653045822964e-07

typedef struct {
  dap_k_weighting kw;
  dap_kw_state ks[4];
  double ref[DAP_LMATCH_SUBS], sig[DAP_LMATCH_SUBS]; /* K-weighted energy per sub-block */
  double acc_ref, acc_sig, sum_ref, sum_sig, max_gain;
  double target, gain, smooth; /* double: a float gain would stall up to 0.01 dB short of its target */
  float sample_rate;
  uint32_t sub, phase, pos, window, since, freeze;
} dap_loudness_match;

/* Recomputes the window sums from the rings. */
DAP_INLINE void dap_lmatch_resum(dap_loudness_match *m) {
  double r = 0.0, s = 0.0;
  for (uint32_t k = 1; k <= m->window; k++) {
    uint32_t i = (m->pos + DAP_LMATCH_SUBS - k) % DAP_LMATCH_SUBS;
    r += m->ref[i];
    s += m->sig[i];
  }
  m->sum_ref = r;
  m->sum_sig = s;
  m->since = 0;
}

DAP_INLINE void dap_loudness_match_reset(dap_loudness_match *m) {
  for (uint32_t c = 0; c < 4; c++) dap_kw_reset(&m->ks[c]);
  for (uint32_t i = 0; i < DAP_LMATCH_SUBS; i++) m->ref[i] = m->sig[i] = 0.0;
  m->acc_ref = m->acc_sig = m->sum_ref = m->sum_sig = 0.0;
  m->phase = m->pos = m->since = 0;
  m->target = m->gain = 1.0;
}

DAP_INLINE void dap_loudness_match_set(dap_loudness_match *m, uint32_t param, float value) {
  switch (param) {
    case DAP_LOUDNESS_MATCH_WINDOW: {
      uint32_t w = (uint32_t)(dap_clamp(value, 0.01f, 30.0f) * 100.0f + 0.5f);
      m->window = w < 1 ? 1 : w > DAP_LMATCH_SUBS ? DAP_LMATCH_SUBS : w;
      dap_lmatch_resum(m);
      break;
    }
    case DAP_LOUDNESS_MATCH_MAX_GAIN: m->max_gain = pow(10.0, dap_clamp(value, 0.0f, 60.0f) / 20.0); break;
    case DAP_LOUDNESS_MATCH_SMOOTHING: {
      float s = dap_clamp(value, 0.0f, 10.0f);
      m->smooth = s > 0.0f ? 1.0 - exp(-1.0 / ((double)s * m->sample_rate)) : 1.0;
      break;
    }
    case DAP_LOUDNESS_MATCH_FREEZE: m->freeze = dap_clamp(value, 0.0f, 1.0f) >= 0.5f; break;
  }
}

DAP_INLINE void dap_loudness_match_init(dap_loudness_match *m, float sample_rate) {
  dap_k_weighting_init(&m->kw, sample_rate);
  m->sample_rate = sample_rate;
  m->sub = (uint32_t)(sample_rate / 100.0f + 0.5f);
  m->window = 300;
  m->freeze = 0;
  dap_loudness_match_reset(m);
  dap_loudness_match_set(m, DAP_LOUDNESS_MATCH_MAX_GAIN, 24.0f);
  dap_loudness_match_set(m, DAP_LOUDNESS_MATCH_SMOOTHING, 0.5f);
}

/* Closes a sub-block: the rings, the window sums and, if both pairs passed the gate and freeze is off, the target. */
DAP_INLINE void dap_lmatch_end_sub(dap_loudness_match *m) {
  double gate = DAP_LMATCH_GATE * m->sub;
  int counted = m->acc_ref > gate && m->acc_sig > gate;
  double r = counted ? m->acc_ref : 0.0, s = counted ? m->acc_sig : 0.0;
  uint32_t out = (m->pos + DAP_LMATCH_SUBS - m->window) % DAP_LMATCH_SUBS;
  m->sum_ref += r - m->ref[out];
  m->sum_sig += s - m->sig[out];
  m->ref[m->pos] = r;
  m->sig[m->pos] = s;
  m->pos = m->pos + 1 == DAP_LMATCH_SUBS ? 0u : m->pos + 1;
  m->acc_ref = m->acc_sig = 0.0;
  m->phase = 0;
  if (++m->since == DAP_LMATCH_RESUM) dap_lmatch_resum(m);
  if (!counted || m->freeze || !(m->sum_ref > 0.0 && m->sum_sig > 0.0)) return;
  double g = sqrt(m->sum_ref / m->sum_sig);
  m->target = g > m->max_gain ? m->max_gain : g < 1.0 / m->max_gain ? 1.0 / m->max_gain : g;
}

DAP_INLINE void dap_loudness_match_process(dap_loudness_match *m, const float *ref_l, const float *ref_r,
                                           const float *sig_l, const float *sig_r, float *out_l, float *out_r,
                                           uint32_t frames) {
  for (uint32_t i = 0; i < frames; i++) {
    double a = dap_kw_tick(&m->kw, &m->ks[0], ref_l[i]), b = dap_kw_tick(&m->kw, &m->ks[1], ref_r[i]);
    double c = dap_kw_tick(&m->kw, &m->ks[2], sig_l[i]), d = dap_kw_tick(&m->kw, &m->ks[3], sig_r[i]);
    m->acc_ref += a * a + b * b;
    m->acc_sig += c * c + d * d;
    if (++m->phase == m->sub) dap_lmatch_end_sub(m);
    m->gain += (m->target - m->gain) * m->smooth;
    out_l[i] = (float)(sig_l[i] * m->gain);
    out_r[i] = (float)(sig_r[i] * m->gain);
  }
}

#endif
