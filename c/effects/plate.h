/* Plate reverb after J. Dattorro, "Effect Design, Part 1: Reverberator and Other Filters", JAES 45(9), 1997: a
   predelay, an input lowpass, four input diffusers and a figure-of-eight tank of two modulated allpasses, four delays,
   two damping lowpasses and two decay allpasses. Mono in, stereo out, the wet signal blended with the input by `mix`.
   The paper's delay lengths and output taps (at 29761 Hz) scale to the running sample rate. Decay is the RT60 in
   seconds: the tank gain per pass follows from the loop length, so the time holds at every sample rate, and every
   allpass coefficient is capped so that no allpass rings longer than that time on its own. VERIFIED:
   tests/effects/plate.test.ts measures the RT60 within max(0.08 s, 4%) from 0.1 to 10 s at 48 kHz, and within 0.1 s of
   1 s from 22.05 to 192 kHz.

   Mix: each output channel is mix * wet + (1 - mix) * input, the mono input on both channels; mix 1 (the default) is
   the wet signal alone, as before this parameter, and mix 0 copies the input to both channels bit for bit while the
   tank keeps running, so raising the mix brings in a tail already under way. A change glides from its event's sample
   on, through c/lib/smooth.h's one-pole with the library's 10 ms time constant (DAP_SMOOTH_SECONDS), per sample and
   linearly in the mix; a mix set before the first sample, or right after a reset, applies at once, and a reset ends a
   glide at its target. Why: the mix is a crossfade between two different signals, so a step in it is a step in the
   output, which tests/click.ts scored at 293.2 and 97.6 for jumps from 1 to 0.25 and 0.75; a glide of 10 ms keeps the
   knob immediate and the change free of clicks (0.79 and 0.81, 0.97 to 0). While the mix glides, each sample blends
   with its own mix (dap_plate_process_gliding); at rest the blend runs as before. Why the dry path is not delayed: the plate has no latency, and the gap before its first reflection
   is part of the sound, as a room's is; predelay lengthens that gap on purpose. The wet is diffused, not a copy of the
   dry, so the two do not comb. Measured once (2026-12-06): an impulse gives its first non-zero wet sample 8.93 to 8.94
   ms later at predelay 0 at 44.1, 48 and 96 kHz (the shortest output tap, 266 samples at 29761 Hz, rounded to whole
   samples), and 10 ms more at the default predelay. VERIFIED: tests/effects/plate.test.ts checks that mix 0 passes the
   input to both channels bit for bit; that mix 0.5 and 0.2 equal the blend computed in float bit for bit, in the groups
   of four and in the scalar tail alike (within 3.0e-8 of the blend in double); that at mix 0.5 with predelay 0 an
   impulse gives 0.5 at once and its first wet sample at 429 (left) and 569 (right) samples at 48 kHz, the taps 266 and
   353 at 29761 Hz; that raising the mix from 0 continues as if it had been 1 throughout, blended through the glide
   (within 3e-5 of the double-precision one-pole) and then bit for bit; and click scores below 3 for mix jumps to 0.25,
   0.75 and 0. VERIFIED (2026-12-06): this build renders bit for bit what 5c848f2 renders at the defaults and with each
   parameter held at 25% and 75% of its range, noise at 0.7 with a 0.25 s tail, 1,800,000 samples, through 5c848f2's
   wasm/effects/plate.wasm (render() with the spec's wasm overridden).
   VERIFIED (scripts/ab.mjs against 5c848f2's build, 2026-12-06, Apple M5 Max under other agents' load (load average 8
   to 13), 20 rounds of 1 s after 20 s of warm-up, median ns per sample, stereo noise, no events, Node 26.13.1 / Bun
   1.4.3): 7.54 -> 7.60 / 7.04 -> 7.16 (x1.01 / x1.02): at rest the mix glide costs one test per
   process call. VERIFIED (scripts/ab.mjs,
   2026-12-06): against HEAD 413b400, compiled in tmp/ from `git archive` with the clang command of `make wasm`, the
   output is bit-identical at the defaults and with predelay 0, decay 20 s, modDepth 2 ms and modRate 10 Hz. */
