/* Memoryless saturation with first-order antiderivative antialiasing (Parker, Zavalishin, Le Bivic, "Reducing the
   aliasing of nonlinear waveshaping using continuous-time convolution", DAFx 2016). Each output is the mean of the
   curve f over the straight line between two consecutive inputs, (F(x[n]) - F(x[n-1])) / (x[n] - x[n-1]) with F the
   antiderivative of f. That costs one F per sample and adds half a sample of delay. The difference quotient runs in
   double, because in float it cancels to noise when consecutive inputs are close. VERIFIED: tests/effects/adaa_saturate.test.ts
   finds over 20 dB fewer aliases below the fundamental at +18 dB drive (observed 27 to 29 dB).

   Oversampling (requested 2026-12-06, plan P2c): at 2x and 4x the input goes up through the polyphase IIR halfbands of
   c/lib/halfband.h (as the clipper's), the curve's ADAA mean runs on every oversampled sample (drive applied there, in
   double as at 1x) and the result is decimated back. The channel sits in lane 0 of the packed halfbands (both paths in
   one vector, dap_oversampler_up2 and down2), which halves the vector operations against the four-lane form. Below the
   curve's bend the path is the halfbands around the ADAA's average at the high rate: a droop of cos(pi f / (F fs))
   (-2.0 dB at 20 kHz at 2x, -0.47 dB at 4x, 48 kHz) and a DC group delay of 3.364 and 4.481 samples, phase only, no
   integer latency. 1x, the default, runs the loops of the builds before (bit for bit, below).
   VERIFIED (2026-12-06, the plan's figure: bin-exact 5000.2 / 999.8 Hz sines at 0.5, 48 kHz, 65,536-point
   Blackman-Harris after 16,384 frames, power outside 8 bins around each harmonic over the fundamental's), drive 18 dB,
   1x / 2x / 4x: tanh -23.4 / -65.1 / -84.2 dB at 5 kHz (-89.8 / -141.6 / -141.0 at 1 kHz); hard -20.6 / -49.3 / -70.5
   (-49.1 / -72.5 / -91.3); cubic -19.4 / -53.4 / -77.3 (-53.6 / -86.4 / -112.2); the docs preset (tanh, drive 6) -50.8 /
   -111.5 / -110.5 (-149.3 / -141.0 / -140.1). The hard curve measures as the clipper's hard knee does: the same ADAA and
   halfbands. Why oversampling on top of ADAA: first-order ADAA alone leaves a hot 5 kHz tone's aliasing 20 to 23 dB
   under the fundamental; the halfbands remove what folds above the high rate's Nyquist.
   VERIFIED (scripts/ab.mjs against 5c848f2's build, 2026-12-06, 10 rounds of 1 s after 20 s of warm-up, median ns per
   sample, stereo, drive 12 dB, tanh, Node 26.13.1 / Bun 1.4.3, load average about 9): 1x 9.94 -> 9.15 / 8.74 -> 8.80
   with identical output; mix 0.5 at 1x 10.21 -> 9.11 / 9.77 -> 9.44, identical; 2x 30.4 / 33.1 (x3.0 / x3.3 of 1x),
   4x 60.6 / 56.0 (x5.6 / x6.1); 4x at mix 0.5, with the dry path, 64.1 / 59.4. libm's log1p and exp in the tanh's F,
   one per oversampled sample, take most of it, as at 1x.

   Output and mix: out = mix * output * y + (1 - mix) * x, with y the curve's output and x the input. Drive raises the
   level, so `output` (dB, -24 to +24, default 0) trims the saturated signal back; `mix` (0 to 1, default 1) blends it
   with the input for parallel saturation. Why the trim acts on the saturated signal only, not on the blend: it is
   there to undo the drive's gain, so it leaves the input's level alone, and a saturated signal trimmed to the input's
   level blends at the balance `mix` says. Mix 1 at output 0 dB runs the curve alone, in the loops that ran before
   these parameters; mix 0 copies the input bit for bit while the curve's state keeps following it, so raising the mix
   later continues without a step. Drive, output and mix glide (c/lib/smooth.h's two-stage glide over 10 ms,
   dap_smooth2: drive and output in dB, their gains powf(10, dB / 20) per sample while they move, mix linearly), so a
   change does not step the output; shape applies from its event's sample. While none of them glides, the module runs
   the loops it ran before the glides. At 2x and
   4x the dry path is the input through the same halfbands around the ADAA's average, without the curve (its own
   decimator, which starts from the curve's state when the mix leaves 1): the halfbands delay by 3.4 to 4.5 samples
   with a phase that varies with frequency, against which the plain input would comb.
   VERIFIED (tests/click.ts' clickScore, a 220 Hz sine, a jump at frame 24,000 from the default to 25% and 75% of the
   range, 2026-12-06): output scored 48.3 before its first glide, 1.01 (-12 dB) and 0.30 (+12 dB) after; mix 13.8 (0.25)
   and 5.2 (0.75) before, 0.86 and 0.96 after; the same at 4x.

   Clicks (plans/2026-12-06_22-30_clicks-everywhere.md). VERIFIED (2026-12-07, jumpScores of tests/click.ts through
   scripts/click-scores.ts: a jump at the test sine's peak against the same change turned over 100 ms, and that turn
   against the settings held; the worst of six jumps per parameter; below 3 is smooth): drive scored 66.2 (jump) and
   17.1 (turn) while it applied from its event's sample. Its step is a step of the curve's input gain, which the ADAA's
   average spreads over two samples (second differences of 0.11 at the jump and two samples later, 3.4e-4 steady);
   a slow turn steps 100 times. Output scored 14.8 and mix 3.58 (at output +24 dB) with one-pole glides, whose slope
   jumps to its largest on a jump's first sample. With the two-stage glides: drive 1.03 / 1.00, output 1.11 / 1.05,
   mix 1.00 / 1.00; drive at 4x 1.04, the hard curve's drive at 2x 1.07, mix at output -24 and +24 dB at most 1.03.
   Why drive glides in dB rather than as a linear gain: a glide in dB moves through a change of up to 72 dB evenly in
   level, where the linear gain would spend most of the glide near its louder end. Why the ADAA needs nothing more
   under a gliding drive: its state is the previous scaled input g[n-1] x[n-1] and F of it, so each quotient is the
   curve's mean over the line from g[n-1] x[n-1] to g[n] x[n], first-order ADAA of the signal that enters the curve;
   no term belongs to an old gain (a shape change, by contrast, recomputes F(x1), above).
   VERIFIED (2026-12-07): with no event this build renders bit for bit what 3d87fea renders (tmp/wt-archive/c-sat/bits.ts:
   Object.is per sample through both builds' render()): the defaults; drive 18 with tanh and hard; drive 6, output -6;
   drive 12, mix 0.5; mix 0, drive 24, hard; drive -12, output +12, mix 0.3, cubic; drive 12 at 2x; drive 30, mix 0.4,
   output -3 at 4x; each at 44.1, 48 and 96 kHz with 1, 2, 3 and 6 channels of noise and sines with -0, a subnormal
   and a sample at +12 dBFS (108 renders).
   VERIFIED (scripts/ab.mjs against 3d87fea's build, 2026-12-07, 10 rounds of 1 s after 20 s of warm-up, median ns per
   sample, stereo, Node 26.13.1 / Bun 1.4.3, load average about 13): the defaults 8.36 -> 8.28 / 8.67 -> 9.00 (x0.99 /
   x1.04); drive 12 at 2x 31.75 -> 30.88 / 29.59 -> 29.92; drive 12, mix 0.5 8.93 -> 8.83 / 8.60 -> 8.54; identical
   output. With an event every 4,800 samples toggling drive between 0 and 12 dB, so that it glides about 3,500 of
   every 4,800 samples (computed), 8.61 -> 16.34 / 8.15 -> 16.64: the general loop and a powf per sample while it
   moves.

   Why the dry path is the plain input, not delayed by the half sample the curve adds: half a sample at frequency f is a
   phase lag of pi f / fs, at most 90 degrees at Nyquist, so the two paths never cancel (a notch needs 180 degrees, at
   fs); aligning the dry as the curve's small-signal path, (x[n] + x[n-1]) / 2, would put that path's treble loss on the
   dry too. Measured once (2026-12-06, a 1e-4 impulse through this module at mix 1, tanh at drive 0 and +12 dB with the
   drive divided out, each dry path added in double): mix 0.5 gives -3.17 dB at 15 kHz and -5.23 dB at 20 kHz with the
   plain dry, 1.0 and 1.2 dB under the in-phase sum of the two paths' magnitudes, and -5.11 and -11.74 dB with the
   averaged dry, the curve's own loss; with the cubic curve -1.84 and -4.71 dB against -3.17 and -9.80 dB. A 15 kHz
   sine at 0.5 with +12 dB drive and -12 dB output blends to a fundamental of -10.06 dBFS with the plain dry and
   -12.57 dBFS with the averaged one. A first-order Thiran allpass (a = 1/3) would delay the dry by half a sample at a
   flat magnitude and gain 0.9 dB at 15 kHz and 0.7 dB at 20 kHz (computed), but mix 0 would no longer be the input.
   VERIFIED: tests/effects/adaa_saturate.test.ts checks that a small impulse at mix 0.5 gives 0.75 then 0.25, that the
   response measures -3.17 and -5.23 dB at 15 and 20 kHz and falls monotonically, never below -6.03 dB, to Nyquist;
   that mix 0 passes the input bit for bit and mix 0.5 averages input and saturated signal (observed difference 0);
   that output +6 dB scales the saturated signal by 10^(6/20) within 1e-6 (observed 1.2e-7); and that raising the mix
   from 0 continues as if the mix had been 1 throughout, bit for bit.
   VERIFIED (scripts/ab.mjs, 2026-12-06): against HEAD 413b400, compiled in tmp/ from `git archive` with the clang
   command of `make wasm`, the output is bit-identical at the defaults and at drive 18 dB with each shape.
   VERIFIED (2026-12-06): at oversampling 1x this build renders bit for bit what 5c848f2 renders (Object.is per sample,
   through both builds' render()): the defaults; drive 18 with each shape; drive 6, output -6; drive 12, mix 0.5; mix
   0, drive 24, hard; drive -12, output +12, mix 0.3, cubic; oversampling 0 set explicitly; each at 44.1, 48 and 96
   kHz with 1, 2, 3 and 6 channels of noise and sines with -0, a subnormal and a sample at +12 dBFS (108 renders).
   VERIFIED: tests/effects/adaa_saturate.test.ts also checks that at 2x and 4x the module equals a double-precision
   model (HIIR's halfbands, the ADAA mean on every oversampled sample, the chained dry path, mix and output) within
   1e-5 (3.0e-6 measured); that 2x cuts the 5 kHz figure by at least 25 dB and 4x by 45 dB for every shape; that small
   signals pass at mix 1, 0.5 and 0 with the droop cos(pi f / (F fs)) within 1e-3 dB to 0.45 fs and the stated group
   delay, so the blend does not comb; that oversampling 0 renders as the default; that raising the mix from 0 glides
   (1 - a^k (1 + k (1 - a)) of the way after k samples, a = e^(-1/240) at 48 kHz: 59% after 10 ms) and then continues
   bit for bit as the curve alone; that drive, output and mix jumps and slow turns score below 3 at 1x, 2x and 4x
   (jumpScores; this test fails against 3d87fea's build, as does the glide's model); and the click scores above. */
