/* Stereo imager: mid/side width in up to three bands, with an optional mono low end. Two inputs (left, right), two
   outputs.

   Mid and side: M = (L + R) / 2, S = (L - R) / 2, then L' = M + w S and R' = M - w S for the width w. Width 0 sums to
   mono, 1 keeps the image, 2 doubles the side signal. Haas widening (a short delay on one channel) is the plausible
   alternative and is rejected: it combs when the channels are summed to mono, while a mid/side gain leaves the mono
   sum L' + R' = 2M untouched at every width.

   Mono below a frequency. With `monoBelow` on, the side signal passes a fourth-order Linkwitz-Riley highpass (two
   second-order Butterworth highpasses in series), so the low end becomes mono at 24 dB per octave. A highpass alone
   would shift the side's phase against the mid's, and the image would smear above the crossover; so the mid passes
   the matching Linkwitz-Riley allpass, low + high of the same crossover. For Linkwitz-Riley the sum is a second-order
   allpass: LP^2 + HP^2 = (1 + s^4) / (s^2 + sqrt2 s + 1)^2 = (s^2 - sqrt2 s + 1) / (s^2 + sqrt2 s + 1), the state
   variable filter's allpass output x - 2k band with k = sqrt2. So the mid costs one filter stage, and the side's
   highpass and the mid's allpass have the same phase at every frequency: above the crossover M' and S' keep their
   relation, below it S' fades. Each stage is the linear trapezoidal state-variable filter of A. Simper ("Linear Trap
   Optimised SVF", Cytomic 2013), the bilinear transform of the analog prototype with the cutoff prewarped, so the
   identity holds for the digital filters too. The direct-form biquads of c/filters/linkwitz_riley_filter.h lose
   accuracy in float at low cutoffs (its header measures |low + high| 1.1e-3 off 1 at 120 Hz), and this crossover
   reaches down to 20 Hz; the state-variable form keeps its accuracy there and tolerates a cutoff that changes every
   sample. The three stages run in scalar code: two of them are independent, the third
   waits for the first side stage.

   Width per band. `lowWidth` and `highWidth` multiply the width of the side below `lowCrossover` (f1) and above
   `highCrossover` (f2); between them the side keeps `width`. The usual master imaging, a narrow low-mid under wide
   highs, is width 1, lowWidth 0.5, highWidth 1.4. Why multipliers and not absolute widths: with an absolute low
   width of default 1, every setting saved with another `width` would sound different than before; as multipliers
   at 1 they change nothing, and `width` stays the one knob that widens or narrows the whole image. The side splits
   as a Linkwitz-Riley tree after the mono crossover: stage a at f1 gives the side's lowpass and its allpass from one
   state, stage b lowpasses again, so low = LP4(S) and upper = AP1(S) - low = HP4(S) (the identity above), two stages
   per split instead of three; the upper part splits at f2 the same way (stages c, d) into mid band and high band;
   the low band passes the allpass at f2 (stage e). Every band then carries the phase of AP1 AP2, and the mid passes
   AP1 AP2 too (stages m1, m2): S' = w (lowWidth AP2 LP4_1 S + LP4_2 HP4_1 S + highWidth HP4_2 HP4_1 S), M' = AP1 AP2
   M, so the mono sum stays the input's through allpasses, as above, and at lowWidth = highWidth = 1 the three bands
   add up to AP1 AP2 S, the image unchanged. The plausible alternative, a complementary split (upper = S - LP4(S),
   no allpasses, the mid untouched), is rejected: its bands do not share a phase, and at lowWidth 0 the side rises
   by 3.52 dB at f1 and 4.26 dB near 155 Hz for f1 = 200 Hz (VERIFIED 2026-12-06: |1 - LP4| of the bilinear
   Butterworth prototype in double), where the Linkwitz-Riley split gives -6.02 dB at f1. While lowWidth and
   highWidth are both 1 the split does not run: the module computes what it computed before the bands existed, and
   saves the 5.6 to 6.3 ns per sample the split costs (below). Its seven stages run in scalar code, as the mono
   crossover's do.

   Parameters: width (0 to 2, default 1), monoBelow (Hz, 0 to 500, default 0; below 20 Hz the crossover is off, else
   its cutoff, at most 0.49 of the sample rate), output (0 stereo, 1 mid, 2 side), lowWidth and highWidth (0 to 2,
   default 1), lowCrossover (Hz, 20 to 1000, default 200) and highCrossover (Hz, 1000 to 20000, default 4000), both
   at most 0.49 of the sample rate. Output mid puts M' on both channels, side puts the widened S' on both: the mid and
   side of the stereo output, which is their sum and difference. Output switches on the next sample; it is a
   monitoring choice and not smoothed. No latency: the allpasses only shift the phase of the bands' edges.

   Smoothing (c/lib/smooth.h, 10 ms time constant). Width, lowWidth and highWidth glide linearly, the three crossover
   frequencies in log2 Hz. Turning the mono crossover or the band split on or off is a fade, two 10 ms one-poles in
   series, that both weighs the crossover's output against the plain signal and moves its frequencies from or to a
   2 Hz floor: f = 2^(1 + fade (log2 f_set - 1)). So a crossover enters from 2 Hz, where its filters, started from
   silence, still pass the signal, and leaves toward 2 Hz; once the fade is below 1e-5 (at most 150 ms after the
   change) its states clear and the module runs the plain path again, so turning it on later starts from silence.
   Why the frequency moves with the fade: a crossfade at the set frequency sums the plain and the allpassed signal,
   which cancel where the allpasses turn the phase by 180 degrees (at a crossover, for one allpass): a notch there
   while the fade passes its middle.
   Why two poles: a one-pole fade starts with a corner, and fading out the band split from highWidth 1.8 scored 3.16
   on the stereo probe below; with two poles, 1.00. While a value moves the module runs a per-sample path that
   computes the moving crossovers' coefficients each sample (exp2 and tan in double); settled, it runs the loops of
   the build before smoothing, or, with the split on, the per-sample path without the smoothers.
   VERIFIED (2026-12-06, tests/effects/stereo_imager.test.ts and the plan's probe): the click score of
   tests/click.ts for monoBelow from 0 to 125 and 375 Hz fell from 1.6 and 4.5 to 1.000 and 1.000. That probe feeds
   the same sine to both channels, so it sees no side signal and its jump lands on a zero crossing; a stereo probe
   (220 Hz and 55 Hz at other phases per channel, the jump at frame 24,011, the worst |d2| over the 250 ms after it)
   scored before -> after: width to 0.5 and 1.5 19.7 and 14.8 -> 0.94 and 1.00; monoBelow 0 -> 125 and 375 Hz 7.7 and
   21.1 -> 1.03 and 1.02; 150 -> 0 Hz 999.7 -> 1.00; 150 -> 400 Hz 49.4 -> 1.08; 300 -> 60 Hz 14.5 -> 1.00. The new
   parameters score at most 1.35 on it, the split fading in and out and the crossovers moving while it runs included.

   Denormals: the crossover's integrator states below 1e-20 are set to 0 at the end of each block, not on every
   sample. VERIFIED (scripts/ab.mjs against the per-sample flush, 2026-12-05, Apple M5 Max, load average 8 to 14, 12
   rounds of 1 s after 20 s of warm-up, median ns per sample, width 1.5, monoBelow 120 Hz, Node 26.13.1 / Bun 1.4.3):
   3.95 -> 3.09 / 3.35 -> 2.52 (x0.78 / x0.75), with identical output on noise; the outputs can differ only by the
   decay of states below 1e-20 within one block.

   Neutral setting: width 1 with the crossover and the split off and output stereo copies the input bit for bit. That
   path is explicit, because M + S rounds: (L + R) / 2 + (L - R) / 2 differs from L in the last bit for some inputs.

   VERIFIED (2026-12-06): with every parameter held, this build renders bit for bit what 5c848f2 (compiled into
   tmp/base/) renders: 857 renders of 20,000 frames at 44.1, 48 and 96 kHz, on noise, mono noise and noise with NaN,
   infinities, subnormals and -0, widths 0, 0.3, 1, 1.5 and 2 by monoBelow 0, 19.9, 20, 40, 120 and 500 Hz by every
   output, the crossovers moved with lowWidth and highWidth at 1, and a reset event. Cost (scripts/ab.mjs, 20 rounds,
   median ns per sample, the mean of both build orders, Node 26.13.1 / Bun 1.4.3, load average 8 to 17): width 1.5 with
   monoBelow 120 Hz 2.49 -> 2.51 / 2.52 -> 2.59, the same loop as before. The defaults are a copy: the base read 0.21 to
   0.38, this build 0.25 to 0.31, or 0.48 to 0.53 in three of four runs where it was loaded second (as with
   parametric_eq, UNKNOWN whether code or placement; at most 0.25 ns). The split, lowWidth 0.5 and highWidth 1.5, on top
   of width 1.5: 0.43 -> 6.71 / 0.36 -> 5.93, and with monoBelow 120 Hz 2.54 -> 8.25 / 2.51 -> 8.49; a settled split
   runs the per-sample path without its smoothers, x0.89 to x0.91 against advancing them (both runtimes). While a value
   is set anew every 480 frames through the engine and never settles (the old build, which jumps, 2.2 to 2.9): width 4.8
   to 5.8, monoBelow 8.4 to 15.4, a crossover moving under the running split and mono crossover 14.3 to 34.3, the spread
   being the host's load (8 to 17) between runs: each moving crossover computes its coefficients per sample.

   VERIFIED: per tests/effects/stereo_imager.test.ts, the neutral setting passes noise bit for bit, and so does
   monoBelow 19.9 Hz; widths 0, 0.3, 1.5 and 2 give M + w S and M - w S computed in float, bit for bit, and width 0
   equal outputs on every sample. With the crossover at 40, 120 and 500 Hz the module follows a double-precision model
   of this header within 1e-6 of the input's peak on stereo noise, for every output (4.7e-7 measured); with the bands
   split (five settings across both crossover ranges, with and without the mono crossover, every output) within 4e-6
   (1.64e-6 measured, float rounding through up to ten stages). A side-only sine at 1/16 to 2 times a 120 Hz crossover
   falls as the squared Butterworth highpass, r^4 / (1 + r^4) with r = tan(pi f / fs) / tan(pi fc / fs), within 0.05 dB
   (measured within 0.0001 dB, -96.33 dB at 7.5 Hz, -6.02 dB at the crossover), and by 24 dB per octave within 0.1 dB
   from 1/16 to 1/4 of it; it stays pure side. Through lowWidth 0 a side-only sine falls as that highpass at
   lowCrossover (150 and 600 Hz, 1/4 to 2 times it), through highWidth 0 as the lowpass 1 / (1 + r^4) at
   highCrossover (2 and 9 kHz), within 0.05 dB. On noise, lowWidth 0.25 and 1.6 change the side two octaves below
   lowCrossover by their dB within 0.1 dB, lowWidth 0 by less than -40 dB, highWidth 1.75, 2, 0.5 the side above 20 kHz
   likewise, while the side between the bands and the mid in every band stay within 0.05 dB. The mono sum of the
   output equals the input's mono sum through the allpasses within 1e-6, at widths 0, 1 and 2 and with the bands split
   at three settings; with lowWidth and highWidth 1 + 2^-23 the side is the input's side through AP1 AP2 within 2e-6.
   With both multipliers at 1 the crossovers change nothing, bit for bit, and after a change back to 1 the split fades
   out to the plain path. Every continuous parameter scores below 3 on both probes above, at 25% and 75% of its range;
   0.5 s after a jump the output equals a fresh instance's at the new setting within 1e-6, so each glide lands on the
   set value. Turning the crossover off reaches the plain path within 150 ms; turning it on again then equals a fresh
   instance bit for bit. Dropping the mid's allpass (M' = M) fails the model test and the mono-sum test. */
