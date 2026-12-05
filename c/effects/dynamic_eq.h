/* Dynamic equalizer with one band: a bell, low shelf or high shelf whose gain is a static gain plus a dynamic gain
   that a detector band drives. One output per input channel; the detection is linked, so every channel gets the same
   band gain. With a negative range on a bell or high shelf at 6 to 8 kHz it is this library's de-esser: the band cuts
   only while sibilance is loud and leaves the rest of the voice alone.

   Band: a linear trapezoidal state-variable filter (A. Simper, "Linear Trapezoidal Integrated SVF", Cytomic 2013,
   https://cytomic.com/files/dsp/SvfLinearTrapOptimised2.pdf; the topology of c/filters/trapezoidal_svf.h) with
   g = tan(pi frequency / fs), k = 1 / q and A = 10^(G / 40) for the band gain G in dB, per type:
     bell:       k = 1 / (q A), out = x + k (A^2 - 1) v1
     lowShelf:   g = g / sqrt A, out = x + k (A - 1) v1 + (A^2 - 1) v2
     highShelf:  g = g sqrt A, out = A^2 x + k (1 - A) A v1 + (1 - A^2) v2
   the bilinear transforms of the analog prototypes (s^2 + s k A + 1) / (s^2 + s k / A + 1) for the bell and the
   RBJ Audio EQ Cookbook's shelves, prewarped at `frequency`. G can change on every sample, so the coefficients are
   computed per sample, A through futils' fast exp2 (c/lib/dynamics.h); a sample whose G equals the previous sample's
   reuses its coefficients, which are the same bits, so a steady gain (below the threshold, or a cut held at the
   range) skips the exp2, the divisions and the square root.

   Detector: each channel passes an SVF bandpass with 0 dB peak gain (k v1) at `detectorFrequency` (below 20 Hz, so
   0: the band's frequency) with `detectorQ`; the level is the larger |bandpass| in dB (floor -120 dB). The gain
   computer of Giannoulis, Massberg and Reiss ("Digital Dynamic Range Compressor Design - A Tutorial and Analysis",
   JAES 60(6), 2012) with a hard knee gives the reduction r = (1 - 1/ratio) (level - threshold) above the threshold,
   0 below; their smooth branching detector follows r in dB with `attack` and `release` (a = exp(-1 / (t fs))). The
   dynamic gain is -min(r, -range) for a negative range (a cut above the threshold, at most |range|), +min(r, range)
   for a positive one (a boost above the threshold), and G = gain + dynamic gain. `listen` outputs the detector's
   bandpass instead, to tune detectorFrequency and detectorQ by ear.

   Why this design: a dynamic bell changes only the region it detects, where a split-band de-esser, which compresses
   everything above a crossover, dulls the whole top end on every "s". The detector band is separate from the band
   it moves, so a narrow detector can catch a sibilant peak while a wider bell or a shelf cuts. Following the
   reduction in dB after the gain computer is the placement the paper recommends. The state-variable band takes a new
   gain on every sample without the transients a direct-form biquad's coefficient jumps cause. No lookahead and no
   latency: the cut starts with the first loud sample in the detector band and covers 1 - 1/e of its depth in
   `attack`.

   Parameters: type (0 bell, 1 lowShelf, 2 highShelf; default 0), frequency (Hz, 20 to 20000, default 7000, at most
   0.49 fs), q (0.1 to 10, default 1), gain (dB, -24 to 24, default 0: the static band gain), threshold (dB, -60 to 0,
   default -30), ratio (1 to 20, default 4), range (dB, -24 to 24, default -12), attack (s, 0 to 0.5, default 0.002),
   release (s, 0 to 2, default 0.08), detectorFrequency (Hz, 0 to 20000, default 0; below 20 Hz the band's
   frequency), detectorQ (0.1 to 10, default 2), listen (0 off, 1 on; default 0). Changes apply from the next sample
   and keep the filter states, so a type change clicks. A reset clears both filters and the follower.

   Neutral setting: with gain 0 and range 0, G is exactly 0 dB on every sample, and wherever G is exactly 0 the module
   outputs x itself rather than the filter's sum, so the input passes bit for bit.

   VERIFIED: per tests/effects/nonfinite.test.ts, one NaN and one infinite input sample leave the output finite again
   from the next process block on, at the clean render's level (fix of the 2026-12-05 review).
   VERIFIED: tests/effects/dynamic_eq.test.ts at 48 kHz: below the threshold, the impulse responses of a bell at 7 kHz
   (q 1, +-9 dB) and 300 Hz (q 4, +6 dB), a low shelf at 200 Hz (q 0.707 +6 dB, q 2 -12 dB) and a high shelf at 6 kHz
   (q 0.707 -6 dB, q 2 +12 dB) are within 0.001 dB of their analog prototypes at the prewarped frequency from 20 Hz
   to 20 kHz (1e-4 dB measured); a steady 1 kHz tone at the band and detector frequency (attack 0, release 1 s) comes
   out with the band gain gain + dynamic gain within 0.005 dB (7e-4 dB measured) at -40, -20 and -6 dB, ratios 2 and
   4, ranges -12, -6 and +6 dB and gains 0 and 3 dB; a -20 dB tone at 1 kHz with threshold -25 dB passes bit for bit
   when the detector sits at 2 kHz (its bandpass reads -30 dB) and is cut when it sits at 1 kHz; noise and tone
   bursts under four settings, listen among them, follow a double-precision model of this header within 3e-5 of the
   peak (8e-6 measured); gain 0 with range 0 passes noise and a 7 kHz tone bit for bit for every type; a reset at
   frame n gives a fresh instance's output from n on (tests/runtime.test.ts too). Swapping the sign of range, or the
   attack and release coefficients, fails these tests (checked by mutation, 2026-12-05).
   Lanes: up to four channels run in the lanes of f32x4 vectors (detector and band; the linked level is the larger
   lane), more channels in a scalar loop; each lane computes the scalar loop's operations, bit for bit.
   VERIFIED (scripts/ab.mjs against the build that recomputed every sample in scalar code, 2026-12-05, Apple M5 Max,
   load average 8 to 14, 12 rounds of 1 s after 20 s of warm-up, median ns per sample, stereo noise, Node 26.13.1 /
   Bun 1.4.3, identical output): defaults (a cut held at the range most of the time) 11.6 -> 6.0 / 11.9 -> 6.6
   (x0.52 / x0.55); threshold 0 dB (no cut) x0.42 / x0.57; a gain that moves on every sample (range -24, threshold
   -40, ratio 2) 14.9 -> 14.3 / 10.7 -> 10.7 (x0.96 / x1.00). Lanes without the reuse gave x1.01 / x1.10 at the
   defaults; the reuse without lanes x1.00 / x1.16 on the moving gain. */
