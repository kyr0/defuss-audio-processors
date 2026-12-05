/* Clipper with a variable knee, antiderivative antialiasing and optional oversampling, one output per input channel.

   Curve (odd, C^1, with c the ceiling, k = (1 - knee) c and w = 3 (c - k)): f(x) = x for |x| <= k; for
   k < |x| < k + w, with t = |x| - k, f(x) = sign(x) (k + t - t^2/w + t^3/(3 w^2)); f(x) = sign(x) c beyond. The cubic
   leaves the line with slope 1 and reaches the ceiling with slope 0 and curvature 0 (f' = (1 - t/w)^2 >= 0, so the
   curve rises monotonically to exactly c). knee 0 is a hard clip at c; knee 1 bends from the origin on and reaches c
   at 3 c (+9.5 dB). The input is multiplied by the drive gain first; there is no output gain.

   Antialiasing. At oversampling 2x, 4x and 8x the driven input is upsampled through polyphase IIR halfbands
   (c/lib/halfband.h, L. de Soras' HIIR design: passband to 0.45 fs, about 98 dB stopband per stage), every oversampled
   sample goes through the curve with first-order antiderivative antialiasing (ADAA: J. D. Parker, V. Zavalishin, E. Le
   Bivic, "Reducing the aliasing of nonlinear waveshaping using continuous-time convolution", DAFx 2016; S. Bilbao, F.
   Esqueda, J. D. Parker, V. Valimaki, "Antiderivative antialiasing for memoryless nonlinearities", IEEE SPL 24(7),
   2017), and the result is filtered and decimated back. ADAA outputs the mean of f over the straight line between
   consecutive inputs a and b, (F(b) - F(a)) / (b - a). In float that quotient cancels when a and b are close
   (c/effects/adaa_saturate.h computes it in double and falls back to f at the midpoint below |b - a| = 1e-6). Here the
   curve is piecewise polynomial, so the mean is computed without cancellation: [a, b] is cut at the five segments'
   bounds, each piece's mean is a polynomial in its clamped end points (for the line (u + v)/2, for the cubic k + (u +
   v)/2 - (u^2 + uv + v^2)/(3w) + (u + v)(u^2 + v^2)/(12 w^2) in t), and the means are weighted by the pieces' lengths
   over b - a. Within one segment that weight is exactly 1, so no tolerance is needed: only b = a exactly falls back to
   f(b). Everything runs in float on four lanes.
   At oversampling 1x the curve runs plain, without ADAA: first-order ADAA averages consecutive samples in the linear
   region too, (a + b)/2, a lowpass of -3 dB at fs/4 (11 kHz at 44.1 kHz) and half a sample of delay, which a clipper at
   the base rate must not impose on everything it does not clip. So 1x passes the input bit for bit below the knee
   and aliases like any memoryless clipper. At 2x and above the ADAA average sits at the high rate: its droop at
   20 kHz is -2.0 dB at 2x, -0.47 dB at 4x and -0.12 dB at 8x for 48 kHz (cos(pi f / (F fs))).
   Ceiling and safety. The ADAA mean of f never exceeds c, but band-limiting a clipped wave makes it ring (Gibbs): after
   the decimating halfbands, peaks overshoot the ceiling (author's probe at 48 kHz, 2026-12-05: +2.4 to +2.6 dB on a 5
   kHz sine driven 18 dB into a hard clip, +0.7 dB at 1 kHz, +0.07 dB at 110 Hz; less with a soft knee). With `safety`
   off, the default, the oversampled output stays band-limited, overshoot included: oversampling is there to cut
   aliasing, so the ceiling is the clip level of the curve, not a bound on the output. Where every sample must stay
   below a ceiling, follow the clipper with the true-peak limiter (effects/limiter), which also catches the overs
   between samples, or turn `safety` on: the output is then clamped to [-c, c] after decimation, so no sample exceeds
   the ceiling, but the clamp clips the overshoot again at the base rate and brings back much of the aliasing the
   oversampling removed. A memoryless clipper cannot have both: the band-limited version of a clipped wave exceeds the
   clip level. Measured aliasing (energy outside the harmonics relative to the fundamental, 48 kHz, +18 dB drive, hard
   knee) at 1x / 2x / 4x / 8x: 5 kHz sine -14.7 / -49.3 / -69.4 / -80.6 dB with safety off, -14.7 / -23.4 / -22.6 /
   -22.7 dB with it on; 1010 Hz -41.1 / -72.9 / -90.2 / -109.0 off, -41.1 / -45.2 / -44.8 / -44.7 on; 110 Hz -69.3 /
   -91.0 / -91.0 / -90.8 off, -69.3 / -75.5 / -75.2 / -75.1 on (author's probe, 2026-12-05). At 1x the curve never
   exceeds c and safety changes nothing.

   Why this design: oversampling alone still folds back every harmonic above the oversampled Nyquist, at full level for
   a hard clip; ADAA alone dulls the top octave at the base rate. Together at 4x, the default, the 5 kHz aliasing above
   falls by 55 dB (safety off) with -0.47 dB at 20 kHz in the linear region. IIR halfbands cost a fraction of an
   equivalent FIR and add no integer latency; their price is phase: below the knee at 2x and above the output is the
   input through an allpass-like chain whose DC group delay is 3.364 (2x), 4.481 (4x) and 4.944 (8x) samples (the
   halfbands' 3.114, 4.356, 4.881 of c/lib/halfband.h plus half an oversampled sample of ADAA).

   Parameters: drive (dB, 0 to 24, default 0), ceiling (dBFS, -24 to 0, default 0), knee (0 to 1, default 0),
   oversampling (0 to 3: 1x, 2x, 4x, 8x, default 2 = 4x), safety (0 off, 1 on, default 0). Enumerations round to the
   nearest integer. A change applies from the next sample; an oversampling change clears the halfbands and the ADAA
   memory (the filters of the old rate mean nothing at the new one), which a reset does too.
   Lanes. Channels run in the lanes of f32x4 vectors, four per vector. A group of one or two channels (mono, stereo,
   the last group of an odd count) packs instead: both paths of each halfband in one vector (dap_oversampler_up2 and
   down2 of c/lib/halfband.h) and two consecutive oversampled samples per ADAA, {previous, earlier} against {earlier,
   later}. Every lane computes the same operations as in the four-lane layout, so both give the same bits. Each
   oversampling factor has its own loop with the stage count a constant, so every allpass chain unrolls.
   VERIFIED (scripts/ab.mjs against the build before these changes, 2026-12-05, Apple M5 Max, load average 8 to 14,
   10 rounds of 1 s after 20 s of warm-up, median ns per sample, stereo, drive 12 dB, Node 26.13.1 / Bun 1.4.3,
   identical output): 2x 14.9 -> 7.8 / 16.9 -> 8.3 (x0.53 / x0.49), 4x 35.7 -> 17.9 / 36.8 -> 18.5 (x0.50 / x0.50),
   8x 63.6 -> 38.2 / 68.6 -> 42.7 (x0.60 / x0.62); mono at 4x 73.5 -> 33.3 in Node (x0.45). The unrolled loops alone
   gave x0.70 / x0.67 at 4x (12 rounds); one division per ADAA instead of four, x0.99 / x1.01, was dropped.
   VERIFIED: per tests/effects/nonfinite.test.ts, one NaN and one infinite input sample leave the output finite again
   from the next process block on, at the clean render's level (fix of the 2026-12-05 review).
   VERIFIED: tests/effects/clipper.test.ts checks that no output sample exceeds the ceiling at 1x and with safety on at
   every oversampling (hot 5 kHz and 110 Hz sines and noise, knees 0, 0.4 and 1, ceilings 0, -6 and -24 dBFS, +24 dB
   drive); that with safety off the 2x, 4x and 8x outputs of a 0.5 sine at +18 dB drive into a hard clip at 0 dBFS (48
   kHz) peak above the ceiling, by at most 2.6 dB at 5 kHz and 0.1 dB at 110 Hz; that oversampling 0 with drive 0 dB
   passes a signal below the knee bit for bit, -0 included; that the module equals a double-precision model of this
   header (the curve from its antiderivative, HIIR's halfbands, the clamp) within 2e-5 at every oversampling, safety on
   and off; that the aliasing of a 5 kHz sine at +18 dB drive (knee 0 and 0.5, 44.1 and 48 kHz) is at least 30 dB below
   the 1x clipper's at 2x, 4x and 8x with safety off and at least 5 dB below with it on; that below the knee the
   oversampled path's gain is cos(pi f / (F fs)) within 1e-4 dB to 0.45 fs and its DC group delay the one stated; and
   that six channels (a four-lane group and a packed pair) equal their mono renders bit for bit at every oversampling,
   so the two layouts compute the same bits. Flipping the sign of the lower cubic piece of the ADAA mean fails
   the model and aliasing tests (mutation check, 2026-12-05). */
