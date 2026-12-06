/* Volume shaper: a gain curve repeated every cycle of a tempo division, one gain for all channels (one output per
   input), the sidechain duck of a kick without a key input, a pump, a ramp or a gate. The gain at sample n is
   g = 1 - depth (1 - level), where the level in [0, 1] is the curve at n's position in its cycle: level 1 is full
   volume at any depth, level 0 the floor 1 - depth. The gain never exceeds 1.

   The curve. Up to 100 points (x, y) in [0, 1] x [0, 1] in x order, as synth_lfo's custom shape: x the position in the
   cycle, y the level there. Point i joins point i + 1 by y_i + (y_(i+1) - y_i) P(t) over the linear t from x_i to
   x_(i+1), and the last point joins the first across the cycle's end (from x_last to x_0 + 1), so the curve is a loop.
   P is Vital's LineGenerator curve (synth_lfo.h, line_generator.h): with the smooth flag t is first eased by the half
   sine h(t) = (1 - cos(pi t)) / 2, then powerScale(t, power) = expm1(power t) / expm1(power) bends it (power 0, below
   0.01 in magnitude, is straight; a positive power starts slowly and ends fast, a negative one the reverse). A point
   left of its predecessor moves onto it. Two points on one x (also the last at x = 1 and the first at x = 0) are a
   step.
   The ready curves are such point lists: duck (0, 0) (0.75, 1) (1, 1) smooth, so the level is 0 on the beat, rises along
   h to 1 at 3/4 of the cycle and holds, then steps down at the cycle's end; pump (0, 0) with power 3 to (1, 1), a swell
   that is still at 0.18 (-15 dB at depth 1) half-way and steps down at the end; rampUp (0, 0) (1, 1); rampDown (0, 1)
   (1, 0); gate (0, 1) (0.5, 1) (0.5, 0) (1, 0), open for the first half. The custom curve starts as the duck (3 points,
   smooth on), and the custom parameters' defaults write those values, so `custom` before any drawing plays the duck.

   Steps and the edge. A step of size d at position x_s gets a raised cosine over the window [x_s - w, x_s) before it:
   level = curve + d h((x - x_s + w) / w) there, then clamped to [0, 1]. The curve under the window keeps its own
   shape, the level meets the curve's value after the step exactly on x_s, and the window starts with slope 0, so the
   only corner is where a segment's slope meets another's. w = edge fs / T, the edge time as a fraction of the cycle of
   T samples, but at most the distance back to the previous step, so windows never overlap. Steps on one position
   merge. Why a window in time before the step rather than one of a fixed fraction of the cycle or after the step: a
   gate's edge sounds the same at 1/16 and at 4 bars, and the drawn level holds on the step's sample, so the duck is
   silent exactly on the beat and the gate fully open on it. Why add the window to the curve rather than move the
   step's first point back by w: moving the point would bend the segment before it, while the sum leaves the drawn
   curve as drawn outside the window. The clamp is needed where the curve under a window moves away from the step's
   target (a short ramp down into a step up), where the sum would leave [0, 1].

   Timing. A beat is a quarter note of S = fs 60 / bpm samples; the division is the cycle's length cb in beats: 1/4,
   1/2, 1, 2, 4, 8, 16 for 1/16, 1/8, 1/4, 1/2, 1/1, 2/1, 4/1 (bars of 4/4), and 1/6, 1/3, 2/3 for the triplets 1/16T,
   1/8T, 1/4T. step_gate's division table has neither bars nor dotted values; this module keeps its triplets and its
   method: cycle k starts on sample floor(p_a + (k cb - b_a) S + 0.5) in double, beat b_a falling on sample p_a (the
   anchor, 0 and 0 from the start or a reset), computed from k and never accumulated, so the cycles do not drift.
   Within a cycle the position runs linearly from u_q on sample q to 1 on the next cycle's first sample (u_q = 0, q =
   the cycle's start, unless a change moved them), and the level at n is the curve at frac(u + phase).
   Why the grid counts beats, where step_gate's counts steps: a division change then keeps the beat, so a curve that
   switches from 1/4 to bars continues the bar that began on beat 0, and a host's beat position maps onto it directly.

   Changes. bpm on sample n: n's beat b = b_a + (n - p_a) / S_old becomes the anchor, the position u of n stays, and
   the cycle ends where its last beat falls at the new tempo (step_gate's re-anchoring). division: the anchor moves to
   (n, b) the same way and n's cycle and position follow from b / cb. A `position` event of value P (beats, 0 to 16)
   puts beat P on its sample: the anchor becomes (n, P). How a host aligns the curve to its transport: on the frame
   where playback starts, and after every locate or loop jump, send `position` = the song position in beats from a
   bar line, modulo 16 (every cycle length divides 16 beats, and below 16 a float resolves 2^-20 beats, 0.14 samples
   even at 20 bpm and 48 kHz); send `bpm` on each tempo change. Between those the grid runs exactly on its own. A `position`
   of 0 is a restart on the bar.
   Every jump of the level, from a change of shape, phase, edge, division, position, tempo (a window's width) or a
   custom point while the custom curve plays, glides: the two-stage glide of c/lib/smooth.h toward 0 (dap_smooth2,
   DAP_SMOOTH_SECONDS, snap 1e-6) takes the jump, level before minus level after on that sample, into both its stages,
   and the level played is the new curve plus its value, clamped to [0, 1]. depth glides with a dap_smooth2 of its own,
   linearly. The new position and timing hold at once; only the level glides. Why the jump enters both stages: the
   glide then starts flat, and under way its slope changes by (1 - a)^2 of the jump, against (1 - a) for a jump into
   the second stage alone or into a one-pole (a = e^(-1/240) at 48 kHz: 1/240 of a corner's size). Why carry the jump rather than crossfade the old curve into the new one: one
   curve is evaluated per sample, and the level follows the new curve's motion from the first sample on. All changes
   on one sample act together: the level before is taken at the first and the curve rebuilt once, before the next
   sample, so a drawn curve of 100 points (403 events) costs one rebuild. A change before any sample since init or a
   reset applies without a glide (dap_smooth's fresh rule). A reset restarts the grid with beat 0 on its sample and
   ends the glides; the module has no audio state.

   Parameters: bpm (20 to 999, 128), division (0 to 9: 1/16, 1/8, 1/4, 1/2, 1/1, 2/1, 4/1, 1/16T, 1/8T, 1/4T; 2), depth
   (0 to 1, 1), shape (0 to 5: duck, pump, rampUp, rampDown, gate, custom; 0), phase (0 to 1, 0), edge (s, 0.0005 to
   0.05, 0.002), customPoints (1 to 100, 3), customIndex (0 to 99, 0), customX, customY (0 to 1, 0), customPower (-20 to
   20, 0), customSmooth (0 off, 1 on; 1), position (beats, 0 to 16, an event; 0). customX, customY and customPower
   write to the point customIndex, as synth_lfo's do; src/effects/volume_shaper.ts customShape builds the events.
   Integer and enumerated parameters round to the nearest integer. Why 100 points: synth_lfo's (Vital's) count, so one
   editor and one event helper serve both, a full curve's 403 events fit the engine's 1,024 records per block, and the
   cost per sample does not depend on the count (the evaluator walks the pieces in order). Why no stereo offset: it
   would evaluate the curve twice per sample and has no clear meaning for other channel counts; two instances with
   different phases give it. Depth 0 copies the input (bit for bit) while the grid and glides run on. No latency.

   Evaluation. A rebuild cuts the cycle into pieces in [0, 1), each one segment and at most one window, rotated by the
   phase. The process loop renders a piece's samples in one run in double: t and the window's argument are affine in
   the sample, h is s(t)^2 up to t = 0.5 and 1 - s(1 - t)^2 after, s(z) = sin(pi z / 2) a Taylor polynomial to the
   11th power (error below 1e-11; h is exactly 0 and 1 at the ends), and a power curve's exp(power t) is a product,
   one factor per sample, renewed with exp at each run of at most 256 samples. Smooth curves with a power call expm1
   per sample. The gain, computed in double and rounded to float, multiplies every channel.
   VERIFIED (2026-12-06, interleaved runs of tmp/wt-archive/q-shaper/ab-shaper.mjs, scripts/ab.mjs's method; stereo; ns per sample, Node
   26.13.1 / Bun 1.4.3; other agents held the load average near 12, so absolute figures may read high): a first build
   that evaluated each sample with libm's expm1 for power curves ran the duck at 1.96 / 2.36 and the pump at 4.06 /
   3.91; runs per piece brought the duck to 0.99 / 1.13 and the pump to 0.75 / 0.86, and h in two branch-free loops
   the duck to 0.75 / 0.81 (x0.38 / x0.34 in all). The gate at 1/16 runs at 0.49 / 0.59, depth 0 at 0.24 / 0.28;
   stutter repeating measured 0.52 / 0.58 and the gate effect 2.68 / 2.67 in the same runs. Through render() as
   scripts/bench.mjs times it (20 s of stereo noise, best of five) the duck took 1.29 / 1.32 ns per sample. A rebuild
   is the cost of changes: a bpm ramp of an event every 32 samples raised the duck's render from 1.51 to 3.53 ns per
   sample and a 100-point custom curve's from 1.12 to 15.66 (Bun). An instance holds one 64 KiB page of Wasm memory;
   the module file is 30,194 bytes (musl's exp and expm1).

   VERIFIED (2026-12-06): per tests/effects/volume_shaper.test.ts, on a constant input of 1 at 128 bpm in 1/4 (T =
   22,500 samples) the duck at depth 1 is 0 on every beat, 0.25 at 1/4 of the beat, 0.75 at half, 1 from 3/4 on, 0.5
   one millisecond before the beat (half the 2 ms edge) and 1 where the edge starts; depth d puts the floor at 1 - d.
   Each ready curve with phase, edge and depth set, and a sequence of 19 changes (shapes, phase, depth, tempo,
   divisions, edge, position events, two drawn curves with powers, steps and smoothing) on two channels, match a
   double-precision model of this header (its smoothers in float) within 1e-6, including an edge longer than the
   gate's half cycle. Depth 0 passes noise with NaN, infinities and -0 bit for bit through shape, position, phase and
   tempo changes; custom before drawing renders the duck bit for bit. All 10,001 cycle starts of 10,000 cycles at 140
   bpm in 1/16T at 8 kHz fall on floor(k cb S + 0.5), every division's first cycles last their beats, a change from
   128 to 192 bpm at sample 13,251 in 1/16 starts the next cycles on 15,667, 19,417 and 23,167, a switch from 1/4 to
   1/1 at sample 50,000 starts the next bar on 90,000, and a position event of 2.5 beats in 1/1 starts the next bar
   1.5 beats later; once the glide has ended, the output after a position event equals a fresh render with that
   position, and after a reset a fresh render of the rest, bit for bit. On the gain of each ready curve, at phases 0 and
   0.3, the largest step between samples is 1.636e-2 and the largest second difference 5.35e-4, within the raised
   cosine's pi / (2E) and pi^2 / (2E^2) for the 96-sample edge plus the curves' own slopes; a 220 Hz sine at 0.5 keeps
   its second difference at 6.8e-4, below stutter's window bound of 1.25e-3 (the sine alone: 4.1e-4). The click score
   of tests/click.ts (measured with the one-pole glides of 2026-12-06; the test asserts below 3) stays at or below 1.03
   for every continuous parameter jumping to 25% and 75% of its range, every
   shape and divisions 1/16, 1/1 and 1/4T, both at the defaults and with phase 0.4 (where the jump meets the gain at
   0.68), and for depth leaving the depth-0 pass-through; without the level's glide, phase, position, shape and
   division jumps scored 3.3 to 26.8, and skipping dap_smooth_next while the smoothers rest made depth jump (25.5).
   Rounding cycle starts by truncation, dropping the windows, the glide or the windows' clamp to the previous step,
   losing the position on a tempo change, a drifting power recurrence and runs that overrun a piece each fail these
   tests.
   Clicks (plans/2026-12-06_22-30_clicks-everywhere.md). VERIFIED (2026-12-07, jumpScores of tests/click.ts, as in
   c/effects/adaa_saturate.h; jump / slow turn, below 3 is smooth): with one-poles depth from 0 to 1 scored 3.37 / 1.02
   and position from 0 to 12 beats 0.89 / 3.52: a slow turn of position is 100 events 48 samples apart, each a jump
   of the curve whose carry started at its steepest slope, a corner every 48 samples. With the two-stage glides depth
   1.02 / 1.00, position 0.89 / 0.93, phase 1.00 / 1.10 (was 1.00 / 1.76), every other parameter at most 1.08.
   Open (UNKNOWN whether a fix exists that keeps the jumps smooth): away from the survey's defaults a slow turn of
   phase still steps. The gate at 1/16 turned from phase 0 to 1 scores 11.52 (jump 0.09), the pump at phase 0.4 turned
   to 0.775 6.38 (tmp/wt-archive/c-sat/probe.ts and turnsteps.ts). Each of the 100 events relocates the curve by 1% of
   its cycle; the carry keeps the level continuous but not its slope, and in a steep curve the slope differs between
   the old and the new place. The same turn in 4,800 per-sample steps scores 1.49 and 0.78, so the excess is the
   stepping. A glided phase, the curve rebuilt and relocated on every sample while it moves, was tried and dropped:
   on the default duck a full-cycle phase turn then scored 7.63 (from 1.10), and the per-sample turn of the build
   before already scored 7.77 there, a traversal of the whole curve in 100 ms. Position turns are not this case: a
   turn from 0 to 16 beats plays 64 cycles of the 1/16 gate in 100 ms and scores 10.15 in 100 steps and 12.24 per
   sample, loud however it moves.
   VERIFIED (2026-12-07): with no event this build renders bit for bit what 3d87fea renders (tmp/wt-archive/c-sat/bits.ts:
   Object.is per sample through both builds' render()): the defaults; depth 0.5; depth 0; pump at phase 0.3; gate at
   1/16 with a 10 ms edge; rampUp at 90 bpm in 1/4T; rampDown at depth 0.7 and phase 0.9; each at 44.1, 48 and 96 kHz
   with 1, 2, 3 and 6 channels of noise and sines with -0, a subnormal and a sample at +12 dBFS (84 renders).
   VERIFIED (scripts/ab.mjs against 3d87fea's build, 2026-12-07, 10 rounds of 1 s after 20 s of warm-up, median ns per
   sample, stereo, Node 26.13.1 / Bun 1.4.3): the defaults 0.71 -> 0.71 / 0.81 -> 0.80; depth 0.5 0.70 -> 0.74 / 0.82
   -> 0.81 (x1.06 / x0.99); identical output.
   VERIFIED: tests/effects/volume_shaper.test.ts checks that depth and position jumps and slow turns and a full-cycle
   phase turn score below 3 (jumpScores; fails against 3d87fea's build), and its model of the two-stage glides (the
   test of 19 changes fails against 3d87fea's build).
   HYPOTHESIS: the duck matches common volume-shaper and sidechain presets: silent on the beat after a short fall,
   back by about 3/4 of the beat along an S-curve, which is also the shape of a compressor's release in linear gain
   (gain reduction in dB decaying exponentially); the pump's power 3 is this library's choice. Falsifier: render
   Kickstart 2's and LFOTool's default sidechain curves at 128 bpm on a constant signal and compare their levels at
   1/8, 1/4, 1/2 and 3/4 of the beat with this duck's (0.067, 0.25, 0.75, 1). */