#ifndef DAP_PLATE_H
#define DAP_PLATE_H

#include "../dap.h"
#include "../lib/smooth.h"

enum {
  DAP_PLATE_PREDELAY = 0,  /* seconds */
  DAP_PLATE_DECAY = 1,     /* RT60 in seconds */
  DAP_PLATE_DAMPING = 2,   /* tank lowpass cutoff, Hz */
  DAP_PLATE_BANDWIDTH = 3, /* input lowpass cutoff, Hz */
  DAP_PLATE_MOD_DEPTH = 4, /* tank allpass excursion, ms */
  DAP_PLATE_MOD_RATE = 5,  /* Hz */
  DAP_PLATE_MIX = 6,       /* 0 input only, 1 wet only */
  DAP_PLATE_PARAMS = 7
};

#define DAP_PLATE_REF 29761.0
#define DAP_PLATE_MAX_DEPTH_MS 2.0f
#define DAP_PLATE_GLIDE DAP_SMOOTH_SECONDS /* s: the mix's glide */

typedef struct {
  float *buf;
  uint32_t mask, len;
} dap_line;

typedef struct {
  float sample_rate, rt60;
  dap_line pre, in[4], mod[2], d1[2], ap2[2], d2[2];
  uint32_t n, predelay, max_predelay;
  uint32_t tap[14];
  float decay, diffusion1, diffusion2, bandwidth, damping, excursion, input_diffusion[4], mix;
  float bw_state, damp_state[2];
  float lfo_c, lfo_s, lfo_cw, lfo_sw;
  dap_smooth smooth_mix; /* the mix per sample while it glides */
} dap_plate;

/* Nominal lengths in samples at 29761 Hz: input diffusers, tank (left then right: mod allpass, delay, allpass, delay)
   and the output taps (Dattorro's table 2), in the order dap_plate_tick reads them. */
static const uint16_t dap_plate_in_len[4] = {142, 107, 379, 277};
static const uint16_t dap_plate_tank_len[2][4] = {{672, 4453, 1800, 3720}, {908, 4217, 2656, 3163}};
static const uint16_t dap_plate_tap_len[14] = {266, 2974, 1913, 1996, 1990, 187, 1066,
                                              353, 3627, 1228, 2673, 2111, 335, 121};

/* A paper length at the running sample rate. dap_plate_floats and dap_plate_init both size lines with it, so the
   memory init carves can never exceed what floats reported. */
DAP_INLINE uint32_t dap_plate_len(float sample_rate, uint32_t len) {
  return (uint32_t)lround(len * (double)sample_rate / DAP_PLATE_REF);
}

/* Buffer floats for one line holding `len` samples plus `extra` of modulation and interpolation headroom. */
DAP_INLINE uint32_t dap_plate_line_floats(uint32_t len, uint32_t extra) { return dap_pow2(len + extra + 4u); }

/* Total floats dap_plate_init carves from its memory block. */
DAP_INLINE uint32_t dap_plate_floats(float sample_rate, float max_predelay_s) {
  uint32_t total = dap_plate_line_floats((uint32_t)ceilf(dap_clamp(max_predelay_s, 0.0f, 10.0f) * sample_rate), 0);
  uint32_t excursion = (uint32_t)ceilf(DAP_PLATE_MAX_DEPTH_MS * 0.001f * sample_rate);
  for (int i = 0; i < 4; i++) total += dap_plate_line_floats(dap_plate_len(sample_rate, dap_plate_in_len[i]), 0);
  for (int s = 0; s < 2; s++)
    for (int i = 0; i < 4; i++)
      total += dap_plate_line_floats(dap_plate_len(sample_rate, dap_plate_tank_len[s][i]), i == 0 ? excursion : 0);
  return total;
}

