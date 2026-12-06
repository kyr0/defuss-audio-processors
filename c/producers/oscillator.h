/* Single-voice test and modulation oscillators: sine, saw, triangle and square, one mono output each, sharing one core.
   The four modules (wasm/producers/sine.c, saw.c, triangle.c, square.c) differ only in the wave they pass to
   dap_osc_init and in whether their spec lists the last parameter, the shape.

   VERIFIED: per tests/producers/oscillator.test.ts (2026-12-06), against the same wave rendered at four times the rate
   and decimated: aliases of saw, square and triangle at 100 Hz to 5 kHz lie -124.7 to -153.2 dB below the fundamental
   at 44.1 and 48 kHz, stepped notes, widths, symmetries and hard syncs -142.0 to -148.8 dB, harmonics match the
   Fourier series within 0.0001 dB, sine spurs lie at -153.5 dBc, and with antialias off every sample is the formula's
   within 1e-6, a change or reset taking effect 48 samples after its frame.

   Parameters, in this order (the sine lists the first six):
   - note, MIDI note, -48 to 135, default 69, and cents, -100 to 100, default 0: the frequency is
     440 * 2^((note + cents / 100 - 69) / 12) Hz, from 0.51 Hz (a slow modulation source) to 19.9 kHz, computed in
     double through exp, so note 69 at 0 cents is 440 Hz exactly. It is held at most 0.45 cycles per sample (20 kHz at
     44.1 kHz), inside the band the corrections keep.
   - level, dBFS, -120 to 0, default -12: the peak of the bipolar wave, or the top of the unipolar one. A change glides
     (see Glides).
   - phase, 0 to 1 cycle, default 0: an offset added to the running phase, so the wave starts there and two
     oscillators can run a set fraction of a cycle apart. A change glides the shorter way round the cycle.
   - polarity, 0 bipolar (-level to +level) or 1 unipolar (0 to level, (wave + 1) / 2), the range of the library's
     LFOs, for use as a gain or a modulation amount.
   - antialias, 0 off or 1 on (default 1): off, every sample is the exact wave at its phase, for tests that compare
     with a formula and for modulation, where aliasing does not matter.
   - shape: saw direction (0 rising, 1 falling), triangle symmetry (0.01 to 0.99, default 0.5: the fraction of the
     cycle spent rising) or square width (0.01 to 0.99, default 0.5: the fraction of the cycle at +1).

   The waves at phase p (cycles, in [0, 1)) all have the sine's fundamental phase, so they line up: sin(2 pi p); the
   saw 2p, jumping from 1 to -1 at p = 1/2 (negated when falling); the square +1 below the width w, -1 from it; the
   triangle 0 at p = 0, rising to +1 at s / 2 and falling to -1 at 1 - s / 2, s the symmetry.

   Band-limiting. The output is the exact wave filtered by a linear-phase lowpass: a Kaiser-windowed sinc of K = 96
   samples (beta 14, cutoff at half the sample rate), whose band is flat to 0.4537 fs (20.0 kHz at 44.1 kHz) and
   which stops 136 dB down from 0.5463 fs, so whatever folds back below 0.4537 fs comes from the stop band. For waves
   made of straight segments and jumps, that filter is exact through corrections: the exact wave at each sample, plus
   for each jump of height d at time t0 the residual d r(n - t0), r = H - step, H the kernel's integral (the
   band-limited step, BLEP), and for each change of slope e per sample e q(n - t0), q the integral of r (the
   band-limited ramp less the ramp, BLAMP). Both residuals are zero beyond K/2 samples on each side, and the jumps
   and corners of the saw, square and triangle come with their exact times from the phase. The sine is smooth and
   needs none. VERIFIED (tmp/vae/research/2026-12-06_oscillators/report.md, experiment 1): at 48 kHz such a 64-tap
   sinc correction left a saw's aliases 131 to 148 dB below its fundamental, where 2-point and 4-point polyBLEPs
   left them 26 to 60 dB down and lost 4 to 10 dB of the top harmonics; the polyBLEPs' published alias-free limits are
   judged by a masking model (Valimaki, Pekonen, Nam, JASA 131(1), 2012), which a test oscillator cannot rely on.
   Additive synthesis was the exact alternative, but costs fs / (2 f0) partials per sample, 48,000 at 0.5 Hz.

   Lookahead. A residual starts K/2 samples before its jump, so the oscillator runs K/2 = 48 samples ahead of its
   output: a ring holds the coming samples and the corrections added to them. The wave starts at frame 0 at its phase,
   as if it had always run (the first call computes the 48 samples before frame 0 too, so their corrections reach
   frames 0 on, and discards them); a parameter change or a reset takes effect 48 samples after its frame (1 ms at
   48 kHz). Every other change becomes a band-limited event at that sample: the output's value and slope just before
   and just after it are compared, and the difference is corrected like a jump and a corner. So a note, cents,
   polarity, width, symmetry or direction change, and a reset (the phase restarts at the phase offset, a hard sync),
   leave no aliasing step. A minimum-phase kernel (Brandt's minBLEP, ICMC 2001) would need no lookahead, but its step
   overshoots on one side only, which puts a frequency-dependent DC error on the wave. Parameters set before the first
   sample, and a level or phase set right after a reset (before the next process call), apply at once, from frame 0
   or with the reset.

   Glides. A band-limited step is still a step: a level or phase jump at the test sine's peak scored 15.4 and 77.5 in
   tests/click.ts' jumpScores (3 is smooth), and a slow turn of either, a step at each of its 100 events, 19.8 and 13.9
   (the click survey, 2026-12-06). So level and phase glide from the sample their change takes effect, by the
   two-stage glide of c/lib/smooth.h (dap_smooth2, 10 ms, 99% in 33 ms), level in dB and phase in cycles, each a step
   per computed sample; the note does not, since a pitch changes at once (portamento_slope glides it). The phase takes
   the shorter way round, at most half a cycle, so a change of 0.99 cycles moves back 0.01 rather than racing through
   the wave; the glide's speed adds to the frequency, at most 0.74 * 0.5 / 10 ms = 37 Hz, and below that the wave runs
   backward for a while, its edges then passed from the other side (dap_osc_edges_moving). The level glide is a gain on
   the output, as a VCA after a band-limited oscillator: the ring is computed at one level and each sample carries its
   gain over that level to its output, so a correction is scaled by the gain at the sample it lands on. Scaling each
   correction by the gain at its edge instead, the simpler choice, put the corrections' tails at the wrong level: it
   aliased 75 to 87 dB below the fundamental through repeated 28 dB glides, where the VCA form stays within float
   rounding (-152 to -154 dB). When a glide ends, its level becomes the ring's (the samples in flight are rescaled) and
   the offset is the one set, so the oscillator again computes what it computes at rest. A reset ends both glides,
   and the rest of a level glide becomes part of the reset's band-limited jump.
   VERIFIED (tests/producers/oscillator.test.ts, 2026-12-06): with antialias off, all four waves follow a double model
   of both glides (level in dB, phase the shorter way) within 1.5e-6, starting 48 samples after the change; after a
   reset level and phase are their targets; a level glide equals the static band-limited wave times the glide's gain
   within -151.6 to -154.0 dB below 20 kHz; during phase glides, forward and at 10 Hz backward, the output with
   antialias on less that with it off is the sum of band-limited step residuals at the edges the positions pass
   (within 0.21 of a tolerance set by reading positions back from float samples); any split into process calls gives
   the same samples. jumpScores of level and phase: sine and triangle 1.00 to 1.07 jump and turn (bun
   scripts/click-scores.ts); saw and square score near 1 as well, but their own jumps would hide a click there.
   VERIFIED (2026-12-06, Object.is per sample against 3d87fea's build): defaults, every parameter held at six values,
   and note, cents, polarity and reset events render bit for bit what 3d87fea renders, at 44.1 and 48 kHz: the loop
   at rest is the one before, and the glides run in a loop of their own (dap_osc_process_moving) only in a call where
   one moves or its gains wait in the ring.

   Tables: H, its derivative (the kernel) and q, at 256 points per sample (24,577 each, float), built once per module
   instance from the kernel by Simpson's rule (H) and the exact integral of H's cubic Hermite interpolant (q), using
   their symmetry (H(-t) = 1 - H(t), q even); a residual is read by cubic Hermite interpolation with the stored
   derivatives (r' = kernel, q' = r), whose error at this spacing is near float precision.

   The phase is a double accumulator: a float's 2^-24 cycles per addition would detune a 20 Hz tone at 48 kHz by up
   to 0.06 cents. The sine is a polynomial in double: the phase folded to a quarter cycle, then the Taylor series of
   sin to x^15, whose error is at most (pi / 2)^17 / 17! = 6e-12. VERIFIED (same report, experiment 2): a float32 sine
   from a double phase has its worst spur 183.6 dB and all spurs together 153.7 dB below the tone, with libm's sin or
   this polynomial alike, so the float output, not the method, limits it.

   Output is (float) of the ring's double sum. No input; no state that decays into subnormals. */
