/* Linkwitz-Riley crossover, ported from Vital (vendor/vital/src/synthesis/filters/linkwitz_riley_filter.cpp,
   LinkwitzRileyFilter, Copyright 2013-2019 Matt Tytel, GPL-3.0-or-later). It splits a signal into a low and a high
   band at `cutoff`: each band is a second-order Butterworth biquad (the bilinear transform prewarped at the cutoff)
   run twice, a fourth-order Linkwitz-Riley filter. Both bands are -6.02 dB at the cutoff and in phase at every
   frequency, so low + high is an allpass and the bands add back up to the input's magnitude, which is what a
   multiband effect (effects/compressor) needs. A second-order Butterworth pair, half the cost, sums to a notch at the
   cutoff, or to a 3 dB bump with one band inverted.

   Parameter: `cutoff` in Hz, clamped to [20, 20000] and to at most 0.49 of the sample rate. Vital fixes the cutoff
   when it constructs the filter (its compressor uses 120 Hz and 2500 Hz); here it is a parameter that takes effect at
   the next 64-sample boundary counted from the stream start, where the coefficients are recomputed with Vital's
   formula (warp = 1 / tanf(pi cutoff / sample_rate), in float) and the filter state carries over.
   VERIFIED: no Vital parameter feeds the cutoff (vendor/vital/src/common/synth_parameters.cpp has none; compressor.cpp
   constructs the two crossovers with fixed frequencies), so its range and its default of 1000 Hz are this port's.

   Per sample, the arithmetic is Vital's in Vital's order: y = (((b0 x + b1 x1) + b2 x2) + a1 y1) + a2 y2 with two
   roundings per multiply-add, low stage a then b, high stage a then b. The recursive state goes through dap_flush,
   which Vital does not do, so the port leaves Vital's output only after it has decayed below 1e-20.
   Vital's direct form in float32 loses accuracy at low cutoffs, where the poles sit close to z = 1; a state-variable
   form would keep it, but the port keeps Vital's numbers.
   VERIFIED: per tests/filters/linkwitz_riley_filter.test.ts, the port equals Vital's output bit for bit on a sweep at
   1 kHz and noise at 120 Hz; on impulses at 120 Hz and 2.5 kHz it differs by at most 2.4e-19, from the flushing.
   Against the bilinear Butterworth prototype squared, computed in double from 20 Hz to 20 kHz, the complex low and
   high responses and |low + high| - 1 stay within 9.7e-6 at 1 kHz and 3.4e-7 at 2.5 kHz. At 120 Hz the responses
   err by up to 1.03e-3 and |low + high| deviates from 1 by 1.12e-3 (0.01 dB), 9.8e-4 of which comes from rounding the
   coefficients to float32. */
#ifndef DAP_LINKWITZ_RILEY_FILTER_H
#define DAP_LINKWITZ_RILEY_FILTER_H

#include "../vital/utils.h"

enum { DAP_LINKWITZ_RILEY_FILTER_CUTOFF = 0, DAP_LINKWITZ_RILEY_FILTER_PARAMS = 1 };
#define DAP_LINKWITZ_RILEY_FILTER_BLOCK 64u
#define DAP_LINKWITZ_RILEY_SQRT2 1.414213562373095048801688724209698f

/* Past input and output values of one biquad. */
typedef struct {
  float in1, in2, out1, out2;
} dap_linkwitz_riley_stage;

typedef struct {
  float sample_rate;
  float cutoff, next_cutoff; /* Hz: applied at the last boundary; set since */
  float low_in_0, low_in_1, low_in_2, out_1, out_2; /* Vital's low_* coefficients; the high band shares out_1, out_2 */
  float high_in_0, high_in_1, high_in_2;
  dap_linkwitz_riley_stage low_a, low_b, high_a, high_b;
  uint32_t phase; /* samples into the current 64-sample block */
} dap_linkwitz_riley_filter;

/* LinkwitzRileyFilter::computeCoefficients. */
DAP_INLINE void dap_linkwitz_riley_filter_coefficients(dap_linkwitz_riley_filter *f) {
  float warp = 1.0f / dap_vital_tan(DAP_VITAL_PI * f->cutoff / f->sample_rate);
  float warp2 = warp * warp;
  float mult = 1.0f / (1.0f + DAP_LINKWITZ_RILEY_SQRT2 * warp + warp2);
  f->low_in_0 = mult;
  f->low_in_1 = 2.0f * mult;
  f->low_in_2 = mult;
  f->out_1 = -2.0f * (1.0f - warp2) * mult;
  f->out_2 = -(1.0f - DAP_LINKWITZ_RILEY_SQRT2 * warp + warp2) * mult;
  f->high_in_0 = warp2 * mult;
  f->high_in_1 = -2.0f * f->high_in_0;
  f->high_in_2 = f->high_in_0;
}