#ifndef DAP_ADAA_SATURATE_H
#define DAP_ADAA_SATURATE_H

#include "../dap.h"
#include "../lib/halfband.h"
#include "../lib/smooth.h"

enum { DAP_ADAA_SATURATE_TANH = 0, DAP_ADAA_SATURATE_HARD = 1, DAP_ADAA_SATURATE_CUBIC = 2 };
enum {
  DAP_ADAA_SATURATE_SHAPE = 0,
  DAP_ADAA_SATURATE_DRIVE = 1,  /* dB */
  DAP_ADAA_SATURATE_OUTPUT = 2, /* dB, gain on the saturated signal */
  DAP_ADAA_SATURATE_MIX = 3,    /* 0 input only, 1 saturated only */
  DAP_ADAA_SATURATE_OVERSAMPLING = 4, /* 0 1x, 1 2x, 2 4x */
  DAP_ADAA_SATURATE_PARAMS = 5
};

/* The curve and its memory: what the per-sample loops read and write. */
typedef struct {
  uint32_t shape;
  float drive;   /* linear input gain */
  double x1, f1; /* previous scaled input and F(previous) */
} dap_adaa_saturate_curve;

typedef struct {
  dap_adaa_saturate_curve c; /* c.drive: the drive in use, which glides toward drive_gain */
  float output;    /* linear gain of the output target on the curve's output */
  float mix;
  float output_db;
  float drive_db, drive_gain; /* the drive's target, in dB and as a linear gain */
  dap_smooth2 mix_s, out_s, drive_s; /* mix linearly, output and drive in dB */
  uint32_t stages, dry_on;
  float prev;      /* the last oversampled input, for the dry path's average */
  dap_oversampler os, dry; /* the channel in lane 0 of the packed halfbands; dry: its decimator only */
} dap_adaa_saturate;