#ifndef DAP_VOLUME_SHAPER_H
#define DAP_VOLUME_SHAPER_H

#include "../dap.h"
#include "../lib/smooth.h"

#define DAP_VOLUME_SHAPER_POINTS 100u
/* Pieces of the cycle: at most points + 1 segments (one split at the cycle start) and points + 1 windows (one split
   likewise), and every window boundary cuts one segment piece in two. */
#define DAP_VOLUME_SHAPER_PIECES (3u * DAP_VOLUME_SHAPER_POINTS + 8u)
#define DAP_VOLUME_SHAPER_DIVISIONS 10u
#define DAP_VOLUME_SHAPER_CHUNK 256u
#define DAP_VOLUME_SHAPER_SNAP 1e-6f
enum {
  DAP_VOLUME_SHAPER_BPM = 0,
  DAP_VOLUME_SHAPER_DIVISION = 1,
  DAP_VOLUME_SHAPER_DEPTH = 2,
  DAP_VOLUME_SHAPER_SHAPE = 3,
  DAP_VOLUME_SHAPER_PHASE = 4,
  DAP_VOLUME_SHAPER_EDGE = 5,
  DAP_VOLUME_SHAPER_CUSTOM_POINTS = 6,
  DAP_VOLUME_SHAPER_CUSTOM_INDEX = 7,
  DAP_VOLUME_SHAPER_CUSTOM_X = 8,
  DAP_VOLUME_SHAPER_CUSTOM_Y = 9,
  DAP_VOLUME_SHAPER_CUSTOM_POWER = 10,
  DAP_VOLUME_SHAPER_CUSTOM_SMOOTH = 11,
  DAP_VOLUME_SHAPER_POSITION = 12,
  DAP_VOLUME_SHAPER_PARAMS = 13
};
enum { DAP_VOLUME_SHAPER_DUCK = 0, DAP_VOLUME_SHAPER_PUMP = 1, DAP_VOLUME_SHAPER_RAMP_UP = 2,
       DAP_VOLUME_SHAPER_RAMP_DOWN = 3, DAP_VOLUME_SHAPER_GATE = 4, DAP_VOLUME_SHAPER_CUSTOM = 5 };