#ifndef DAP_DYNAMIC_EQ_H
#define DAP_DYNAMIC_EQ_H

#include "../lib/dynamics.h"

enum {
  DAP_DYNAMIC_EQ_TYPE = 0,
  DAP_DYNAMIC_EQ_FREQUENCY = 1,
  DAP_DYNAMIC_EQ_Q = 2,
  DAP_DYNAMIC_EQ_GAIN = 3,
  DAP_DYNAMIC_EQ_THRESHOLD = 4,
  DAP_DYNAMIC_EQ_RATIO = 5,
  DAP_DYNAMIC_EQ_RANGE = 6,
  DAP_DYNAMIC_EQ_ATTACK = 7,
  DAP_DYNAMIC_EQ_RELEASE = 8,
  DAP_DYNAMIC_EQ_DETECTOR_FREQUENCY = 9,
  DAP_DYNAMIC_EQ_DETECTOR_Q = 10,
  DAP_DYNAMIC_EQ_LISTEN = 11,
  DAP_DYNAMIC_EQ_PARAMS = 12
};
enum { DAP_DYNAMIC_EQ_BELL = 0, DAP_DYNAMIC_EQ_LOW_SHELF = 1, DAP_DYNAMIC_EQ_HIGH_SHELF = 2 };

#define DAP_DYNAMIC_EQ_CHANNELS 32u

typedef struct {
  float sample_rate;
  uint32_t type, listen;
  float frequency, q, gain, threshold, ratio, range, detector_frequency, detector_q;
  dap_dyn_curve curve;
  float attack, release;    /* follower coefficients */
  float g, k;               /* the band's tan(pi f / fs) and 1 / q */
  float sign, depth;        /* range = sign * depth */
  dap_dyn_svf detector;
  dap_dyn_follower reduction; /* the followed reduction, dB */
  float band[DAP_DYNAMIC_EQ_CHANNELS][2], detect[DAP_DYNAMIC_EQ_CHANNELS][2];
} dap_dynamic_eq;