#ifndef DAP_OSCILLATOR_H
#define DAP_OSCILLATOR_H

#include "../dap.h"
#include "../lib/smooth.h"

enum {
  DAP_OSC_NOTE = 0, DAP_OSC_CENTS = 1, DAP_OSC_LEVEL = 2, DAP_OSC_PHASE = 3, DAP_OSC_POLARITY = 4,
  DAP_OSC_ANTIALIAS = 5, DAP_OSC_SHAPE = 6,
};
#define DAP_OSC_SINE_PARAMS 6
#define DAP_OSC_SHAPED_PARAMS 7
enum { DAP_OSC_SINE, DAP_OSC_SAW, DAP_OSC_TRIANGLE, DAP_OSC_SQUARE };

#define DAP_OSC_TAPS 96u                                  /* K: the kernel's length in samples */
#define DAP_OSC_HALF 48u                                  /* K / 2: the lookahead, and the latency of a change */
#define DAP_OSC_STEPS 256u                                /* table points per sample */
#define DAP_OSC_POINTS (DAP_OSC_TAPS * DAP_OSC_STEPS + 1u) /* t from -K/2 to K/2 */
#define DAP_OSC_ZERO (DAP_OSC_HALF * DAP_OSC_STEPS)       /* the index of t = 0 */
#define DAP_OSC_RING 128u                                 /* >= K, a power of two */
#define DAP_OSC_BETA 14.0
#define DAP_OSC_MAX_INCREMENT 0.45
#define DAP_OSC_DB (2.302585092994045684 / 20.0) /* ln(10) / 20: a gain is exp(dB * DAP_OSC_DB) */
#define DAP_OSC_LEVEL_SNAP 1e-4f                 /* dB: the level glide takes its target this close */
#define DAP_OSC_PHASE_SNAP 1e-6f                 /* cycles: and the phase offset glide */

