/* Plate reverb after J. Dattorro, "Effect Design, Part 1: Reverberator and Other Filters", JAES 45(9), 1997: a
   predelay, an input lowpass, four input diffusers and a figure-of-eight tank of two modulated allpasses, four delays,
   two damping lowpasses and two decay allpasses. Mono in, stereo out, wet signal only. The paper's delay lengths and
   output taps (at 29761 Hz) scale to the running sample rate. Decay is the RT60 in seconds: the tank gain per pass
   follows from the loop length, so the time holds at every sample rate, and every allpass coefficient is capped so
   that no allpass rings longer than that time on its own. VERIFIED: tests/effects/plate.test.ts measures the RT60 within
   max(0.08 s, 4%) from 0.1 to 10 s at 48 kHz, and within 0.1 s of 1 s from 22.05 to 192 kHz. */
#ifndef DAP_PLATE_H
#define DAP_PLATE_H

#include "../dap.h"

enum {
  DAP_PLATE_PREDELAY = 0,  /* seconds */
  DAP_PLATE_DECAY = 1,     /* RT60 in seconds */
  DAP_PLATE_DAMPING = 2,   /* tank lowpass cutoff, Hz */
  DAP_PLATE_BANDWIDTH = 3, /* input lowpass cutoff, Hz */
  DAP_PLATE_MOD_DEPTH = 4, /* tank allpass excursion, ms */
  DAP_PLATE_MOD_RATE = 5,  /* Hz */
  DAP_PLATE_PARAMS = 6
};

#define DAP_PLATE_REF 29761.0
#define DAP_PLATE_MAX_DEPTH_MS 2.0f

typedef struct {
  float *buf;
  uint32_t mask, len;
} dap_line;

typedef struct {
  float sample_rate, rt60;
  dap_line pre, in[4], mod[2], d1[2], ap2[2], d2[2];
  uint32_t n, predelay, max_predelay;
  uint32_t tap[14];
  float decay, diffusion1, diffusion2, bandwidth, damping, excursion, input_diffusion[4];
  float bw_state, damp_state[2];
  float lfo_c, lfo_s, lfo_cw, lfo_sw;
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
  dap_plate_set(p, DAP_PLATE_PREDELAY, 0.01f);
  dap_plate_set(p, DAP_PLATE_DECAY, 2.0f);
  dap_plate_set(p, DAP_PLATE_DAMPING, 8000.0f);
  dap_plate_set(p, DAP_PLATE_BANDWIDTH, 12000.0f);
  dap_plate_set(p, DAP_PLATE_MOD_DEPTH, 0.54f);
  dap_plate_set(p, DAP_PLATE_MOD_RATE, 1.0f);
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

/* A local copy keeps the state out of reach of the output stores, so it can stay in registers. */
DAP_INLINE void dap_plate_process(dap_plate *p, const float *in, float *left, float *right, uint32_t n) {
  dap_plate s = *p;
  for (uint32_t i = 0; i < n; i++) {
    float l, r;
    dap_plate_tick(&s, in[i], &l, &r);
    left[i] = l;
    right[i] = r;
  }
  *p = s;
}

#endif
