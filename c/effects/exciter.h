/* Harmonic exciter, one output per input channel: y = x + amount * HP(S(HP(x))). The input's top band, above
   `frequency`, is saturated and the new harmonics, highpassed again, are added to the dry signal. The band enters the
   saturator at a set level whatever its own: divided by its RMS level, measured over 10 ms, and multiplied by it after.

   Chain, per channel: HP is a second-order Butterworth highpass at `frequency` (prewarped bilinear TPT SVF, Q 1/sqrt 2,
   A. Simper's Cytomic form, c/lib/matched_biquad.h). S is a saturator whose small-signal gain is 1, so `drive` sets how
   hard the band is pushed into the curve, not the wet level: with h the highpassed input, L its RMS level (a one-pole
   mean square of h^2 with a 10 ms time constant, its root, at least 1e-4: -80 dBFS) and k = g / 4, g the drive gain,
     u = k h / L,  S = s(u) L / k,  s(u) = (1 - e) tanh(u) + (e / c_b) (tanh(u + b) - tanh(b)),  b = 1/2, c_b = 1 - tanh^2(b),
   a blend by `even` (e) of the odd curve tanh u and the biased curve tanh(u + b) - tanh(b), whose asymmetry adds even
   harmonics (and DC, which the second highpass removes). s'(0) = 1 for every e. The saturator is antialiased by
   first-order antiderivative antialiasing (J. D. Parker, V. Zavalishin, E. Le Bivic, DAFx 2016): the output is
   (F(u) - F(u1)) / (u - u1) with F(u) = (1 - e) log cosh u + (e / c_b)(log cosh(u + b) - log cosh b - tanh(b) u), in
   double, and s((u + u1)/2) when |u - u1| <= 1e-6, as c/effects/adaa_saturate.h does. log cosh x is computed as
   |x| + log1p(exp(-2|x|)) - log 2, which never overflows, with this header's own exp and log1p on two double lanes
   (Wasm f64x2): libm's took about 90% of the module's time (four calls per channel and sample; a probe without them
   ran 39.3 -> 3.7 ns per sample, 2026-12-05). exp(-2|u + b|) comes from exp(-2|u|): times e^-1 for u >= 0, times e
   for u <= -b, e^-1 over it in between. VERIFIED (native build against libm, 2026-12-05, 4 million points with |u|
   up to 35): F within 4.4e-16, 8.9e-16 and 1.8e-15 of the libm version at even 0, 0.3 and 1, a few units in the last
   place, so the quotient moves by at most 4e-9 at the 1e-6 threshold. The second HP at the same frequency keeps the
   added signal above it: intermodulation products and the biased curve's DC that fall below the band are cut at 12 dB
   per octave once more.

   Why the level follower (requested 2026-12-06): with a fixed drive the curve bent only once the band reached about
   -24 dBFS at the most drive, and the band above 3 kHz of the docs' recordings sits far below that (keys -60.9 and
   voice -55.6 dBFS RMS, measured 2026-12-06), so the exciter added a quiet copy of the band and next to no harmonics:
   a -60 dBFS 4 kHz tone got its 3rd harmonic at -111.5 dB re the added fundamental, a -20 dBFS one at -31.8 dB.
   Divided by its level, every band meets the curve at drive 12 dB with an RMS of 1 and at 24 dB with 4, so drive is
   the amount of saturation and a quiet hi-hat gets the harmonics a loud one gets (both tones: 3rd harmonic -13.5 dB at
   drive 18). The floor keeps silence and a recording's hiss below -80 dBFS out of the curve. The output stays scaled
   by the band's level: the exciter adds at most what the band holds, so a source with little top end gets little;
   a lower `frequency` reaches more of it. The level is a mean square over 10 ms, so it ripples by about 0.3% at
   twice a 3 kHz band and leads the curve by little more than an attack. It costs 15% (11.0 -> 12.7 ns per sample,
   scripts/ab.mjs, stereo, Node 26.13.1, 12 rounds, 2026-12-06).

   Why this design: an exciter (a sidechain highpass, a harmonics generator, mixed back in) adds brightness that an EQ
   boost cannot, because it creates partials above the ones present. Saturating only the highpassed band keeps the bass
   and mids out of the nonlinearity, so a loud kick drum does not modulate the hi-hat's harmonics. ADAA rather than
   oversampling costs one antiderivative per sample and adds half a sample of delay to the wet path only; it also
   low-passes the wet path by its average of consecutive samples, (1 + z^-1)/2, so the added signal falls by cos(pi f /
   fs) (-1.25 dB at 8 kHz, -6 dB at 16 kHz at 48 kHz). The dry path is untouched.

   Parameters: frequency (Hz, 1000 to 16000, clamped to 0.49 fs, default 3000), drive (dB, 0 to 24, default 12: the
   band's RMS at the curve is drive - 12 dB),
   even (0 to 1, default 0.3), amount (0 to 1, linear, default 0.25: the added signal's gain). A change applies from
   the next sample; a drive or even change re-evaluates F at the stored input, so the next quotient stays valid. The
   wet chain runs at every setting, so raising amount from 0 starts from a running chain without a click; amount 0
   outputs the input itself, bit for bit. No latency on the dry path. Channels run in f32x4 lanes for the filters and
   in pairs of f64x2 lanes for the saturator; only the rare fallback near u = u1 calls libm's tanh, per lane.
   VERIFIED (scripts/ab.mjs against the build with libm's log cosh, 2026-12-05, Apple M5 Max, load average 8 to 14,
   12 rounds of 1 s after 20 s of warm-up, median ns per sample, stereo, defaults, Node 26.13.1 / Bun 1.4.3): 25.9 ->
   11.3 / 27.4 -> 12.7 (x0.44 / x0.46). Horner's scheme instead of Estrin's gave x0.69 / x0.74 (latency-bound), a
   second exp instead of the shared one x0.47 / x0.52.
   VERIFIED: per tests/effects/nonfinite.test.ts, one NaN and one infinite input sample leave the output finite again
   from the next process block on, at the clean render's level (fix of the 2026-12-05 review).
   VERIFIED: tests/effects/exciter.test.ts checks amount 0 bit for bit; a -140 dBFS sine (under the floor: the
   saturator's linear regime) adding exactly amount x HP^2 x (1 + z^-1)/2 of itself within 1e-3 dB; the module against
   a double-precision model of this header within 1e-5 of full scale on noise and sines; a -60 dBFS tone getting the
   2nd and 3rd harmonics of a -20 dBFS one within 0.1 dB; and, at +24 dB drive, even 0.5, amount 1, the added energy
   below frequency / 2 at least 30 dB under the added energy above frequency, for noise (frequency 1, 3 and 8 kHz:
   42.5, 37.8 and 31.4 dB measured 2026-12-06) and for 5 kHz and 11 kHz sines (42.4 to 50.6 dB). */