#ifndef DAP_CLIPPER_H
#define DAP_CLIPPER_H

#include "../lib/halfband.h"

enum {
  DAP_CLIPPER_DRIVE,
  DAP_CLIPPER_CEILING,
  DAP_CLIPPER_KNEE,
  DAP_CLIPPER_OVERSAMPLING,
  DAP_CLIPPER_SAFETY,
  DAP_CLIPPER_PARAMS
};

/* Per four channels: the oversampler and the last oversampled input (ADAA). */
typedef struct {
  dap_oversampler os;
  dap_v4 prev;
} dap_clipper_group;

typedef struct {
  float drive_db, ceiling_db, knee;
  float gain, c, k, w, iw; /* drive gain, ceiling, knee start, knee width 3 (c - k), 1/w (0 when w = 0) */
  uint32_t stages, groups, safety;
  dap_clipper_group *group;
} dap_clipper;

DAP_INLINE size_t dap_clipper_bytes(uint32_t channels) {
  return (size_t)((channels + 3u) / 4u) * sizeof(dap_clipper_group);
}

DAP_INLINE float dap_clipper_db(float db) { return (float)exp((double)db * (2.302585092994045684 / 20.0)); }

DAP_INLINE void dap_clipper_curve_update(dap_clipper *s) {
  s->gain = dap_clipper_db(s->drive_db);
  s->c = dap_clipper_db(s->ceiling_db);
  s->k = (1.0f - s->knee) * s->c;
  s->w = 3.0f * (s->c - s->k);
  s->iw = s->w > 0.0f ? 1.0f / s->w : 0.0f;
}