enum { DAP_VOLUME_SHAPER_CONST = 0, DAP_VOLUME_SHAPER_LINEAR = 1, DAP_VOLUME_SHAPER_POWER = 2,
       DAP_VOLUME_SHAPER_SMOOTH = 3, DAP_VOLUME_SHAPER_SMOOTH_POWER = 4 };

/* One stretch of the cycle, [previous u1, u1): a segment of the curve, and the window before a step if one lies here
   (wd = 0: none). */
typedef struct {
  double u1;
  double xa, scale;      /* t = (u - xa) scale */
  double ya, dy;         /* the segment's start value and rise */
  double power, norm;    /* its curve and 1 / expm1(power) */
  double ws, wscale, wd; /* window: v = (u - ws) wscale, the step's size */
  uint32_t kind;
} dap_volume_shaper_piece;

typedef struct {
  float sample_rate, bpm, phase, edge;
  uint32_t division, shape, channels;
  struct {
    float x[DAP_VOLUME_SHAPER_POINTS], y[DAP_VOLUME_SHAPER_POINTS], power[DAP_VOLUME_SHAPER_POINTS];
    uint32_t count, index, smooth;
  } custom;
  dap_volume_shaper_piece piece[DAP_VOLUME_SHAPER_PIECES];
  uint32_t at;                /* the piece of the next sample */
  double beat, cycle;         /* samples per beat, beats per cycle */
  double anchor_p, anchor_b;  /* a sample and its beat */
  double n;                   /* the next sample, counted from init or the last reset */
  int64_t k;                  /* the cycle of sample n */
  double q, uq, du, e;        /* in cycle k, u = uq + (n - q) du until the cycle ends on sample e */
  dap_smooth2 depth, offset;  /* the depth, and the glide that carries a jump of the curve */
  double before;              /* the curve at sample n before the pending changes */
  uint32_t pending, dirty, fresh;
  struct { /* build's scratch, here rather than on Wasm's 16 KiB stack */
    double x[DAP_VOLUME_SHAPER_POINTS + 1], pos[DAP_VOLUME_SHAPER_POINTS], size[DAP_VOLUME_SHAPER_POINTS];
    double sp[DAP_VOLUME_SHAPER_POINTS], sd[DAP_VOLUME_SHAPER_POINTS];
    double lo[DAP_VOLUME_SHAPER_POINTS + 1], hi[DAP_VOLUME_SHAPER_POINTS + 1], ws[DAP_VOLUME_SHAPER_POINTS + 1];
    double scale[DAP_VOLUME_SHAPER_POINTS + 1], step[DAP_VOLUME_SHAPER_POINTS + 1];
  } scratch;
} dap_volume_shaper;