/* tanh: f = tanh x, F = log cosh x = |x| + log1p(exp(-2|x|)) - log 2, which never overflows. */
DAP_INLINE double dap_adaa_saturate_tanh_f(double x) { return tanh(x); }
DAP_INLINE double dap_adaa_saturate_tanh_F(double x) {
  double a = fabs(x);
  return a + log1p(exp(-2.0 * a)) - 0.69314718055994530942;
}
/* hard clip to [-1, 1]. */
DAP_INLINE double dap_adaa_saturate_hard_f(double x) { return x < -1.0 ? -1.0 : (x > 1.0 ? 1.0 : x); }
DAP_INLINE double dap_adaa_saturate_hard_F(double x) {
  double a = fabs(x);
  return a <= 1.0 ? 0.5 * x * x : a - 0.5;
}
/* cubic soft clip: 1.5x - 0.5x^3 inside [-1, 1] (slope 0 at the knee), +-1 outside. */
DAP_INLINE double dap_adaa_saturate_cubic_f(double x) {
  return x < -1.0 ? -1.0 : (x > 1.0 ? 1.0 : x * (1.5 - 0.5 * x * x));
}
DAP_INLINE double dap_adaa_saturate_cubic_F(double x) {
  double a = fabs(x), x2 = x * x;
  return a <= 1.0 ? x2 * (0.75 - 0.125 * x2) : a - 0.375;
}

