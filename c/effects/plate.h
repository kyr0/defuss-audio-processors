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
   tank keeps running, so raising the mix brings in a tail already under way. Why the dry path is not delayed: the
   plate has no latency, and the gap before its first reflection is part of the sound, as a room's is; predelay
   lengthens that gap on purpose. The wet is diffused, not a copy of the dry, so the two do not comb. Measured once
   (2026-12-06): an impulse gives its first non-zero wet sample 8.93 to 8.94 ms later at predelay 0 at 44.1, 48 and 96
   kHz (the shortest output tap, 266 samples at 29761 Hz, rounded to whole samples), and 10 ms more at the default
   predelay.

   Changes glide. Before 2026-12-06 every parameter but the mix stepped: a coefficient, the tank's gain, the modulated
   allpass's excursion or the predelay's read position changed from one sample to the next, which tests/click.ts'
   jumpScores (worst [jump, turn] of its six cases, 3 or more a click) measured on 3d87fea's build as decay [19.22,
   531.31], with open filters [19.26, 484.23]; damping [31.34, 4.02], at a 10 s decay [30.22, 3.15]; bandwidth [23.27,
   1.81]; modDepth [35.33, 10.58]; predelay [1.78, 90.80], at mix 0.5 [1.74, 87.28]; and the mix's one-pole, whose
   slope jumps at the start of a glide, [3.31, 1.00]. Now each parameter set while fresh (before the first sample, or
   right after a reset) applies at once, every later change glides from its event's sample on, and a reset ends every
   glide at its target and the predelay's crossfade.
   - The coefficients glide per sample through c/lib/smooth.h's two-stage glide (dap_smooth2), which starts and ends
     flat, over the library's 10 ms (DAP_PLATE_GLIDE): damping and bandwidth in octaves (log2 Hz) before their
     one-pole coefficients, the excursion (modDepth) in samples, the mix linearly. Each sample blends with its own mix.
   - The decay drives seven coefficients (the tank's gain, the four input diffusions, the two tank diffusions), and each
     glides on a dap_smooth2 of its own, linearly in the coefficient. Why not one glide of 1 / RT60, in which the gains
     would move linearly in dB: the diffusions are capped (at the paper's values, diffusion2 also by a clamp of the
     gain), and a glide through a cap turns a corner when it reaches it; measured 2.74 for a jump from 2 to 0.1 s that
     way, 1.08 with a glide per coefficient, which also costs two multiply-adds instead of an exp2f.
   - The predelay crossfades two reads, as c/effects/delay.h does: on a change a read at the new length fades in over
     480 samples at 48 kHz while the old one fades out, old + g (new - old), g a smoothstep 3 t^2 - 2 t^3 at t =
     (samples done, this one included) / 480, which starts and ends with zero slope. A change during a crossfade waits
     for its end. Why a crossfade rather than a glide of the read: a glide over up to 10 s plays the input at another
     speed, a pitch sweep, while a crossfade reaches any length in 10 ms without bending it.
   While anything moves, dap_plate_process_gliding computes each sample's coefficients (dap_plate_glide) and hands them
   to the ticks, the vector ticks per lane (dap_plate4_glide); at rest dap_plate_process runs the ticks as before on a
   local copy of the state up to the glides (DAP_PLATE_HOT), which is all the ticks read at rest.
   VERIFIED: tests/effects/plate.test.ts checks that mix 0 passes the input to both channels bit for bit; that mix 0.5
   and 0.2 equal the blend computed in float bit for bit, in the groups of four and in the scalar tail alike (within
   3.0e-8 of the blend in double); that at mix 0.5 with predelay 0 an impulse gives 0.5 at once and its first wet sample
   at 429 (left) and 569 (right) samples at 48 kHz, the taps 266 and 353 at 29761 Hz; that raising the mix from 0
   continues as if it had been 1 throughout, blended through the glide (within 3e-5 of the double-precision two-stage
   model, measured 5.9e-6) and then bit for bit; click scores below 3 for mix jumps to 0.25, 0.75 and 0; jump and turn
   scores below 3 (jumpScores, six cases each) for decay with open filters, damping at a 10 s decay and predelay at mix
   0.5, which 3d87fea's build failed (measured on 2026-12-06 over these and every parameter at the defaults: jumps at
   most 1.15, modRate, unchanged here; turns at most 1.70, predelay at mix 0.5); that a predelay change renders as the sum of two plates fed the input faded by 1
   - g and by g at the old and the new length (the plate is linear from the predelay read on), within 1e-5 (measured
   2.5e-7); that a predelay change during a crossfade starts its own at the crossfade's end; and that a reset during
   glides of every parameter gives what a fresh render with the new values gives, bit for bit.
   tests/effects/delay_simd.test.ts renders changes of every parameter through the vector and the scalar path: equal
   bit for bit.
   VERIFIED (2026-12-06): this build renders bit for bit what 3d87fea renders at the defaults and with each parameter
   held at 0, 25, 75 and 100% of its range, noise at 0.7 with a 0.25 s tail, 1,000,000 samples at 48 kHz and 300,000 at
   44.1 and 96 kHz, through 3d87fea's wasm/effects/plate.wasm (render() with the spec's wasm overridden).
   VERIFIED (scripts/ab.mjs against 3d87fea's build, 2026-12-06, Apple M5 Max under other agents' load, 30 rounds of 1
   s after 20 s of warm-up, median ns per sample, mono noise, no events, Node 26.13.1 / Bun 1.4.3): 7.28 -> 7.25 / 7.64
   -> 7.84 (x1.00 / x1.03); two earlier Bun runs of the same build gave x0.89 and x1.02. Copying the whole state, the
   glides' smoothers included, cost Bun x1.02 to x1.05 in four runs, hence DAP_PLATE_HOT. While a parameter moves the
   plate costs more: render() timings with a change every 20 ms, 10 s of noise, gave 9 -> 20 ns per frame for decay and
   damping, 10 -> 13 for predelay (rough: render() overhead included, the events split the process calls).
   VERIFIED (scripts/ab.mjs, 2026-12-06): against HEAD 413b400, compiled in tmp/ from `git archive` with the clang
   command of `make wasm`, the output is bit-identical at the defaults and with predelay 0, decay 20 s, modDepth 2 ms
   and modRate 10 Hz. */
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
#define DAP_PLATE_GLIDE DAP_SMOOTH_SECONDS /* s: every parameter's glide and the predelay's crossfade */