DAP_INLINE float *dap_plate_line(dap_line *l, float *mem, uint32_t len, uint32_t extra) {
  uint32_t floats = dap_plate_line_floats(len, extra);
  l->buf = mem;
  l->mask = floats - 1;
  l->len = len;
  return mem + floats;
}

DAP_INLINE float dap_line_at(const dap_line *l, uint32_t n, uint32_t delay) { return l->buf[(n - delay) & l->mask]; }
DAP_INLINE void dap_line_put(dap_line *l, uint32_t n, float x) { l->buf[n & l->mask] = dap_flush(x); }

/* Schroeder allpass (g + z^-D) / (1 + g z^-D) over the line's nominal length. */
DAP_INLINE float dap_plate_allpass(dap_line *l, uint32_t n, float x, float g) {
  float d = dap_line_at(l, n, l->len);
  float w = x - g * d;
  dap_line_put(l, n, w);
  return d + g * w;
}

/* The same allpass with a fractional, modulated length (>= 2 samples, read before this sample's write). */
DAP_INLINE float dap_plate_allpass_mod(dap_line *l, uint32_t n, float x, float g, float delay) {
  uint32_t i = (uint32_t)delay, r = n - i, m = l->mask;
  float d = dap_hermite(l->buf[(r + 1) & m], l->buf[r & m], l->buf[(r - 1) & m], l->buf[(r - 2) & m], delay - (float)i);
  float w = x - g * d;
  dap_line_put(l, n, w);
  return d + g * w;
}

DAP_INLINE void dap_plate_update_decay(dap_plate *p) {
  /* The tank applies `decay` four times per round trip through both halves. */
  uint32_t loop = p->mod[0].len + p->d1[0].len + p->ap2[0].len + p->d2[0].len + p->mod[1].len + p->d1[1].len +
         p->ap2[1].len + p->d2[1].len;
  double t = p->rt60 * p->sample_rate;
  double g = pow(10.0, -3.0 * loop / (4.0 * t));
  p->decay = (float)g;
  /* An allpass of length D and coefficient a rings on its own with RT60 = 3 D / -log10|a| samples, which at the
     paper's 0.70 is about 0.44 s. The coefficients are capped so no allpass outlasts the requested time. */
  uint32_t d1 = p->mod[0].len > p->mod[1].len ? p->mod[0].len : p->mod[1].len;
  uint32_t d2 = p->ap2[0].len > p->ap2[1].len ? p->ap2[0].len : p->ap2[1].len;
  static const float paper[4] = {0.75f, 0.75f, 0.625f, 0.625f};
  for (int i = 0; i < 4; i++) p->input_diffusion[i] = fminf(paper[i], (float)pow(10.0, -3.0 * p->in[i].len / t));
  p->diffusion1 = fminf(0.70f, (float)pow(10.0, -3.0 * d1 / t));
  p->diffusion2 = fminf(dap_clamp((float)g + 0.15f, 0.25f, 0.5f), (float)pow(10.0, -3.0 * d2 / t));
}

DAP_INLINE float dap_plate_onepole(float hz, float sample_rate) {
  return (float)(1.0 - exp(-2.0 * DAP_PI * (double)dap_hz(hz, 10.0f, 20000.0f, sample_rate) / sample_rate));
}

DAP_INLINE void dap_plate_set(dap_plate *p, uint32_t param, float value) {
  switch (param) {
    case DAP_PLATE_PREDELAY:
      p->predelay = (uint32_t)lroundf(dap_clamp(value, 0.0f, (float)p->max_predelay / p->sample_rate) * p->sample_rate);
      break;
    case DAP_PLATE_DECAY: p->rt60 = dap_clamp(value, 0.1f, 100.0f); dap_plate_update_decay(p); break;
    case DAP_PLATE_DAMPING: p->damping = dap_plate_onepole(value, p->sample_rate); break;
    case DAP_PLATE_BANDWIDTH: p->bandwidth = dap_plate_onepole(value, p->sample_rate); break;
    case DAP_PLATE_MOD_DEPTH: p->excursion = dap_clamp(value, 0.0f, DAP_PLATE_MAX_DEPTH_MS) * 0.001f * p->sample_rate; break;
    case DAP_PLATE_MOD_RATE: {
      double w = 2.0 * DAP_PI * dap_clamp(value, 0.0f, 10.0f) / p->sample_rate;
      p->lfo_cw = (float)cos(w);
      p->lfo_sw = (float)sin(w);
      break;
    }
    case DAP_PLATE_MIX:
      p->mix = dap_clamp(value, 0.0f, 1.0f);
      dap_smooth_set(&p->smooth_mix, p->mix);
      break;
    default: break;
  }
}