#ifndef DAP_STEREO_IMAGER_H
#define DAP_STEREO_IMAGER_H

#include "../lib/smooth.h"

enum {
  DAP_STEREO_IMAGER_WIDTH = 0,
  DAP_STEREO_IMAGER_MONO_BELOW = 1,
  DAP_STEREO_IMAGER_OUTPUT = 2,
  DAP_STEREO_IMAGER_LOW_WIDTH = 3,
  DAP_STEREO_IMAGER_HIGH_WIDTH = 4,
  DAP_STEREO_IMAGER_LOW_CROSSOVER = 5,
  DAP_STEREO_IMAGER_HIGH_CROSSOVER = 6,
  DAP_STEREO_IMAGER_PARAMS = 7
};
enum { DAP_STEREO_IMAGER_STEREO = 0, DAP_STEREO_IMAGER_MID = 1, DAP_STEREO_IMAGER_SIDE = 2 };

#define DAP_STEREO_IMAGER_SQRT2 1.4142135623730951
#define DAP_STEREO_IMAGER_FLOOR 1.0f      /* log2 Hz: a crossover fades in from and out to 2 Hz */
#define DAP_STEREO_IMAGER_SNAP_WIDTH 1e-6f
#define DAP_STEREO_IMAGER_SNAP_FADE 1e-5f
#define DAP_STEREO_IMAGER_SNAP_OCTAVES 1e-4f