typedef struct {
  float *buf;
  uint32_t mask, len;
} dap_line;

typedef struct {
  float sample_rate, rt60;
  dap_line pre, in[4], mod[2], d1[2], ap2[2], d2[2];
  uint32_t n, predelay, max_predelay;
  uint32_t tap[14];
  /* The coefficients the ticks run on: those the parameters ask for, or this sample's while they glide. */
  float decay, diffusion1, diffusion2, bandwidth, damping, excursion, input_diffusion[4], mix;
  float bw_state, damp_state[2];
  float lfo_c, lfo_s, lfo_cw, lfo_sw;
  uint32_t predelay_from, fade, fade_length; /* the predelay's crossfade: the old read, samples left, its length */
  /* Everything above is what the ticks read at rest (DAP_PLATE_HOT). The glides (see the header), each one per sample:
     the decay-derived coefficients (decay, input_diffusion[0..3], diffusion1, diffusion2) each on its own; the cutoffs
     in octaves, their coefficients where their glides end, and the factor from a cutoff in Hz to its one-pole's
     exponent; the excursion; the mix; the predelay a change asks for. */
  dap_smooth2 smooth_decay[7], smooth_damping, smooth_bandwidth, smooth_excursion, smooth_mix;
  float damping_to, bandwidth_to, hz_scale;
  uint32_t predelay_want;
  int fresh; /* no sample since init or a reset */
} dap_plate;
/* The part of the state the ticks read at rest, which dap_plate_process copies; the glides follow it. */
#define DAP_PLATE_HOT offsetof(dap_plate, smooth_decay)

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

