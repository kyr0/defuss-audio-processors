/* Stutter (beat repeat): when `active` turns on at frame n0, the slice [n0, n0 + L) of the input is recorded while
   it plays through, then repeats until `active` turns off. All channels share one state (linked), one output per
   input.

   Slice length L = round(fs * 60 / bpm * beats) samples, clamped to [1, buffer], with beats 2, 1, 1/2, 1/4, 1/8,
   1/16 for the divisions 1/2 to 1/64 (a quarter note is one beat) and 1/3, 1/6, 1/12 for the triplets 1/8T, 1/16T,
   1/32T. Repeat r (r = 0 is the first pass, the input itself) covers [n0 + rL, n0 + (r + 1)L), so repeats start at
   sample-exact periods of L; the rounding drifts from the tempo grid by at most half a sample per repeat.

   Each repeat sounds its first S = max(1, round(gate * L)) samples and is silent for the rest. Its edges are
   raised-cosine fades of E = min(F, floor(S / 2)) samples, F = max(1, round(fade * fs)), with h(v) = (1 - cos(pi v))
   / 2: the window at position k of a repeat is h((k + 0.5) / E) for k < E (repeats r >= 1 only: the first pass is the
   live input and starts without a fade), 1 up to S - E, h((S - k - 0.5) / E) for S - E <= k < S, and 0 from S on.
   A fade-in and the mirrored fade-out sum to 1. At gate 1 every seam fades out to 0 and in again, so the loop has no
   step whatever the slice's ends hold. The wet signal is s = v * w(k) * g_r, where v is the input on the first pass
   (recorded into the buffer) and the recorded slice on later ones, and g_r = 10^(-decay * r / 20). Why fades to 0
   rather than a crossfade across the seam: a crossfade needs the samples after the slice, which the first pass has
   not recorded when a repeat must start, and the dip of 2 * E samples per repeat is the beat repeat's usual gap.

   Entering and leaving crossfade by c = h(j / X), X = F samples: the output is x + c (s - x), where j counts up by
   one per sample from 0 after `active` turns on and down from X after it turns off, so the output is s from X - 1
   samples after the start and the input again (bit for bit) from X - 1 samples after the end, while the repeats
   play on during the fade. While c = 1 the output is s itself, so a repeat at gate 1 and decay 0 equals its slice bit
   for bit between its fades, and the first pass equals the input up to its fade-out. Turning `active` off during
   the entering fade reverses it from where it is; turning it on during the leaving fade starts the new slice when
   that fade ends (at most X samples late), because the new first pass plays the input while the old slice fades out.

   Parameter timing: bpm and division are read when a slice starts; gate, fade (for E) and decay at the start of each
   repeat; fade (for X) when a transition starts from steady playback. Inactive is a copy of the input (bit for bit).
   Buffer: ceil(6 s * fs) floats per channel, the longest slice (a 1/2 note at 20 bpm, two beats of 3 s; 1.1 MiB at
   48 kHz). A reset ends the stutter (and starts a new slice if `active` is on, as a fresh instance does); the buffer
   is not cleared, because a repeat reads only what its own first pass recorded. No latency.

   Parameters: active (0 off, 1 on; a switch), bpm (20 to 999), division (0 to 8: 1/2, 1/4, 1/8, 1/16, 1/32, 1/64,
   1/8T, 1/16T, 1/32T), gate (0.1 to 1), decay (dB per repeat, 0 to 12), fade (s, 0.0005 to 0.02).

   VERIFIED: per tests/effects/stutter.test.ts, inactive passes noise bit for bit, and so do on and off at the same
   frame (before the fix of 2026-12-05 that case wrapped the fade counter and stuttered for 2^32 samples). At gate 1 and decay 0 the first
   pass equals the input up to its fade-out and every repeat equals its slice bit for bit between its fades, at the
   periods L of 1/16 at 128 bpm (5,625 samples), 1/8T at 120 bpm (8,000) and 1/2 at 20 bpm (288,000); the input
   passes bit for bit from X - 1 samples after `active` turns off, not one sample earlier. A double-precision model
   of this header matches two channels within 1e-6 through a 1/16T slice at 140 bpm, gate 0.6 then 0.25, decay 4 dB
   (repeat 2 is 8 dB down), a fade change, a retrigger during the leaving fade (the input then passes until the new
   slice's fade-out) and short on-off pulses. On a 220 Hz sine whose slice ends differ by more than 0.6 of the
   amplitude, the second difference (the click measure of e2e/docs.ts) at every seam stays below the bound for a
   raised-cosine-windowed sine, A (w^2 + pi w / E + pi^2 / (2 E^2)), and at the off switch below twice that plus
   A w^2. Dropping the fade-in of repeats fails the seam test and the model. */
