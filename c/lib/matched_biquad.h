/* Matched second-order bells and shelves, realized as a trapezoidal (TPT) state-variable filter.

   Design. A bilinear-transform biquad (the RBJ cookbook) squeezes every response toward Nyquist: a bell near 10 kHz
   narrows and its skirt falls too steeply. The matched designs of M. Vicanek fit the analog prototype's magnitude
   instead, and are closed form, so coefficients can follow a parameter on every change:
   - bell: "Matched Second Order Digital Filters" (2016, https://www.vicanek.de/articles/BiquadFits.pdf), section 4.4.
     Prototype H(s) = (s^2 + s sqrt(G)/Q + 1) / (s^2 + s/(sqrt(G) Q) + 1) at w0 (G the linear gain at w0). The poles
     are the prototype's, mapped by impulse invariance, z = exp(s) (eq. 12), so the peak does not narrow; complex for
     q = 1/(2 sqrt(G) Q) <= 1, real above. The numerator meets three conditions: |H| = 1 at DC, |H| = G at w0, and an
     extremum there (eq. 43). The paper solves eq. 44 for the squared-magnitude coefficients B1, B2 and factors them
     into b0, b1, b2 with zeros inside the unit circle (eq. 29). Its solution reduces to
       B1 = G^2 S1^2 - (G^2 - 1) (S0 phi0 / phi1)^2,  B2 = (G^2 - 1) (S0 / (2 phi1))^2 - 4 G^2 a2,
     with S0 = 1 + a1 + a2, S1 = 1 - a1 + a2, phi1 = sin^2(w0/2), phi0 = 1 - phi1 (substitute B0 = A0 = S0^2,
     A1 = S1^2, A2 = -4 a2 into eq. 45). That form has no difference of near-equal terms at low w0, where the paper notes
     its own form "requires double precision"; S0 itself comes from expm1, (1 - e^{-q w0})^2 + 4 e^{-q w0}
     sin^2(d w0 / 2) with d = sqrt(1 - q^2) (real poles: a product of two expm1). VERIFIED: a double-precision scan
     (fs 22.05 to 96 kHz, f0 20 Hz to 0.49 fs, Q 0.1 to 18, gain -24 to 24 dB, 32,000 settings) found B1 >= 0 and
     W^2 + B2 >= 0, so every root is real and the zeros lie inside the unit circle; the reduced form agreed with the
     paper's within 8.4e-6 dB at five frequencies per setting (author's probe, 2026-12-05). Should a root's argument
     still fall below 0, it is taken as 0: the closest realizable magnitude.
   - shelves: "Matched Two-Pole Digital Shelving Filters" (2024, revised 2025,
     https://www.vicanek.de/articles/2poleShelvingFits.pdf). Prototype: the second-order Butterworth shelf, the RBJ
     shelf with Q = 1/sqrt(2), whose gain is sqrt(G) at fc. All five coefficients are fitted: |H| = 1 at DC, zero
     slope there (Butterworth flatness), the analog magnitude at Nyquist and at two frequencies f1(fc), f2(fc) the
     paper chose so that every root stays real, for fc up to and beyond Nyquist. The low shelf is the high shelf of
     1/G scaled by G. The code follows the paper's appendix A, with one correction: A.1 normalizes b2 by 1/a0^2 where
     eq. 5 and appendix A.2 give 1/a0; with 1/a0^2 the 20 Hz shelf missed its prototype by 100 dB, with 1/a0 by
     0.0002 dB (author's probe, 2026-12-05). The shelves have no Q: they are Butterworth.
   Validity: f0 in (0, pi) radians per sample, Q > 0, G > 0. The bell's impulse-invariant poles fold above Nyquist,
   so callers keep w0 below pi (the parametric EQ clamps at 0.49 fs).

   Realization. A direct-form biquad mixes past outputs with coefficients that change under modulation, so a sweep
   zips or blows up; the TPT SVF (A. Simper, "Linear Trap Optimised SVF", Cytomic 2013) keeps its state as integrator
   charges, which stay meaningful when g and k change. Its responses are, with D(z) = (1 + gk + g^2) + 2(g^2 - 1) z^-1
   + (1 - gk + g^2) z^-2: lowpass v2 = g^2 (1 + z^-1)^2 / D, bandpass v1 = g (1 - z^-2) / D. Any biquad with stable
   poles maps onto it exactly:
   - poles to g and k: normalizing D gives a1 = 2(g^2 - 1)/D0, a2 = (1 - gk + g^2)/D0, D0 = 1 + gk + g^2, so
     S0 = 1 + a1 + a2 = 4 g^2 / D0, S1 = 1 - a1 + a2 = 4 / D0 and 1 - a2 = 2 g k / D0, hence g^2 = S0 / S1 and
     k = 2 (1 - a2) / (g S1). Stable poles, complex or real, have S0 > 0, S1 > 0 and a2 < 1, so g > 0 and k > 0:
     there is no case that cannot map (real poles give k > 2).
   - zeros to the output mix y = m0 x + m1 v1 + m2 v2 (the 3x3 system b(z) D0 = m0 D(z) + m1 g (1 - z^-2) +
     m2 g^2 (1 + z^-1)^2, solved at z = -1, z = 1 and by its z^0 and z^-2 terms): m0 = (b0 - b1 + b2) / S1 (the gain
     at Nyquist), m2 = (b0 + b1 + b2) / S0 - m0 (the gain at DC minus m0), m1 = 2 (b0 - b2 - m0 (1 - a2)) / (g S1).
   The designers carry S0, S1 and the numerator sums from their own well-conditioned forms, so g and the mix stay
   accurate where 1 + a1 + a2 would cancel (low w0). VERIFIED: tests/effects/parametric_eq.test.ts renders the SVF
   with these coefficients (in float) and finds its impulse response within 2e-6 of its peak from the matched
   biquad's, computed independently in double from the papers' equations, for bells and shelves from 80 Hz to 19 kHz.

   The f32x4 section below runs up to four channels at once in the lanes of clang's generic vector type, which
   compiles to Wasm SIMD128 under -msimd128 and to scalar code elsewhere. */