/* Beats (quarter notes) per cycle: 1/16, 1/8, 1/4, 1/2, 1/1, 2/1, 4/1 (bars of 4/4), 1/16T, 1/8T, 1/4T. */
DAP_INLINE double dap_volume_shaper_beats(uint32_t division) {
  static const double beats[DAP_VOLUME_SHAPER_DIVISIONS] = { 0.25, 0.5, 1.0, 2.0, 4.0, 8.0, 16.0,
                                                             1.0 / 6.0, 1.0 / 3.0, 2.0 / 3.0 };
  return beats[division];
}

DAP_INLINE double dap_volume_shaper_clamp01(double x) { return x > 0.0 ? (x < 1.0 ? x : 1.0) : 0.0; }

/* sin(pi z / 2) for z in [0, 0.5]: Taylor to the 11th power, error below 1e-11. */
DAP_INLINE double dap_volume_shaper_sine(double z) {
  double a = 1.5707963267948966 * z, a2 = a * a;
  return a * (1.0 + a2 * (-1.0 / 6.0 + a2 * (1.0 / 120.0 + a2 * (-1.0 / 5040.0 + a2 * (1.0 / 362880.0 +
             a2 * (-1.0 / 39916800.0))))));
}

/* h(t) = (1 - cos(pi t)) / 2 on [0, 1], exactly 0 at 0 and 1 at 1. */
DAP_INLINE double dap_volume_shaper_h(double t) {
  if (t <= 0.5) {
    double s = dap_volume_shaper_sine(t);
    return s * s;
  }
  double s = dap_volume_shaper_sine(1.0 - t);
  return 1.0 - s * s;
}

/* The curve's level at position u of piece p, in [0, 1]. */
DAP_INLINE double dap_volume_shaper_value(const dap_volume_shaper_piece *p, double u) {
  double t = dap_volume_shaper_clamp01((u - p->xa) * p->scale), s;
  switch (p->kind) {
    case DAP_VOLUME_SHAPER_LINEAR: s = t; break;
    case DAP_VOLUME_SHAPER_POWER: s = expm1(p->power * t) * p->norm; break;
    case DAP_VOLUME_SHAPER_SMOOTH: s = dap_volume_shaper_h(t); break;
    case DAP_VOLUME_SHAPER_SMOOTH_POWER: s = expm1(p->power * dap_volume_shaper_h(t)) * p->norm; break;
    default: s = 0.0; break;
  }
  double c = p->ya + p->dy * s;
  if (p->wd != 0.0) c += p->wd * dap_volume_shaper_h(dap_volume_shaper_clamp01((u - p->ws) * p->wscale));
  return dap_volume_shaper_clamp01(c);
}

