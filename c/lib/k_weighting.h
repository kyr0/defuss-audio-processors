/* K-weighting of ITU-R BS.1770-4 (10/2015), Annex 1: the stage 1 shelving pre-filter (Table 1, the acoustic effect of
   the head) followed by the stage 2 RLB highpass (Table 2), two biquads per channel. The Recommendation gives both
   tables for 48 kHz only and asks other rates for "the same frequency response".

   Derivation for any sample rate. Each table is the bilinear transform, prewarped at its own frequency f0, of an
   analog second-order prototype; written with K = tan(pi f0 / fs):
     stage 1: H(s) = (Vh s^2 + Vb (w0 / Q) s + w0^2) / (s^2 + (w0 / Q) s + w0^2)   (shelf: gain 1 at DC, Vh above)
     stage 2: H(s) = G s^2 / (s^2 + (w0 / Q) s + w0^2)                             (highpass with passband gain G)
   whose digital denominator is [1 + K/Q + K^2, 2 (K^2 - 1), 1 - K/Q + K^2] / (1 + K/Q + K^2). Inverting those forms
   on the 48 kHz coefficients gives the prototypes exactly:
     K^2 = (1 + a1 + a2) / (1 - a1 + a2),  K / Q = 2 (1 - a2) / (1 - a1 + a2),
     Vh = (b0 - b1 + b2) / (1 - a1 + a2),  Vb = (b0 - b2) / (1 - a2),  G = 4 / (1 - a1 + a2) (stage 2's b0 is 1).
   That yields f0 = 1681.974 Hz, Q = 0.70718, Vh = +3.9998 dB, Vb = 1.25872 for stage 1 and f0 = 38.1355 Hz,
   Q = 0.50033, G = 1.004995 for stage 2 (the values libebur128 fitted, recovered here in closed form). Stage 1's table
   also satisfies b0 + b1 + b2 = 1 + a1 + a2 to 3e-16, the unit DC gain the prototype assumes. At rate fs the same
   prototypes are transformed again with K(fs) = tan((48000 / fs) atan(K(48000))), which needs no f0 constant at all.

   Why this design: matching the prototypes keeps DC, f0 and the high-frequency shelf gain (mapped to Nyquist) exact at
   every rate, where fitting new coefficients numerically would need a target response and an optimizer; keeping the
   prototype's passband gain G constant, instead of keeping stage 2's numerator at [1, -2, 1] as libebur128 does, keeps
   the passband gain of 48 kHz at every rate: at 8 kHz the 100 Hz gain stays within 0.001 dB of 48 kHz's, where the
   fixed numerator adds 0.2 dB. The filters run in double precision in transposed direct form II. HYPOTHESIS: float32
   state would cost accuracy on quiet signals, since stage 2's poles sit at radius 0.995 next to DC; falsifier:
   tests/analysis/loudness_meter.test.ts with float state.

   VERIFIED: tests/lib/k_weighting.test.ts: at 48 kHz the derived coefficients equal Tables 1 and 2 within 4.5e-16;
   the gain at 997 Hz is +0.69101 dB at 48 kHz (the constant -0.691 of BS.1770 cancels it); from 20 Hz to 10 kHz the
   response at 44.1, 88.2, 96, 176.4 and 192 kHz stays within 0.0054 dB of 48 kHz's; both stages equal libebur128's
   design within 1e-12 except stage 2's numerator gain; the filter in C equals a double-precision direct-form
   reference within 1e-12 on noise. tests/analysis/loudness_meter.test.ts reads EBU Tech 3341 case 1 at -23.0 +-0.1
   LUFS at all these rates. */
#ifndef DAP_K_WEIGHTING_H
#define DAP_K_WEIGHTING_H

#include "../dap.h"