#define DAP_ADAA_SATURATE_EPS 1e-6

/* The per-sample tick on the curve's state (what the loops copy), and on the whole core for glue code. */
#define DAP_ADAA_SATURATE_TICK(NAME)                                                                   \
  DAP_INLINE float dap_adaa_saturate_curve_tick_##NAME(dap_adaa_saturate_curve *s, float in) {          \
    double x = (double)s->drive * (double)in, d = x - s->x1, fx = dap_adaa_saturate_##NAME##_F(x);     \
    double y = fabs(d) > DAP_ADAA_SATURATE_EPS ? (fx - s->f1) / d : dap_adaa_saturate_##NAME##_f(0.5 * (x + s->x1)); \
    s->x1 = x;                                                                                    \
    s->f1 = fx;                                                                                   \
    return (float)y;                                                                              \
  }                                                                                               \
  DAP_INLINE float dap_adaa_saturate_tick_##NAME(dap_adaa_saturate *s, float in) {                      \
    return dap_adaa_saturate_curve_tick_##NAME(&s->c, in);                                        \
  }
DAP_ADAA_SATURATE_TICK(tanh)
DAP_ADAA_SATURATE_TICK(hard)
DAP_ADAA_SATURATE_TICK(cubic)
#undef DAP_ADAA_SATURATE_TICK

/* F under the given shape. */
DAP_INLINE double dap_adaa_saturate_F(uint32_t shape, double x) {
  return shape == DAP_ADAA_SATURATE_TANH ? dap_adaa_saturate_tanh_F(x)
       : shape == DAP_ADAA_SATURATE_HARD ? dap_adaa_saturate_hard_F(x)
                                         : dap_adaa_saturate_cubic_F(x);
}