#ifndef DAP_LIB_MATCHED_BIQUAD_H
#define DAP_LIB_MATCHED_BIQUAD_H

#include "../dap.h"

#ifndef DAP_V4
#define DAP_V4
/* Four float lanes; lane l of every operation computes what the scalar code computes for that lane. */
typedef float dap_v4 __attribute__((__vector_size__(16), __aligned__(16)));
typedef int32_t dap_v4i __attribute__((__vector_size__(16), __aligned__(16)));
/* dap_flush per lane: magnitudes below 1e-20 become +0, and so does anything not finite (NaN fails every compare), so
   one NaN or infinite input sample cannot leave a recursive state broken for good; finite states keep their bits. */
DAP_INLINE dap_v4 dap_v4_flush(dap_v4 v) {
  dap_v4i keep = ((v >= 1e-20f) & (v <= 3.40282347e38f)) | ((v <= -1e-20f) & (v >= -3.40282347e38f));
  return (dap_v4)((dap_v4i)v & keep);
}
#endif

typedef struct {
  double b0, b1, b2, a1, a2; /* H(z) = (b0 + b1 z^-1 + b2 z^-2) / (1 + a1 z^-1 + a2 z^-2) */
  double s0, s1;             /* 1 + a1 + a2 and 1 - a1 + a2 */
  double n0, n1;             /* b0 + b1 + b2 and b0 - b1 + b2 */
} dap_matched_biquad;