/* The two integrator states of one state-variable stage. */
typedef struct {
  float ic1, ic2;
} dap_stereo_imager_svf;

/* A Butterworth stage's coefficients (Simper's a1, a2, a3; k = sqrt2). */
typedef struct {
  float a1, a2, a3;
} dap_stereo_imager_coefs;

typedef struct {
  float sample_rate;
  float mono_below; /* 0: the crossover is off */
  uint32_t output;
  float a1, a2, a3, k; /* Butterworth stage at mono_below */
  dap_stereo_imager_svf mid, side1, side2;
  /* Smoothed: the widths linearly, the crossovers in log2 Hz. `on` and `split` fade the mono crossover and the band
     split in and out (0 to 1), each through two one-poles in series (the *_in stage first), so the fade starts
     without a corner. */
  dap_smooth w, lw, hw, on_in, on, lf, split_in, split, f1, f2;
  int dirty; /* a smoother may be fresh or moving: set by set() and reset(), cleared once all have settled */
  dap_stereo_imager_coefs c1, c2; /* the band crossovers at their set frequencies */
  /* Band split: side stages a, b (split at f1), c, d (split of the upper part at f2), e (the low band's allpass at
     f2); mid stages m1, m2 (allpasses at f1 and f2). */
  dap_stereo_imager_svf sa, sb, sc, sd, se, m1, m2;
} dap_stereo_imager;