/* The paper's input diffusions, before the cap below. */
static const float dap_plate_paper[4] = {0.75f, 0.75f, 0.625f, 0.625f};

/* The tank's length (it applies `decay` four times per round trip through both halves) and the longest modulated and
   decay allpasses. */
DAP_INLINE uint32_t dap_plate_loop(const dap_plate *p) {
  return p->mod[0].len + p->d1[0].len + p->ap2[0].len + p->d2[0].len + p->mod[1].len + p->d1[1].len + p->ap2[1].len +
         p->d2[1].len;
}
DAP_INLINE uint32_t dap_plate_d1(const dap_plate *p) {
  return p->mod[0].len > p->mod[1].len ? p->mod[0].len : p->mod[1].len;
}
DAP_INLINE uint32_t dap_plate_d2(const dap_plate *p) {
  return p->ap2[0].len > p->ap2[1].len ? p->ap2[0].len : p->ap2[1].len;
}

/* The decay-derived coefficients the ticks run on: their glides' values, which at rest are their targets. */
DAP_INLINE void dap_plate_decay_values(dap_plate *p) {
  p->decay = p->smooth_decay[0].value;
  for (int i = 0; i < 4; i++) p->input_diffusion[i] = p->smooth_decay[1 + i].value;
  p->diffusion1 = p->smooth_decay[5].value;
  p->diffusion2 = p->smooth_decay[6].value;
}

/* The decay-derived coefficients the RT60 asks for, the targets of their glides. */
DAP_INLINE void dap_plate_update_decay(dap_plate *p) {
  uint32_t loop = dap_plate_loop(p);
  double t = p->rt60 * p->sample_rate;
  double g = pow(10.0, -3.0 * loop / (4.0 * t));
  float to[7];
  to[0] = (float)g;
  /* An allpass of length D and coefficient a rings on its own with RT60 = 3 D / -log10|a| samples, which at the
     paper's 0.70 is about 0.44 s. The coefficients are capped so no allpass outlasts the requested time. */
  uint32_t d1 = dap_plate_d1(p), d2 = dap_plate_d2(p);
  for (int i = 0; i < 4; i++) to[1 + i] = fminf(dap_plate_paper[i], (float)pow(10.0, -3.0 * p->in[i].len / t));
  to[5] = fminf(0.70f, (float)pow(10.0, -3.0 * d1 / t));
  to[6] = fminf(dap_clamp((float)g + 0.15f, 0.25f, 0.5f), (float)pow(10.0, -3.0 * d2 / t));
  for (int i = 0; i < 7; i++) dap_smooth2_set(&p->smooth_decay[i], to[i]);
  dap_plate_decay_values(p);
}

DAP_INLINE int dap_plate_decay_moving(const dap_plate *p) {
  for (int i = 0; i < 7; i++)
    if (dap_smooth2_moving(&p->smooth_decay[i])) return 1;
  return 0;
}

/* Starts the predelay's crossfade to the length asked for, unless the predelay has it. */
DAP_INLINE void dap_plate_fade_start(dap_plate *p) {
  if (p->predelay_want == p->predelay) return;
  p->predelay_from = p->predelay;
  p->predelay = p->predelay_want;
  p->fade = p->fade_length;
}

/* The new read's share in the predelay's crossfade, a smoothstep 3 t^2 - 2 t^3 at t = (samples done, this one
   included) / fade_length, so the fade starts and ends with zero slope. */
DAP_INLINE float dap_plate_fade_gain(const dap_plate *p) {
  float t = (float)(p->fade_length - p->fade + 1u) / (float)p->fade_length;
  return t * t * (3.0f - 2.0f * t);
}