/* Bell at w0 radians per sample, quality q, linear gain at w0 `gain`. Vicanek 2016, section 4.4. */
DAP_INLINE void dap_matched_bell(dap_matched_biquad *c, double w0, double q, double gain) {
  double damping = 0.5 / (sqrt(gain) * q), e = exp(-damping * w0), a1, s0, s1;
  if (damping <= 1.0) {
    double d = sqrt(1.0 - damping * damping), half = sin(0.5 * d * w0), m = expm1(-damping * w0);
    a1 = -2.0 * e * cos(d * w0);
    s0 = m * m + 4.0 * e * half * half;
    s1 = (1.0 + e) * (1.0 + e) - 4.0 * e * half * half;
  } else {
    double d = sqrt(damping * damping - 1.0);
    a1 = -2.0 * e * cosh(d * w0);
    s0 = expm1(-(damping - d) * w0) * expm1(-(damping + d) * w0);
    s1 = (1.0 + exp(-(damping - d) * w0)) * (1.0 + exp(-(damping + d) * w0));
  }
  double a2 = e * e, half = sin(0.5 * w0), phi1 = half * half, phi0 = 1.0 - phi1, g2 = gain * gain;
  double r0 = s0 * phi0 / phi1, r2 = s0 / (2.0 * phi1);
  double big_b1 = g2 * s1 * s1 - (g2 - 1.0) * r0 * r0;
  double big_b2 = (g2 - 1.0) * r2 * r2 - 4.0 * g2 * a2;
  double root_b1 = sqrt(big_b1 > 0.0 ? big_b1 : 0.0);
  double w = 0.5 * (s0 + root_b1), disc = w * w + big_b2;
  c->b0 = 0.5 * (w + sqrt(disc > 0.0 ? disc : 0.0));
  c->b1 = 0.5 * (s0 - root_b1);
  c->b2 = -big_b2 / (4.0 * c->b0);
  c->a1 = a1;
  c->a2 = a2;
  c->s0 = s0;
  c->s1 = s1;
  c->n0 = s0; /* unity at DC */
  c->n1 = root_b1;
}

/* Shelf of linear gain `gain` above (high) or below (low) w0 radians per sample, the Butterworth shelf's midpoint
   where the gain is sqrt(gain). Vicanek 2024/2025, appendix A. */
DAP_INLINE void dap_matched_shelf(dap_matched_biquad *c, double w0, double gain, int low) {
  double g = fabs(1.0 - gain) < 1e-6 ? 1.00001 : (low ? 1.0 / gain : gain);
  double invg = 1.0 / g, fc = w0 / DAP_PI, fc2 = fc * fc, fc4 = fc2 * fc2, pihalf = 0.5 * DAP_PI;
  double hny = (fc4 + g) / (fc4 + invg);
  double f1 = fc / sqrt(0.160 + 1.543 * fc2), f14 = f1 * f1 * f1 * f1;
  double h1 = (fc4 + f14 * g) / (fc4 + f14 * invg), sn1 = sin(pihalf * f1), phi1 = sn1 * sn1;
  double f2 = fc / sqrt(0.947 + 3.806 * fc2), f24 = f2 * f2 * f2 * f2;
  double h2 = (fc4 + f24 * g) / (fc4 + f24 * invg), sn2 = sin(pihalf * f2), phi2 = sn2 * sn2;
  double d1 = (h1 - 1.0) * (1.0 - phi1), c11 = -phi1 * d1, c12 = phi1 * phi1 * (hny - h1);
  double d2 = (h2 - 1.0) * (1.0 - phi2), c21 = -phi2 * d2, c22 = phi2 * phi2 * (hny - h2);
  double alfa1 = (c22 * d1 - c12 * d2) / (c11 * c22 - c12 * c21);
  double aa1 = (d1 - c11 * alfa1) / c12, bb1 = hny * aa1;
  double aa2 = 0.25 * (alfa1 - aa1), bb2 = 0.25 * (alfa1 - bb1);
  double ra = sqrt(aa1), rb = sqrt(bb1);
  double v = 0.5 * (1.0 + ra), w = 0.5 * (1.0 + rb);
  double a0 = 0.5 * (v + sqrt(v * v + aa2)), inva0 = 1.0 / a0;
  double b0 = 0.5 * (w + sqrt(w * w + bb2));
  double scale = (low ? gain : 1.0) * inva0; /* the low shelf: the high shelf of 1/gain, times gain */
  c->a1 = (1.0 - v) * inva0;
  c->a2 = -0.25 * aa2 * inva0 * inva0;
  c->b0 = b0 * scale;
  c->b1 = (1.0 - w) * scale;
  c->b2 = (-0.25 * bb2 / b0) * scale;
  c->s0 = inva0; /* sqrt(A0) / a0 with A0 = 1 */
  c->s1 = ra * inva0;
  c->n0 = scale; /* sqrt(B0) = 1, scaled */
  c->n1 = rb * scale;
}