/* Coefficients in double, as the module has always computed them: g = tan(pi f / fs), k = sqrt2 (Q = 1/sqrt2). */
DAP_INLINE dap_stereo_imager_coefs dap_stereo_imager_design(double hz, double sample_rate) {
  double g = tan(DAP_PI * hz / sample_rate);
  double a1 = 1.0 / (1.0 + g * (g + DAP_STEREO_IMAGER_SQRT2));
  return (dap_stereo_imager_coefs){ (float)a1, (float)(g * a1), (float)(g * g * a1) };
}

/* While a crossover fades or glides: its frequency 2^(F + fade (log2 f - F)), F the floor. */
DAP_INLINE dap_stereo_imager_coefs dap_stereo_imager_glide(float fade, float log2_hz, float sample_rate) {
  float octaves = DAP_STEREO_IMAGER_FLOOR + fade * (log2_hz - DAP_STEREO_IMAGER_FLOOR);
  return dap_stereo_imager_design(exp2((double)octaves), (double)sample_rate);
}

DAP_INLINE void dap_stereo_imager_clear_mono(dap_stereo_imager *m) {
  m->mid = m->side1 = m->side2 = (dap_stereo_imager_svf){ 0.0f, 0.0f };
}

DAP_INLINE void dap_stereo_imager_clear_split(dap_stereo_imager *m) {
  m->sa = m->sb = m->sc = m->sd = m->se = m->m1 = m->m2 = (dap_stereo_imager_svf){ 0.0f, 0.0f };
}

#define DAP_STEREO_IMAGER_SMOOTHERS(m) \
  { &(m)->w, &(m)->lw, &(m)->hw, &(m)->on_in, &(m)->on, &(m)->lf, &(m)->split_in, &(m)->split, &(m)->f1, &(m)->f2 }

