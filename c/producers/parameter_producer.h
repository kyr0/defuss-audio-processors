/* Parameter producer, a generator: one output, a value of a range that changes over time, for animating a parameter
   in steps or curves (requested 2026-12-07: "produces periodic numeric values in ranges ... the perfect combination
   for our interpolator for steady input"). Two modes, `modulationType`:
   - arp (0, the default): c/producers/arp.h's core, embedded by value and fed this module's range, pattern and tempo
     parameters, plays one value of the range per step. This mode is the arp module, sample for sample.
   - parametric envelope (1): a looping breakpoint curve over a loop of `loop` beats at the bpm, its values 0..1
     mapped onto the range, and with `quantize` on (the default) snapped to the range's values.

   The range is arp.h's: from `from` toward `to` in steps of `step`, n = floor(|to - from| / step + 0.001) + 1 values
   v_i, never past `to`. arp.h documents the patterns, the tempo grid, the divisions and the seed.

   The envelope. Points 1 to `points` (1 to 16, default 2) each have a time t_i in beats, a value y_i in [0, 1] and a
   curve c_i in [-1, 1] for the segment that leaves it. Times act in order: point i sits at
   e_i = min(max(t_i, e_(i-1)), L), e_1 = min(t_1, L), with L the loop length, so a point set before its predecessor
   sits on it, and two points at one time make a step. Segment i runs from point i to point i + 1, the last from the
   last point to the first one a loop later, at L + e_1; the loop's phase before e_1 belongs to that last segment. On a
   segment from (t_a, y_a) to (t_b, y_b) with curve c the value at phase x is y_a + (y_b - y_a) f((x - t_a) / (t_b - t_a)),
   f(u) = (1 - e^(-k u)) / (1 - e^(-k)), k = 8c, straight below |k| 1e-4: the shape of c/modulators/interpolator.h and
   of the site's envelope chart, so the chart that edits a segment draws what plays. A segment of zero length is never
   played: its end value starts at its time. One point holds its value. The defaults draw a triangle: (0, 0) and (2, 1)
   in a loop of 4 beats, the value rising for 2 beats and falling back; points 3 to 16 default to (4, 0), on the loop's
   end at the first point's value, so raising the count changes nothing until a point moves.
   The mapped value is from + (to - from) y in double. Quantize on: it becomes v_i with
   i = min(floor(|to - from| y / step + 0.5), n - 1), the nearest value of the range, so the output is always a value
   the arp mode could play. Quantize off: the curve itself, rounded to float.
   Why quantize defaults to on: the range is the module's contract as the request states it ("If it has the size of 2
   and scale 3..4 it produces values 3,4"), and a quantized curve changes value only where it crosses the midpoint of
   two values, so an interpolator fed by it sees held values and glides between them, the "steady input" the request
   names; a smooth curve is quantize off, or a step small against the range. The alternative default, off, would let
   the envelope leave the range's values, so one range would mean two things in the two modes.

   The envelope's clock. The loop's phase at sample p is x = b_a + (p - p_a) / B wrapped into [0, L) as
   x - L floor(x / L), with B = fs 60 / bpm samples per beat and the anchor (p_a, b_a) = (0, 0) at the start, a reset
   or a restart; computed from the anchor in double, it does not drift. A change of bpm or loop length at sample p
   keeps the phase: the phase reached becomes the anchor, wrapped into the new loop. Points, curves, the range and
   quantize apply on the next sample; the curve is a function of the phase. Why the envelope runs in beats rather
   than on the arp's steps: its points are times in a bar, and a division change would otherwise stretch the curve.

   Both clocks always run, so a switch of modulationType (applied on the next sample) finds the other mode where it
   would be had it played all along; the arp starts its steps with the range set by then (arp.h: changes apply from
   the next step). Restart: a `restart` event of 0.5 or more restarts both on its sample, so the rest equals a fresh
   render; a reset does the same.

   The circuit breaker. The request warns of a recursive structure: an interpolator fed by a parameter producer whose
   envelope would itself run through an interpolator. The guarantee is structural, in two parts. First, this core
   embeds only an arp core by value and includes only arp.h, which includes only c/dap.h; neither includes, embeds or
   calls c/modulators/interpolator.h. The envelope evaluates the curve's formula itself, so the shape is shared and the
   code is not. VERIFIED: tests/producers/parameter_producer.test.ts checks the include lines of both headers and that
   their code, comments aside, never names an interpolator. Second, the cores are plain C structs embedded by value,
   and two structs that embed each other by value do not compile (VERIFIED 2026-12-07: wasi-sdk 34's clang rejects such
   a pair, "field has incomplete type"), so even if an interpolator one day embedded a producer, a producer could not
   embed it back: a recursion among cores cannot be built. Each Wasm module is one instance with its own memory and
   imports nothing (tests/runtime.test.ts), so one module cannot call another. The chain is one-way: a producer's
   output feeds an interpolator, whose output drives some other module's parameter.
   What glue code must avoid, since only glue can close a loop: routing a module's output, directly or through others,
   into a parameter of a module upstream of it, such as an interpolator's output into the producer that feeds it (its
   `to`, `bpm` or a point), or a producer's output into its own parameters. A cycle has no order in which every
   module's inputs are ready, so glue would have to read some output a block late: a feedback path that nothing in
   these modules bounds. Routing must stay a directed acyclic graph: refuse an edge that would close a cycle when it
   is made (a search from the edge's target back to its source), or order the modules topologically and refuse a graph
   that has no such order.

   Parameters: modulationType (0 arp, 1 parametric envelope; 0), from, to, step, type, bpm, division and seed (arp.h's
   ranges and defaults), quantize (0 off, 1 on; 1), loop (beats, 0.0625 to 1024, 4), points (1 to 16, 2), then
   point1Time (beats, 0 to 1024), point1Value (0 to 1) and point1Curve (-1 to 1) to point16's, and restart (event, 0 to
   1). Why these ranges: a loop of 1024 beats is 256 bars of 4/4, a slow sweep over a whole track; the shortest, 0.0625
   beats (a 1/64 note), lasts 3.75 ms at 999 bpm, where the envelope already moves at audio rate; point times share
   the loop's top, so a point can sit anywhere in the longest loop. modulationType, quantize, points and the arp's
   enumerations round to the nearest integer.

   VERIFIED (tests/producers/parameter_producer.test.ts, 2026-12-07): arp mode equals the arp module bit for bit in four
   settings with bpm, type, seed and division changes and a restart. The envelope equals a double model of the
   definitions above within 2e-6 (on a -2..10 range) on every sample of two loops for seven shapes: the default
   triangle, five curved segments, a wrap before the first point, a step, a point set before its predecessor, points
   past the loop's end, and sixteen points. The default triangle reads 0, 0.25, 0.5, 1, 0.5 and 0 at beats 0, 0.5, 1,
   2, 3 and 4; a step jumps on one sample; curves 1 and -1 follow (1 - e^(-k u)) / (1 - e^(-k)) within 1e-7. With
   quantize on, every sample is a value of the range and the one nearest the curve (except within 1e-9 of a midpoint)
   for five ranges, among them 1..1, 3..4 and 10..-2. bpm and loop changes keep the phase within 1e-6, and after five
   minutes at 44.1 kHz in a 1/64-note loop at 999 bpm the phase is still the formula's. A restart equals a fresh
   render, and a mode switch equals the other mode's render from the switch on. Flipping the curve's sign, dropping
   the wrap before the first point, ignoring the points' order, quantizing by floor, losing the phase on a retime,
   stopping the envelope's clock in arp mode and a restart that misses that clock each fail these tests (mutations
   run 2026-12-07).
   VERIFIED (2026-12-07, interleaved A/B with scripts/ab.mjs's method, 16 rounds of 20 s, load average 6 to 8, against
   a build whose process only writes a held value: 0.14 ns per sample in Node 26.13.1, 0.23 in Bun 1.4.3): arp mode
   0.72 and 0.78 ns per sample (Node, Bun); one loop per mode instead of a branch per sample took Node from 3.16 to
   0.77 (Bun 1.03 to 0.96; same output, 16 rounds of 1 s). Envelope mode: 4.76 and 3.81 at the defaults (straight,
   quantized), 5.6 and 4.77 with curved segments and quantize off, 7.31 and 7.63 with 16 points. Per sample the
   envelope costs a division for the phase, a scan of at most 16 starts and, on a curved segment, one exp; under 8 ns
   per sample is 0.04% of a core at 48 kHz, so a segment cursor or the interpolator's exp recurrence (state that a
   tempo change would have to rebuild) does not pay for itself. */