/* TPT SVF coefficients of y = m0 x + m1 v1 + m2 v2, in the form the tick uses. */
typedef struct {
  float a1, a2, a3, m0, m1, m2;
} dap_svf_coefs;

DAP_INLINE void dap_svf_coefs_set(dap_svf_coefs *c, double g, double k, double m0, double m1, double m2) {
  double a1 = 1.0 / (1.0 + g * (g + k));
  c->a1 = (float)a1;
  c->a2 = (float)(g * a1);
  c->a3 = (float)(g * g * a1);
  c->m0 = (float)m0;
  c->m1 = (float)m1;
  c->m2 = (float)m2;
}

/* The SVF that realizes a matched biquad exactly (see the header comment). */
DAP_INLINE void dap_matched_to_svf(dap_svf_coefs *out, const dap_matched_biquad *c) {
  double g = sqrt(c->s0 / c->s1), k = 2.0 * (1.0 - c->a2) / (g * c->s1);
  double m0 = c->n1 / c->s1, m2 = c->n0 / c->s0 - m0;
  double m1 = 2.0 * (c->b0 - c->b2 - m0 * (1.0 - c->a2)) / (g * c->s1);
  dap_svf_coefs_set(out, g, k, m0, m1, m2);
}

/* Prewarped bilinear sections (the RBJ responses of c/filters/trapezoidal_svf.h) at g = tan(pi f / fs), k = 1/Q. */
DAP_INLINE void dap_svf_lowpass(dap_svf_coefs *c, double g, double k) { dap_svf_coefs_set(c, g, k, 0.0, 0.0, 1.0); }
DAP_INLINE void dap_svf_highpass(dap_svf_coefs *c, double g, double k) { dap_svf_coefs_set(c, g, k, 1.0, -k, -1.0); }
DAP_INLINE void dap_svf_bandpass(dap_svf_coefs *c, double g, double k) { dap_svf_coefs_set(c, g, k, 0.0, k, 0.0); }
DAP_INLINE void dap_svf_notch(dap_svf_coefs *c, double g, double k) { dap_svf_coefs_set(c, g, k, 1.0, -k, 0.0); }

/* One SVF section's integrator states for four lanes. */
typedef struct {
  dap_v4 ic1, ic2;
} dap_svf4;

DAP_INLINE dap_v4 dap_svf4_tick(dap_svf4 *s, const dap_svf_coefs *c, dap_v4 x) {
  dap_v4 v3 = x - s->ic2;
  dap_v4 v1 = c->a1 * s->ic1 + c->a2 * v3;
  dap_v4 v2 = s->ic2 + c->a2 * s->ic1 + c->a3 * v3;
  s->ic1 = 2.0f * v1 - s->ic1;
  s->ic2 = 2.0f * v2 - s->ic2;
  return c->m0 * x + c->m1 * v1 + c->m2 * v2;
}

/* x[0 .. n) through one section in place; the states are flushed at the end (denormals). */
DAP_INLINE void dap_svf4_run(dap_svf4 *s, const dap_svf_coefs *c, dap_v4 *x, uint32_t n) {
  dap_svf4 t = *s;
  dap_svf_coefs k = *c;
  for (uint32_t i = 0; i < n; i++) x[i] = dap_svf4_tick(&t, &k, x[i]);
  s->ic1 = dap_v4_flush(t.ic1);
  s->ic2 = dap_v4_flush(t.ic2);
}

#endif