DAP_INLINE void dap_plate_reset(dap_plate *p) {
  dap_line *lines[] = {&p->pre, &p->in[0], &p->in[1], &p->in[2], &p->in[3], &p->mod[0], &p->mod[1],
                       &p->d1[0], &p->d1[1], &p->ap2[0], &p->ap2[1], &p->d2[0], &p->d2[1]};
  for (int k = 0; k < 13; k++)
    for (uint32_t i = 0; i <= lines[k]->mask; i++) lines[k]->buf[i] = 0.0f;
  p->n = 0;
  p->bw_state = p->damp_state[0] = p->damp_state[1] = 0.0f;
  p->lfo_c = 1.0f;
  p->lfo_s = 0.0f;
  dap_smooth_reset(&p->smooth_mix);
}

/* mem holds dap_plate_floats(sample_rate, max_predelay_s) floats. */
DAP_INLINE void dap_plate_init(dap_plate *p, float sample_rate, float *mem, float max_predelay_s) {
  p->sample_rate = sample_rate;
  p->max_predelay = (uint32_t)ceilf(dap_clamp(max_predelay_s, 0.0f, 10.0f) * sample_rate);
  uint32_t excursion = (uint32_t)ceilf(DAP_PLATE_MAX_DEPTH_MS * 0.001f * sample_rate);
  mem = dap_plate_line(&p->pre, mem, p->max_predelay, 0);
  for (int i = 0; i < 4; i++) mem = dap_plate_line(&p->in[i], mem, dap_plate_len(sample_rate, dap_plate_in_len[i]), 0);
  for (int s = 0; s < 2; s++) {
    mem = dap_plate_line(&p->mod[s], mem, dap_plate_len(sample_rate, dap_plate_tank_len[s][0]), excursion);
    mem = dap_plate_line(&p->d1[s], mem, dap_plate_len(sample_rate, dap_plate_tank_len[s][1]), 0);
    mem = dap_plate_line(&p->ap2[s], mem, dap_plate_len(sample_rate, dap_plate_tank_len[s][2]), 0);
    mem = dap_plate_line(&p->d2[s], mem, dap_plate_len(sample_rate, dap_plate_tank_len[s][3]), 0);
  }
  for (int i = 0; i < 14; i++) p->tap[i] = dap_plate_len(sample_rate, dap_plate_tap_len[i]);
  dap_smooth_init(&p->smooth_mix, 1.0f, dap_smooth_coefficient(DAP_PLATE_GLIDE, sample_rate), 1e-6f);
  dap_plate_set(p, DAP_PLATE_PREDELAY, 0.01f);
  dap_plate_set(p, DAP_PLATE_DECAY, 2.0f);
  dap_plate_set(p, DAP_PLATE_DAMPING, 8000.0f);
  dap_plate_set(p, DAP_PLATE_BANDWIDTH, 12000.0f);
  dap_plate_set(p, DAP_PLATE_MOD_DEPTH, 0.54f);
  dap_plate_set(p, DAP_PLATE_MOD_RATE, 1.0f);
  dap_plate_set(p, DAP_PLATE_MIX, 1.0f);
  dap_plate_reset(p);
}