static float dap_osc_H[DAP_OSC_POINTS], dap_osc_dH[DAP_OSC_POINTS], dap_osc_q[DAP_OSC_POINTS];
static uint32_t dap_osc_tabled;

/* I0, the modified Bessel function of order 0, by its series (terms fall below 1e-17 of the sum by k = 40 for x = 14). */
static double dap_osc_i0(double x) {
  double sum = 1.0, term = 1.0, h = 0.25 * x * x;
  for (int k = 1; k < 64 && term > 1e-17 * sum; k++) term *= h / ((double)k * k), sum += term;
  return sum;
}

/* The kernel at t samples from its centre: sinc(t) times the Kaiser window, unnormalized. */
static double dap_osc_kernel(double t, double i0beta) {
  double u = t / DAP_OSC_HALF, w = 1.0 - u * u;
  if (w <= 0.0) return 0.0;
  double s = t == 0.0 ? 1.0 : sin(DAP_PI * t) / (DAP_PI * t);
  return s * dap_osc_i0(DAP_OSC_BETA * sqrt(w)) / i0beta;
}

/* Builds the three tables once: the left half by integration, the right half by symmetry. */
static void dap_osc_tables(void) {
  if (dap_osc_tabled) return;
  const double dt = 1.0 / DAP_OSC_STEPS, i0beta = dap_osc_i0(DAP_OSC_BETA);
  /* the kernel's area is twice its integral up to t = 0 */
  double half = 0.0, k0 = dap_osc_kernel(-(double)DAP_OSC_HALF, i0beta);
  for (uint32_t j = 0; j < DAP_OSC_ZERO; j++) {
    double t = -(double)DAP_OSC_HALF + j * dt, k1 = dap_osc_kernel(t + dt, i0beta);
    half += dt / 6.0 * (k0 + 4.0 * dap_osc_kernel(t + 0.5 * dt, i0beta) + k1);
    k0 = k1;
  }
  const double area = 2.0 * half;
  double H = 0.0, q = 0.0;
  k0 = dap_osc_kernel(-(double)DAP_OSC_HALF, i0beta) / area;
  for (uint32_t j = 0;; j++) {
    dap_osc_H[j] = (float)H, dap_osc_dH[j] = (float)(k0 * dt), dap_osc_q[j] = (float)q;
    dap_osc_H[DAP_OSC_POINTS - 1u - j] = (float)(1.0 - H), dap_osc_dH[DAP_OSC_POINTS - 1u - j] = (float)(k0 * dt);
    dap_osc_q[DAP_OSC_POINTS - 1u - j] = (float)q;
    if (j == DAP_OSC_ZERO) break;
    double t = -(double)DAP_OSC_HALF + j * dt, k1 = dap_osc_kernel(t + dt, i0beta) / area;
    double H1 = H + dt / 6.0 * (k0 + 4.0 * dap_osc_kernel(t + 0.5 * dt, i0beta) / area + k1);
    q += 0.5 * dt * (H + H1) + dt * dt / 12.0 * (k0 - k1); /* the exact integral of H's Hermite interpolant */
    H = H1, k0 = k1;
  }
  dap_osc_tabled = 1;
}