#ifndef DAP_PARAMETER_PRODUCER_H
#define DAP_PARAMETER_PRODUCER_H

#include "arp.h"

#define DAP_PARAMETER_PRODUCER_POINTS 16u
enum {
  DAP_PARAMETER_PRODUCER_MODULATION = 0,
  DAP_PARAMETER_PRODUCER_FROM, /* from, to, step, type, bpm, division, seed: arp.h's parameters 0 to 6 */
  DAP_PARAMETER_PRODUCER_SEED = DAP_PARAMETER_PRODUCER_FROM + DAP_ARP_SEED,
  DAP_PARAMETER_PRODUCER_QUANTIZE,
  DAP_PARAMETER_PRODUCER_LOOP,
  DAP_PARAMETER_PRODUCER_POINT_COUNT,
  DAP_PARAMETER_PRODUCER_POINT1, /* point i (from 0): time, value, curve at POINT1 + 3i, + 1, + 2 */
  DAP_PARAMETER_PRODUCER_RESTART = DAP_PARAMETER_PRODUCER_POINT1 + 3 * DAP_PARAMETER_PRODUCER_POINTS,
  DAP_PARAMETER_PRODUCER_PARAMS
};
enum { DAP_PARAMETER_PRODUCER_ARP = 0, DAP_PARAMETER_PRODUCER_ENVELOPE = 1 };