DAP_INLINE void dap_linkwitz_riley_filter_set(dap_linkwitz_riley_filter *f, uint32_t param, float value) {
  if (param == DAP_LINKWITZ_RILEY_FILTER_CUTOFF) f->next_cutoff = dap_hz(value, 20.0f, 20000.0f, f->sample_rate);
}

DAP_INLINE void dap_linkwitz_riley_filter_reset(dap_linkwitz_riley_filter *f) {
  f->low_a = f->low_b = f->high_a = f->high_b = (dap_linkwitz_riley_stage){ 0 };
}

/* cutoff: the initial crossover frequency in Hz (the module starts at 1000 Hz, Vital's compressor at 120 and 2500). */
DAP_INLINE void dap_linkwitz_riley_filter_init(dap_linkwitz_riley_filter *f, float sample_rate, float cutoff) {
  f->sample_rate = sample_rate;
  f->cutoff = f->next_cutoff = dap_hz(cutoff, 20.0f, 20000.0f, sample_rate);
  f->phase = 0;
  dap_linkwitz_riley_filter_coefficients(f);
  dap_linkwitz_riley_filter_reset(f);
}

DAP_INLINE float dap_linkwitz_riley_stage_tick(dap_linkwitz_riley_stage *s, float x, float in_0, float in_1, float in_2,
                                              float out_1, float out_2) {
  float in01 = dap_vital_mul_add(x * in_0, s->in1, in_1);
  float in = dap_vital_mul_add(in01, s->in2, in_2);
  float in_out1 = dap_vital_mul_add(in, s->out1, out_1);
  float y = dap_vital_mul_add(in_out1, s->out2, out_2);
  s->in2 = s->in1;
  s->in1 = x;
  s->out2 = s->out1;
  s->out1 = dap_flush(y);
  return y;
}

/* Applies a cutoff set since the last boundary when a 64-sample block starts; call once per sample. */
DAP_INLINE void dap_linkwitz_riley_filter_control(dap_linkwitz_riley_filter *f) {
  if (f->phase == 0 && f->next_cutoff != f->cutoff) {
    f->cutoff = f->next_cutoff;
    dap_linkwitz_riley_filter_coefficients(f);
  }
  f->phase = (f->phase + 1u) % DAP_LINKWITZ_RILEY_FILTER_BLOCK;
}

/* One sample of both bands, without the 64-sample control step: for cores that embed fixed crossovers. */
DAP_INLINE void dap_linkwitz_riley_filter_split(dap_linkwitz_riley_filter *f, float x, float *low, float *high) {
  float l = dap_linkwitz_riley_stage_tick(&f->low_a, x, f->low_in_0, f->low_in_1, f->low_in_2, f->out_1, f->out_2);
  *low = dap_linkwitz_riley_stage_tick(&f->low_b, l, f->low_in_0, f->low_in_1, f->low_in_2, f->out_1, f->out_2);
  float h = dap_linkwitz_riley_stage_tick(&f->high_a, x, f->high_in_0, f->high_in_1, f->high_in_2, f->out_1, f->out_2);
  *high = dap_linkwitz_riley_stage_tick(&f->high_b, h, f->high_in_0, f->high_in_1, f->high_in_2, f->out_1, f->out_2);
}

DAP_INLINE void dap_linkwitz_riley_filter_tick(dap_linkwitz_riley_filter *f, float x, float *low, float *high) {
  dap_linkwitz_riley_filter_control(f);
  dap_linkwitz_riley_filter_split(f, x, low, high);
}

DAP_INLINE void dap_linkwitz_riley_filter_process(dap_linkwitz_riley_filter *f, const float *in, float *low,
                                                 float *high, uint32_t frames) {
  dap_linkwitz_riley_filter s = *f;
  for (uint32_t i = 0; i < frames; i++) dap_linkwitz_riley_filter_tick(&s, in[i], &low[i], &high[i]);
  *f = s;
}

#ifdef __wasm_simd128__
#include "../vital/simd.h"