#ifndef DAP_EXCITER_H
#define DAP_EXCITER_H

#include "../lib/matched_biquad.h"
#include "adaa_saturate.h"

enum { DAP_EXCITER_FREQUENCY, DAP_EXCITER_DRIVE, DAP_EXCITER_EVEN, DAP_EXCITER_AMOUNT, DAP_EXCITER_PARAMS };
#define DAP_EXCITER_BIAS 0.5
/* The level follower: its mean-square time constant, the floor it holds (-80 dBFS RMS), and the RMS the saturator sees
   at 0 dB drive (-12 dB): drive 12 dB puts the band's RMS at 1, where tanh bends clearly, drive 24 dB at 4. */
#define DAP_EXCITER_FOLLOW_S 0.010
#define DAP_EXCITER_FLOOR 1e-4
#define DAP_EXCITER_REFERENCE 0.25

/* Two double lanes (Wasm f64x2) for the antiderivative, and their bit patterns. */
typedef double dap_exciter_d2 __attribute__((__vector_size__(16), __aligned__(16)));
typedef int64_t dap_exciter_l2 __attribute__((__vector_size__(16), __aligned__(16)));
typedef float dap_exciter_f2 __attribute__((__vector_size__(8), __aligned__(8)));

/* Per four channels: the two highpasses, the band's mean square and the ADAA memory (last scaled input and F of it),
   lanes 0-1 and 2-3. */