/* After a sample: the crossfade counts down; at its end a length asked for meanwhile starts the next. */
DAP_INLINE void dap_plate_fade_step(dap_plate *p) {
  if (p->fade && --p->fade == 0) dap_plate_fade_start(p);
}

/* dap_plate_onepole's coefficient in float for a cutoff of 2^octave Hz, while the cutoff glides. */
DAP_INLINE float dap_plate_onepole_at(const dap_plate *p, float octave) {
  return 1.0f - expf(p->hz_scale * exp2f(octave));
}

/* Before a sample: each moving smoother steps once and sets this sample's coefficients; one that arrives sets those
   the parameter asks for. */
DAP_INLINE void dap_plate_glide(dap_plate *p) {
  if (dap_plate_decay_moving(p)) {
    for (int i = 0; i < 7; i++) dap_smooth2_next(&p->smooth_decay[i]);
    dap_plate_decay_values(p);
  }
  if (dap_smooth2_moving(&p->smooth_damping)) {
    float octave = dap_smooth2_next(&p->smooth_damping);
    p->damping = dap_smooth2_moving(&p->smooth_damping) ? dap_plate_onepole_at(p, octave) : p->damping_to;
  }
  if (dap_smooth2_moving(&p->smooth_bandwidth)) {
    float octave = dap_smooth2_next(&p->smooth_bandwidth);
    p->bandwidth = dap_smooth2_moving(&p->smooth_bandwidth) ? dap_plate_onepole_at(p, octave) : p->bandwidth_to;
  }
  if (dap_smooth2_moving(&p->smooth_excursion)) p->excursion = dap_smooth2_next(&p->smooth_excursion);
}

/* Whether a glide or the predelay's crossfade runs. */
DAP_INLINE int dap_plate_gliding(const dap_plate *p) {
  return p->fade || dap_smooth2_moving(&p->smooth_mix) || dap_plate_decay_moving(p) ||
         dap_smooth2_moving(&p->smooth_damping) || dap_smooth2_moving(&p->smooth_bandwidth) ||
         dap_smooth2_moving(&p->smooth_excursion);
}

DAP_INLINE float dap_plate_onepole(float hz, float sample_rate) {
  return (float)(1.0 - exp(-2.0 * DAP_PI * (double)dap_hz(hz, 10.0f, 20000.0f, sample_rate) / sample_rate));
}

/* A parameter set while fresh (no sample since init or a reset) applies at once; later ones glide, the predelay
   through a crossfade, which a later length waits for the end of. */
