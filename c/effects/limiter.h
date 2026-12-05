/* True-peak lookahead limiter: stereo, one gain for both channels. The output is the input delayed by the lookahead L
   (its latency) times a gain that keeps the output's true peak at or below the ceiling.

   Detection. Each channel runs c/lib/true_peak.h (ITU-R BS.1770-4 Annex 2: 4x at 44.1 and 48 kHz, 2x from 88.2 kHz,
   none from 176.4 kHz; each reading also covers the sample itself). Tick n gives the larger channel peak p[n] of the
   waveform between x[n-6] and x[n-5], a value that depends on the span S = 12 input samples x[n-11 .. n] (S = 1 and
   no delay at 1x). Its required gain is r[n] = ceiling / p[n] where p[n] > ceiling, else 1.

   Gain curve. g = box_A(release(min_H(r))): a sliding minimum of r over H = L + 1 ticks, an exponential release
   toward 1 that may only lower it, then a moving average over A = L - S + 2 ticks, the attack, which turns each dip
   into linear ramps of A samples. The output is y[t] = g[t] x[t - L]. Every box input in ticks [t - A + 1, t] is at
   most r[n] whenever n lies in [t - H + 1, t - A + 1], so g[t] <= r[n] for all t in [n + A - 1, n + H - 1] =
   [n + L - S + 1, n + L]: every output sample x[t - L] that tick n's interpolation read gets at most r[n]. Where g is
   flat across those S samples the output's interpolated peak is g p[n] <= ceiling exactly; where g still ramps, the
   interpolator mixes slightly different gains.

   Residual overshoot, measured (tests/effects/limiter.test.ts and a wider probe: ceilings -0.1, -1 and -6 dBTP; white
   and lowpassed noise, a sweep to 20 kHz, an fs/4 tone at +3 dBTP, a square wave). By the Annex 2 meter itself, the
   output's true peak exceeds the ceiling by at most 0.00001 dB at the default 5 ms, 0.0005 dB at 2 ms, 0.0021 dB at
   1 ms, 0.009 dB at 0.5 ms and 0.047 dB at the minimum of 11 samples, where the attack is a single sample: the mixed
   gains above, which shorter ramps make steeper. Against a band-limited reconstruction
   (16x windowed sinc) the output exceeds the ceiling by 0.43 dB on the sweep and 0.50 dB on lowpassed noise at 5 ms,
   and by 1.7 dB on white noise: that is the detector's under-read, not the gain curve. The Annex's interpolator
   samples quarter samples (Annex 2, Appendix 1: up to 0.55 dB under-read at 0.45 fs) and its phases fall off near
   fs/2 (-0.4 to -2.1 dB at 0.45 fs, -0.8 to -8.9 dB at 0.5 fs), and a limiter cannot hold down what its detector
   does not see; a longer interpolator would, at the price of reading differently from BS.1770 meters.

   Why this design: a sliding minimum plus a box average reaches every required gain in time with linear ramps
   instead of steps, which would spread the spectrum, and the minimum, unlike a peak hold with a timer, cannot release
   past a lower peak still inside its window. Detecting the true peak, not the sample peak, is what keeps inter-sample
   overs out of a later converter, the reason EBU R 128 states a maximum true-peak level.

   Parameters: ceiling (dBTP, -60 to 0, default -1), release (s, 0.001 to 10, default 0.1: the time constant of the
   gain's exponential return toward 1), gain (dB, -12 to +24, default 0: the input gain). Changes apply to the input
   from their sample on. The lookahead is the instance's capacity (s, 0 to 0.5, default 0.005), not a parameter,
   because it is the latency: a host compensates a fixed latency once, and a lookahead change would shift the audio. It
   is round(lookahead x sample_rate) samples, at least S - 1 = 11 (0 at 1x). Below the ceiling the gain is exactly 1
   and the output is the input times the input gain, delayed by L; at 0 dB it is the delayed input, bit for bit: the
   release runs on 1 - gain, which shrinks without stalling, snaps to 1 below 1e-6, and the average is 1 exactly when
   every gain in its window is 1.
   VERIFIED: tests/effects/limiter.test.ts bounds the Annex 2 overshoot at 0.001 dB (5 ms), 0.003 dB (1 ms) and
   0.05 dB (11 samples) on these signals, and the reconstruction residual at 0.6 dB on the sweep and 0.8 dB on lowpassed
   noise; it checks the bit-exact delay below the ceiling and after a limited burst once the release has ended, the
   latency, one gain for both channels, and that 1 - gain falls by e per `release` within 1%. The 2 ms and 0.5 ms
   figures and the 1.7 dB on white noise come from the author's wider probe on 2026-12-04, which no test reruns.

   Input gain: both channels are multiplied by 10^(gain / 20) as they enter, before the detector and the delay, so the
   ceiling holds whatever the gain. Why: a mastering limiter is played by pushing into it. Raising the input gain
   against a fixed ceiling makes a track louder while its peaks stay at the ceiling; without the parameter that takes a
   separate gain stage before the limiter. At 0 dB the factor is powf(10, 0) = 1 exactly, and x * 1 = x for every
   number, so no branch is needed to pass the input untouched.
   VERIFIED (2026-12-06): at gain 0 dB this build renders bit for bit what the build without the parameter (413b400,
   compiled into tmp/) renders: 44.1, 48, 96 and 192 kHz; noise under and over the ceiling, with NaN, infinities and
   subnormals; lookaheads 0, 1, 5 and 10 ms; ceiling and release events and a reset; gain unset and set to 0 (192
   output channels, NaN compared as NaN). scripts/ab.mjs also reports identical output at the defaults, and no cost
   above the noise: 6.30 -> 6.25 ns per sample (Node 26.13.1, 20 rounds, stereo, load average 7.4).
   VERIFIED: tests/effects/limiter.test.ts: with gain +6 and +12 dB on noise at -20 dBFS, and -12 dB on lowpassed noise
   at +8 dBTP (under the ceiling after the gain), every output sample is the delayed input times 10^(gain / 20) within
   2^-22 relative (2.02 x 2^-24 measured); lowpassed noise at -6 dBTP pushed by +12 and +24 dB stays at the -1 and -6
   dBTP ceilings within 0.001 dB (-0.9999986 and -0.9999974 dBTP measured at -1) while its RMS rises from -16.83 to
   -10.50 and -10.21 dBFS: the 0.1 s release holds the gain down between peaks, so the second 12 dB adds 0.29 dB.
   tests/lib/true_peak_simd.test.ts moves the gain in its SIMD against scalar renders. Applying the gain after the
   limiter, or to the audio but not the detector, or as 10^(gain / 10), fails these tests (checked by mutation,
   2026-12-06). */