typedef struct {
  dap_svf4 hp1, hp2;
  dap_exciter_d2 power[2], x1[2], f1[2];
} dap_exciter_group;

typedef struct {
  float sample_rate, frequency, drive_db, even, amount;
  dap_svf_coefs hp;
  double scale, inv_scale, follow, odd, biased, tanh_b, logcosh_b; /* scale = drive gain x reference; odd = 1 - e, biased = e / c_b */
  uint32_t groups;
  dap_exciter_group *group;
} dap_exciter;

DAP_INLINE size_t dap_exciter_bytes(uint32_t channels) {
  return (size_t)((channels + 3u) / 4u) * sizeof(dap_exciter_group);
}

/* exp(t) for t in [-700, 0], two lanes: 2^k exp(r) with k = round(t / ln 2), r = t - k ln 2 (Cody-Waite, fdlibm's
   split of ln 2) and exp(r) by its Taylor series to r^13 (|r| <= ln 2 / 2: remainder below 1e-17). */
DAP_INLINE dap_exciter_d2 dap_exciter_exp(dap_exciter_d2 t) {
  const dap_exciter_d2 shift = { 6755399441055744.0, 6755399441055744.0 }; /* 1.5 * 2^52: adding it rounds to integer */
  dap_exciter_d2 kd = t * 1.4426950408889634074 + shift;
  dap_exciter_l2 k = (dap_exciter_l2)kd - (dap_exciter_l2)shift;
  kd -= shift;
  dap_exciter_d2 r = (t - kd * 6.93147180369123816490e-01) - kd * 1.90821492927058770002e-10;
  dap_exciter_d2 r2 = r * r, r4 = r2 * r2, r8 = r4 * r4; /* Estrin's scheme: a short dependency chain */
  dap_exciter_d2 a0 = 1.0 + r, a1 = 0.5 + r * (1.0 / 6.0), a2 = 1.0 / 24.0 + r * (1.0 / 120.0);
  dap_exciter_d2 a3 = 1.0 / 720.0 + r * (1.0 / 5040.0), a4 = 1.0 / 40320.0 + r * (1.0 / 362880.0);
  dap_exciter_d2 a5 = 1.0 / 3628800.0 + r * (1.0 / 39916800.0), a6 = 1.0 / 479001600.0 + r * (1.0 / 6227020800.0);
  dap_exciter_d2 b0 = a0 + a1 * r2, b1 = a2 + a3 * r2, b2 = a4 + a5 * r2;
  dap_exciter_d2 p = (b0 + b1 * r4) + (b2 + a6 * r4) * r8;
  return p * (dap_exciter_d2)((k + 1023) << 52); /* 2^k from its exponent bits */
}

/* log1p(e) for e in [0, 1], two lanes: 2 atanh(s) with s = e / (2 + e) <= 1/3, its series to s^33 (remainder below
   2e-18 relative). */
DAP_INLINE dap_exciter_d2 dap_exciter_log1p(dap_exciter_d2 e) {
  dap_exciter_d2 s = e / (2.0 + e), z = s * s, z2 = z * z, z4 = z2 * z2, z8 = z4 * z4; /* Estrin's scheme */
  dap_exciter_d2 a0 = 1.0 + z * (1.0 / 3.0), a1 = 1.0 / 5.0 + z * (1.0 / 7.0), a2 = 1.0 / 9.0 + z * (1.0 / 11.0);
  dap_exciter_d2 a3 = 1.0 / 13.0 + z * (1.0 / 15.0), a4 = 1.0 / 17.0 + z * (1.0 / 19.0);
  dap_exciter_d2 a5 = 1.0 / 21.0 + z * (1.0 / 23.0), a6 = 1.0 / 25.0 + z * (1.0 / 27.0);
  dap_exciter_d2 a7 = 1.0 / 29.0 + z * (1.0 / 31.0);
  dap_exciter_d2 b0 = a0 + a1 * z2, b1 = a2 + a3 * z2, b2 = a4 + a5 * z2, b3 = a6 + a7 * z2;
  dap_exciter_d2 q = ((b0 + b1 * z4) + (b2 + b3 * z4) * z8) + (z8 * z8) * (1.0 / 33.0);
  return (s + s) * q;
}