/* The ready curves as points (x, y, power) and the smooth flag, the encoding of the custom curve. */
DAP_INLINE uint32_t dap_volume_shaper_preset(uint32_t shape, const float **x, const float **y, const float **power,
                                             uint32_t *smooth) {
  static const float zero[4] = { 0.0f, 0.0f, 0.0f, 0.0f };
  static const float duck_x[3] = { 0.0f, 0.75f, 1.0f }, duck_y[3] = { 0.0f, 1.0f, 1.0f };
  static const float ramp_x[2] = { 0.0f, 1.0f }, up_y[2] = { 0.0f, 1.0f }, down_y[2] = { 1.0f, 0.0f };
  static const float pump_power[2] = { 3.0f, 0.0f };
  static const float gate_x[4] = { 0.0f, 0.5f, 0.5f, 1.0f }, gate_y[4] = { 1.0f, 1.0f, 0.0f, 0.0f };
  *power = zero;
  *smooth = 0;
  switch (shape) {
    case DAP_VOLUME_SHAPER_PUMP: *x = ramp_x, *y = up_y, *power = pump_power; return 2;
    case DAP_VOLUME_SHAPER_RAMP_UP: *x = ramp_x, *y = up_y; return 2;
    case DAP_VOLUME_SHAPER_RAMP_DOWN: *x = ramp_x, *y = down_y; return 2;
    case DAP_VOLUME_SHAPER_GATE: *x = gate_x, *y = gate_y; return 4;
    default: *x = duck_x, *y = duck_y, *smooth = 1; return 3;
  }
}

/* Rebuilds the pieces from the shape, phase and edge: the curve rotated by the phase, and before every step a raised
   cosine window of the edge's length. */
DAP_INLINE void dap_volume_shaper_build(dap_volume_shaper *s) {
  const float *px, *py, *pp;
  uint32_t smooth, count;
  if (s->shape == DAP_VOLUME_SHAPER_CUSTOM) {
    px = s->custom.x, py = s->custom.y, pp = s->custom.power, smooth = s->custom.smooth, count = s->custom.count;
  } else {
    count = dap_volume_shaper_preset(s->shape, &px, &py, &pp, &smooth);
  }
  double *x = s->scratch.x, *pos = s->scratch.pos, *size = s->scratch.size, *sp = s->scratch.sp, *sd = s->scratch.sd;
  double *wlo = s->scratch.lo, *whi = s->scratch.hi, *wws = s->scratch.ws, *wsc = s->scratch.scale, *wsz = s->scratch.step;
  double phase = (double)s->phase;
  for (uint32_t i = 0; i < count; i++) {
    double v = (double)dap_clamp(px[i], 0.0f, 1.0f);
    x[i] = i && v < x[i - 1] ? x[i - 1] : v;
  }
  x[count] = x[0] + 1.0;
  /* Steps in loop order, positions in (0, 1] after the rotation. */
  uint32_t steps = 0;
  for (uint32_t i = 0; i < count; i++) {
    double d = (double)py[(i + 1) % count] - (double)py[i];
    if (x[i + 1] > x[i] || d == 0.0) continue;
    double p = x[i] - phase;
    p -= floor(p);
    pos[steps] = p > 0.0 ? p : 1.0;
    size[steps++] = d;
  }
  /* Ascending from the one descent of the rotated list; steps on one position merge, and a merged step of size 0
     goes. */
  uint32_t first = 0, m = 0;
  for (uint32_t j = 1; j < steps; j++)
    if (pos[j] < pos[j - 1]) { first = j; break; }
  for (uint32_t j = 0; j < steps; j++) {
    uint32_t i = (first + j) % steps;
    if (m && pos[i] == sp[m - 1]) sd[m - 1] += size[i];
    else sp[m] = pos[i], sd[m++] = size[i];
    if (sd[m - 1] == 0.0) m--;
  }
  /* Windows, clipped to [0, 1) and sorted: [lo, hi) with v = (u - ws) / w. A window reaches back at most to the
     previous step, so windows never overlap; the first one's part before 0 wraps to the cycle's end. */
  double width = (double)s->edge * (double)s->sample_rate / (s->cycle * s->beat);
  uint32_t windows = 0, tail = 0;
  double tlo = 0.0, tsc = 0.0, tsz = 0.0;
  for (uint32_t j = 0; j < m; j++) {
    double gap = sp[j] - (j ? sp[j - 1] : sp[m - 1] - 1.0), w = width < gap ? width : gap, start = sp[j] - w;
    if (start < 0.0) tail = 1, tlo = start + 1.0, tsc = 1.0 / w, tsz = sd[j];
    wlo[windows] = start > 0.0 ? start : 0.0, whi[windows] = sp[j], wws[windows] = start, wsc[windows] = 1.0 / w;
    wsz[windows++] = sd[j];
  }
  if (tail) wlo[windows] = tlo, whi[windows] = 1.0, wws[windows] = tlo, wsc[windows] = tsc, wsz[windows++] = tsz;
  /* Segments of the rotated loop over [0, 1), cut at the windows' ends. */
  uint32_t pieces = 0, wi = 0;
  for (int k = -1; k <= 1; k++)
    for (uint32_t i = 0; i < count; i++) {
      double a = x[i] - phase + (double)k, b = x[i + 1] - phase + (double)k;
      if (!(b > a) || b <= 0.0 || a >= 1.0) continue;
      double ya = (double)py[i], dy = (double)py[(i + 1) % count] - ya, power = (double)pp[i];
      uint32_t kind = dy == 0.0 ? DAP_VOLUME_SHAPER_CONST
                      : smooth ? (fabs(power) < 0.01 ? DAP_VOLUME_SHAPER_SMOOTH : DAP_VOLUME_SHAPER_SMOOTH_POWER)
                               : (fabs(power) < 0.01 ? DAP_VOLUME_SHAPER_LINEAR : DAP_VOLUME_SHAPER_POWER);
      double lo = a > 0.0 ? a : 0.0, hi = b < 1.0 ? b : 1.0;
      while (lo < hi) {
        while (wi < windows && whi[wi] <= lo) wi++;
        int inside = wi < windows && wlo[wi] <= lo;
        double end = inside ? (whi[wi] < hi ? whi[wi] : hi) : (wi < windows && wlo[wi] < hi ? wlo[wi] : hi);
        dap_volume_shaper_piece *p = &s->piece[pieces++];
        p->u1 = end, p->xa = a, p->scale = 1.0 / (b - a), p->ya = ya, p->dy = dy, p->kind = kind;
        p->power = power, p->norm = kind == DAP_VOLUME_SHAPER_POWER || kind == DAP_VOLUME_SHAPER_SMOOTH_POWER ? 1.0 / expm1(power) : 0.0;
        p->ws = inside ? wws[wi] : 0.0, p->wscale = inside ? wsc[wi] : 0.0, p->wd = inside ? wsz[wi] : 0.0;
        lo = end;
      }
    }
  s->piece[pieces - 1].u1 = HUGE_VAL;
  s->at = 0;
  s->dirty = 0;
}

