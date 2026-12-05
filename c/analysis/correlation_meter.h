/* Stereo correlation meter: two inputs (left, right), three readings out on every sample:
     0 correlation, -1 to 1: E[L R] / sqrt(E[L^2] E[R^2]), the Pearson correlation of the two channels about zero;
       +1 is mono, 0 unrelated channels, -1 one channel inverted (it cancels when summed to mono);
     1 balance in dB, -60 to 60: 10 log10(E[L^2] / E[R^2]), positive when the left is louder;
     2 side over mid in dB, -60 to 60: 10 log10(E[S^2] / E[M^2]) with M = (L + R) / 2 and S = (L - R) / 2, -60 for
       mono, 0 for unrelated channels of equal level, +60 for inverted ones.
   E[] is a one-pole average with time constant `time`: e += b (x - e), b = 1 - exp(-1 / (time fs)), so after a step
   the average covers 63% of its way in `time` seconds. The four averages are of L^2, R^2, M^2 and S^2; E[L R] is
   E[M^2] - E[S^2], which equals it because M^2 - S^2 = L R and averaging is linear. Averaging M^2 and S^2 directly,
   rather than deriving E[S^2] from E[L^2] - 2 E[L R] + E[R^2], keeps a quiet side accurate under a loud mid: the
   difference of three nearly equal averages would leave little but their rounding. With exactly equal channels
   S is 0, so the correlation reads exactly 1 and side over mid -60; with one channel inverted, M is 0, -1 and +60.

   Silence. A channel whose average is below 1e-10 (-100 dBFS mean square) counts as silent. With either channel
   silent the correlation reads 0; with both silent the balance reads 0 and side over mid -60. Ratios are clamped to
   1e-6 to 1e6 (+-60 dB) before the logarithm, so one silent channel reads a balance of up to +-60 dB.

   The averages are kept in double. In float, a one-pole with a long time constant stalls short of a steady input:
   the step b (x - e) rounds away once it falls below half a unit in the last place of e, which leaves a relative
   error of up to 2^-25 / b: 0.003 dB for 3 s at 8 kHz, 0.02 dB at 48 kHz. VERIFIED (2026-12-05): a float model of
   the averages on the time-constant case of tests/analysis/correlation_meter.test.ts (3 s, 8 kHz) misses the exact
   step response by 0.0031 dB, as the bound says; the module in double passes that test within 1e-5 dB.
   Lanes: the averages run in two f64x2 vectors, {L^2, R^2} and {M^2, S^2}, and both ratios go through one f64x2
   logarithm of this header's own (dap_correlation_meter_db2: ratio = 2^k m, log m = 2 atanh((m - 1)/(m + 1)) by its
   series), because libm's two logarithms took about half the time (a probe without them: x0.47). VERIFIED (native
   build against libm's log, 2026-12-05, 20 million ratios over [1e-6, 1e6]): within 1.4e-14 dB, and the float
   readings equal libm's in all of them; the module's output was identical on the A/B's noise.
   VERIFIED (scripts/ab.mjs against the scalar build with libm, 2026-12-05, Apple M5 Max, load average 8 to 14, 12
   rounds of 1 s after 20 s of warm-up, median ns per sample, Node 26.13.1 / Bun 1.4.3): 6.48 -> 5.79 / 7.28 -> 6.11
   (x0.89 / x0.84); the logarithm alone gave x0.88 / x0.88 in an earlier round.
   Readings on every sample, rather than held every 100 ms as c/analysis/loudness_meter.h does, so that a display can
   read them at any rate and the time constant shows to the sample.

   Parameter: time (s, 0.05 to 3, default 0.6), taking effect on the next sample; the averages carry over. A reset
   clears them: the meter reads silence until signal arrives. No latency.

   VERIFIED: per tests/analysis/correlation_meter.test.ts, equal channels read correlation 1, balance 0 and side over
   mid -60 on every sample; an inverted channel -1, 0 and +60; independent noise reads a correlation within 0.05 of 0
   after 3 s at time 0.6; a left channel at twice the right reads 1, +6.02 dB and -9.54 dB. On noise with level steps,
   one silent channel and silence, at times 0.05, 0.6 and 3 s, every reading follows a double-precision model of this
   header within 1e-6, the dB readings within 1e-5 dB (measured 3e-8 and 1.9e-6 dB: the float rounding of the
   outputs). A right channel switched on under a steady left reads a balance of
   10 log10(1 / (1 - e^-1)) = 1.99 dB one time constant later, and the exact step response 10 log10((1 - a^(n+1)) /
   (1 - a^(j+1))) within 1e-5 dB, for times 0.05, 0.6 and 3 s at 8 kHz. Silence reads 0, 0, -60; a single silent channel reads correlation 0 and balance +-60. */