DAP_INLINE void dap_dynamic_eq_update(dap_dynamic_eq *e) {
  float f = dap_hz(e->frequency, 20.0f, 20000.0f, e->sample_rate);
  e->g = (float)dap_prewarp(f, e->sample_rate);
  e->k = (float)(1.0 / (double)e->q);
  float df = e->detector_frequency >= 20.0f ? e->detector_frequency : f;
  dap_dyn_svf_set(&e->detector, df, e->detector_q, e->sample_rate);
  dap_dyn_curve_set(&e->curve, e->threshold, e->ratio, 0.0f);
  e->sign = e->range < 0.0f ? -1.0f : 1.0f;
  e->depth = fabsf(e->range);
}

DAP_INLINE void dap_dynamic_eq_set(dap_dynamic_eq *e, uint32_t param, float value) {
  switch (param) {
    case DAP_DYNAMIC_EQ_TYPE: e->type = (uint32_t)dap_clamp(value + 0.5f, 0.0f, 2.0f); return;
    case DAP_DYNAMIC_EQ_FREQUENCY: e->frequency = dap_clamp(value, 20.0f, 20000.0f); break;
    case DAP_DYNAMIC_EQ_Q: e->q = dap_clamp(value, 0.1f, 10.0f); break;
    case DAP_DYNAMIC_EQ_GAIN: e->gain = dap_clamp(value, -24.0f, 24.0f); return;
    case DAP_DYNAMIC_EQ_THRESHOLD: e->threshold = dap_clamp(value, -60.0f, 0.0f); break;
    case DAP_DYNAMIC_EQ_RATIO: e->ratio = dap_clamp(value, 1.0f, 20.0f); break;
    case DAP_DYNAMIC_EQ_RANGE: e->range = dap_clamp(value, -24.0f, 24.0f); break;
    case DAP_DYNAMIC_EQ_ATTACK:
      e->attack = dap_dyn_coefficient(dap_clamp(value, 0.0f, 0.5f), e->sample_rate);
      return;
    case DAP_DYNAMIC_EQ_RELEASE:
      e->release = dap_dyn_coefficient(dap_clamp(value, 0.0f, 2.0f), e->sample_rate);
      return;
    case DAP_DYNAMIC_EQ_DETECTOR_FREQUENCY: e->detector_frequency = dap_clamp(value, 0.0f, 20000.0f); break;
    case DAP_DYNAMIC_EQ_DETECTOR_Q: e->detector_q = dap_clamp(value, 0.1f, 10.0f); break;
    case DAP_DYNAMIC_EQ_LISTEN: e->listen = (uint32_t)dap_clamp(value + 0.5f, 0.0f, 1.0f); return;
    default: return;
  }
  dap_dynamic_eq_update(e);
}

DAP_INLINE void dap_dynamic_eq_reset(dap_dynamic_eq *e) {
  for (uint32_t c = 0; c < DAP_DYNAMIC_EQ_CHANNELS; c++)
    e->band[c][0] = e->band[c][1] = e->detect[c][0] = e->detect[c][1] = 0.0f;
  e->reduction.input = e->reduction.distance = 0.0f;
}

DAP_INLINE void dap_dynamic_eq_init(dap_dynamic_eq *e, float sample_rate) {
  e->sample_rate = sample_rate;
  e->type = DAP_DYNAMIC_EQ_BELL;
  e->listen = 0;
  e->frequency = 7000.0f;
  e->q = 1.0f;
  e->gain = 0.0f;
  e->threshold = -30.0f;
  e->ratio = 4.0f;
  e->range = -12.0f;
  e->detector_frequency = 0.0f;
  e->detector_q = 2.0f;
  dap_dynamic_eq_set(e, DAP_DYNAMIC_EQ_ATTACK, 0.002f);
  dap_dynamic_eq_set(e, DAP_DYNAMIC_EQ_RELEASE, 0.08f);
  dap_dynamic_eq_update(e);
  dap_dynamic_eq_reset(e);
}