DAP_INLINE void dap_plate_tick(dap_plate *p, float x, float *left, float *right) {
  uint32_t n = ++p->n;
  dap_line_put(&p->pre, n, x);
  float v = dap_line_at(&p->pre, n, p->predelay);
  p->bw_state += (v - p->bw_state) * p->bandwidth;
  v = dap_plate_allpass(&p->in[0], n, p->bw_state, p->input_diffusion[0]);
  v = dap_plate_allpass(&p->in[1], n, v, p->input_diffusion[1]);
  v = dap_plate_allpass(&p->in[2], n, v, p->input_diffusion[2]);
  v = dap_plate_allpass(&p->in[3], n, v, p->input_diffusion[3]);

  /* Quadrature LFO by rotation, renormalized every 4096 samples so its amplitude cannot drift. */
  float c = p->lfo_c * p->lfo_cw - p->lfo_s * p->lfo_sw;
  float s = p->lfo_s * p->lfo_cw + p->lfo_c * p->lfo_sw;
  if ((n & 4095u) == 0) {
    float r = 1.0f / sqrtf(c * c + s * s);
    c *= r;
    s *= r;
  }
  p->lfo_c = c;
  p->lfo_s = s;

  /* Each half feeds the other: both feedback reads precede this sample's writes. */
  float into[2] = {v + p->decay * dap_line_at(&p->d2[1], n, p->d2[1].len),
                   v + p->decay * dap_line_at(&p->d2[0], n, p->d2[0].len)};
  float lfo[2] = {s, c};
  for (int h = 0; h < 2; h++) {
    float a = dap_plate_allpass_mod(&p->mod[h], n, into[h], -p->diffusion1, (float)p->mod[h].len + p->excursion * lfo[h]);
    dap_line_put(&p->d1[h], n, a);
    a = dap_line_at(&p->d1[h], n, p->d1[h].len);
    p->damp_state[h] = dap_flush(p->damp_state[h] + (a - p->damp_state[h]) * p->damping);
    a = dap_plate_allpass(&p->ap2[h], n, p->damp_state[h] * p->decay, p->diffusion2);
    dap_line_put(&p->d2[h], n, a);
  }

  const uint32_t *t = p->tap;
  *left = 0.6f * (dap_line_at(&p->d1[1], n, t[0]) + dap_line_at(&p->d1[1], n, t[1]) - dap_line_at(&p->ap2[1], n, t[2]) +
                  dap_line_at(&p->d2[1], n, t[3]) - dap_line_at(&p->d1[0], n, t[4]) - dap_line_at(&p->ap2[0], n, t[5]) -
                  dap_line_at(&p->d2[0], n, t[6]));
  *right = 0.6f * (dap_line_at(&p->d1[0], n, t[7]) + dap_line_at(&p->d1[0], n, t[8]) - dap_line_at(&p->ap2[0], n, t[9]) +
                   dap_line_at(&p->d2[0], n, t[10]) - dap_line_at(&p->d1[1], n, t[11]) - dap_line_at(&p->ap2[1], n, t[12]) -
                   dap_line_at(&p->d2[1], n, t[13]));
}

/* mix * wet + (1 - mix) * dry for mix < 1; mix 0 returns dry itself, as 0 * wet would turn a -0 into +0. */
DAP_INLINE float dap_plate_mix(float wet, float dry, float mix) {
  return mix == 0.0f ? dry : mix * wet + (1.0f - mix) * dry;
}

#ifdef __wasm_simd128__
#include "../lib/simd.h"