/* Two crossovers in the four lanes of one f32x4: lane 2k runs crossover k's low band, lane 2k + 1 its high band, so the
   four biquads of one stage (a or b) tick as one vector, each lane with its own coefficients. (Vital's compressor
   likewise runs two signals through one four-lane filter, its band_high_filter_.) Lane l computes what
   dap_linkwitz_riley_stage_tick computes for its biquad, operation for operation (c/vital/simd.h), so the split equals
   dap_linkwitz_riley_filter_split bit for bit. A core loads the scalar filters' state into this struct, runs a
   stretch of samples and stores it back, so dap_linkwitz_riley_filter keeps its layout and its scalar path, which
   builds without SIMD128 take. effects/compressor uses it for its crossovers, the module for its two channels.
   VERIFIED: tests/effects/compressor_simd.test.ts renders the module with cutoff events, a reset and a tail through the
   flush threshold, in random block splits, through this path and through the scalar one (the module built without
   -msimd128): equal bit for bit. The fixture tests of tests/filters/linkwitz_riley_filter.test.ts run this path.
   VERIFIED (scripts/ab.mjs against main's scalar build, 2026-12-04, Apple M5 Max, 40 rounds of 1 s after 20 s of
   warm-up, median ns per sample, stereo, identical output): Node 26.13.1 4.15 -> 1.94 (x0.47), Bun 1.4.3
   6.37 -> 2.11 (x0.33). The control step runs once per stretch up to the next boundary: checked per sample, as the
   scalar process does, it measured x0.70 (Node) and x0.52 (Bun) instead (20 rounds). */
typedef struct {
  dap_f32x4 in1, in2, out1, out2;
} dap_linkwitz_riley_stage4;

typedef struct {
  dap_f32x4 in_0, in_1, in_2, out_1, out_2;
  dap_linkwitz_riley_stage4 a, b;
} dap_linkwitz_riley_filter4;

DAP_INLINE dap_linkwitz_riley_stage4 dap_linkwitz_riley_stage4_make(const dap_linkwitz_riley_stage *s0,
                                                                    const dap_linkwitz_riley_stage *s1,
                                                                    const dap_linkwitz_riley_stage *s2,
                                                                    const dap_linkwitz_riley_stage *s3) {
  return (dap_linkwitz_riley_stage4){ dap_vital4_make(s0->in1, s1->in1, s2->in1, s3->in1),
                                      dap_vital4_make(s0->in2, s1->in2, s2->in2, s3->in2),
                                      dap_vital4_make(s0->out1, s1->out1, s2->out1, s3->out1),
                                      dap_vital4_make(s0->out2, s1->out2, s2->out2, s3->out2) };
}

/* Lanes `from` and `from + 1` of s into the scalar stages low and high. */
DAP_INLINE void dap_linkwitz_riley_stage4_store(const dap_linkwitz_riley_stage4 *s, int from,
                                                dap_linkwitz_riley_stage *low, dap_linkwitz_riley_stage *high) {
  float in1[4], in2[4], out1[4], out2[4];
  dap_vital4_store(in1, s->in1);
  dap_vital4_store(in2, s->in2);
  dap_vital4_store(out1, s->out1);
  dap_vital4_store(out2, s->out2);
  *low = (dap_linkwitz_riley_stage){ in1[from], in2[from], out1[from], out2[from] };
  *high = (dap_linkwitz_riley_stage){ in1[from + 1], in2[from + 1], out1[from + 1], out2[from + 1] };
}

/* The coefficients of f0 (lanes 0, 1) and f1 (lanes 2, 3). */
DAP_INLINE void dap_linkwitz_riley_filter4_coefficients(dap_linkwitz_riley_filter4 *v,
                                                        const dap_linkwitz_riley_filter *f0,
                                                        const dap_linkwitz_riley_filter *f1) {
  v->in_0 = dap_vital4_make(f0->low_in_0, f0->high_in_0, f1->low_in_0, f1->high_in_0);
  v->in_1 = dap_vital4_make(f0->low_in_1, f0->high_in_1, f1->low_in_1, f1->high_in_1);
  v->in_2 = dap_vital4_make(f0->low_in_2, f0->high_in_2, f1->low_in_2, f1->high_in_2);
  v->out_1 = dap_vital4_make(f0->out_1, f0->out_1, f1->out_1, f1->out_1);
  v->out_2 = dap_vital4_make(f0->out_2, f0->out_2, f1->out_2, f1->out_2);
}

/* f0 in lanes 0 and 1, f1 in lanes 2 and 3; f1 may be f0, for a core with one crossover. */
DAP_INLINE void dap_linkwitz_riley_filter4_load(dap_linkwitz_riley_filter4 *v, const dap_linkwitz_riley_filter *f0,
                                                const dap_linkwitz_riley_filter *f1) {
  dap_linkwitz_riley_filter4_coefficients(v, f0, f1);
  v->a = dap_linkwitz_riley_stage4_make(&f0->low_a, &f0->high_a, &f1->low_a, &f1->high_a);
  v->b = dap_linkwitz_riley_stage4_make(&f0->low_b, &f0->high_b, &f1->low_b, &f1->high_b);
}