DAP_INLINE void dap_stereo_imager_reset(dap_stereo_imager *m) {
  dap_smooth *s[] = DAP_STEREO_IMAGER_SMOOTHERS(m);
  for (uint32_t i = 0; i < sizeof s / sizeof s[0]; i++) dap_smooth_reset(s[i]);
  m->dirty = 1;
  dap_stereo_imager_clear_mono(m);
  dap_stereo_imager_clear_split(m);
}

/* A fade at 0 that is not rising: its crossover does not run. */
DAP_INLINE int dap_stereo_imager_idle(const dap_smooth *in, const dap_smooth *fade) {
  return fade->value == 0.0f && fade->target == 0.0f && in->value == 0.0f && in->target == 0.0f;
}

/* A new fade target: the first stage's, and the second's too while it is fresh (an initial setting applies at once). */
DAP_INLINE void dap_stereo_imager_fade_to(dap_smooth *in, dap_smooth *fade, float target) {
  dap_smooth_set(in, target);
  if (fade->fresh) dap_smooth_set(fade, target);
}

/* The fade for the next sample: the second one-pole follows the first. */
DAP_INLINE float dap_stereo_imager_fade_next(dap_smooth *in, dap_smooth *fade) {
  dap_smooth_set(fade, dap_smooth_next(in));
  return dap_smooth_next(fade);
}

/* A crossover frequency (log2 Hz): it glides while its crossover runs and jumps while that is idle. */
DAP_INLINE void dap_stereo_imager_set_frequency(dap_smooth *s, int idle, float hz) {
  dap_smooth_set(s, log2f(hz));
  if (idle) s->value = s->target;
}

DAP_INLINE void dap_stereo_imager_set_split(dap_stereo_imager *m) {
  int on = m->lw.target != 1.0f || m->hw.target != 1.0f;
  if (on && dap_stereo_imager_idle(&m->split_in, &m->split)) m->f1.value = m->f1.target, m->f2.value = m->f2.target;
  dap_stereo_imager_fade_to(&m->split_in, &m->split, on ? 1.0f : 0.0f);
}

DAP_INLINE void dap_stereo_imager_set(dap_stereo_imager *m, uint32_t param, float value) {
  m->dirty = 1;
  switch (param) {
    case DAP_STEREO_IMAGER_WIDTH:
      dap_smooth_set(&m->w, dap_clamp(value, 0.0f, 2.0f));
      return;
    case DAP_STEREO_IMAGER_OUTPUT: m->output = (uint32_t)dap_clamp(value + 0.5f, 0.0f, 2.0f); return;
    case DAP_STEREO_IMAGER_MONO_BELOW: {
      float hz = dap_clamp(value, 0.0f, 500.0f);
      if (hz < 20.0f) {
        m->mono_below = 0.0f;
        dap_stereo_imager_fade_to(&m->on_in, &m->on, 0.0f);
        return;
      }
      m->mono_below = dap_hz(hz, 20.0f, 500.0f, m->sample_rate);
      dap_stereo_imager_coefs c = dap_stereo_imager_design((double)m->mono_below, (double)m->sample_rate);
      m->a1 = c.a1, m->a2 = c.a2, m->a3 = c.a3;
      dap_stereo_imager_set_frequency(&m->lf, dap_stereo_imager_idle(&m->on_in, &m->on), m->mono_below);
      dap_stereo_imager_fade_to(&m->on_in, &m->on, 1.0f);
      return;
    }
    case DAP_STEREO_IMAGER_LOW_WIDTH:
    case DAP_STEREO_IMAGER_HIGH_WIDTH:
      dap_smooth_set(param == DAP_STEREO_IMAGER_LOW_WIDTH ? &m->lw : &m->hw, dap_clamp(value, 0.0f, 2.0f));
      dap_stereo_imager_set_split(m);
      return;
    case DAP_STEREO_IMAGER_LOW_CROSSOVER: {
      float hz = dap_hz(value, 20.0f, 1000.0f, m->sample_rate);
      m->c1 = dap_stereo_imager_design((double)hz, (double)m->sample_rate);
      dap_stereo_imager_set_frequency(&m->f1, dap_stereo_imager_idle(&m->split_in, &m->split), hz);
      return;
    }
    case DAP_STEREO_IMAGER_HIGH_CROSSOVER: {
      float hz = dap_hz(value, 1000.0f, 20000.0f, m->sample_rate);
      m->c2 = dap_stereo_imager_design((double)hz, (double)m->sample_rate);
      dap_stereo_imager_set_frequency(&m->f2, dap_stereo_imager_idle(&m->split_in, &m->split), hz);
      return;
    }
    default: return;
  }
}