/* The vector path: four consecutive samples in the four lanes of one f32x4, stage by stage. Every line a stage reads
   before its write in dap_plate_tick is read at least 4 samples back (dap_plate4_fits), so the four reads of a group
   see what the scalar ticks would see, and every read after a write (the predelay, d1, the output taps) stays within
   the line, so the group's later writes never overwrite it. The recursions (input lowpass, LFO, damping) run sample by
   sample in scalar; everything else computes per lane what dap_plate_tick computes for that sample, operation for
   operation (c/lib/simd.h). A process call runs its whole groups of four this way and the rest through dap_plate_tick.
   VERIFIED: tests/effects/delay_simd.test.ts renders 1, 44.1, 48 and 192 kHz with every parameter, predelays of 0 to 3
   samples and a reset in random block splits through this path and through the scalar one (the module built without
   -msimd128): equal bit for bit.
   VERIFIED: per scripts/ab.mjs against main's scalar build, 2026-12-04, Apple M5 Max, 20 rounds of 1 s after 20 s of
   warm-up, median ns per input sample, decay 2 s, Node 26.13.1 12.67 -> 7.20 (x0.57), Bun 1.4.3 12.13 -> 7.05
   (x0.58), with identical output. The module grows from 24.2 to 29.7 KB. */

/* The lines dap_plate_tick reads before writing are long enough for groups of four. True from 1 kHz up (the shortest,
   in[1], holds 4 samples at 1 kHz, the modulated allpass at least 21). */
DAP_INLINE int dap_plate4_fits(const dap_plate *p) {
  for (int i = 0; i < 4; i++)
    if (p->in[i].len < 4u) return 0;
  for (int h = 0; h < 2; h++)
    if (p->d2[h].len < 4u || p->ap2[h].len < 4u || (float)p->mod[h].len - p->excursion < 5.0f) return 0;
  return 1;
}

/* The samples at pos to pos + 3, wrapping within the line. */
DAP_INLINE dap_f32x4 dap_plate4_at(const dap_line *l, uint32_t pos) {
  uint32_t i = pos & l->mask, m = l->mask;
  if (i <= m - 3u) return dap_lib4_load(l->buf + i);
  return dap_lib4_make(l->buf[i], l->buf[(pos + 1u) & m], l->buf[(pos + 2u) & m], l->buf[(pos + 3u) & m]);
}

/* dap_line_put of four samples at pos to pos + 3. */
DAP_INLINE void dap_plate4_put(dap_line *l, uint32_t pos, dap_f32x4 x) {
  uint32_t i = pos & l->mask, m = l->mask;
  x = dap_lib4_flush(x);
  if (i <= m - 3u) {
    dap_lib4_store(l->buf + i, x);
  } else {
    l->buf[i] = dap_lib4_lane(x, 0);
    l->buf[(pos + 1u) & m] = dap_lib4_lane(x, 1);
    l->buf[(pos + 2u) & m] = dap_lib4_lane(x, 2);
    l->buf[(pos + 3u) & m] = dap_lib4_lane(x, 3);
  }
}

/* dap_plate_allpass for samples n to n + 3. */
DAP_INLINE dap_f32x4 dap_plate4_allpass(dap_line *l, uint32_t n, dap_f32x4 x, float g) {
  dap_f32x4 d = dap_plate4_at(l, n - l->len);
  dap_f32x4 w = x - g * d;
  dap_plate4_put(l, n, w);
  return d + g * w;
}

/* dap_hermite, one lane per sample. */
DAP_INLINE dap_f32x4 dap_plate4_hermite(dap_f32x4 xm1, dap_f32x4 x0, dap_f32x4 x1, dap_f32x4 x2, dap_f32x4 t) {
  dap_f32x4 c1 = 0.5f * (x1 - xm1);
  dap_f32x4 c2 = xm1 - 2.5f * x0 + 2.0f * x1 - 0.5f * x2;
  dap_f32x4 c3 = 0.5f * (x2 - xm1) + 1.5f * (x0 - x1);
  return ((c3 * t + c2) * t + c1) * t + x0;
}