/* The curve's memory and the oversampling filters, not the parameters' glides. */
DAP_INLINE void dap_adaa_saturate_clear(dap_adaa_saturate *s) {
  s->c.x1 = 0.0;
  s->c.f1 = dap_adaa_saturate_F(s->c.shape, 0.0);
  s->prev = 0.0f;
  s->dry_on = 0;
  dap_oversampler_reset(&s->os);
  dap_oversampler_reset(&s->dry);
}

DAP_INLINE void dap_adaa_saturate_reset(dap_adaa_saturate *s) {
  dap_adaa_saturate_clear(s);
  dap_smooth2_reset(&s->mix_s);
  dap_smooth2_reset(&s->out_s);
  dap_smooth2_reset(&s->drive_s);
  s->c.drive = s->drive_gain;
}

/* A shape change keeps x1 and recomputes F(x1) under the new curve, so the next difference quotient stays valid. */
DAP_INLINE void dap_adaa_saturate_set(dap_adaa_saturate *s, uint32_t param, float value) {
  if (param == DAP_ADAA_SATURATE_SHAPE) {
    s->c.shape = (uint32_t)dap_clamp(value + 0.5f, 0.0f, (float)DAP_ADAA_SATURATE_CUBIC);
    s->c.f1 = dap_adaa_saturate_F(s->c.shape, s->c.x1);
  } else if (param == DAP_ADAA_SATURATE_DRIVE) {
    s->drive_db = dap_clamp(value, -24.0f, 48.0f);
    s->drive_gain = powf(10.0f, s->drive_db / 20.0f);
    dap_smooth2_set(&s->drive_s, s->drive_db);
    if (!dap_smooth2_moving(&s->drive_s)) s->c.drive = s->drive_gain; /* fresh: at once; else the loops glide it */
  } else if (param == DAP_ADAA_SATURATE_OUTPUT) {
    s->output_db = dap_clamp(value, -24.0f, 24.0f);
    s->output = powf(10.0f, s->output_db / 20.0f); /* 0 dB gives exactly 1 */
    dap_smooth2_set(&s->out_s, s->output_db);
  } else if (param == DAP_ADAA_SATURATE_MIX) {
    s->mix = dap_clamp(value, 0.0f, 1.0f);
    dap_smooth2_set(&s->mix_s, s->mix);
  } else if (param == DAP_ADAA_SATURATE_OVERSAMPLING) {
    uint32_t stages = (uint32_t)dap_clamp(value + 0.5f, 0.0f, 2.0f);
    if (stages != s->stages) { /* the filters and the memory of the old rate mean nothing at the new one */
      s->stages = s->os.stages = s->dry.stages = stages;
      dap_adaa_saturate_clear(s);
    }
  }
}

DAP_INLINE void dap_adaa_saturate_init(dap_adaa_saturate *s, float sample_rate) {
  s->c.shape = DAP_ADAA_SATURATE_TANH;
  s->c.drive = s->drive_gain = 1.0f;
  s->drive_db = 0.0f;
  s->output = 1.0f;
  s->output_db = 0.0f;
  s->mix = 1.0f;
  s->stages = 0;
  float a = dap_smooth_coefficient2(DAP_SMOOTH_SECONDS, sample_rate);
  dap_smooth2_init(&s->mix_s, 1.0f, a, 1e-6f);
  dap_smooth2_init(&s->out_s, 0.0f, a, 1e-4f);
  dap_smooth2_init(&s->drive_s, 0.0f, a, 1e-4f);
  dap_oversampler_init(&s->os, 0);
  dap_oversampler_init(&s->dry, 0);
  dap_adaa_saturate_reset(s);
}

/* The blend, for mix below 1 or an output trim: mix * output * curve + (1 - mix) * input. At mix 0 the input alone;
   the curve's state is only the last scaled input and its F, so setting it from the block's last sample leaves it
   where running the curve would have, and raising the mix later continues without a step. Each sample reads its input
   before writing its output, so in may equal out. A function of its own, out of line, so that
   dap_adaa_saturate_process keeps the loops it had before these parameters. */