DAP_INLINE dap_exciter_d2 dap_exciter_select(dap_exciter_l2 mask, dap_exciter_d2 yes, dap_exciter_d2 no) {
  return (dap_exciter_d2)(((dap_exciter_l2)yes & mask) | ((dap_exciter_l2)no & ~mask));
}
DAP_INLINE dap_exciter_d2 dap_exciter_abs(dap_exciter_d2 x) {
  return (dap_exciter_d2)((dap_exciter_l2)x & 0x7fffffffffffffffLL);
}
/* exp(-2a) for a >= 0, the exponent clamped at -700, where exp is below 1e-304. */
DAP_INLINE dap_exciter_d2 dap_exciter_decay(dap_exciter_d2 a) {
  dap_exciter_d2 t = -2.0 * a;
  return dap_exciter_exp(dap_exciter_select(t > -700.0, t, (dap_exciter_d2){ -700.0, -700.0 }));
}
/* log cosh x = |x| + log1p(exp(-2|x|)) - log 2 on two lanes. */
DAP_INLINE dap_exciter_d2 dap_exciter_logcosh(dap_exciter_d2 x) {
  dap_exciter_d2 a = dap_exciter_abs(x);
  return a + dap_exciter_log1p(dap_exciter_decay(a)) - 0.69314718055994530942;
}

DAP_INLINE double dap_exciter_s(const dap_exciter *x, double u) {
  return x->odd * tanh(u) + x->biased * (tanh(u + DAP_EXCITER_BIAS) - x->tanh_b);
}
/* F on two lanes, one exp for both curves: exp(-2|u + b|) is exp(-2|u|) e^-1 for u >= 0, exp(-2|u|) e for u <= -b
   and e^-1 / exp(-2|u|) in between (b = 1/2). */
DAP_INLINE dap_exciter_d2 dap_exciter_F2(const dap_exciter *x, dap_exciter_d2 u) {
  dap_exciter_d2 v = u + DAP_EXCITER_BIAS, a = dap_exciter_abs(u), e = dap_exciter_decay(a);
  dap_exciter_d2 ev = dap_exciter_select(u >= 0.0, e * 0.36787944117144233,
                                         dap_exciter_select(v <= 0.0, e * 2.7182818284590452, 0.36787944117144233 / e));
  dap_exciter_d2 lu = a + dap_exciter_log1p(e) - 0.69314718055994530942;
  dap_exciter_d2 lv = dap_exciter_abs(v) + dap_exciter_log1p(ev) - 0.69314718055994530942;
  return x->odd * lu + x->biased * (lv - x->logcosh_b - x->tanh_b * u);
}

/* A new curve: F at every stored input again. */
DAP_INLINE void dap_exciter_refresh(dap_exciter *x) {
  for (uint32_t g = 0; g < x->groups; g++)
    for (uint32_t half = 0; half < 2; half++) x->group[g].f1[half] = dap_exciter_F2(x, x->group[g].x1[half]);
}