DAP_INLINE void dap_plate_set(dap_plate *p, uint32_t param, float value) {
  switch (param) {
    case DAP_PLATE_PREDELAY:
      p->predelay_want =
          (uint32_t)lroundf(dap_clamp(value, 0.0f, (float)p->max_predelay / p->sample_rate) * p->sample_rate);
      if (p->fresh) p->predelay = p->predelay_want;
      else if (!p->fade) dap_plate_fade_start(p);
      break;
    case DAP_PLATE_DECAY:
      p->rt60 = dap_clamp(value, 0.1f, 100.0f);
      dap_plate_update_decay(p);
      break;
    case DAP_PLATE_DAMPING:
      p->damping_to = dap_plate_onepole(value, p->sample_rate);
      dap_smooth2_set(&p->smooth_damping, log2f(dap_hz(value, 10.0f, 20000.0f, p->sample_rate)));
      if (!dap_smooth2_moving(&p->smooth_damping)) p->damping = p->damping_to;
      break;
    case DAP_PLATE_BANDWIDTH:
      p->bandwidth_to = dap_plate_onepole(value, p->sample_rate);
      dap_smooth2_set(&p->smooth_bandwidth, log2f(dap_hz(value, 10.0f, 20000.0f, p->sample_rate)));
      if (!dap_smooth2_moving(&p->smooth_bandwidth)) p->bandwidth = p->bandwidth_to;
      break;
    case DAP_PLATE_MOD_DEPTH:
      dap_smooth2_set(&p->smooth_excursion, dap_clamp(value, 0.0f, DAP_PLATE_MAX_DEPTH_MS) * 0.001f * p->sample_rate);
      p->excursion = p->smooth_excursion.value;
      break;
    case DAP_PLATE_MOD_RATE: {
      double w = 2.0 * DAP_PI * dap_clamp(value, 0.0f, 10.0f) / p->sample_rate;
      p->lfo_cw = (float)cos(w);
      p->lfo_sw = (float)sin(w);
      break;
    }
    case DAP_PLATE_MIX:
      p->mix = dap_clamp(value, 0.0f, 1.0f);
      dap_smooth2_set(&p->smooth_mix, p->mix);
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
  /* A reset ends every glide and crossfade at its target. */
  for (int k = 0; k < 7; k++) dap_smooth2_reset(&p->smooth_decay[k]);
  dap_smooth2 *glides[4] = {&p->smooth_damping, &p->smooth_bandwidth, &p->smooth_excursion, &p->smooth_mix};
  for (int k = 0; k < 4; k++) dap_smooth2_reset(glides[k]);
  dap_plate_decay_values(p);
  p->damping = p->damping_to;
  p->bandwidth = p->bandwidth_to;
  p->excursion = p->smooth_excursion.value;
  p->predelay = p->predelay_want;
  p->fade = 0;
  p->fresh = 1;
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
  p->hz_scale = (float)(-2.0 * DAP_PI / sample_rate);
  /* The initial values do not matter: the defaults below are set while fresh. */
  const float a = dap_smooth_coefficient2(DAP_PLATE_GLIDE, sample_rate);
  for (int k = 0; k < 7; k++) dap_smooth2_init(&p->smooth_decay[k], 0.5f, a, 1e-7f);
  dap_smooth2_init(&p->smooth_damping, 13.0f, a, 1e-5f);
  dap_smooth2_init(&p->smooth_bandwidth, 13.0f, a, 1e-5f);
  dap_smooth2_init(&p->smooth_excursion, 0.0f, a, 1e-4f);
  dap_smooth2_init(&p->smooth_mix, 1.0f, a, 1e-6f);
  p->fade_length = (uint32_t)lroundf(DAP_PLATE_GLIDE * sample_rate);
  if (p->fade_length < 1u) p->fade_length = 1u;
  p->fade = 0;
  p->fresh = 1;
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
  if (p->fade) { /* the predelay's crossfade: old + g (new - old) */
    float from = dap_line_at(&p->pre, n, p->predelay_from);
    v = from + dap_plate_fade_gain(p) * (v - from);
  }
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
  /* The largest excursion modDepth can ask for, so a glide's excursion is covered too. */
  float excursion = ceilf(DAP_PLATE_MAX_DEPTH_MS * 0.001f * p->sample_rate);
  for (int i = 0; i < 4; i++)
    if (p->in[i].len < 4u) return 0;
  for (int h = 0; h < 2; h++)
    if (p->d2[h].len < 4u || p->ap2[h].len < 4u || (float)p->mod[h].len - excursion < 5.0f) return 0;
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

/* dap_plate_allpass for samples n to n + 3, lane k with coefficient g[k]. */
DAP_INLINE dap_f32x4 dap_plate4_allpass(dap_line *l, uint32_t n, dap_f32x4 x, dap_f32x4 g) {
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

/* dap_plate_allpass_mod for samples n to n + 3, lane k at its own delay and coefficient. */
DAP_INLINE dap_f32x4 dap_plate4_allpass_mod(dap_line *l, uint32_t n, dap_f32x4 x, dap_f32x4 g, dap_f32x4 delay) {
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

/* The coefficients and predelay reads of samples n to n + 3 (lane k) while a glide or crossfade runs, as
   dap_plate_tick would find them in the struct. */
typedef struct {
  float decay[4], diffusion1[4], diffusion2[4], input_diffusion[4][4], bandwidth[4], damping[4], excursion[4];
  float fade_gain[4];
  uint32_t predelay[4], predelay_from[4];
  int fading[4];
} dap_plate4_glide;

/* Lane k of g: the struct's values for its sample. */
DAP_INLINE void dap_plate4_glide_lane(dap_plate4_glide *g, int k, const dap_plate *p) {
  g->decay[k] = p->decay;
  g->diffusion1[k] = p->diffusion1;
  g->diffusion2[k] = p->diffusion2;
  for (int i = 0; i < 4; i++) g->input_diffusion[i][k] = p->input_diffusion[i];
  g->bandwidth[k] = p->bandwidth;
  g->damping[k] = p->damping;
  g->excursion[k] = p->excursion;
  g->predelay[k] = p->predelay;
  g->predelay_from[k] = p->predelay_from;
  g->fading[k] = p->fade != 0;
  g->fade_gain[k] = p->fade ? dap_plate_fade_gain(p) : 1.0f;
}

/* Four dap_plate_tick calls: x[0..3] in, left[0..3] and right[0..3] out; with g, each sample's coefficients and
   predelay come from its lane (g is NULL at rest, where the compiler drops its branches). */
DAP_INLINE void dap_plate4_ticks(dap_plate *p, const float *x, float *left, float *right, const dap_plate4_glide *g) {
  uint32_t n = p->n + 1u;
  p->n += 4u;
  dap_plate4_put(&p->pre, n, dap_lib4_load(x));
  float v[4], lfo[2][4];
  if (g) {
    for (uint32_t k = 0; k < 4; k++) {
      float y = p->pre.buf[(n + k - g->predelay[k]) & p->pre.mask];
      if (g->fading[k]) { /* as in dap_plate_tick */
        float from = p->pre.buf[(n + k - g->predelay_from[k]) & p->pre.mask];
        y = from + g->fade_gain[k] * (y - from);
      }
      v[k] = y;
    }
  } else {
    dap_lib4_store(v, dap_plate4_at(&p->pre, n - p->predelay));
  }
  for (int k = 0; k < 4; k++) {
    p->bw_state += (v[k] - p->bw_state) * (g ? g->bandwidth[k] : p->bandwidth);
    v[k] = p->bw_state;
  }
#define DAP_PLATE4_COEFFICIENT(name) (g ? dap_lib4_load(g->name) : dap_lib4_splat(p->name))
  dap_f32x4 y = dap_plate4_allpass(&p->in[0], n, dap_lib4_load(v), DAP_PLATE4_COEFFICIENT(input_diffusion[0]));
  y = dap_plate4_allpass(&p->in[1], n, y, DAP_PLATE4_COEFFICIENT(input_diffusion[1]));
  y = dap_plate4_allpass(&p->in[2], n, y, DAP_PLATE4_COEFFICIENT(input_diffusion[2]));
  y = dap_plate4_allpass(&p->in[3], n, y, DAP_PLATE4_COEFFICIENT(input_diffusion[3]));
  const dap_f32x4 decay = DAP_PLATE4_COEFFICIENT(decay), diffusion1 = -DAP_PLATE4_COEFFICIENT(diffusion1);
  const dap_f32x4 diffusion2 = DAP_PLATE4_COEFFICIENT(diffusion2), excursion = DAP_PLATE4_COEFFICIENT(excursion);
#undef DAP_PLATE4_COEFFICIENT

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

  dap_f32x4 into[2] = { y + decay * dap_plate4_at(&p->d2[1], n - p->d2[1].len),
                        y + decay * dap_plate4_at(&p->d2[0], n - p->d2[0].len) };
  for (int h = 0; h < 2; h++) {
    dap_f32x4 delay = (float)p->mod[h].len + excursion * dap_lib4_load(lfo[h]);
    dap_f32x4 a = dap_plate4_allpass_mod(&p->mod[h], n, into[h], diffusion1, delay);
    dap_plate4_put(&p->d1[h], n, a);
    float d[4];
    dap_lib4_store(d, dap_plate4_at(&p->d1[h], n - p->d1[h].len));
    for (int k = 0; k < 4; k++)
      d[k] = p->damp_state[h] =
          dap_flush(p->damp_state[h] + (d[k] - p->damp_state[h]) * (g ? g->damping[k] : p->damping));
    a = dap_plate4_allpass(&p->ap2[h], n, dap_lib4_load(d) * decay, diffusion2);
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

/* dap_plate_process while a glide or the predelay's crossfade runs: each sample's coefficients and mix from the
   glides, the ticks as at rest. Not inlined: it runs only while something moves. */
static inline __attribute__((noinline)) void dap_plate_process_gliding(dap_plate *s, const float *in, float *left,
                                                                      float *right, uint32_t n) {
  uint32_t i = 0;
#ifdef __wasm_simd128__
  if (dap_plate4_fits(s))
    for (; i + 4u <= n; i += 4u) {
      float x[4], l[4], r[4], mix[4];
      dap_plate4_glide g;
      for (int k = 0; k < 4; k++) { /* the per-sample steps of the scalar loop below, in its order */
        dap_plate_glide(s);
        mix[k] = dap_smooth2_next(&s->smooth_mix);
        dap_plate4_glide_lane(&g, k, s);
        dap_plate_fade_step(s);
      }
      dap_lib4_store(x, dap_lib4_load(in + i));
      dap_plate4_ticks(s, x, l, r, &g);
      for (uint32_t k = 0; k < 4u; k++) {
        left[i + k] = mix[k] == 1.0f ? l[k] : dap_plate_mix(l[k], x[k], mix[k]);
        right[i + k] = mix[k] == 1.0f ? r[k] : dap_plate_mix(r[k], x[k], mix[k]);
      }
    }
#endif
  for (; i < n; i++) {
    float x = in[i], l, r;
    dap_plate_glide(s);
    float mix = dap_smooth2_next(&s->smooth_mix);
    dap_plate_tick(s, x, &l, &r);
    dap_plate_fade_step(s);
    left[i] = mix == 1.0f ? l : dap_plate_mix(l, x, mix);
    right[i] = mix == 1.0f ? r : dap_plate_mix(r, x, mix);
  }
}

/* A local copy keeps the state out of reach of the output stores, so it can stay in registers. Below mix 1 each group
   or sample keeps its input before the ticks write, so in may equal left. */
DAP_INLINE void dap_plate_process(dap_plate *p, const float *in, float *left, float *right, uint32_t n) {
  if (p->fresh) { /* the first samples since init or a reset: later parameters glide */
    p->fresh = 0;
    for (int k = 0; k < 7; k++) dap_smooth2_next(&p->smooth_decay[k]); /* at rest: the value, no longer fresh */
    dap_smooth2 *glides[4] = {&p->smooth_damping, &p->smooth_bandwidth, &p->smooth_excursion, &p->smooth_mix};
    for (int k = 0; k < 4; k++) dap_smooth2_next(glides[k]);
  }
  if (dap_plate_gliding(p)) {
    dap_plate s = *p;
    dap_plate_process_gliding(&s, in, left, right, n);
    *p = s;
    return;
  }
  dap_plate s;
  __builtin_memcpy(&s, p, DAP_PLATE_HOT);
  const float mix = s.mix;
  uint32_t i = 0;
#ifdef __wasm_simd128__
  if (dap_plate4_fits(&s))
    for (; i + 4u <= n; i += 4u) {
      dap_f32x4 x = dap_lib4_load(in + i);
      dap_plate4_ticks(&s, in + i, left + i, right + i, NULL);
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
  __builtin_memcpy(p, &s, DAP_PLATE_HOT);
}

#endif