/* What the output does with the wave: y = scale * wave + bias, and the wave's settings. */
typedef struct {
  double increment, scale, bias, offset, shape;
  uint32_t falling, antialias, unipolar;
} dap_osc_voice;

typedef struct {
  uint32_t wave, primed, pending, restart;
  double sample_rate, note, cents, level; /* level: the gain the ring is computed at */
  uint32_t unipolar, gliding;              /* gliding: level_glide or phase_glide still moves */
  uint32_t vca;                            /* output samples left whose gain may differ from 1 */
  dap_smooth2 level_glide;                 /* the level in dB */
  dap_smooth2 phase_glide;                 /* the phase offset in cycles, unwrapped along the shorter way round */
  double offset;                           /* the phase offset as set, in [0, 1) */
  dap_osc_voice now, next; /* in effect at the lookahead sample, and as set */
  double phase;            /* the running phase (cycles) at the last computed sample */
  double at;               /* where in the wave that sample was: frac(phase + offset) */
  uint32_t ahead;          /* the index of the next sample to compute; the output is HALF behind */
  double ring[DAP_OSC_RING];
  double gain[DAP_OSC_RING]; /* per sample of the ring: the level glide's gain over `level`, 1 at rest */
} dap_osc;

/* sin(2 pi p) for p in [0, 1): folded to [-1/4, 1/4] of a cycle, then Taylor to x^15. */
DAP_INLINE double dap_osc_sin(double p) {
  double y = p >= 0.5 ? p - 1.0 : p;
  if (y > 0.25) y = 0.5 - y;
  else if (y < -0.25) y = -0.5 - y;
  double x = 2.0 * DAP_PI * y, x2 = x * x;
  return x * (1.0 + x2 * (-1.0 / 6 + x2 * (1.0 / 120 + x2 * (-1.0 / 5040 + x2 * (1.0 / 362880 + x2 * (-1.0 / 39916800 +
         x2 * (1.0 / 6227020800.0 + x2 * (-1.0 / 1307674368000.0))))))));
}

/* The wave at phase p in [0, 1) and its slope per cycle. */
static double dap_osc_wave(uint32_t wave, const dap_osc_voice *v, double p, double *slope) {
  switch (wave) {
    case DAP_OSC_SAW: {
      double s = v->falling ? -1.0 : 1.0;
      *slope = 2.0 * s;
      return s * (p < 0.5 ? 2.0 * p : 2.0 * p - 2.0);
    }
    case DAP_OSC_SQUARE: *slope = 0.0; return p < v->shape ? 1.0 : -1.0;
    case DAP_OSC_TRIANGLE: {
      double s = v->shape, top = 0.5 * s, bottom = 1.0 - 0.5 * s;
      if (p < top) return *slope = 2.0 / s, 2.0 * p / s;
      if (p < bottom) return *slope = -2.0 / (1.0 - s), 1.0 - 2.0 * (p - top) / (1.0 - s);
      return *slope = 2.0 / s, -1.0 + 2.0 * (p - bottom) / s;
    }
    default: {
      double c = dap_osc_sin(p + 0.25 >= 1.0 ? p - 0.75 : p + 0.25); /* cos(2 pi p) */
      *slope = 2.0 * DAP_PI * c;
      return dap_osc_sin(p);
    }
  }
}

/* Where in the wave running phase `phase` is under voice v. */
DAP_INLINE double dap_osc_where(const dap_osc_voice *v, double phase) {
  double p = phase + v->offset;
  return p >= 1.0 ? p - 1.0 : p;
}