DAP_INLINE void dap_exciter_set(dap_exciter *x, uint32_t param, float value) {
  switch (param) {
    case DAP_EXCITER_FREQUENCY:
      x->frequency = dap_hz(value, 1000.0f, 16000.0f, x->sample_rate);
      dap_svf_highpass(&x->hp, tan(DAP_PI * (double)x->frequency / (double)x->sample_rate), 1.41421356237309504880);
      return;
    case DAP_EXCITER_DRIVE:
      x->drive_db = dap_clamp(value, 0.0f, 24.0f);
      x->scale = exp((double)x->drive_db * (2.302585092994045684 / 20.0)) * DAP_EXCITER_REFERENCE;
      x->inv_scale = 1.0 / x->scale;
      return; /* the stored input is already scaled: F of it is unchanged */
    case DAP_EXCITER_EVEN:
      x->even = dap_clamp(value, 0.0f, 1.0f);
      x->odd = 1.0 - (double)x->even;
      x->biased = (double)x->even / (1.0 - x->tanh_b * x->tanh_b);
      dap_exciter_refresh(x);
      return;
    case DAP_EXCITER_AMOUNT: x->amount = dap_clamp(value, 0.0f, 1.0f); return;
    default: return;
  }
}

DAP_INLINE void dap_exciter_reset(dap_exciter *x) {
  for (uint32_t g = 0; g < x->groups; g++) {
    dap_exciter_group *p = &x->group[g];
    p->hp1 = p->hp2 = (dap_svf4){ 0 };
    for (uint32_t half = 0; half < 2; half++) {
      p->power[half] = p->x1[half] = (dap_exciter_d2){ 0.0, 0.0 };
      p->f1[half] = dap_exciter_F2(x, p->x1[half]); /* 0 but for rounding in log cosh */
    }
  }
}

/* memory: dap_exciter_bytes(channels) bytes, 16-byte aligned. */
DAP_INLINE void dap_exciter_init(dap_exciter *x, float sample_rate, uint32_t channels, void *memory) {
  x->sample_rate = sample_rate;
  x->groups = (channels + 3u) / 4u;
  x->group = (dap_exciter_group *)memory;
  x->tanh_b = tanh(DAP_EXCITER_BIAS);
  x->follow = 1.0 - exp(-1.0 / (DAP_EXCITER_FOLLOW_S * (double)sample_rate));
  x->logcosh_b = dap_exciter_logcosh((dap_exciter_d2){ DAP_EXCITER_BIAS, DAP_EXCITER_BIAS })[0];
  for (uint32_t g = 0; g < x->groups; g++) x->group[g].x1[0] = x->group[g].x1[1] = (dap_exciter_d2){ 0.0, 0.0 };
  dap_exciter_set(x, DAP_EXCITER_FREQUENCY, 3000.0f);
  dap_exciter_set(x, DAP_EXCITER_DRIVE, 12.0f);
  dap_exciter_set(x, DAP_EXCITER_EVEN, 0.3f);
  dap_exciter_set(x, DAP_EXCITER_AMOUNT, 0.25f);
  dap_exciter_reset(x);
}

/* The saturated, antialiased wet signal of two lanes (`half` 0: lanes 0-1, 1: lanes 2-3) of h; `live` masks the lanes
   that carry a channel, so an idle lane's constant input never takes the scalar fallback. The band enters the curve
   divided by its RMS level L (at least the floor) and leaves it multiplied by L, so the curve sees the same level
   whatever the band's: s(u) L / scale with u = scale h / L, which is h wherever s is linear. */
DAP_INLINE dap_exciter_f2 dap_exciter_wet(const dap_exciter *x, dap_exciter_group *p, uint32_t half, dap_exciter_d2 hd,
                                          dap_exciter_l2 live) {
  const dap_exciter_d2 floor2 = { DAP_EXCITER_FLOOR * DAP_EXCITER_FLOOR, DAP_EXCITER_FLOOR * DAP_EXCITER_FLOOR };
  dap_exciter_d2 power = p->power[half] + x->follow * (hd * hd - p->power[half]);
  p->power[half] = power;
  dap_exciter_d2 level = __builtin_elementwise_sqrt(dap_exciter_select(power > floor2, power, floor2));
  dap_exciter_d2 u = x->scale * hd / level, x1 = p->x1[half], d = u - x1, fu = dap_exciter_F2(x, u);
  dap_exciter_d2 s = (fu - p->f1[half]) / d;
  dap_exciter_d2 ad = (dap_exciter_d2)((dap_exciter_l2)d & 0x7fffffffffffffffLL);
  dap_exciter_l2 near = ~(ad > DAP_ADAA_SATURATE_EPS) & live; /* NaN takes the fallback, as in the scalar test */
  if (near[0] | near[1])
    for (uint32_t l = 0; l < 2; l++)
      if (near[l]) s[l] = dap_exciter_s(x, 0.5 * (u[l] + x1[l]));
  p->x1[half] = u;
  p->f1[half] = fu;
  return __builtin_convertvector(s * (level * x->inv_scale), dap_exciter_f2);
}