/* Lanes 0 and 1 back into f0 and, unless f1 is NULL, lanes 2 and 3 into f1. */
DAP_INLINE void dap_linkwitz_riley_filter4_store(const dap_linkwitz_riley_filter4 *v, dap_linkwitz_riley_filter *f0,
                                                 dap_linkwitz_riley_filter *f1) {
  dap_linkwitz_riley_stage4_store(&v->a, 0, &f0->low_a, &f0->high_a);
  dap_linkwitz_riley_stage4_store(&v->b, 0, &f0->low_b, &f0->high_b);
  if (f1) {
    dap_linkwitz_riley_stage4_store(&v->a, 2, &f1->low_a, &f1->high_a);
    dap_linkwitz_riley_stage4_store(&v->b, 2, &f1->low_b, &f1->high_b);
  }
}

DAP_INLINE dap_f32x4 dap_linkwitz_riley_stage4_tick(dap_linkwitz_riley_stage4 *s, dap_f32x4 x, dap_f32x4 in_0,
                                                    dap_f32x4 in_1, dap_f32x4 in_2, dap_f32x4 out_1, dap_f32x4 out_2) {
  dap_f32x4 in01 = dap_vital4_mul_add(x * in_0, s->in1, in_1);
  dap_f32x4 in = dap_vital4_mul_add(in01, s->in2, in_2);
  dap_f32x4 in_out1 = dap_vital4_mul_add(in, s->out1, out_1);
  dap_f32x4 y = dap_vital4_mul_add(in_out1, s->out2, out_2);
  s->in2 = s->in1;
  s->in1 = x;
  s->out2 = s->out1;
  s->out1 = dap_vital4_flush(y);
  return y;
}

/* x: lanes (x0, x0, x1, x1); returns (low0, high0, low1, high1), dap_linkwitz_riley_filter_split of both crossovers. */
DAP_INLINE dap_f32x4 dap_linkwitz_riley_filter4_split(dap_linkwitz_riley_filter4 *v, dap_f32x4 x) {
  dap_f32x4 y = dap_linkwitz_riley_stage4_tick(&v->a, x, v->in_0, v->in_1, v->in_2, v->out_1, v->out_2);
  return dap_linkwitz_riley_stage4_tick(&v->b, y, v->in_0, v->in_1, v->in_2, v->out_1, v->out_2);
}

/* dap_linkwitz_riley_filter_process of two crossovers at once, f0 on in0 and f1 on in1, with the 64-sample control
   step of both. They must share their phase, which they do when they are initialized and run together, as a module's
   channels are. */
DAP_INLINE void dap_linkwitz_riley_filter4_process(dap_linkwitz_riley_filter *f0, dap_linkwitz_riley_filter *f1,
                                                   const float *in0, const float *in1, float *low0, float *high0,
                                                   float *low1, float *high1, uint32_t frames) {
  dap_linkwitz_riley_filter s0 = *f0, s1 = *f1;
  dap_linkwitz_riley_filter4 v;
  dap_linkwitz_riley_filter4_load(&v, &s0, &s1);
  for (uint32_t i = 0; i < frames;) {
    /* Up to the next boundary: the control step of the stretch's first sample; the others only count. */
    uint32_t phase = s0.phase, n = DAP_LINKWITZ_RILEY_FILTER_BLOCK - phase;
    n = n < frames - i ? n : frames - i;
    dap_linkwitz_riley_filter_control(&s0);
    dap_linkwitz_riley_filter_control(&s1);
    dap_linkwitz_riley_filter4_coefficients(&v, &s0, &s1);
    for (uint32_t end = i + n; i < end; i++) {
      dap_f32x4 y = dap_linkwitz_riley_filter4_split(&v, dap_vital4_make(in0[i], in0[i], in1[i], in1[i]));
      low0[i] = dap_vital4_lane(y, 0);
      high0[i] = dap_vital4_lane(y, 1);
      low1[i] = dap_vital4_lane(y, 2);
      high1[i] = dap_vital4_lane(y, 3);
    }
    s0.phase = s1.phase = (phase + n) % DAP_LINKWITZ_RILEY_FILTER_BLOCK;
  }
  dap_linkwitz_riley_filter4_store(&v, &s0, &s1);
  *f0 = s0;
  *f1 = s1;
}
#endif

#endif