static inline __attribute__((noinline)) void dap_adaa_saturate_blend(dap_adaa_saturate *s, const float *in, float *out,
                                                                      uint32_t n) {
  if (s->mix == 0.0f) {
    if (n) {
      s->c.x1 = (double)s->c.drive * (double)in[n - 1];
      s->c.f1 = dap_adaa_saturate_F(s->c.shape, s->c.x1);
    }
    for (uint32_t i = 0; i < n; i++) out[i] = in[i];
    return;
  }
  dap_adaa_saturate_curve t = s->c;
  const float wet = s->mix * s->output, dry = 1.0f - s->mix;
  if (t.shape == DAP_ADAA_SATURATE_TANH)
    for (uint32_t i = 0; i < n; i++) {
      float x = in[i];
      out[i] = wet * dap_adaa_saturate_curve_tick_tanh(&t, x) + dry * x;
    }
  else if (t.shape == DAP_ADAA_SATURATE_HARD)
    for (uint32_t i = 0; i < n; i++) {
      float x = in[i];
      out[i] = wet * dap_adaa_saturate_curve_tick_hard(&t, x) + dry * x;
    }
  else
    for (uint32_t i = 0; i < n; i++) {
      float x = in[i];
      out[i] = wet * dap_adaa_saturate_curve_tick_cubic(&t, x) + dry * x;
    }
  s->c = t;
}

/* One sample through the oversampled curve, at a constant stage count (1 or 2) and shape: the input up by 2^stages
   through the packed halfbands (lane 0), the curve on every oversampled sample, back down; the dry path, when `dry`,
   averages the oversampled input as the ADAA averages a straight line, (a + b) / 2, through its own decimator. */
#define DAP_ADAA_SATURATE_OS(NAME)                                                                                  \
  DAP_INLINE float dap_adaa_saturate_os_##NAME(dap_adaa_saturate *s, dap_adaa_saturate_curve *t, float x, float *prev, \
                                               uint32_t dry, float *d, uint32_t stages) {                          \
    const uint32_t count = 1u << (stages - 1);                                                                     \
    dap_v4 pairs[2], dpairs[2];                                                                                    \
    dap_oversampler_up2(&s->os, (dap_v4){ x, 0.0f, 0.0f, 0.0f }, pairs, stages);                                   \
    for (uint32_t j = 0; j < count; j++) {                                                                         \
      float e = pairs[j][0], l = pairs[j][2];                                                                      \
      if (dry) dpairs[j] = (dap_v4){ 0.5f * (*prev + e), 0.0f, 0.5f * (e + l), 0.0f };                             \
      pairs[j] = (dap_v4){ dap_adaa_saturate_curve_tick_##NAME(t, e), 0.0f, dap_adaa_saturate_curve_tick_##NAME(t, l), 0.0f }; \
      *prev = l;                                                                                                   \
    }                                                                                                              \
    if (dry) *d = dap_oversampler_down2(&s->dry, dpairs, stages)[0];                                               \
    return dap_oversampler_down2(&s->os, pairs, stages)[0];                                                        \
  }
DAP_ADAA_SATURATE_OS(tanh)
DAP_ADAA_SATURATE_OS(hard)
DAP_ADAA_SATURATE_OS(cubic)
#undef DAP_ADAA_SATURATE_OS

/* The general path: oversampling, or a mix or output on its way to a new value. Per sample mix * output * curve +
   (1 - mix) * dry, with the glided values; dry is the input at 1x and the input through the curve's filters (without
   the curve) above, so the blend does not comb. */
#define DAP_ADAA_SATURATE_FULL(NAME)                                                                                \
  static inline __attribute__((noinline)) void dap_adaa_saturate_full_##NAME(dap_adaa_saturate *s, const float *in, \
                                                                              float *out, uint32_t n) {           \
    dap_adaa_saturate_curve t = s->c;                                                                              \
    const uint32_t stages = s->stages, dry = s->dry_on;                                                            \
    const int gliding = dap_smooth2_moving(&s->mix_s) || dap_smooth2_moving(&s->out_s) ||                          \
                        dap_smooth2_moving(&s->drive_s);                                                           \
    float prev = s->prev;                                                                                          \
    for (uint32_t i = 0; i < n; i++) {                                                                             \
      float x = in[i], d = x, y, wet = s->mix * s->output, dm = 1.0f - s->mix;                                     \
      if (gliding) {                                                                                               \
        float m = dap_smooth2_next(&s->mix_s), db = dap_smooth2_next(&s->out_s);                                   \
        float dd = dap_smooth2_next(&s->drive_s);                                                                  \
        wet = m * (db == s->output_db ? s->output : powf(10.0f, db / 20.0f));                                      \
        dm = 1.0f - m;                                                                                             \
        t.drive = dd == s->drive_db ? s->drive_gain : powf(10.0f, dd / 20.0f);                                     \
      }                                                                                                            \
      if (stages == 1) y = dap_adaa_saturate_os_##NAME(s, &t, x, &prev, dry, &d, 1);                               \
      else if (stages == 2) y = dap_adaa_saturate_os_##NAME(s, &t, x, &prev, dry, &d, 2);                          \
      else y = dap_adaa_saturate_curve_tick_##NAME(&t, x);                                                               \
      out[i] = dry || stages == 0 ? wet * y + dm * d : wet * y;                                                    \
    }                                                                                                              \
    s->prev = prev;                                                                                                \
    s->c = t;                                                                                                      \
  }