/* BS.1770-4 Annex 1, Tables 1 and 2: coefficients at 48 kHz (a0 = 1). */
#define DAP_KW_S1_B0 1.53512485958697
#define DAP_KW_S1_B1 -2.69169618940638
#define DAP_KW_S1_B2 1.19839281085285
#define DAP_KW_S1_A1 -1.69065929318241
#define DAP_KW_S1_A2 0.73248077421585
#define DAP_KW_S2_A1 -1.99004745483398
#define DAP_KW_S2_A2 0.99007225036621

/* -0.691 of BS.1770 equation (2): loudness = DAP_KW_OFFSET + 10 log10(sum of the channels' mean squares). */
#define DAP_KW_OFFSET -0.691

typedef struct {
  double b0, b1, b2, a1, a2;
} dap_kw_biquad;

/* The coefficients of both stages, shared by every channel of a module. */
typedef struct {
  dap_kw_biquad s1, s2;
} dap_k_weighting;

/* One channel's state: two transposed direct form II states per stage. */
typedef struct {
  double s1z1, s1z2, s2z1, s2z2;
} dap_kw_state;

/* Fills b and a of stage `stage` (1 or 2) at sample_rate from the 48 kHz prototype. Runs libm; call at init. */
DAP_INLINE dap_kw_biquad dap_kw_stage(int stage, double sample_rate) {
  double a1 = stage == 1 ? DAP_KW_S1_A1 : DAP_KW_S2_A1, a2 = stage == 1 ? DAP_KW_S1_A2 : DAP_KW_S2_A2;
  double k48 = sqrt((1.0 + a1 + a2) / (1.0 - a1 + a2));
  double kq = 2.0 * (1.0 - a2) / (1.0 - a1 + a2) / k48; /* 1 / Q */
  double k = tan(48000.0 / sample_rate * atan(k48));
  double d = 1.0 + k * kq + k * k;
  dap_kw_biquad f;
  f.a1 = 2.0 * (k * k - 1.0) / d;
  f.a2 = (1.0 - k * kq + k * k) / d;
  if (stage == 1) {
    double vh = (DAP_KW_S1_B0 - DAP_KW_S1_B1 + DAP_KW_S1_B2) / (1.0 - a1 + a2);
    double vb = (DAP_KW_S1_B0 - DAP_KW_S1_B2) / (1.0 - a2);
    f.b0 = (vh + vb * k * kq + k * k) / d;
    f.b1 = 2.0 * (k * k - vh) / d;
    f.b2 = (vh - vb * k * kq + k * k) / d;
  } else {
    double g = 4.0 / (1.0 - a1 + a2);
    f.b0 = f.b2 = g / d;
    f.b1 = -2.0 * g / d;
  }
  return f;
}

DAP_INLINE void dap_k_weighting_init(dap_k_weighting *k, float sample_rate) {
  k->s1 = dap_kw_stage(1, sample_rate);
  k->s2 = dap_kw_stage(2, sample_rate);
}

DAP_INLINE void dap_kw_reset(dap_kw_state *s) { s->s1z1 = s->s1z2 = s->s2z1 = s->s2z2 = 0.0; }

/* State below 1e-20 (-400 dB) becomes 0, as dap_flush does for float state. */
DAP_INLINE double dap_kw_flush(double x) { return fabs(x) < 1e-20 ? 0.0 : x; }

/* One sample through both stages; returns the K-weighted sample in double precision. */
DAP_INLINE double dap_kw_tick(const dap_k_weighting *k, dap_kw_state *s, double x) {
  double y = k->s1.b0 * x + s->s1z1;
  s->s1z1 = dap_kw_flush(k->s1.b1 * x - k->s1.a1 * y + s->s1z2);
  s->s1z2 = dap_kw_flush(k->s1.b2 * x - k->s1.a2 * y);
  double z = k->s2.b0 * y + s->s2z1;
  s->s2z1 = dap_kw_flush(k->s2.b1 * y - k->s2.a1 * z + s->s2z2);
  s->s2z2 = dap_kw_flush(k->s2.b2 * y - k->s2.a2 * z);
  return z;
}

#endif