DAP_INLINE void dap_stereo_imager_init(dap_stereo_imager *m, float sample_rate) {
  const float a = dap_smooth_coefficient(DAP_SMOOTH_SECONDS, sample_rate);
  m->sample_rate = sample_rate;
  m->k = (float)DAP_STEREO_IMAGER_SQRT2;
  m->a1 = m->a2 = m->a3 = 0.0f;
  m->mono_below = 0.0f;
  dap_smooth_init(&m->w, 1.0f, a, DAP_STEREO_IMAGER_SNAP_WIDTH);
  dap_smooth_init(&m->lw, 1.0f, a, DAP_STEREO_IMAGER_SNAP_WIDTH);
  dap_smooth_init(&m->hw, 1.0f, a, DAP_STEREO_IMAGER_SNAP_WIDTH);
  dap_smooth_init(&m->on_in, 0.0f, a, DAP_STEREO_IMAGER_SNAP_FADE);
  dap_smooth_init(&m->on, 0.0f, a, DAP_STEREO_IMAGER_SNAP_FADE);
  dap_smooth_init(&m->split_in, 0.0f, a, DAP_STEREO_IMAGER_SNAP_FADE);
  dap_smooth_init(&m->split, 0.0f, a, DAP_STEREO_IMAGER_SNAP_FADE);
  dap_smooth_init(&m->lf, DAP_STEREO_IMAGER_FLOOR, a, DAP_STEREO_IMAGER_SNAP_OCTAVES);
  dap_smooth_init(&m->f1, DAP_STEREO_IMAGER_FLOOR, a, DAP_STEREO_IMAGER_SNAP_OCTAVES);
  dap_smooth_init(&m->f2, DAP_STEREO_IMAGER_FLOOR, a, DAP_STEREO_IMAGER_SNAP_OCTAVES);
  dap_stereo_imager_set(m, DAP_STEREO_IMAGER_WIDTH, 1.0f);
  dap_stereo_imager_set(m, DAP_STEREO_IMAGER_OUTPUT, 0.0f);
  dap_stereo_imager_set(m, DAP_STEREO_IMAGER_LOW_CROSSOVER, 200.0f);
  dap_stereo_imager_set(m, DAP_STEREO_IMAGER_HIGH_CROSSOVER, 4000.0f);
  dap_stereo_imager_reset(m);
}

/* One stage: returns the band output v1 and stores the low output v2 in *low. */
DAP_INLINE float dap_stereo_imager_tick(dap_stereo_imager_svf *s, float x, float a1, float a2, float a3, float *low) {
  float v3 = x - s->ic2;
  float v1 = a1 * s->ic1 + a2 * v3;
  float v2 = s->ic2 + a2 * s->ic1 + a3 * v3;
  s->ic1 = 2.0f * v1 - s->ic1;
  s->ic2 = 2.0f * v2 - s->ic2;
  *low = v2;
  return v1;
}

DAP_INLINE float dap_stereo_imager_stage(dap_stereo_imager_svf *s, float x, dap_stereo_imager_coefs c, float *low) {
  return dap_stereo_imager_tick(s, x, c.a1, c.a2, c.a3, low);
}

DAP_INLINE dap_stereo_imager_svf dap_stereo_imager_flushed(dap_stereo_imager_svf s) {
  return (dap_stereo_imager_svf){ dap_flush(s.ic1), dap_flush(s.ic2) };
}

/* Any parameter on its way (moving, the smoothers advance per sample), or the band split running settled (moving 0, a
   constant at each call, so the compiler builds a loop without the smoothers for it). */