/* The sample on which cycle k + 1 starts: its first beat mapped through the anchor and rounded. */
DAP_INLINE double dap_volume_shaper_end(const dap_volume_shaper *s) {
  return floor(s->anchor_p + ((double)(s->k + 1) * s->cycle - s->anchor_b) * s->beat + 0.5);
}

DAP_INLINE void dap_volume_shaper_next_cycle(dap_volume_shaper *s) {
  s->k++;
  s->q = s->e;
  s->uq = 0.0;
  s->e = dap_volume_shaper_end(s);
  s->du = 1.0 / (s->e - s->q);
  s->at = 0;
}

/* Beat b falls on sample n: the grid restarts from there, and n's cycle and position follow from b. */
DAP_INLINE void dap_volume_shaper_resync(dap_volume_shaper *s, double b) {
  s->anchor_p = s->q = s->n;
  s->anchor_b = b;
  double c = b / s->cycle, k = floor(c);
  s->k = (int64_t)k;
  s->uq = c - k;
  s->e = dap_volume_shaper_end(s);
  s->du = s->e > s->n ? (1.0 - s->uq) / (s->e - s->n) : 0.0;
  s->at = 0;
}

/* The curve at sample n (without the glide); moves on to n's cycle first, as process does. */
DAP_INLINE double dap_volume_shaper_now(dap_volume_shaper *s) {
  while (s->n >= s->e) dap_volume_shaper_next_cycle(s);
  double u = s->uq + (s->n - s->q) * s->du;
  uint32_t i = 0;
  while (u >= s->piece[i].u1) i++;
  return dap_volume_shaper_value(&s->piece[i], u);
}

/* A change of the curve or the grid on sample n: the first of a sample keeps the curve's value there. */
DAP_INLINE void dap_volume_shaper_begin(dap_volume_shaper *s) {
  if (s->pending) return;
  s->pending = 1;
  if (!s->fresh) s->before = dap_volume_shaper_now(s);
}

DAP_INLINE uint32_t dap_volume_shaper_round(float value, float lo, float hi) { return (uint32_t)dap_clamp(value + 0.5f, lo, hi); }