/* The output value and slope per sample at running phase `phase` under voice v. */
DAP_INLINE double dap_osc_value(const dap_osc *o, const dap_osc_voice *v, double phase, double *slope) {
  double p = dap_osc_where(v, phase), d;
  double y = v->scale * dap_osc_wave(o->wave, v, p, &d) + v->bias;
  *slope = v->scale * d * v->increment;
  return y;
}

/* Adds jump * r(n - t0) + bend * q(n - t0) for the K samples n from ahead - HALF on, where t0 = ahead - 1 + frac
   (frac in (0, 1]: an edge between the last two computed samples) or t0 = ahead (frac 0: a change at the sample). */
static void dap_osc_correct(dap_osc *o, double frac, double jump, double bend) {
  double base = frac > 0.0 ? (1.0 - frac) * DAP_OSC_STEPS : 0.0;
  uint32_t j = (uint32_t)base;
  if (j >= DAP_OSC_STEPS) j = DAP_OSC_STEPS - 1u; /* frac a hair above 0 */
  double u = base - j, u2 = u * u, u3 = u2 * u;
  double h00 = 2.0 * u3 - 3.0 * u2 + 1.0, h10 = u3 - 2.0 * u2 + u, h01 = 3.0 * u2 - 2.0 * u3, h11 = u3 - u2;
  uint32_t n = o->ahead - DAP_OSC_HALF;
  for (uint32_t k = 0; k < DAP_OSC_TAPS; k++, j += DAP_OSC_STEPS, n++) {
    double step = k >= DAP_OSC_HALF ? 1.0 : 0.0;
    double H0 = dap_osc_H[j], H1 = dap_osc_H[j + 1u];
    double r = h00 * H0 + h10 * dap_osc_dH[j] + h01 * H1 + h11 * dap_osc_dH[j + 1u] - step;
    double q = h00 * dap_osc_q[j] + h01 * dap_osc_q[j + 1u] +
               (h10 * (H0 - step) + h11 * (H1 - (j + 1u > DAP_OSC_ZERO ? 1.0 : 0.0))) / DAP_OSC_STEPS;
    o->ring[n & (DAP_OSC_RING - 1u)] += jump * r + bend * q;
  }
}

/* The wave's jumps (height jump[i]) and corners (slope change bend[i] per cycle) at positions at[i]; their count. */
DAP_INLINE uint32_t dap_osc_edge_list(const dap_osc *o, double at[2], double jump[2], double bend[2]) {
  const dap_osc_voice *v = &o->now;
  switch (o->wave) {
    case DAP_OSC_SAW: at[0] = 0.5, jump[0] = v->falling ? 2.0 : -2.0; return 1;
    case DAP_OSC_SQUARE: at[0] = 0.0, jump[0] = 2.0, at[1] = v->shape, jump[1] = -2.0; return 2;
    case DAP_OSC_TRIANGLE: {
      double s = v->shape, e = 2.0 / (s * (1.0 - s));
      at[0] = 0.5 * s, bend[0] = -e, at[1] = 1.0 - 0.5 * s, bend[1] = e;
      return 2;
    }
    default: return 0;
  }
}

/* The jumps and corners the wave passes from position `p0` in the wave (the last sample) to `p1` (the next): exactly
   those the two samples' values lie on either side of, since both come from these positions. */
static void dap_osc_edges(dap_osc *o, double p0, double p1) {
  const dap_osc_voice *v = &o->now;
  double at[2] = {0, 0}, jump[2] = {0, 0}, bend[2] = {0, 0}; /* edges at position at[i] */
  uint32_t count = dap_osc_edge_list(o, at, jump, bend);
  for (uint32_t i = 0; i < count; i++) {
    double a = at[i];
    if (p1 >= p0 ? !(a > p0 && a <= p1) : !(a > p0 || a <= p1)) continue;
    double d = a > p0 ? a - p0 : a + 1.0 - p0, f = d / v->increment;
    dap_osc_correct(o, f < 1.0 ? f : 1.0, v->scale * jump[i], v->scale * bend[i] * v->increment);
  }
}

/* dap_osc_edges while the phase offset may glide: the position moved by `step` (signed, |step| < 1/2), the increment
   plus the offset's change. While the offset glides backward faster than the wave runs (below 37 Hz) the wave runs
   backward: an edge passed then comes with its jump negated, at its distance from p0 over |step|, and a corner's slope
   change over |step| as well. */