/* `type` is a constant at each call site, so each type compiles to its own loop. */
DAP_INLINE void dap_dynamic_eq_run(dap_dynamic_eq *e, const float *const *in, float *const *out, uint32_t channels,
                                   uint32_t frames, uint32_t type) {
  const dap_dyn_svf det = e->detector;
  const dap_dyn_curve curve = e->curve;
  const float g0 = e->g, k0 = e->k, gain = e->gain, sign = e->sign, depth = e->depth;
  const float attack = e->attack, release = e->release;
  const uint32_t listen = e->listen;
  dap_dyn_follower follower = e->reduction;
  float bp[DAP_DYNAMIC_EQ_CHANNELS];
  for (uint32_t i = 0; i < frames; i++) {
    float level = 0.0f;
    for (uint32_t c = 0; c < channels; c++) {
      float low;
      float b = det.k * dap_dyn_svf_tick(&det, e->detect[c], dap_dyn_sane(in[c][i]), &low);
      float v = fabsf(b);
      level = v > level ? v : level; /* NaN counts as 0 */
      bp[c] = b;
    }
    float y = dap_dyn_follow(&follower, dap_dyn_reduction(&curve, dap_dyn_db(level)), attack, release);
    float db = gain + sign * (y < depth ? y : depth);
    float a = dap_dyn_gain(0.5f * db), a2 = a * a; /* A = 10^(db / 40) */
    dap_dyn_svf band;
    float m0 = 1.0f, m1, m2 = 0.0f, g = g0, k = k0;
    if (type == DAP_DYNAMIC_EQ_BELL) {
      k = k0 / a;
      m1 = k * (a2 - 1.0f);
    } else if (type == DAP_DYNAMIC_EQ_LOW_SHELF) {
      g = g0 / sqrtf(a);
      m1 = k * (a - 1.0f);
      m2 = a2 - 1.0f;
    } else {
      g = g0 * sqrtf(a);
      m0 = a2;
      m1 = k * (1.0f - a) * a;
      m2 = 1.0f - a2;
    }
    band.k = k;
    band.a1 = 1.0f / (1.0f + g * (g + k));
    band.a2 = g * band.a1;
    band.a3 = g * band.a2;
    for (uint32_t c = 0; c < channels; c++) {
      float x = in[c][i], v2, v1 = dap_dyn_svf_tick(&band, e->band[c], x, &v2);
      float eq = db != 0.0f ? m0 * x + m1 * v1 + m2 * v2 : x;
      out[c][i] = listen ? bp[c] : eq;
    }
  }
  e->reduction = follower;
  for (uint32_t c = 0; c < channels; c++) {
    e->band[c][0] = dap_dyn_flush(e->band[c][0]), e->band[c][1] = dap_dyn_flush(e->band[c][1]);
    e->detect[c][0] = dap_dyn_flush(e->detect[c][0]), e->detect[c][1] = dap_dyn_flush(e->detect[c][1]);
  }
}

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

/* dap_dyn_svf_tick on four lanes with shared coefficients; returns v1 and stores v2 in *low. */
DAP_INLINE dap_v4 dap_dynamic_eq_tick4(const dap_dyn_svf *f, dap_v4 *ic1, dap_v4 *ic2, dap_v4 x, dap_v4 *low) {
  dap_v4 v3 = x - *ic2;
  dap_v4 v1 = f->a1 * *ic1 + f->a2 * v3;
  dap_v4 v2 = *ic2 + f->a2 * *ic1 + f->a3 * v3;
  *ic1 = 2.0f * v1 - *ic1;
  *ic2 = 2.0f * v2 - *ic2;
  *low = v2;
  return v1;
}

/* dap_dynamic_eq_run for up to four channels, one per lane, with the filter states in locals. Every lane computes
   what the scalar loop computes for its channel, so the output is the same bit for bit. */