#ifndef DAP_STUTTER_H
#define DAP_STUTTER_H

#include "../dap.h"

enum {
  DAP_STUTTER_ACTIVE = 0,
  DAP_STUTTER_BPM = 1,
  DAP_STUTTER_DIVISION = 2,
  DAP_STUTTER_GATE = 3,
  DAP_STUTTER_DECAY = 4,
  DAP_STUTTER_FADE = 5,
  DAP_STUTTER_PARAMS = 6
};
#define DAP_STUTTER_DIVISIONS 9u
#define DAP_STUTTER_MAX_SECONDS 6.0f

typedef struct {
  float sample_rate, bpm, gate, decay_db, fade;
  uint32_t division, active;
  float *buf; /* channels * capacity floats */
  uint32_t capacity, channels;
  uint32_t running, leaving, pending;
  uint32_t len, k, r;   /* slice length, position in the repeat, repeat index */
  uint32_t sound, edge; /* this repeat's sounding samples S and fade length E */
  float gain;           /* this repeat's decay gain g_r */
  uint32_t xf, j;       /* crossfade length X and position j in [0, X] */
} dap_stutter;

/* Floats per channel of the buffer. */
DAP_INLINE uint32_t dap_stutter_capacity(float sample_rate) {
  return (uint32_t)ceil((double)DAP_STUTTER_MAX_SECONDS * (double)sample_rate);
}

/* h(v) = (1 - cos(pi v)) / 2. */
DAP_INLINE float dap_stutter_h(double v) { return (float)(0.5 - 0.5 * cos(DAP_PI * v)); }

DAP_INLINE uint32_t dap_stutter_fade_samples(const dap_stutter *s) {
  uint32_t f = (uint32_t)((double)s->fade * (double)s->sample_rate + 0.5);
  return f ? f : 1u;
}

/* Latches gate, fade and decay for repeat s->r. */
DAP_INLINE void dap_stutter_repeat(dap_stutter *s) {
  uint32_t sound = (uint32_t)((double)s->gate * (double)s->len + 0.5), f = dap_stutter_fade_samples(s);
  s->sound = sound ? sound : 1u;
  s->edge = f < s->sound / 2u ? f : s->sound / 2u;
  s->gain = dap_flush((float)exp(-(double)s->decay_db * (double)s->r * (2.302585092994045684 / 20.0)));
}

DAP_INLINE void dap_stutter_begin(dap_stutter *s) {
  static const float beats[DAP_STUTTER_DIVISIONS] = {2.0f, 1.0f, 0.5f, 0.25f, 0.125f, 0.0625f,
                                                     1.0f / 3.0f, 1.0f / 6.0f, 1.0f / 12.0f};
  double len = (double)s->sample_rate * 60.0 / (double)s->bpm * (double)beats[s->division] + 0.5;
  s->len = len < 1.0 ? 1u : len > (double)s->capacity ? s->capacity : (uint32_t)len;
  s->running = 1;
  s->leaving = s->pending = 0;
  s->k = s->r = s->j = 0;
  s->xf = dap_stutter_fade_samples(s);
  dap_stutter_repeat(s);
}

DAP_INLINE void dap_stutter_set(dap_stutter *s, uint32_t param, float value) {
  switch (param) {
    case DAP_STUTTER_ACTIVE: {
      uint32_t on = dap_clamp(value, 0.0f, 1.0f) >= 0.5f;
      if (on == s->active) return;
      s->active = on;
      if (on) {
        if (!s->running) dap_stutter_begin(s);
        else s->pending = 1; /* leaving: start when the fade ends */
      } else {
        s->pending = 0;
        if (s->running && !s->leaving) {
          /* Nothing faded in yet (on and off before a sample): the output is still the input, so end at once.
             Leaving with j = 0 would wrap j below zero and run for 2^32 samples. */
          if (!s->j) {
            s->running = 0;
            return;
          }
          s->leaving = 1;
          if (s->j == s->xf) s->xf = s->j = dap_stutter_fade_samples(s);
        }
      }
      return;
    }
    case DAP_STUTTER_BPM: s->bpm = dap_clamp(value, 20.0f, 999.0f); return;
    case DAP_STUTTER_DIVISION:
      s->division = (uint32_t)(dap_clamp(value, 0.0f, (float)(DAP_STUTTER_DIVISIONS - 1u)) + 0.5f);
      return;
    case DAP_STUTTER_GATE: s->gate = dap_clamp(value, 0.1f, 1.0f); return;
    case DAP_STUTTER_DECAY: s->decay_db = dap_clamp(value, 0.0f, 12.0f); return;
    case DAP_STUTTER_FADE: s->fade = dap_clamp(value, 0.0005f, 0.02f); return;
    default: return;
  }
}