DAP_INLINE void dap_volume_shaper_set(dap_volume_shaper *s, uint32_t param, float value) {
  uint32_t i = s->custom.index, custom = s->shape == DAP_VOLUME_SHAPER_CUSTOM;
  switch (param) {
    case DAP_VOLUME_SHAPER_BPM: {
      float bpm = dap_clamp(value, 20.0f, 999.0f);
      if (bpm == s->bpm) return;
      dap_volume_shaper_begin(s);
      /* The position u of sample n stays; the cycle's end moves with the new tempo. */
      while (s->n >= s->e) dap_volume_shaper_next_cycle(s);
      double u = s->uq + (s->n - s->q) * s->du;
      s->anchor_b += (s->n - s->anchor_p) / s->beat;
      s->anchor_p = s->q = s->n;
      s->bpm = bpm;
      s->beat = (double)s->sample_rate * 60.0 / (double)bpm;
      s->uq = u;
      s->e = dap_volume_shaper_end(s);
      s->du = s->e > s->n ? (1.0 - u) / (s->e - s->n) : 0.0;
      s->dirty = 1;
      return;
    }
    case DAP_VOLUME_SHAPER_DIVISION: {
      uint32_t d = dap_volume_shaper_round(value, 0.0f, (float)(DAP_VOLUME_SHAPER_DIVISIONS - 1u));
      if (d == s->division) return;
      dap_volume_shaper_begin(s);
      double b = s->anchor_b + (s->n - s->anchor_p) / s->beat;
      s->division = d;
      s->cycle = dap_volume_shaper_beats(d);
      dap_volume_shaper_resync(s, b);
      s->dirty = 1;
      return;
    }
    case DAP_VOLUME_SHAPER_DEPTH: dap_smooth2_set(&s->depth, dap_clamp(value, 0.0f, 1.0f)); return;
    case DAP_VOLUME_SHAPER_SHAPE: {
      uint32_t shape = dap_volume_shaper_round(value, 0.0f, (float)DAP_VOLUME_SHAPER_CUSTOM);
      if (shape == s->shape) return;
      dap_volume_shaper_begin(s);
      s->shape = shape;
      s->dirty = 1;
      return;
    }
    case DAP_VOLUME_SHAPER_PHASE: {
      float phase = dap_clamp(value, 0.0f, 1.0f);
      if (phase == s->phase) return;
      dap_volume_shaper_begin(s);
      s->phase = phase;
      s->dirty = 1;
      return;
    }
    case DAP_VOLUME_SHAPER_EDGE: {
      float edge = dap_clamp(value, 0.0005f, 0.05f);
      if (edge == s->edge) return;
      dap_volume_shaper_begin(s);
      s->edge = edge;
      s->dirty = 1;
      return;
    }
    case DAP_VOLUME_SHAPER_POSITION:
      dap_volume_shaper_begin(s);
      dap_volume_shaper_resync(s, (double)dap_clamp(value, 0.0f, 16.0f));
      return;
    case DAP_VOLUME_SHAPER_CUSTOM_INDEX:
      s->custom.index = dap_volume_shaper_round(value, 0.0f, (float)(DAP_VOLUME_SHAPER_POINTS - 1u));
      return;
    case DAP_VOLUME_SHAPER_CUSTOM_POINTS: case DAP_VOLUME_SHAPER_CUSTOM_X: case DAP_VOLUME_SHAPER_CUSTOM_Y:
    case DAP_VOLUME_SHAPER_CUSTOM_POWER: case DAP_VOLUME_SHAPER_CUSTOM_SMOOTH:
      if (custom) dap_volume_shaper_begin(s), s->dirty = 1;
      break;
    default: return;
  }
  switch (param) {
    case DAP_VOLUME_SHAPER_CUSTOM_POINTS:
      s->custom.count = dap_volume_shaper_round(value, 1.0f, (float)DAP_VOLUME_SHAPER_POINTS);
      break;
    case DAP_VOLUME_SHAPER_CUSTOM_X: s->custom.x[i] = dap_clamp(value, 0.0f, 1.0f); break;
    case DAP_VOLUME_SHAPER_CUSTOM_Y: s->custom.y[i] = dap_clamp(value, 0.0f, 1.0f); break;
    case DAP_VOLUME_SHAPER_CUSTOM_POWER: s->custom.power[i] = dap_clamp(value, -20.0f, 20.0f); break;
    case DAP_VOLUME_SHAPER_CUSTOM_SMOOTH: s->custom.smooth = dap_clamp(value, 0.0f, 1.0f) >= 0.5f; break;
    default: break;
  }
}

DAP_INLINE void dap_volume_shaper_reset(dap_volume_shaper *s) {
  s->n = 0.0;
  s->k = 0;
  dap_volume_shaper_resync(s, 0.0);
  dap_smooth2_reset(&s->depth);
  s->offset.value = s->offset.mid = s->offset.target = 0.0f;
  dap_smooth2_reset(&s->offset);
  s->pending = 0;
  s->fresh = 1;
}

DAP_INLINE void dap_volume_shaper_init(dap_volume_shaper *s, float sample_rate, uint32_t channels) {
  const float *x, *y, *power;
  uint32_t smooth;
  s->sample_rate = sample_rate;
  s->channels = channels;
  s->bpm = 128.0f;
  s->division = 2;
  s->shape = DAP_VOLUME_SHAPER_DUCK;
  s->phase = 0.0f;
  s->edge = 0.002f;
  s->beat = (double)sample_rate * 60.0 / (double)s->bpm;
  s->cycle = dap_volume_shaper_beats(s->division);
  /* The custom curve starts as the duck, so that `custom` before any drawing plays it. */
  s->custom.count = dap_volume_shaper_preset(DAP_VOLUME_SHAPER_DUCK, &x, &y, &power, &smooth);
  for (uint32_t i = 0; i < DAP_VOLUME_SHAPER_POINTS; i++)
    s->custom.x[i] = s->custom.y[i] = s->custom.power[i] = 0.0f;
  for (uint32_t i = 0; i < s->custom.count; i++) s->custom.x[i] = x[i], s->custom.y[i] = y[i], s->custom.power[i] = power[i];
  s->custom.smooth = smooth;
  s->custom.index = 0;
  float a = dap_smooth_coefficient2(DAP_SMOOTH_SECONDS, sample_rate);
  dap_smooth2_init(&s->depth, 1.0f, a, DAP_VOLUME_SHAPER_SNAP);
  dap_smooth2_init(&s->offset, 0.0f, a, DAP_VOLUME_SHAPER_SNAP);
  dap_volume_shaper_reset(s);
  dap_volume_shaper_build(s);
}

/* Changes since the last sample: rebuild the pieces, and let the glide carry the curve's jump. The jump enters both
   stages of the glide, so its slope does not step: at rest the glide starts flat, and under way its slope changes by
   (1 - a)^2 of the jump, against (1 - a) for a jump in the second stage alone. */
DAP_INLINE void dap_volume_shaper_apply(dap_volume_shaper *s) {
  if (s->dirty) dap_volume_shaper_build(s);
  if (s->pending && !s->fresh) {
    float jump = (float)(s->before - dap_volume_shaper_now(s));
    s->offset.value += jump;
    s->offset.mid += jump;
  }
  s->pending = 0;
}