DAP_INLINE void dap_stereo_imager_general(dap_stereo_imager *m, const float *l, const float *r, float *out_l,
                                          float *out_r, uint32_t frames, const int moving) {
  const float k = m->k, fs = m->sample_rate;
  const uint32_t output = m->output;
  const dap_stereo_imager_coefs cm = { m->a1, m->a2, m->a3 }, c1 = m->c1, c2 = m->c2;
  dap_stereo_imager_svf mid = m->mid, side1 = m->side1, side2 = m->side2;
  dap_stereo_imager_svf sa = m->sa, sb = m->sb, sc = m->sc, sd = m->sd, se = m->se, m1 = m->m1, m2 = m->m2;
  for (uint32_t i = 0; i < frames; i++) {
    const float w = moving ? dap_smooth_next(&m->w) : m->w.value;
    const float lw = moving ? dap_smooth_next(&m->lw) : m->lw.value;
    const float hw = moving ? dap_smooth_next(&m->hw) : m->hw.value;
    const float on = moving ? dap_stereo_imager_fade_next(&m->on_in, &m->on) : m->on.value;
    const float lf = moving ? dap_smooth_next(&m->lf) : m->lf.value;
    const float split = moving ? dap_stereo_imager_fade_next(&m->split_in, &m->split) : m->split.value;
    const float f1 = moving ? dap_smooth_next(&m->f1) : m->f1.value;
    const float f2 = moving ? dap_smooth_next(&m->f2) : m->f2.value;
    float x = l[i], y = r[i];
    float mm = (x + y) * 0.5f, ss = (x - y) * 0.5f;
    if (on > 0.0f) {
      const float pm = mm, ps = ss;
      dap_stereo_imager_coefs c = on == 1.0f && lf == m->lf.target ? cm : dap_stereo_imager_glide(on, lf, fs);
      float low, band = dap_stereo_imager_stage(&mid, mm, c, &low);
      mm = mm - 2.0f * k * band; /* allpass: x - 2k band */
      band = dap_stereo_imager_stage(&side1, ss, c, &low);
      ss = ss - k * band - low; /* highpass: x - k band - low */
      band = dap_stereo_imager_stage(&side2, ss, c, &low);
      ss = ss - k * band - low;
      if (on != 1.0f) mm = pm + on * (mm - pm), ss = ps + on * (ss - ps);
    }
    if (split > 0.0f) {
      const float pm = mm, ps = ss;
      dap_stereo_imager_coefs d1 = split == 1.0f && f1 == m->f1.target ? c1 : dap_stereo_imager_glide(split, f1, fs);
      dap_stereo_imager_coefs d2 = split == 1.0f && f2 == m->f2.target ? c2 : dap_stereo_imager_glide(split, f2, fs);
      /* Side: LR4 split at f1 (stage a: lowpass and allpass of one state; stage b: the second lowpass), so
         low = LP4(S) and upper = AP(S) - low = HP4(S); the upper part splits at f2 the same way (stages c, d) into
         mid band and high band; the low band passes the allpass at f2 (stage e), as the upper part did. */
      float low, band = dap_stereo_imager_stage(&sa, ss, d1, &low);
      const float ap1 = ss - 2.0f * k * band;
      dap_stereo_imager_stage(&sb, low, d1, &low);
      const float lo = low, up = ap1 - lo;
      band = dap_stereo_imager_stage(&sc, up, d2, &low);
      const float ap2 = up - 2.0f * k * band;
      dap_stereo_imager_stage(&sd, low, d2, &low);
      const float bm = low, bh = ap2 - bm;
      band = dap_stereo_imager_stage(&se, lo, d2, &low);
      const float bl = lo - 2.0f * k * band;
      ss = lw * bl + bm + hw * bh;
      /* Mid: the allpasses at f1 and f2. */
      band = dap_stereo_imager_stage(&m1, mm, d1, &low);
      mm = mm - 2.0f * k * band;
      band = dap_stereo_imager_stage(&m2, mm, d2, &low);
      mm = mm - 2.0f * k * band;
      if (split != 1.0f) mm = pm + split * (mm - pm), ss = ps + split * (ss - ps);
    }
    ss *= w;
    if (output == DAP_STEREO_IMAGER_STEREO) out_l[i] = mm + ss, out_r[i] = mm - ss;
    else if (output == DAP_STEREO_IMAGER_MID) out_l[i] = out_r[i] = mm;
    else out_l[i] = out_r[i] = ss;
  }
  m->mid = dap_stereo_imager_flushed(mid), m->side1 = dap_stereo_imager_flushed(side1);
  m->side2 = dap_stereo_imager_flushed(side2);
  m->sa = dap_stereo_imager_flushed(sa), m->sb = dap_stereo_imager_flushed(sb), m->sc = dap_stereo_imager_flushed(sc);
  m->sd = dap_stereo_imager_flushed(sd), m->se = dap_stereo_imager_flushed(se);
  m->m1 = dap_stereo_imager_flushed(m1), m->m2 = dap_stereo_imager_flushed(m2);
  /* A crossover that has faded out restarts from silence. */
  if (dap_stereo_imager_idle(&m->on_in, &m->on)) dap_stereo_imager_clear_mono(m);
  if (dap_stereo_imager_idle(&m->split_in, &m->split)) dap_stereo_imager_clear_split(m);
}