DAP_INLINE void dap_stutter_reset(dap_stutter *s) {
  s->running = s->leaving = s->pending = 0;
  if (s->active) dap_stutter_begin(s);
}

/* buf holds channels * dap_stutter_capacity(sample_rate) floats. */
DAP_INLINE void dap_stutter_init(dap_stutter *s, float sample_rate, float *buf, uint32_t channels) {
  s->sample_rate = sample_rate;
  s->buf = buf;
  s->capacity = dap_stutter_capacity(sample_rate);
  s->channels = channels;
  s->active = 0;
  s->bpm = 128.0f;
  s->division = 3;
  s->gate = 1.0f;
  s->decay_db = 0.0f;
  s->fade = 0.002f;
  s->len = s->k = s->r = s->j = s->xf = 0;
  dap_stutter_reset(s);
}

/* The window at position k of the current repeat. */
DAP_INLINE float dap_stutter_window(const dap_stutter *s) {
  uint32_t k = s->k, e = s->edge;
  if (s->r && k < e) return dap_stutter_h(((double)k + 0.5) / (double)e);
  if (k < s->sound - e) return 1.0f;
  if (k < s->sound) return dap_stutter_h(((double)(s->sound - k) - 0.5) / (double)e);
  return 0.0f;
}

/* Moves to the next sample: position, repeat, and the end of a leaving fade. */
DAP_INLINE void dap_stutter_advance(dap_stutter *s, uint32_t n) {
  s->k += n;
  if (s->k == s->len) {
    s->k = 0;
    s->r++;
    dap_stutter_repeat(s);
  }
}

/* One sample of a transition or a fade, frame i. */
DAP_INLINE void dap_stutter_tick(dap_stutter *s, const float *const *in, float *const *out, uint32_t i) {
  if (s->leaving) s->j--;
  else if (s->j < s->xf) s->j++;
  int steady = !s->leaving && s->j == s->xf;
  float c = dap_stutter_h((double)s->j / (double)s->xf);
  float wg = dap_stutter_window(s) * s->gain;
  for (uint32_t ch = 0; ch < s->channels; ch++) {
    float *b = s->buf + ch * s->capacity + s->k;
    float x = in[ch][i], v = s->r ? *b : (*b = x), w = v * wg;
    out[ch][i] = steady ? w : x + c * (w - x);
  }
  dap_stutter_advance(s, 1);
  if (s->leaving && !s->j) {
    s->running = s->leaving = 0;
    if (s->pending) dap_stutter_begin(s);
  }
}

/* in[c] and out[c] for c < channels (the channels given to init); out may alias in. */
DAP_INLINE void dap_stutter_process(dap_stutter *s, const float *const *in, float *const *out, uint32_t frames) {
  uint32_t chs = s->channels;
  for (uint32_t i = 0; i < frames;) {
    if (!s->running) {
      for (uint32_t ch = 0; ch < chs; ch++)
        if (out[ch] != in[ch])
          for (uint32_t m = i; m < frames; m++) out[ch][m] = in[ch][m];
      return;
    }
    /* Steady playback in a flat or silent region: a whole run at once. */
    uint32_t k = s->k, lo = s->r ? s->edge : 0u, flat = s->sound - s->edge, n = 0;
    int silent = 0;
    if (!s->leaving && s->j == s->xf) {
      if (k >= lo && k < flat) n = flat - k;
      else if (k >= s->sound) n = s->len - k, silent = 1;
    }
    if (!n) {
      dap_stutter_tick(s, in, out, i++);
      continue;
    }
    if (n > frames - i) n = frames - i;
    for (uint32_t ch = 0; ch < chs; ch++) {
      float *b = s->buf + ch * s->capacity + k;
      const float *x = in[ch] + i;
      float *y = out[ch] + i, g = s->gain;
      if (!s->r)
        for (uint32_t m = 0; m < n; m++) b[m] = x[m];
      if (silent)
        for (uint32_t m = 0; m < n; m++) y[m] = 0.0f * b[m];
      else
        for (uint32_t m = 0; m < n; m++) y[m] = b[m] * g;
    }
    dap_stutter_advance(s, n);
    i += n;
  }
}

#endif