#ifndef DAP_CORRELATION_METER_H
#define DAP_CORRELATION_METER_H

#include "../dap.h"

enum { DAP_CORRELATION_METER_TIME = 0, DAP_CORRELATION_METER_PARAMS = 1 };
enum { DAP_CM_CORRELATION = 0, DAP_CM_BALANCE = 1, DAP_CM_SIDE_MID = 2, DAP_CM_READINGS = 3 };

#define DAP_CM_FLOOR 1e-10
#define DAP_CM_DB 4.3429448190325182 /* 10 / ln 10 */

typedef struct {
  float sample_rate;
  double b;    /* one-pole coefficient 1 - exp(-1 / (time fs)) */
  double e[4]; /* averages of L^2, R^2, M^2, S^2 */
} dap_correlation_meter;

DAP_INLINE void dap_correlation_meter_set(dap_correlation_meter *m, uint32_t param, float value) {
  if (param == DAP_CORRELATION_METER_TIME)
    m->b = -expm1(-1.0 / ((double)dap_clamp(value, 0.05f, 3.0f) * (double)m->sample_rate));
}

DAP_INLINE void dap_correlation_meter_reset(dap_correlation_meter *m) { m->e[0] = m->e[1] = m->e[2] = m->e[3] = 0.0; }

DAP_INLINE void dap_correlation_meter_init(dap_correlation_meter *m, float sample_rate) {
  m->sample_rate = sample_rate;
  dap_correlation_meter_set(m, DAP_CORRELATION_METER_TIME, 0.6f);
  dap_correlation_meter_reset(m);
}

/* An average below 1e-20 becomes 0, as dap_flush does for float state. */
DAP_INLINE double dap_correlation_meter_flush(double x) { return fabs(x) < 1e-20 ? 0.0 : x; }

typedef double dap_cm_d2 __attribute__((__vector_size__(16), __aligned__(16)));
typedef int64_t dap_cm_l2 __attribute__((__vector_size__(16), __aligned__(16)));

DAP_INLINE dap_cm_d2 dap_cm_select(dap_cm_l2 mask, dap_cm_d2 yes, dap_cm_d2 no) {
  return (dap_cm_d2)(((dap_cm_l2)yes & mask) | ((dap_cm_l2)no & ~mask));
}

/* 10 log10 of two ratios at once (Wasm f64x2), each clamped to [1e-6, 1e6]; NaN (0 / 0) maps to -60. The natural log
   is k ln 2 + log m with ratio = 2^k m, m in [sqrt(1/2), sqrt(2)), and log m = 2 atanh(s), s = (m - 1)/(m + 1),
   |s| <= 0.172, by its series to s^23 (remainder below 1e-19 relative), evaluated in Estrin's scheme; ln 2 split as in
   fdlibm. */