/* dap_plate_allpass_mod for samples n to n + 3, lane k at its own delay. */
DAP_INLINE dap_f32x4 dap_plate4_allpass_mod(dap_line *l, uint32_t n, dap_f32x4 x, float g, dap_f32x4 delay) {
  v128_t whole = wasm_u32x4_trunc_sat_f32x4(DAP_V(delay));
  dap_f32x4 t = delay - DAP_F(wasm_f32x4_convert_u32x4(whole));
  /* Lane k's read starts at r - 2, r = n + k - delay: x2, x1, x0, xm1 of dap_plate_allpass_mod, transposed. */
  v128_t start = wasm_i32x4_sub(wasm_i32x4_add(wasm_i32x4_splat((int32_t)(n - 2u)), wasm_i32x4_make(0, 1, 2, 3)), whole);
  dap_f32x4 p[4] = { dap_plate4_at(l, (uint32_t)wasm_i32x4_extract_lane(start, 0)),
                     dap_plate4_at(l, (uint32_t)wasm_i32x4_extract_lane(start, 1)),
                     dap_plate4_at(l, (uint32_t)wasm_i32x4_extract_lane(start, 2)),
                     dap_plate4_at(l, (uint32_t)wasm_i32x4_extract_lane(start, 3)) };
  dap_lib4_transpose(&p[0], &p[1], &p[2], &p[3]);
  dap_f32x4 d = dap_plate4_hermite(p[3], p[2], p[1], p[0], t);
  dap_f32x4 w = x - g * d;
  dap_plate4_put(l, n, w);
  return d + g * w;
}

/* Four dap_plate_tick calls: x[0..3] in, left[0..3] and right[0..3] out. */
DAP_INLINE void dap_plate4_ticks(dap_plate *p, const float *x, float *left, float *right) {
  uint32_t n = p->n + 1u;
  p->n += 4u;
  dap_plate4_put(&p->pre, n, dap_lib4_load(x));
  float v[4], lfo[2][4];
  dap_lib4_store(v, dap_plate4_at(&p->pre, n - p->predelay));
  for (int k = 0; k < 4; k++) {
    p->bw_state += (v[k] - p->bw_state) * p->bandwidth;
    v[k] = p->bw_state;
  }
  dap_f32x4 y = dap_plate4_allpass(&p->in[0], n, dap_lib4_load(v), p->input_diffusion[0]);
  y = dap_plate4_allpass(&p->in[1], n, y, p->input_diffusion[1]);
  y = dap_plate4_allpass(&p->in[2], n, y, p->input_diffusion[2]);
  y = dap_plate4_allpass(&p->in[3], n, y, p->input_diffusion[3]);

  for (uint32_t k = 0; k < 4; k++) {
    float c = p->lfo_c * p->lfo_cw - p->lfo_s * p->lfo_sw;
    float s = p->lfo_s * p->lfo_cw + p->lfo_c * p->lfo_sw;
    if (((n + k) & 4095u) == 0) {
      float r = 1.0f / sqrtf(c * c + s * s);
      c *= r;
      s *= r;
    }
    p->lfo_c = lfo[1][k] = c;
    p->lfo_s = lfo[0][k] = s;
  }

  dap_f32x4 into[2] = { y + p->decay * dap_plate4_at(&p->d2[1], n - p->d2[1].len),
                        y + p->decay * dap_plate4_at(&p->d2[0], n - p->d2[0].len) };
  for (int h = 0; h < 2; h++) {
    dap_f32x4 delay = (float)p->mod[h].len + p->excursion * dap_lib4_load(lfo[h]);
    dap_f32x4 a = dap_plate4_allpass_mod(&p->mod[h], n, into[h], -p->diffusion1, delay);
    dap_plate4_put(&p->d1[h], n, a);
    float d[4];
    dap_lib4_store(d, dap_plate4_at(&p->d1[h], n - p->d1[h].len));
    for (int k = 0; k < 4; k++) d[k] = p->damp_state[h] = dap_flush(p->damp_state[h] + (d[k] - p->damp_state[h]) * p->damping);
    a = dap_plate4_allpass(&p->ap2[h], n, dap_lib4_load(d) * p->decay, p->diffusion2);
    dap_plate4_put(&p->d2[h], n, a);
  }

  const uint32_t *t = p->tap;
  dap_lib4_store(left, 0.6f * (dap_plate4_at(&p->d1[1], n - t[0]) + dap_plate4_at(&p->d1[1], n - t[1]) -
                               dap_plate4_at(&p->ap2[1], n - t[2]) + dap_plate4_at(&p->d2[1], n - t[3]) -
                               dap_plate4_at(&p->d1[0], n - t[4]) - dap_plate4_at(&p->ap2[0], n - t[5]) -
                               dap_plate4_at(&p->d2[0], n - t[6])));
  dap_lib4_store(right, 0.6f * (dap_plate4_at(&p->d1[0], n - t[7]) + dap_plate4_at(&p->d1[0], n - t[8]) -
                                dap_plate4_at(&p->ap2[0], n - t[9]) + dap_plate4_at(&p->d2[0], n - t[10]) -
                                dap_plate4_at(&p->d1[1], n - t[11]) - dap_plate4_at(&p->ap2[1], n - t[12]) -
                                dap_plate4_at(&p->d2[1], n - t[13])));
}