static void dap_osc_edges_moving(dap_osc *o, double p0, double p1, double step) {
  const dap_osc_voice *v = &o->now;
  double at[2] = {0, 0}, jump[2] = {0, 0}, bend[2] = {0, 0};
  uint32_t count = dap_osc_edge_list(o, at, jump, bend);
  for (uint32_t i = 0; i < count; i++) {
    double a = at[i];
    if (step > 0.0) {
      if (p1 >= p0 ? !(a > p0 && a <= p1) : !(a > p0 || a <= p1)) continue;
      double d = a > p0 ? a - p0 : a + 1.0 - p0, f = d / step;
      dap_osc_correct(o, f < 1.0 ? f : 1.0, v->scale * jump[i], v->scale * bend[i] * step);
    } else if (step < 0.0) {
      if (p1 <= p0 ? !(a > p1 && a <= p0) : !(a > p1 || a <= p0)) continue;
      double d = a <= p0 ? p0 - a : p0 + 1.0 - a, f = d / -step;
      dap_osc_correct(o, f >= 1.0 ? 1.0 : f > 0.0 ? f : 1e-300, -v->scale * jump[i], -v->scale * bend[i] * step);
    }
  }
}

/* Applies what was set since the last sample, at the sample being computed: the output's jump in value and slope
   there is corrected like an edge. */
static void dap_osc_apply(dap_osc *o) {
  double s0, s1, y0 = dap_osc_value(o, &o->now, o->phase, &s0);
  o->now = o->next;
  if (o->restart) o->phase = 0.0;
  double y1 = dap_osc_value(o, &o->now, o->phase, &s1);
  if (o->now.antialias && (y1 != y0 || s1 != s0)) dap_osc_correct(o, 0.0, y1 - y0, s1 - s0);
  o->pending = 0, o->restart = 0;
}

/* The scale and bias of voice v at gain `level`. */
DAP_INLINE void dap_osc_gain(dap_osc_voice *v, double level) {
  v->scale = v->unipolar ? 0.5 * level : level;
  v->bias = v->unipolar ? 0.5 * level : 0.0;
}

/* Makes `level` the gain the ring is computed at: the samples in flight (HALF computed, HALF ahead) are rescaled and
   their output gains divided to match, and the voices take the new scale and bias. */
static void dap_osc_rebase(dap_osc *o, double level) {
  double k = level / o->level;
  for (uint32_t j = 0; j < DAP_OSC_TAPS; j++) {
    uint32_t n = (o->ahead - DAP_OSC_HALF + j) & (DAP_OSC_RING - 1u);
    o->ring[n] *= k;
    o->gain[n] = j < DAP_OSC_HALF ? o->gain[n] / k : 1.0; /* computed samples keep their gain; the rest have none yet */
  }
  o->level = level;
  dap_osc_gain(&o->now, level);
  dap_osc_gain(&o->next, level);
  o->vca = DAP_OSC_TAPS;
}

/* One sample of the level and phase offset glides, at the sample being computed (see Glides above). Neither is a jump
   the corrections need, since both glides are smooth. The level's gain over the ring's `level` waits in `gain` for
   its sample's output. A glide that ends makes its level the ring's and leaves the offset as set, so the oscillator
   then computes what a set at rest would have. */
static void dap_osc_glide(dap_osc *o) {
  if (dap_smooth2_moving(&o->level_glide)) {
    double level = exp((double)dap_smooth2_next(&o->level_glide) * DAP_OSC_DB);
    if (dap_smooth2_moving(&o->level_glide)) {
      o->gain[o->ahead & (DAP_OSC_RING - 1u)] = level / o->level;
      o->vca = DAP_OSC_TAPS;
    } else dap_osc_rebase(o, level);
  }
  if (dap_smooth2_moving(&o->phase_glide)) {
    double u = dap_smooth2_next(&o->phase_glide), offset = o->offset;
    if (dap_smooth2_moving(&o->phase_glide)) offset = u - floor(u);
    else { /* back to [0, 1): the glide ran along the shorter way, which may have crossed 0 */
      dap_smooth2_init(&o->phase_glide, (float)o->offset, o->phase_glide.a, DAP_OSC_PHASE_SNAP);
      o->phase_glide.fresh = 0;
    }
    o->now.offset = o->next.offset = offset;
  }
  o->gliding = dap_smooth2_moving(&o->level_glide) || dap_smooth2_moving(&o->phase_glide);
}