typedef struct {
  dap_arp arp;
  uint32_t mode, quantize, count;
  float loop;
  float time[DAP_PARAMETER_PRODUCER_POINTS], level[DAP_PARAMETER_PRODUCER_POINTS], curve[DAP_PARAMETER_PRODUCER_POINTS];
  /* segment i, from the points: start, length, start value, change, k = 8 curve and 1 / (1 - e^(-k)) (0: straight) */
  double start[DAP_PARAMETER_PRODUCER_POINTS], length[DAP_PARAMETER_PRODUCER_POINTS];
  double base[DAP_PARAMETER_PRODUCER_POINTS], change[DAP_PARAMETER_PRODUCER_POINTS];
  double k[DAP_PARAMETER_PRODUCER_POINTS], norm[DAP_PARAMETER_PRODUCER_POINTS];
  double beat;               /* B: samples per beat */
  double anchor_p, anchor_b; /* a sample and the loop's phase there, in beats */
  double p;                  /* the next sample, counted from the start, a reset or a restart */
} dap_parameter_producer;

/* The segments from the points, the loop length and the count. */
DAP_INLINE void dap_parameter_producer_segments(dap_parameter_producer *s) {
  const uint32_t m = s->count;
  const double loop = s->loop;
  double e = 0.0;
  for (uint32_t i = 0; i < m; i++) {
    e = fmin(fmax((double)s->time[i], i ? e : 0.0), loop);
    s->start[i] = e;
  }
  for (uint32_t i = 0; i < m; i++) {
    const uint32_t j = i + 1u < m ? i + 1u : 0u;
    const double end = i + 1u < m ? s->start[j] : loop + s->start[0];
    const double k = 8.0 * (double)s->curve[i];
    s->length[i] = end - s->start[i];
    s->base[i] = s->level[i];
    s->change[i] = (double)s->level[j] - (double)s->level[i];
    s->k[i] = k;
    s->norm[i] = fabs(k) < 1e-4 ? 0.0 : 1.0 / (1.0 - exp(-k));
  }
}

/* The loop's phase at the next sample. */
DAP_INLINE double dap_parameter_producer_phase(const dap_parameter_producer *s) {
  const double loop = s->loop, x = s->anchor_b + (s->p - s->anchor_p) / s->beat;
  const double phase = x - loop * floor(x / loop);
  return phase >= 0.0 && phase < loop ? phase : 0.0;
}

/* New anchor at the next sample, then the new beat length; the loop length is already set. */
DAP_INLINE void dap_parameter_producer_retime(dap_parameter_producer *s, double old_loop) {
  const double loop = s->loop, x = s->anchor_b + (s->p - s->anchor_p) / s->beat;
  double phase = x - old_loop * floor(x / old_loop);
  phase -= loop * floor(phase / loop);
  s->anchor_b = phase >= 0.0 && phase < loop ? phase : 0.0;
  s->anchor_p = s->p;
  s->beat = (double)s->arp.sample_rate * 60.0 / (double)s->arp.bpm;
}

/* The envelope's value in [0, 1] at phase x. */
DAP_INLINE double dap_parameter_producer_curve(const dap_parameter_producer *s, double x) {
  if (s->count == 1u) return s->level[0];
  if (x < s->start[0]) x += (double)s->loop;
  uint32_t i = s->count - 1u;
  while (i > 0u && x < s->start[i]) i--;
  const double u = (x - s->start[i]) / s->length[i];
  const double f = s->norm[i] == 0.0 ? u : (1.0 - exp(-s->k[i] * u)) * s->norm[i];
  return s->base[i] + s->change[i] * f;
}