#ifndef DAP_LIMITER_H
#define DAP_LIMITER_H

#include "../lib/true_peak.h"

enum { DAP_LIMITER_CEILING, DAP_LIMITER_RELEASE, DAP_LIMITER_GAIN, DAP_LIMITER_PARAMS };

typedef struct {
  dap_true_peak tp[2];
  float *delay[2];          /* the last dmask + 1 input samples per channel */
  float *box;               /* the last A released gains */
  float *dq_gain;           /* sliding minimum: increasing gains, oldest first */
  uint32_t *dq_tick;
  uint32_t dmask, qmask, latency, attack, hold;
  uint32_t t, w, head, tail, bpos, active; /* active: gains below 1 in the box */
  double sum, inv_attack;
  float dist, ceiling, release, sample_rate; /* dist: 1 - the released gain, kept as a distance so it cannot stall */
  float gain;               /* input gain, linear */
} dap_limiter;

/* Latency in samples for `lookahead` seconds (clamped to [0, 0.5]). */
DAP_INLINE uint32_t dap_limiter_latency(float sample_rate, float lookahead) {
  uint32_t span = dap_true_peak_factor(sample_rate) == 1 ? 1u : DAP_TRUE_PEAK_SPAN;
  uint32_t l = (uint32_t)(dap_clamp(lookahead, 0.0f, 0.5f) * sample_rate + 0.5f);
  return l > span - 1 ? l : span - 1;
}

DAP_INLINE size_t dap_limiter_align(size_t bytes) { return (bytes + 15u) & ~(size_t)15u; }

/* Bytes of caller memory for a limiter with `latency` samples. */
DAP_INLINE size_t dap_limiter_bytes(uint32_t latency) {
  uint32_t d = dap_pow2(latency + 1), q = dap_pow2(latency + 1);
  return 2 * dap_limiter_align(d * sizeof(float)) + dap_limiter_align((latency + 2) * sizeof(float)) +
         dap_limiter_align(q * sizeof(float)) + dap_limiter_align(q * sizeof(uint32_t));
}

DAP_INLINE void dap_limiter_reset(dap_limiter *l) {
  for (uint32_t c = 0; c < 2; c++) {
    dap_true_peak_reset(&l->tp[c]);
    for (uint32_t i = 0; i <= l->dmask; i++) l->delay[c][i] = 0.0f;
  }
  for (uint32_t i = 0; i < l->attack; i++) l->box[i] = 1.0f;
  l->t = l->w = l->head = l->tail = l->bpos = l->active = 0;
  l->sum = l->attack;
  l->dist = 0.0f;
}

DAP_INLINE void dap_limiter_set(dap_limiter *l, uint32_t param, float value) {
  switch (param) {
    case DAP_LIMITER_CEILING: l->ceiling = powf(10.0f, dap_clamp(value, -60.0f, 0.0f) / 20.0f); break;
    case DAP_LIMITER_RELEASE: l->release = expf(-1.0f / (dap_clamp(value, 0.001f, 10.0f) * l->sample_rate)); break;
    case DAP_LIMITER_GAIN: l->gain = powf(10.0f, dap_clamp(value, -12.0f, 24.0f) / 20.0f); break; /* 0 dB: exactly 1 */
  }
}