/* Computes the sample at `ahead`, whose running phase is `phase`, into the ring. */
static void dap_osc_compute_at(dap_osc *o, double phase) {
  double slope;
  o->phase = phase;
  if (o->now.antialias) dap_osc_edges(o, o->at, dap_osc_where(&o->now, phase));
  if (o->pending) dap_osc_apply(o);
  o->at = dap_osc_where(&o->now, o->phase);
  o->ring[o->ahead & (DAP_OSC_RING - 1u)] += dap_osc_value(o, &o->now, o->phase, &slope);
  o->ahead++;
}

DAP_INLINE void dap_osc_compute(dap_osc *o) {
  double phase = o->phase + o->now.increment;
  dap_osc_compute_at(o, phase >= 1.0 ? phase - 1.0 : phase);
}

/* dap_osc_compute while a glide may move: a step of the glides first. Once they have ended it computes exactly what
   dap_osc_compute does, so where a process call switches between the two does not change a sample. */
static void dap_osc_compute_moving(dap_osc *o) {
  double phase = o->phase + o->now.increment;
  phase = phase >= 1.0 ? phase - 1.0 : phase;
  if (!o->gliding) {
    dap_osc_compute_at(o, phase);
    return;
  }
  double slope;
  o->phase = phase;
  dap_osc_glide(o);
  double p1 = dap_osc_where(&o->now, phase), step = p1 - o->at;
  if (o->now.antialias) dap_osc_edges_moving(o, o->at, p1, step > 0.5 ? step - 1.0 : step <= -0.5 ? step + 1.0 : step);
  if (o->pending) dap_osc_apply(o);
  o->at = dap_osc_where(&o->now, o->phase);
  o->ring[o->ahead & (DAP_OSC_RING - 1u)] += dap_osc_value(o, &o->now, o->phase, &slope);
  o->ahead++;
}

DAP_INLINE void dap_osc_voice_update(dap_osc *o) {
  dap_osc_voice *v = &o->next;
  double hz = 440.0 * exp((o->note + o->cents / 100.0 - 69.0) * (0.693147180559945309 / 12.0));
  v->increment = hz / o->sample_rate < DAP_OSC_MAX_INCREMENT ? hz / o->sample_rate : DAP_OSC_MAX_INCREMENT;
  v->unipolar = o->unipolar;
  dap_osc_gain(v, o->level);
  if (o->primed) o->pending = 1;
  else o->now = o->next;
}

DAP_INLINE void dap_osc_init(dap_osc *o, float sample_rate, uint32_t wave) {
  dap_osc_tables();
  o->wave = wave, o->primed = 0, o->pending = 0, o->restart = 0;
  o->sample_rate = sample_rate;
  o->note = 69.0, o->cents = 0.0, o->level = exp(-12.0 * DAP_OSC_DB), o->unipolar = 0, o->gliding = 0, o->vca = 0;
  const float a = dap_smooth_coefficient2(DAP_SMOOTH_SECONDS, sample_rate);
  dap_smooth2_init(&o->level_glide, -12.0f, a, DAP_OSC_LEVEL_SNAP);
  dap_smooth2_init(&o->phase_glide, 0.0f, a, DAP_OSC_PHASE_SNAP);
  o->offset = 0.0;
  o->next.offset = 0.0, o->next.shape = 0.5, o->next.falling = 0, o->next.antialias = 1;
  o->phase = 0.0, o->at = 0.0, o->ahead = 0;
  for (uint32_t i = 0; i < DAP_OSC_RING; i++) o->ring[i] = 0.0, o->gain[i] = 1.0;
  dap_osc_voice_update(o);
}

DAP_INLINE void dap_osc_set(dap_osc *o, uint32_t param, float value) {
  switch (param) {
    case DAP_OSC_NOTE: o->note = dap_clamp(value, -48.0f, 135.0f); break;
    case DAP_OSC_CENTS: o->cents = dap_clamp(value, -100.0f, 100.0f); break;
    case DAP_OSC_LEVEL: {
      float db = dap_clamp(value, -120.0f, 0.0f);
      dap_smooth2_set(&o->level_glide, db);
      if (!o->level_glide.fresh) {
        o->gliding |= dap_smooth2_moving(&o->level_glide);
        return;
      }
      o->level = exp((double)db * DAP_OSC_DB);
      break;
    }
    case DAP_OSC_PHASE: {
      double p = dap_clamp(value, 0.0f, 1.0f);
      o->offset = p >= 1.0 ? 0.0 : p;
      if (o->phase_glide.fresh) {
        dap_smooth2_set(&o->phase_glide, (float)o->offset);
        o->next.offset = o->offset;
        break;
      }
      /* the target nearest the glide's value, so the offset moves at most half a cycle */
      double u = o->phase_glide.value, d = o->offset - (u - floor(u));
      d = d > 0.5 ? d - 1.0 : d <= -0.5 ? d + 1.0 : d;
      dap_smooth2_set(&o->phase_glide, (float)(u + d));
      o->gliding |= dap_smooth2_moving(&o->phase_glide);
      return;
    }
    case DAP_OSC_POLARITY: o->unipolar = value >= 0.5f; break;
    case DAP_OSC_ANTIALIAS: o->next.antialias = value >= 0.5f; break;
    case DAP_OSC_SHAPE:
      if (o->wave == DAP_OSC_SAW) o->next.falling = value >= 0.5f;
      else if (o->wave != DAP_OSC_SINE) o->next.shape = dap_clamp(value, 0.01f, 0.99f);
      break;
    default: return;
  }
  dap_osc_voice_update(o);
}