DAP_ADAA_SATURATE_FULL(tanh)
DAP_ADAA_SATURATE_FULL(hard)
DAP_ADAA_SATURATE_FULL(cubic)
#undef DAP_ADAA_SATURATE_FULL

/* Mix 1 at output 0 dB and 1x: the curve alone. */
DAP_INLINE void dap_adaa_saturate_process(dap_adaa_saturate *s, const float *in, float *out, uint32_t n) {
  if (n) s->mix_s.fresh = s->out_s.fresh = s->drive_s.fresh = 0; /* from the first sample on, a change glides */
  const int gliding = dap_smooth2_moving(&s->mix_s) || dap_smooth2_moving(&s->out_s) || dap_smooth2_moving(&s->drive_s);
  if (s->stages || gliding) {
    /* The dry path runs while the mix is away from 1; its decimator starts from the curve's, the same filters. */
    uint32_t dry = s->stages && (s->mix != 1.0f || dap_smooth2_moving(&s->mix_s));
    if (dry && !s->dry_on)
      for (uint32_t st = 0; st < DAP_OVERSAMPLER_MAX_STAGES; st++) s->dry.down[st] = s->os.down[st];
    s->dry_on = dry;
    if (s->c.shape == DAP_ADAA_SATURATE_TANH) dap_adaa_saturate_full_tanh(s, in, out, n);
    else if (s->c.shape == DAP_ADAA_SATURATE_HARD) dap_adaa_saturate_full_hard(s, in, out, n);
    else dap_adaa_saturate_full_cubic(s, in, out, n);
    dap_oversampler_flush(&s->os);
    if (dry) dap_oversampler_flush(&s->dry);
    if (!(s->c.x1 - s->c.x1 == 0.0)) dap_adaa_saturate_clear(s); /* a NaN or infinite input: start again from 0 */
    return;
  }
  if (s->mix != 1.0f || s->output != 1.0f) {
    dap_adaa_saturate_blend(s, in, out, n);
    return;
  }
  dap_adaa_saturate_curve t = s->c;
  if (t.shape == DAP_ADAA_SATURATE_TANH)
    for (uint32_t i = 0; i < n; i++) out[i] = dap_adaa_saturate_curve_tick_tanh(&t, in[i]);
  else if (t.shape == DAP_ADAA_SATURATE_HARD)
    for (uint32_t i = 0; i < n; i++) out[i] = dap_adaa_saturate_curve_tick_hard(&t, in[i]);
  else
    for (uint32_t i = 0; i < n; i++) out[i] = dap_adaa_saturate_curve_tick_cubic(&t, in[i]);
  s->c = t;
}

#endif