/* latency: dap_limiter_latency(...); memory: dap_limiter_bytes(latency) bytes, 16-byte aligned. */
DAP_INLINE void dap_limiter_init(dap_limiter *l, float sample_rate, uint32_t latency, void *memory) {
  char *p = (char *)memory;
  uint32_t d = dap_pow2(latency + 1), q = dap_pow2(latency + 1);
  for (uint32_t c = 0; c < 2; c++) {
    dap_true_peak_init(&l->tp[c], sample_rate);
    l->delay[c] = (float *)p;
    p += dap_limiter_align(d * sizeof(float));
  }
  l->latency = latency;
  l->attack = latency - dap_true_peak_span(&l->tp[0]) + 2;
  l->hold = latency + 1;
  l->box = (float *)p;
  p += dap_limiter_align((latency + 2) * sizeof(float));
  l->dq_gain = (float *)p;
  p += dap_limiter_align(q * sizeof(float));
  l->dq_tick = (uint32_t *)p;
  l->dmask = d - 1;
  l->qmask = q - 1;
  l->inv_attack = 1.0 / l->attack;
  l->sample_rate = sample_rate;
  dap_limiter_set(l, DAP_LIMITER_CEILING, -1.0f);
  dap_limiter_set(l, DAP_LIMITER_RELEASE, 0.1f);
  dap_limiter_set(l, DAP_LIMITER_GAIN, 0.0f);
  dap_limiter_reset(l);
}

/* The gain for the output sample of this tick, from the input pair of this tick. */
DAP_INLINE float dap_limiter_gain(dap_limiter *l, float left, float right) {
#ifdef __wasm_simd128__
  /* Each channel's four true-peak phases in the lanes of an f32x4 (c/lib/true_peak.h). VERIFIED: tests/lib/
     true_peak_simd.test.ts renders 44.1 to 192 kHz with every parameter and a reset in random block splits through this
     path and through the scalar one (the module built without -msimd128): equal bit for bit. VERIFIED: per scripts/ab.mjs
     against main's scalar build, 2026-12-04, Apple M5 Max, 20 rounds of 1 s after 20 s of warm-up, median ns per
     sample, stereo, 48 kHz, Node 26.13.1 9.13 -> 5.37 (x0.59), Bun 1.4.3 9.22 -> 5.45 (x0.59), with identical
     output. The module grows from 6.1 to 7.5 KB. */
  float p = fmaxf(dap_true_peak4_tick(&l->tp[0], left), dap_true_peak4_tick(&l->tp[1], right));
#else
  float p = fmaxf(dap_true_peak_tick(&l->tp[0], left), dap_true_peak_tick(&l->tp[1], right));
#endif
  float r = p > l->ceiling ? l->ceiling / p : 1.0f;
  uint32_t qm = l->qmask;
  /* Expire ticks older than H first, so the deque never holds more than H entries (its capacity is >= H). */
  while (l->head != l->tail && l->t - l->dq_tick[l->head & qm] >= l->hold) l->head++;
  while (l->tail != l->head && l->dq_gain[(l->tail - 1) & qm] >= r) l->tail--;
  l->dq_gain[l->tail & qm] = r;
  l->dq_tick[l->tail & qm] = l->t;
  l->tail++;
  float m = l->dq_gain[l->head & qm];
  /* Release on 1 - gain: as 1 - (1 - g) c, a float gain near 1 stalls once its step falls below half an ulp (at
     1 - 1.4e-5 for 10 ms), and the output would never return to the exact input. */
  float d = fmaxf(1.0f - m, l->dist * l->release);
  l->dist = d = d < 1e-6f ? 0.0f : d;
  float held = 1.0f - d;
  float old = l->box[l->bpos];
  l->box[l->bpos] = held;
  l->bpos = l->bpos + 1 == l->attack ? 0u : l->bpos + 1;
  l->active += (uint32_t)(held < 1.0f) - (uint32_t)(old < 1.0f);
  l->sum += (double)held - (double)old;
  l->t++;
  if (!l->active) {
    l->sum = l->attack;
    return 1.0f;
  }
  return (float)(l->sum * l->inv_attack);
}

DAP_INLINE void dap_limiter_process(dap_limiter *l, const float *in_l, const float *in_r, float *out_l, float *out_r,
                                    uint32_t frames) {
  float *dl = l->delay[0], *dr = l->delay[1], k = l->gain;
  uint32_t mask = l->dmask;
  for (uint32_t i = 0; i < frames; i++) {
    float xl = in_l[i] * k, xr = in_r[i] * k; /* k = 1 exactly at 0 dB, and x * 1 = x for every number */
    float g = dap_limiter_gain(l, xl, xr);
    uint32_t w = l->w = (l->w + 1) & mask, r = (w - l->latency) & mask;
    dl[w] = xl;
    dr[w] = xr;
    out_l[i] = dl[r] * g;
    out_r[i] = dr[r] * g;
  }
}

#endif