DAP_INLINE dap_cm_d2 dap_correlation_meter_db2(dap_cm_d2 ratio) {
  ratio = dap_cm_select(ratio >= 1e-6, ratio, (dap_cm_d2){ 1e-6, 1e-6 });
  ratio = dap_cm_select(ratio <= 1e6, ratio, (dap_cm_d2){ 1e6, 1e6 });
  dap_cm_l2 bits = (dap_cm_l2)ratio;
  dap_cm_l2 k = ((bits >> 52) & 0x7ff) - 1023;
  dap_cm_d2 m = (dap_cm_d2)((bits & 0x000fffffffffffffLL) | 0x3ff0000000000000LL); /* [1, 2) */
  dap_cm_l2 high = m > 1.4142135623730951;
  m = dap_cm_select(high, 0.5 * m, m);
  k -= high; /* high is -1 where set */
  const dap_cm_d2 shift = { 6755399441055744.0, 6755399441055744.0 }; /* 1.5 * 2^52: k + it is exact */
  dap_cm_d2 kd = (dap_cm_d2)(k + (dap_cm_l2)shift) - shift;
  dap_cm_d2 s = (m - 1.0) / (m + 1.0), z = s * s, z2 = z * z, z4 = z2 * z2, z8 = z4 * z4;
  dap_cm_d2 a0 = 1.0 + z * (1.0 / 3.0), a1 = 1.0 / 5.0 + z * (1.0 / 7.0), a2 = 1.0 / 9.0 + z * (1.0 / 11.0);
  dap_cm_d2 a3 = 1.0 / 13.0 + z * (1.0 / 15.0), a4 = 1.0 / 17.0 + z * (1.0 / 19.0), a5 = 1.0 / 21.0 + z * (1.0 / 23.0);
  dap_cm_d2 q = ((a0 + a1 * z2) + (a2 + a3 * z2) * z4) + (a4 + a5 * z2) * z8;
  dap_cm_d2 ln = kd * 6.93147180369123816490e-01 + ((s + s) * q + kd * 1.90821492927058770002e-10);
  return DAP_CM_DB * ln;
}

/* The three readings from the four averages: lr = {E[L^2], E[R^2]}, ms = {E[M^2], E[S^2]}. */
DAP_INLINE void dap_correlation_meter_read(dap_cm_d2 lr, dap_cm_d2 ms, float *correlation, float *balance,
                                           float *side_mid) {
  double el = lr[0], er = lr[1], em = ms[0], es = ms[1];
  int quiet_l = el < DAP_CM_FLOOR, quiet_r = er < DAP_CM_FLOOR;
  double c = quiet_l || quiet_r ? 0.0 : (em - es) / sqrt(el * er);
  *correlation = (float)(c >= -1.0 ? (c <= 1.0 ? c : 1.0) : -1.0);
  dap_cm_d2 ratios = __builtin_shufflevector(lr, ms, 0, 3) / __builtin_shufflevector(lr, ms, 1, 2); /* L/R, S/M */
  dap_cm_d2 db = dap_correlation_meter_db2(ratios);
  if (quiet_l && quiet_r) {
    *balance = 0.0f;
    *side_mid = -60.0f;
  } else {
    *balance = (float)db[0];
    *side_mid = (float)db[1];
  }
}

/* dap_correlation_meter_flush on two lanes. */
DAP_INLINE dap_cm_d2 dap_correlation_meter_flush2(dap_cm_d2 x) {
  dap_cm_d2 a = (dap_cm_d2)((dap_cm_l2)x & 0x7fffffffffffffffLL);
  return (dap_cm_d2)((dap_cm_l2)x & ~(a < 1e-20));
}

/* l, r in; out[0..2] the readings. The averages run in two f64x2 lanes each, {L^2, R^2} and {M^2, S^2}. */
DAP_INLINE void dap_correlation_meter_process(dap_correlation_meter *m, const float *l, const float *r,
                                              float *const *out, uint32_t frames) {
  float *oc = out[DAP_CM_CORRELATION], *ob = out[DAP_CM_BALANCE], *os = out[DAP_CM_SIDE_MID];
  double b = m->b;
  dap_cm_d2 lr = { m->e[0], m->e[1] }, ms = { m->e[2], m->e[3] };
  for (uint32_t i = 0; i < frames; i++) {
    float x = l[i], y = r[i], mm = (x + y) * 0.5f, ss = (x - y) * 0.5f;
    dap_cm_d2 xy = { (double)x, (double)y }, md = { (double)mm, (double)ss };
    lr = dap_correlation_meter_flush2(lr + b * (xy * xy - lr));
    ms = dap_correlation_meter_flush2(ms + b * (md * md - ms));
    dap_correlation_meter_read(lr, ms, &oc[i], &ob[i], &os[i]);
  }
  m->e[0] = lr[0], m->e[1] = lr[1], m->e[2] = ms[0], m->e[3] = ms[1];
}

#endif