/* l, r in; out_l, out_r out (they may alias the inputs). */
DAP_INLINE void dap_stereo_imager_process(dap_stereo_imager *m, const float *l, const float *r, float *out_l,
                                          float *out_r, uint32_t frames) {
  if (!frames) return;
  if (m->dirty) { /* after a set or a reset: no smoother is fresh once a sample has run; is any still moving? */
    dap_smooth *s[] = DAP_STEREO_IMAGER_SMOOTHERS(m);
    int moving = 0;
    for (uint32_t j = 0; j < sizeof s / sizeof s[0]; j++) moving |= dap_smooth_moving(s[j]), s[j]->fresh = 0;
    m->dirty = moving;
  }
  if (m->dirty) {
    dap_stereo_imager_general(m, l, r, out_l, out_r, frames, 1);
    return;
  }
  if (m->split.value > 0.0f) {
    dap_stereo_imager_general(m, l, r, out_l, out_r, frames, 0);
    return;
  }
  /* Nothing moves and the band split is off: the module as it was before smoothing and bands (5c848f2). */
  const float w = m->w.value;
  const uint32_t output = m->output;
  const int crossover = m->on.value > 0.0f;
  if (w == 1.0f && !crossover && output == DAP_STEREO_IMAGER_STEREO) {
    for (uint32_t i = 0; i < frames; i++) out_l[i] = l[i], out_r[i] = r[i];
    return;
  }
  const float a1 = m->a1, a2 = m->a2, a3 = m->a3, k = m->k;
  dap_stereo_imager_svf mid = m->mid, side1 = m->side1, side2 = m->side2;
  for (uint32_t i = 0; i < frames; i++) {
    float x = l[i], y = r[i];
    float mm = (x + y) * 0.5f, ss = (x - y) * 0.5f;
    if (crossover) {
      float low, band = dap_stereo_imager_tick(&mid, mm, a1, a2, a3, &low);
      mm = mm - 2.0f * k * band; /* allpass: x - 2k band */
      band = dap_stereo_imager_tick(&side1, ss, a1, a2, a3, &low);
      ss = ss - k * band - low; /* highpass: x - k band - low */
      band = dap_stereo_imager_tick(&side2, ss, a1, a2, a3, &low);
      ss = ss - k * band - low;
    }
    ss *= w;
    if (output == DAP_STEREO_IMAGER_STEREO) out_l[i] = mm + ss, out_r[i] = mm - ss;
    else if (output == DAP_STEREO_IMAGER_MID) out_l[i] = out_r[i] = mm;
    else out_l[i] = out_r[i] = ss;
  }
  /* Denormal guard once per block. */
  m->mid = dap_stereo_imager_flushed(mid);
  m->side1 = dap_stereo_imager_flushed(side1);
  m->side2 = dap_stereo_imager_flushed(side2);
}

#endif