/* The curve for `frames` (at most DAP_VOLUME_SHAPER_CHUNK) samples into c, one run per piece: within a run t and v
   are affine in the sample, t = t0 + j dt, and a power curve's exp(power t) is a product, one factor per sample. */
DAP_INLINE void dap_volume_shaper_curve(dap_volume_shaper *s, double *c, uint32_t frames) {
  for (uint32_t i = 0; i < frames;) {
    if (s->n >= s->e) dap_volume_shaper_next_cycle(s);
    double u = s->uq + (s->n - s->q) * s->du;
    while (u >= s->piece[s->at].u1) s->at++;
    const dap_volume_shaper_piece *p = &s->piece[s->at];
    /* Samples until the piece ends (the first with u >= u1, up to rounding, which the curve's continuity there
       makes harmless), the cycle ends or the chunk does. */
    double left = s->e - s->n, end = ceil((p->u1 - u) / s->du);
    if (end < left) left = end;
    if ((double)(frames - i) < left) left = (double)(frames - i);
    uint32_t run = left > 1.0 ? (uint32_t)left : 1u;
    double t0 = (u - p->xa) * p->scale, dt = s->du * p->scale, ya = p->ya, dy = p->dy, *y = c + i;
    switch (p->kind) {
      case DAP_VOLUME_SHAPER_LINEAR:
        for (uint32_t j = 0; j < run; j++) y[j] = ya + dy * (t0 + (double)j * dt);
        break;
      case DAP_VOLUME_SHAPER_SMOOTH: {
        /* h's two halves as two loops without a branch: s(t)^2 up to t = 0.5, 1 - s(1 - t)^2 after. */
        double split = ceil((0.5 - t0) / dt);
        uint32_t half = split <= 0.0 ? 0u : split >= (double)run ? run : (uint32_t)split, j = 0;
        for (; j < half; j++) {
          double z = dap_volume_shaper_sine(t0 + (double)j * dt);
          y[j] = ya + dy * (z * z);
        }
        for (; j < run; j++) {
          double z = dap_volume_shaper_sine(1.0 - (t0 + (double)j * dt));
          y[j] = ya + dy * (1.0 - z * z);
        }
        break;
      }
      case DAP_VOLUME_SHAPER_POWER: {
        double e = exp(p->power * t0), r = exp(p->power * dt), k = dy * p->norm;
        for (uint32_t j = 0; j < run; j++, e *= r) y[j] = ya + k * (e - 1.0);
        break;
      }
      case DAP_VOLUME_SHAPER_SMOOTH_POWER:
        for (uint32_t j = 0; j < run; j++)
          y[j] = ya + dy * p->norm * expm1(p->power * dap_volume_shaper_h(dap_volume_shaper_clamp01(t0 + (double)j * dt)));
        break;
      default:
        for (uint32_t j = 0; j < run; j++) y[j] = ya;
        break;
    }
    if (p->wd != 0.0) {
      double v0 = (u - p->ws) * p->wscale, dv = s->du * p->wscale, wd = p->wd;
      for (uint32_t j = 0; j < run; j++)
        y[j] = dap_volume_shaper_clamp01(y[j] + wd * dap_volume_shaper_h(dap_volume_shaper_clamp01(v0 + (double)j * dv)));
    }
    s->n += (double)run;
    i += run;
  }
}

/* in[c] and out[c] for c < channels (the channels given to init); out may alias in. */
DAP_INLINE void dap_volume_shaper_process(dap_volume_shaper *s, const float *const *in, float *const *out,
                                          uint32_t frames) {
  if (!frames) return;
  dap_volume_shaper_apply(s);
  s->fresh = 0;
  uint32_t chs = s->channels;
  if (s->depth.value == 0.0f && !dap_smooth2_moving(&s->depth)) {
    /* Depth 0: the input passes; the grid and the glide run on. */
    dap_smooth2_next(&s->depth);
    dap_smooth2_next(&s->offset);
    for (uint32_t i = 1; i < frames && dap_smooth2_moving(&s->offset); i++) dap_smooth2_next(&s->offset);
    s->n += (double)frames;
    while (s->n >= s->e) dap_volume_shaper_next_cycle(s);
    for (uint32_t ch = 0; ch < chs; ch++)
      if (out[ch] != in[ch])
        for (uint32_t i = 0; i < frames; i++) out[ch][i] = in[ch][i];
    return;
  }
  double c[DAP_VOLUME_SHAPER_CHUNK];
  float g[DAP_VOLUME_SHAPER_CHUNK];
  for (uint32_t at = 0; at < frames; at += DAP_VOLUME_SHAPER_CHUNK) {
    uint32_t n = frames - at < DAP_VOLUME_SHAPER_CHUNK ? frames - at : DAP_VOLUME_SHAPER_CHUNK;
    dap_volume_shaper_curve(s, c, n);
    if (!dap_smooth2_moving(&s->depth) && !dap_smooth2_moving(&s->offset)) {
      double d = (double)dap_smooth2_next(&s->depth);
      dap_smooth2_next(&s->offset);
      for (uint32_t i = 0; i < n; i++) g[i] = (float)(1.0 - d * (1.0 - c[i]));
    } else {
      for (uint32_t i = 0; i < n; i++) {
        double d = (double)dap_smooth2_next(&s->depth), o = (double)dap_smooth2_next(&s->offset);
        g[i] = (float)(1.0 - d * (1.0 - dap_volume_shaper_clamp01(c[i] + o)));
      }
    }
    for (uint32_t ch = 0; ch < chs; ch++) {
      const float *x = in[ch] + at;
      float *y = out[ch] + at;
      for (uint32_t i = 0; i < n; i++) y[i] = x[i] * g[i];
    }
  }
}

#endif