/* dap_plate_mix in every lane. */
DAP_INLINE dap_f32x4 dap_plate4_mix(dap_f32x4 wet, dap_f32x4 dry, float mix) {
  return mix == 0.0f ? dry : mix * wet + (1.0f - mix) * dry;
}
#endif

/* dap_plate_process while the mix glides: the mix per sample, the ticks as there. */
DAP_INLINE void dap_plate_process_gliding(dap_plate *s, const float *in, float *left, float *right, uint32_t n) {
  uint32_t i = 0;
#ifdef __wasm_simd128__
  if (dap_plate4_fits(s))
    for (; i + 4u <= n; i += 4u) {
      float x[4], l[4], r[4];
      dap_lib4_store(x, dap_lib4_load(in + i));
      dap_plate4_ticks(s, x, l, r);
      for (uint32_t k = 0; k < 4u; k++) {
        float mix = dap_smooth_next(&s->smooth_mix);
        left[i + k] = mix == 1.0f ? l[k] : dap_plate_mix(l[k], x[k], mix);
        right[i + k] = mix == 1.0f ? r[k] : dap_plate_mix(r[k], x[k], mix);
      }
    }
#endif
  for (; i < n; i++) {
    float x = in[i], l, r, mix = dap_smooth_next(&s->smooth_mix);
    dap_plate_tick(s, x, &l, &r);
    left[i] = mix == 1.0f ? l : dap_plate_mix(l, x, mix);
    right[i] = mix == 1.0f ? r : dap_plate_mix(r, x, mix);
  }
}

/* A local copy keeps the state out of reach of the output stores, so it can stay in registers. Below mix 1 each group
   or sample keeps its input before the ticks write, so in may equal left. */
DAP_INLINE void dap_plate_process(dap_plate *p, const float *in, float *left, float *right, uint32_t n) {
  dap_plate s = *p;
  if (dap_smooth_moving(&s.smooth_mix)) {
    dap_plate_process_gliding(&s, in, left, right, n);
    *p = s;
    return;
  }
  dap_smooth_next(&s.smooth_mix); /* at rest it returns its value; the call marks the smoother as no longer fresh */
  const float mix = s.mix;
  uint32_t i = 0;
#ifdef __wasm_simd128__
  if (dap_plate4_fits(&s))
    for (; i + 4u <= n; i += 4u) {
      dap_f32x4 x = dap_lib4_load(in + i);
      dap_plate4_ticks(&s, in + i, left + i, right + i);
      if (mix != 1.0f) {
        dap_lib4_store(left + i, dap_plate4_mix(dap_lib4_load(left + i), x, mix));
        dap_lib4_store(right + i, dap_plate4_mix(dap_lib4_load(right + i), x, mix));
      }
    }
#endif
  for (; i < n; i++) {
    float x = in[i], l, r;
    dap_plate_tick(&s, x, &l, &r);
    left[i] = mix == 1.0f ? l : dap_plate_mix(l, x, mix);
    right[i] = mix == 1.0f ? r : dap_plate_mix(r, x, mix);
  }
  *p = s;
}

#endif