DAP_INLINE void dap_clipper_reset(dap_clipper *s) {
  for (uint32_t g = 0; g < s->groups; g++) {
    dap_oversampler_reset(&s->group[g].os);
    s->group[g].prev = (dap_v4){ 0.0f, 0.0f, 0.0f, 0.0f };
  }
}

DAP_INLINE void dap_clipper_set(dap_clipper *s, uint32_t param, float value) {
  switch (param) {
    case DAP_CLIPPER_DRIVE: s->drive_db = dap_clamp(value, 0.0f, 24.0f); break;
    case DAP_CLIPPER_CEILING: s->ceiling_db = dap_clamp(value, -24.0f, 0.0f); break;
    case DAP_CLIPPER_KNEE: s->knee = dap_clamp(value, 0.0f, 1.0f); break;
    case DAP_CLIPPER_OVERSAMPLING: {
      uint32_t stages = (uint32_t)dap_clamp(value + 0.5f, 0.0f, 3.0f);
      if (stages != s->stages) {
        s->stages = stages;
        for (uint32_t g = 0; g < s->groups; g++) s->group[g].os.stages = stages;
        dap_clipper_reset(s);
      }
      return;
    }
    case DAP_CLIPPER_SAFETY: s->safety = dap_clamp(value, 0.0f, 1.0f) >= 0.5f; return;
    default: return;
  }
  dap_clipper_curve_update(s);
}

/* memory: dap_clipper_bytes(channels) bytes, 16-byte aligned. */
DAP_INLINE void dap_clipper_init(dap_clipper *s, float sample_rate, uint32_t channels, void *memory) {
  (void)sample_rate; /* the halfbands are designed relative to the rate */
  s->groups = (channels + 3u) / 4u;
  s->group = (dap_clipper_group *)memory;
  s->stages = 2;
  for (uint32_t g = 0; g < s->groups; g++) dap_oversampler_init(&s->group[g].os, s->stages);
  s->drive_db = 0.0f;
  s->ceiling_db = 0.0f;
  s->knee = 0.0f;
  s->safety = 0;
  dap_clipper_curve_update(s);
  dap_clipper_reset(s);
}