/* in[c] and out[c] for c < channels (the count given to init); out may alias in. */
DAP_INLINE void dap_exciter_process(dap_exciter *x, const float *const *in, float *const *out, uint32_t channels,
                                    uint32_t frames) {
  const float amount = x->amount;
  const dap_svf_coefs hp = x->hp;
  for (uint32_t grp = 0; grp < x->groups; grp++) {
    dap_exciter_group *p = &x->group[grp];
    uint32_t c0 = 4 * grp, lanes = channels - c0 < 4 ? channels - c0 : 4;
    const dap_exciter_l2 live0 = { 0 < lanes ? -1 : 0, 1 < lanes ? -1 : 0 };
    const dap_exciter_l2 live1 = { 2 < lanes ? -1 : 0, 3 < lanes ? -1 : 0 };
    dap_svf4 hp1 = p->hp1, hp2 = p->hp2;
    for (uint32_t i = 0; i < frames; i++) {
      dap_v4 v = { 0.0f, 0.0f, 0.0f, 0.0f };
      for (uint32_t l = 0; l < lanes; l++) v[l] = in[c0 + l][i];
      dap_v4 h = dap_svf4_tick(&hp1, &hp, v);
      dap_exciter_d2 h01 = __builtin_convertvector(__builtin_shufflevector(h, h, 0, 1), dap_exciter_d2);
      dap_exciter_f2 w0 = dap_exciter_wet(x, p, 0, h01, live0), w1 = { 0.0f, 0.0f };
      if (lanes > 2) /* the same branch for the whole call */
        w1 = dap_exciter_wet(x, p, 1, __builtin_convertvector(__builtin_shufflevector(h, h, 2, 3), dap_exciter_d2), live1);
      dap_v4 added = dap_svf4_tick(&hp2, &hp, __builtin_shufflevector(w0, w1, 0, 1, 2, 3));
      if (amount != 0.0f) v += amount * added; /* the same branch for the whole call */
      for (uint32_t l = 0; l < lanes; l++) out[c0 + l][i] = v[l];
    }
    p->hp1.ic1 = dap_v4_flush(hp1.ic1);
    p->hp1.ic2 = dap_v4_flush(hp1.ic2);
    p->hp2.ic1 = dap_v4_flush(hp2.ic1);
    p->hp2.ic2 = dap_v4_flush(hp2.ic2);
    /* A NaN or infinite input left in the ADAA state or the level would make every later output NaN: such a lane
       restarts from 0. F2 of an unchanged lane is recomputed from the same value, so its bits stay. A mean square far
       under the floor's (1e-8) is 0 to the output: it is set to 0 before silence decays it into subnormals (about 7 s
       at 48 kHz), as the filters' states are flushed above. */
    for (uint32_t half = 0; half < 2; half++) {
      for (uint32_t l = 0; l < 2; l++) if (p->power[half][l] < 1e-30) p->power[half][l] = 0.0;
      dap_exciter_d2 a = p->x1[half], w = p->power[half];
      if (a[0] - a[0] == 0.0 && a[1] - a[1] == 0.0 && w[0] - w[0] == 0.0 && w[1] - w[1] == 0.0) continue;
      for (uint32_t l = 0; l < 2; l++)
        if (!(a[l] - a[l] == 0.0) || !(w[l] - w[l] == 0.0)) a[l] = 0.0, w[l] = 0.0;
      p->x1[half] = a;
      p->power[half] = w;
      p->f1[half] = dap_exciter_F2(x, a);
    }
  }
}

#endif