DAP_INLINE void dap_dynamic_eq_run4(dap_dynamic_eq *e, const float *const *in, float *const *out, uint32_t channels,
                                    uint32_t frames, uint32_t type) {
  const dap_dyn_svf det = e->detector;
  const dap_dyn_curve curve = e->curve;
  const float g0 = e->g, k0 = e->k, gain = e->gain, sign = e->sign, depth = e->depth;
  const float attack = e->attack, release = e->release;
  const uint32_t listen = e->listen;
  dap_dyn_follower follower = e->reduction;
  dap_dyn_svf band = { 0.0f, 0.0f, 0.0f, 0.0f };
  float m0 = 1.0f, m1 = 0.0f, m2 = 0.0f, last = 0.0f;
  int fresh = 1; /* the coefficients of the last gain, recomputed only when the gain changes */
  dap_v4 d1 = { 0.0f, 0.0f, 0.0f, 0.0f }, d2 = d1, b1 = d1, b2 = d1; /* idle lanes stay 0 */
  for (uint32_t c = 0; c < channels; c++) {
    d1[c] = e->detect[c][0], d2[c] = e->detect[c][1];
    b1[c] = e->band[c][0], b2[c] = e->band[c][1];
  }
  for (uint32_t i = 0; i < frames; i++) {
    dap_v4 x = { 0.0f, 0.0f, 0.0f, 0.0f };
    for (uint32_t c = 0; c < channels; c++) x[c] = in[c][i];
    dap_v4 sane = (dap_v4)((dap_v4i)x & ((x <= DAP_DYN_CEILING) & (x >= -DAP_DYN_CEILING))); /* dap_dyn_sane per lane */
    dap_v4 low, bp = det.k * dap_dynamic_eq_tick4(&det, &d1, &d2, sane, &low);
    dap_v4 v = (dap_v4)((dap_v4i)bp & 0x7fffffff);
    v = (dap_v4)((dap_v4i)v & (v > 0.0f)); /* NaN counts as 0 */
    float m01 = v[1] > v[0] ? v[1] : v[0], m23 = v[3] > v[2] ? v[3] : v[2];
    float level = m23 > m01 ? m23 : m01;
    float y = dap_dyn_follow(&follower, dap_dyn_reduction(&curve, dap_dyn_db(level)), attack, release);
    float db = gain + sign * (y < depth ? y : depth);
    if (fresh || db != last) { /* the same gain gives the same coefficients: skip the divisions and the exp2 */
      fresh = 0;
      last = db;
      float a = dap_dyn_gain(0.5f * db), a2 = a * a; /* A = 10^(db / 40) */
      float g = g0, k = k0;
      m0 = 1.0f, m2 = 0.0f;
      if (type == DAP_DYNAMIC_EQ_BELL) {
        k = k0 / a;
        m1 = k * (a2 - 1.0f);
      } else if (type == DAP_DYNAMIC_EQ_LOW_SHELF) {
        g = g0 / sqrtf(a);
        m1 = k * (a - 1.0f);
        m2 = a2 - 1.0f;
      } else {
        g = g0 * sqrtf(a);
        m0 = a2;
        m1 = k * (1.0f - a) * a;
        m2 = 1.0f - a2;
      }
      band.k = k;
      band.a1 = 1.0f / (1.0f + g * (g + k));
      band.a2 = g * band.a1;
      band.a3 = g * band.a2;
    }
    dap_v4 v2, v1 = dap_dynamic_eq_tick4(&band, &b1, &b2, x, &v2);
    dap_v4 y4 = listen ? bp : db != 0.0f ? m0 * x + m1 * v1 + m2 * v2 : x;
    for (uint32_t c = 0; c < channels; c++) out[c][i] = y4[c];
  }
  e->reduction = follower;
  d1 = dap_v4_flush(d1), d2 = dap_v4_flush(d2), b1 = dap_v4_flush(b1), b2 = dap_v4_flush(b2);
  for (uint32_t c = 0; c < channels; c++) {
    e->detect[c][0] = d1[c], e->detect[c][1] = d2[c];
    e->band[c][0] = b1[c], e->band[c][1] = b2[c];
  }
}

/* in[c] and out[c] for c < channels (at most DAP_DYNAMIC_EQ_CHANNELS); out may alias in. Up to four channels run in
   the lanes of f32x4 vectors, more in the scalar loop. */
DAP_INLINE void dap_dynamic_eq_process(dap_dynamic_eq *e, const float *const *in, float *const *out,
                                       uint32_t channels, uint32_t frames) {
  if (channels > DAP_DYNAMIC_EQ_CHANNELS) channels = DAP_DYNAMIC_EQ_CHANNELS;
  if (channels <= 4) {
    switch (e->type) {
      case DAP_DYNAMIC_EQ_BELL: dap_dynamic_eq_run4(e, in, out, channels, frames, DAP_DYNAMIC_EQ_BELL); break;
      case DAP_DYNAMIC_EQ_LOW_SHELF: dap_dynamic_eq_run4(e, in, out, channels, frames, DAP_DYNAMIC_EQ_LOW_SHELF); break;
      default: dap_dynamic_eq_run4(e, in, out, channels, frames, DAP_DYNAMIC_EQ_HIGH_SHELF); break;
    }
    return;
  }
  switch (e->type) {
    case DAP_DYNAMIC_EQ_BELL: dap_dynamic_eq_run(e, in, out, channels, frames, DAP_DYNAMIC_EQ_BELL); break;
    case DAP_DYNAMIC_EQ_LOW_SHELF: dap_dynamic_eq_run(e, in, out, channels, frames, DAP_DYNAMIC_EQ_LOW_SHELF); break;
    default: dap_dynamic_eq_run(e, in, out, channels, frames, DAP_DYNAMIC_EQ_HIGH_SHELF); break;
  }
}

#endif