/* Lane-wise helpers on clang's generic vectors (compare gives all-ones lanes). */
DAP_INLINE dap_v4 dap_clipper_select(dap_v4i mask, dap_v4 yes, dap_v4 no) {
  return (dap_v4)(((dap_v4i)yes & mask) | ((dap_v4i)no & ~mask));
}
DAP_INLINE dap_v4 dap_clipper_min(dap_v4 a, dap_v4 b) { return dap_clipper_select(a < b, a, b); }
DAP_INLINE dap_v4 dap_clipper_max(dap_v4 a, dap_v4 b) { return dap_clipper_select(a > b, a, b); }
/* The ADAA state of the last input: a NaN or infinite one would make every later output NaN, so it becomes 0. */
DAP_INLINE dap_v4 dap_clipper_finite(dap_v4 v) {
  return (dap_v4)((dap_v4i)v & ((v <= 3.40282347e38f) & (v >= -3.40282347e38f)));
}

DAP_INLINE dap_v4 dap_clipper_clamp(dap_v4 x, float lo, float hi) {
  return dap_clipper_min(dap_clipper_max(x, (dap_v4){ lo, lo, lo, lo }), (dap_v4){ hi, hi, hi, hi });
}

/* f(x): |x| through the line, the cubic and the ceiling, with x's sign put back (so -0 stays -0). */
DAP_INLINE dap_v4 dap_clipper_curve(const dap_clipper *s, dap_v4 x) {
  dap_v4i sign = (dap_v4i)x & (int32_t)0x80000000;
  dap_v4 ax = (dap_v4)((dap_v4i)x & 0x7fffffff);
  dap_v4 t = dap_clipper_clamp(ax - s->k, 0.0f, s->w), r = t * s->iw;
  dap_v4 m = dap_clipper_min(ax, (dap_v4){ s->k, s->k, s->k, s->k }) + t * (1.0f - r + r * r * (1.0f / 3.0f));
  return (dap_v4)((dap_v4i)m | sign);
}

/* Mean of the cubic piece over t in [u, v] (both in [0, w]), without its offset k. */
DAP_INLINE dap_v4 dap_clipper_cubic_mean(const dap_clipper *s, dap_v4 u, dap_v4 v) {
  dap_v4 sum = u + v;
  return 0.5f * sum - (u * u + u * v + v * v) * (s->iw * (1.0f / 3.0f)) +
         sum * (u * u + v * v) * (s->iw * s->iw * (1.0f / 12.0f));
}

/* First-order ADAA: the mean of f over [a, b], segment by segment; f(b) where b = a. */
DAP_INLINE dap_v4 dap_clipper_adaa(const dap_clipper *s, dap_v4 a, dap_v4 b) {
  float k = s->k, e = s->k + s->w;
  dap_v4 d = b - a;
  /* the line, [-k, k] */
  dap_v4 al = dap_clipper_clamp(a, -k, k), bl = dap_clipper_clamp(b, -k, k);
  dap_v4 y = (bl - al) / d * (0.5f * (al + bl));
  /* the cubic above, t = x - k in [0, w], and below, t = -x - k */
  dap_v4 up = dap_clipper_clamp(a, k, e) - k, vp = dap_clipper_clamp(b, k, e) - k;
  y += (vp - up) / d * (k + dap_clipper_cubic_mean(s, up, vp));
  dap_v4 un = -dap_clipper_clamp(a, -e, -k) - k, vn = -dap_clipper_clamp(b, -e, -k) - k;
  y += (vn - un) / d * (k + dap_clipper_cubic_mean(s, un, vn)); /* f = -p(t), dx = -dt */
  /* the ceilings, beyond +-e */
  dap_v4 ev = { e, e, e, e }, nev = { -e, -e, -e, -e };
  dap_v4 high = dap_clipper_max(b, ev) - dap_clipper_max(a, ev);
  dap_v4 low = dap_clipper_min(b, nev) - dap_clipper_min(a, nev);
  y += (high - low) / d * s->c;
  return dap_clipper_select(d == 0.0f, dap_clipper_curve(s, b), y);
}