/* A hard sync: the phase restarts at the phase offset, HALF samples after the call (at frame 0 before the first). The
   level and phase glides end there too, and a level or phase set before the next sample applies at once. */
DAP_INLINE void dap_osc_reset(dap_osc *o) {
  if (!o->primed) return;
  /* the glide's level at the last sample computed becomes the ring's; the apply then corrects the jump to the target */
  if (dap_smooth2_moving(&o->level_glide)) dap_osc_rebase(o, exp((double)o->level_glide.value * DAP_OSC_DB));
  dap_smooth2_reset(&o->level_glide);
  o->level = exp((double)o->level_glide.target * DAP_OSC_DB);
  dap_smooth2_init(&o->phase_glide, (float)o->offset, o->phase_glide.a, DAP_OSC_PHASE_SNAP);
  o->next.offset = o->offset;
  o->gliding = 0;
  dap_osc_voice_update(o);
  o->restart = 1;
}

/* The first call computes the HALF samples before frame 0 and the HALF after it; the earlier ones are dropped. The
   phases before frame 0 come from their index, not the accumulator, so frame 0 is at phase 0 exactly. */
static void dap_osc_prime(dap_osc *o) {
  o->primed = 1;
  double before = -(double)(DAP_OSC_HALF + 1u) * o->now.increment;
  o->at = dap_osc_where(&o->now, before - floor(before));
  o->ahead = (uint32_t)0 - DAP_OSC_HALF;
  uint32_t out = (uint32_t)0 - DAP_OSC_TAPS;
  for (int32_t w = -(int32_t)DAP_OSC_HALF; w < (int32_t)DAP_OSC_HALF; w++, out++) {
    if (w <= 0) {
      double p = (double)w * o->now.increment;
      dap_osc_compute_at(o, p - floor(p));
    } else dap_osc_compute(o);
    o->ring[out & (DAP_OSC_RING - 1u)] = 0.0;
  }
}

/* dap_osc_process while a glide moves or a level glide's gains wait in the ring: each output sample times its gain.
   A loop of its own, so the loop at rest stays what it was: with the glides' tests in it the oscillators ran x1.10 to
   x1.37 slower at rest (scripts/ab.mjs, 2026-12-06). noinline keeps it out of the loop at rest in LLVM; the wasm-opt
   that the wasi-sdk clang driver runs when it finds one on PATH inlines it anyway, as a branch of its own. */
static __attribute__((noinline)) void dap_osc_process_moving(dap_osc *o, float *out, uint32_t frames) {
  for (uint32_t i = 0; i < frames; i++) {
    dap_osc_compute_moving(o);
    uint32_t at = (o->ahead - 1u - DAP_OSC_HALF) & (DAP_OSC_RING - 1u);
    out[i] = (float)(o->ring[at] * o->gain[at]);
    o->ring[at] = 0.0, o->gain[at] = 1.0;
    if (o->vca) o->vca--;
  }
}

DAP_INLINE void dap_osc_process(dap_osc *o, float *out, uint32_t frames) {
  if (!o->primed) dap_osc_prime(o);
  if (o->gliding || o->vca) dap_osc_process_moving(o, out, frames);
  else
    for (uint32_t i = 0; i < frames; i++) {
      dap_osc_compute(o);
      uint32_t at = (o->ahead - 1u - DAP_OSC_HALF) & (DAP_OSC_RING - 1u);
      out[i] = (float)o->ring[at];
      o->ring[at] = 0.0;
    }
  o->level_glide.fresh = o->phase_glide.fresh = 0; /* a level or phase set from now on glides */
}

#endif