/* A value y in [0, 1] mapped onto the range, and with quantize on snapped to its nearest value. */
DAP_INLINE float dap_parameter_producer_map(const dap_parameter_producer *s, double y) {
  const dap_arp *a = &s->arp;
  if (s->quantize) {
    const uint64_t n = dap_arp_count(a);
    const uint64_t i = (uint64_t)floor(fabs((double)a->to - (double)a->from) * y / (double)a->step + 0.5);
    return dap_arp_value(a, i < n ? i : n - 1u);
  }
  return (float)((double)a->from + ((double)a->to - (double)a->from) * y);
}

DAP_INLINE void dap_parameter_producer_restart(dap_parameter_producer *s) {
  dap_arp_restart(&s->arp);
  s->p = s->anchor_p = s->anchor_b = 0.0;
}

DAP_INLINE void dap_parameter_producer_set(dap_parameter_producer *s, uint32_t param, float value) {
  if (param >= DAP_PARAMETER_PRODUCER_POINT1 && param < DAP_PARAMETER_PRODUCER_RESTART) {
    const uint32_t i = (param - DAP_PARAMETER_PRODUCER_POINT1) / 3u, what = (param - DAP_PARAMETER_PRODUCER_POINT1) % 3u;
    if (what == 0u) s->time[i] = dap_clamp(value, 0.0f, 1024.0f);
    else if (what == 1u) s->level[i] = dap_clamp(value, 0.0f, 1.0f);
    else s->curve[i] = dap_clamp(value, -1.0f, 1.0f);
    dap_parameter_producer_segments(s);
    return;
  }
  switch (param) {
    case DAP_PARAMETER_PRODUCER_MODULATION: s->mode = dap_arp_round(value, 0.0f, 1.0f); return;
    case DAP_PARAMETER_PRODUCER_QUANTIZE: s->quantize = dap_arp_round(value, 0.0f, 1.0f); return;
    case DAP_PARAMETER_PRODUCER_LOOP: {
      const double old_loop = s->loop;
      s->loop = dap_clamp(value, 0.0625f, 1024.0f);
      dap_parameter_producer_retime(s, old_loop);
      dap_parameter_producer_segments(s);
      return;
    }
    case DAP_PARAMETER_PRODUCER_POINT_COUNT:
      s->count = dap_arp_round(value, 1.0f, (float)DAP_PARAMETER_PRODUCER_POINTS);
      dap_parameter_producer_segments(s);
      return;
    case DAP_PARAMETER_PRODUCER_RESTART:
      if (dap_clamp(value, 0.0f, 1.0f) >= 0.5f) dap_parameter_producer_restart(s);
      return;
    case DAP_PARAMETER_PRODUCER_FROM + DAP_ARP_BPM:
      dap_arp_set(&s->arp, DAP_ARP_BPM, value);
      dap_parameter_producer_retime(s, s->loop);
      return;
    default:
      if (param >= DAP_PARAMETER_PRODUCER_FROM && param <= DAP_PARAMETER_PRODUCER_SEED)
        dap_arp_set(&s->arp, param - DAP_PARAMETER_PRODUCER_FROM, value);
      return;
  }
}

DAP_INLINE void dap_parameter_producer_reset(dap_parameter_producer *s) { dap_parameter_producer_restart(s); }

DAP_INLINE void dap_parameter_producer_init(dap_parameter_producer *s, float sample_rate) {
  dap_arp_init(&s->arp, sample_rate);
  s->mode = DAP_PARAMETER_PRODUCER_ARP;
  s->quantize = 1u;
  s->count = 2u;
  s->loop = 4.0f;
  for (uint32_t i = 0; i < DAP_PARAMETER_PRODUCER_POINTS; i++) {
    s->time[i] = 4.0f;
    s->level[i] = 0.0f;
    s->curve[i] = 0.0f;
  }
  s->time[0] = 0.0f;
  s->time[1] = 2.0f;
  s->level[1] = 1.0f;
  s->beat = (double)sample_rate * 60.0 / (double)s->arp.bpm;
  dap_parameter_producer_segments(s);
  dap_parameter_producer_restart(s);
}

/* Parameters change between calls, so the mode is fixed within one; both clocks advance in either. */
DAP_INLINE void dap_parameter_producer_process(dap_parameter_producer *s, float *out, uint32_t frames) {
  if (s->mode == DAP_PARAMETER_PRODUCER_ARP) {
    dap_arp_process(&s->arp, out, frames);
    s->p += (double)frames;
    return;
  }
  for (uint32_t i = 0; i < frames; i++) {
    dap_arp_tick(&s->arp);
    out[i] = dap_parameter_producer_map(s, dap_parameter_producer_curve(s, dap_parameter_producer_phase(s)));
    s->p += 1.0;
  }
}

#endif