/* One group's frames at a constant `stages`, so the halfband chains unroll. */
DAP_INLINE void dap_clipper_run(const dap_clipper *curve, dap_clipper_group *g, const float *const *in,
                                float *const *out, uint32_t c0, uint32_t lanes, uint32_t frames, float c,
                                uint32_t stages) {
  const uint32_t factor = 1u << stages;
  dap_v4 prev = g->prev;
  for (uint32_t i = 0; i < frames; i++) {
    dap_v4 x = { 0.0f, 0.0f, 0.0f, 0.0f };
    for (uint32_t l = 0; l < lanes; l++) x[l] = in[c0 + l][i];
    x *= curve->gain;
    dap_v4 y;
    if (factor == 1) {
      y = dap_clipper_curve(curve, x);
    } else {
      dap_v4 buf[1u << DAP_OVERSAMPLER_MAX_STAGES];
      dap_oversampler_up_n(&g->os, x, buf, stages);
      for (uint32_t j = 0; j < factor; j++) {
        dap_v4 b = buf[j];
        buf[j] = dap_clipper_adaa(curve, prev, b);
        prev = b;
      }
      y = dap_oversampler_down_n(&g->os, buf, stages);
    }
    if (c < 3.0e38f) y = dap_clipper_clamp(y, -c, c); /* no clamp with safety off: it would turn NaN into -c */
    for (uint32_t l = 0; l < lanes; l++) out[c0 + l][i] = y[l];
  }
  g->prev = dap_clipper_finite(prev);
}

/* dap_clipper_run for one or two channels at stages 1 to 3: both paths of every halfband in one vector, and the ADAA
   on two oversampled samples at once, {previous, earlier} against {earlier, later}. Bit for bit the same output. */
DAP_INLINE void dap_clipper_run2(const dap_clipper *curve, dap_clipper_group *g, const float *const *in,
                                 float *const *out, uint32_t c0, uint32_t lanes, uint32_t frames, float c,
                                 uint32_t stages) {
  const uint32_t count = 1u << (stages - 1);
  dap_v4 prev = __builtin_shufflevector(g->prev, g->prev, 0, 1, 0, 1); /* the last sample in lanes 2-3 */
  for (uint32_t i = 0; i < frames; i++) {
    dap_v4 x = { 0.0f, 0.0f, 0.0f, 0.0f };
    for (uint32_t l = 0; l < lanes; l++) x[l] = in[c0 + l][i];
    x *= curve->gain;
    dap_v4 pairs[1u << (DAP_OVERSAMPLER_MAX_STAGES - 1)];
    dap_oversampler_up2(&g->os, x, pairs, stages);
    for (uint32_t j = 0; j < count; j++) {
      dap_v4 b = pairs[j];
      pairs[j] = dap_clipper_adaa(curve, __builtin_shufflevector(prev, b, 2, 3, 4, 5), b);
      prev = b;
    }
    dap_v4 y = dap_oversampler_down2(&g->os, pairs, stages);
    if (c < 3.0e38f) y = dap_clipper_clamp(y, -c, c);
    for (uint32_t l = 0; l < lanes; l++) out[c0 + l][i] = y[l];
  }
  g->prev = dap_clipper_finite(__builtin_shufflevector(prev, prev, 2, 3, 2, 3));
}

/* in[c] and out[c] for c < channels (the count given to init); out may alias in. */
DAP_INLINE void dap_clipper_process(dap_clipper *s, const float *const *in, float *const *out, uint32_t channels,
                                    uint32_t frames) {
  const float c = s->safety || s->stages == 0 ? s->c : 3.4e38f; /* at 1x the curve never exceeds c anyway */
  const dap_clipper curve = *s; /* a local copy: the curve stays in registers, not reloaded after every store */
  for (uint32_t grp = 0; grp < s->groups; grp++) {
    dap_clipper_group *g = &s->group[grp];
    uint32_t c0 = 4 * grp, lanes = channels - c0 < 4 ? channels - c0 : 4;
    if (lanes <= 2 && s->stages > 0) { /* mono and stereo: the packed paths */
      switch (s->stages) {
        case 1: dap_clipper_run2(&curve, g, in, out, c0, lanes, frames, c, 1); break;
        case 2: dap_clipper_run2(&curve, g, in, out, c0, lanes, frames, c, 2); break;
        default: dap_clipper_run2(&curve, g, in, out, c0, lanes, frames, c, 3); break;
      }
      dap_oversampler_flush(&g->os);
      continue;
    }
    switch (s->stages) { /* the mode is fixed between parameter changes */
      case 0: dap_clipper_run(&curve, g, in, out, c0, lanes, frames, c, 0); break;
      case 1: dap_clipper_run(&curve, g, in, out, c0, lanes, frames, c, 1); break;
      case 2: dap_clipper_run(&curve, g, in, out, c0, lanes, frames, c, 2); break;
      default: dap_clipper_run(&curve, g, in, out, c0, lanes, frames, c, 3); break;
    }
    dap_oversampler_flush(&g->os);
  }
}

#endif
