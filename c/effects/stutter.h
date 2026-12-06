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

   Pitch and reverse: repeat r >= 1 plays its slice at the rate 2^(T_r / 12), T_r = T_(r-1) + pitch semitones with
   T_0 = 0 (the first pass is the input), limited to +-48 semitones, and backwards while reverse is on. Its sample k
   reads the slice at position k rate, or (S - 1 - k) rate backwards: the forward repeat's samples in reverse order,
   so reverse turns the direction only, not which part of the slice is heard, and the symmetric window stays as it
   is. Between recorded samples the read is the 4-point, 3rd-order Hermite interpolation of c/dap.h (dap_hermite), the
   slice's first and last samples repeated beyond its ends; at rate 1 forwards a repeat reads whole samples as
   before, and so does every position that falls on a whole sample (rates 2, 4, ... and rate 1 backwards). A repeat
   sped up sounds no longer than its slice lasts at its rate, S = min(round(gate L), floor((L - 1) / rate) + 1), so
   its fade-out falls on audio of the slice; slowed down it plays the first (S - 1) rate samples of it.
   Why the transposition accumulates per repeat rather than being r times the current pitch: a change of pitch while
   the stutter runs changes the step to the next repeat, not the whole ladder (with r pitch, turning pitch from 1 to
   2 at repeat 10 would jump the next repeat by 12 semitones), and pitch 0 holds the transposition reached, the rise
   and hold of a build-up. Why +-48 semitones: rates 1/16 to 16; at 16 a 1/16 note at 128 bpm (5,625 samples) lasts
   352 samples, and without a limit the rate would grow without bound. Why resampling, which moves pitch and speed
   together like tape, rather than a shift that keeps the length: that is the sound of the rising stutter, it costs
   a few operations per sample, and it adds no latency, where a phase vocoder (pitch_shifter) adds 2,047 samples.
   The read has no anti-aliasing filter. VERIFIED (2026-12-06; a sine at 0.5 through a 6 s slice, 1/2 at 20 bpm,
   read in the middle of repeat 1; 65,536-point Blackman-Harris spectrum, power outside 8 bins around the moved sine
   over its power): -88.7 to -91.5 dB for 999.8 Hz, -48.9 to -53.6 dB for 5000.2 Hz, -23.5 to -24.2 dB for 12000.2
   Hz at pitches -24, -12, -7, -5, -1, +1, +5 and +7, forwards and backwards alike; -100 dB or less for 999.8 and
   5000.2 Hz at pitch 0 and +12 (whole samples). Sped up, content above fs / (2 rate) also folds back. Rejected: a
   windowed-sinc kernel stretched by the rate would hold images and aliasing near -80 dB, at 16 or more taps per
   sample and the rate times that sped up; tape_stop and delay_line read with the same Hermite interpolation. Cost
   (scripts/ab.mjs, 30 to 40 rounds, stereo, Node 26.13.1 and Bun 1.4.3, ns per sample): inactive 0.29 -> 0.30 and
   0.36 -> 0.33, active at the defaults 0.61 -> 0.58 and 0.62 -> 0.63 (identical output; noise-level timings), a
   pitched stutter (pitch -0.01, every repeat interpolated) 2.39 and 2.27 against 0.53 and 0.62 unpitched.

   Parameter timing: bpm and division are read when a slice starts; gate, fade (for E), decay, pitch and reverse at
   the start of each repeat; fade (for X) when a transition starts from steady playback. None glides: each takes
   effect at a repeat's start, under its fades. VERIFIED (2026-12-06, the click probe of tests/click.ts with its
   window widened to 12,000 samples, two repeats of 1/16 at 128 bpm, active from the start): jumps to 25% and 75%
   of bpm, gate, decay, fade and pitch, and reverse on, score 0.26 to 1.00, no more than the loop's own seams.

   Inactive is a copy of the input (bit for bit). Buffer: ceil(6 s * fs) floats per channel, the longest slice (a 1/2
   note at 20 bpm, two beats of 3 s; 1.1 MiB at 48 kHz). A reset ends the stutter (and starts a new slice if `active`
   is on, as a fresh instance does); the buffer is not cleared, because a repeat reads only what its own first pass
   recorded. No latency.

   Parameters: active (0 off, 1 on; a switch), bpm (20 to 999), division (0 to 8: 1/2, 1/4, 1/8, 1/16, 1/32, 1/64,
   1/8T, 1/16T, 1/32T), gate (0.1 to 1), decay (dB per repeat, 0 to 12), fade (s, 0.0005 to 0.02), pitch (semitones
   per repeat, -24 to 24), reverse (0 off, 1 on; values from 0.5 are on).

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
   A w^2. Dropping the fade-in of repeats fails the seam test and the model. Reverse at pitch 0 plays each repeat as
   its slice reversed, bit for bit between the fades; pitch 12 plays repeat 1 at the whole positions 2k and repeat 2
   at 4k, bit for bit, and both are silent from their S on. The model with pitch 3.5 then -7.25 then 24 and -24,
   reverse on and off, the +-48 limit and a retrigger matches within 1e-6 (r pitch instead of the running sum, or a
   +-60 limit, fails it). Pitched and reversed repeats of a 220 Hz sine keep every seam and fade within the bound
   above at the repeat's own frequency; the 999.8 and 5000.2 Hz images stay below -85 and -45 dB at pitches -7, -1
   and 5.
   VERIFIED (2026-12-06): with pitch 0 and reverse off this build renders bit for bit what 5c848f2 renders (tmp/base
   build, Object.is per sample): inactive; active at the defaults; 1/8T at 140 bpm with gate 0.6, decay 4 and fade
   0.003; 1/2 at 20 bpm; 1/64 at 44.1 kHz with gate 0.3 and fade 0.0005; on, off and retrigger with gate and decay
   events. */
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
  DAP_STUTTER_PITCH = 6,
  DAP_STUTTER_REVERSE = 7,
  DAP_STUTTER_PARAMS = 8
};
#define DAP_STUTTER_DIVISIONS 9u
#define DAP_STUTTER_MAX_SECONDS 6.0f
#define DAP_STUTTER_MAX_SHIFT 48.0f /* semitones: a repeat's transposition stays within +-4 octaves */

typedef struct {
  float sample_rate, bpm, gate, decay_db, fade, pitch;
  uint32_t division, active, reverse;
  float *buf; /* channels * capacity floats */
  uint32_t capacity, channels;
  uint32_t running, leaving, pending;
  uint32_t len, k, r;   /* slice length, position in the repeat, repeat index */
  uint32_t sound, edge; /* this repeat's sounding samples S and fade length E */
  float gain;           /* this repeat's decay gain g_r */
  float shift;          /* this repeat's transposition T_r in semitones */
  double rate;          /* its playback rate 2^(T_r / 12) */
  uint32_t backward;    /* it plays backwards */
  uint32_t direct;      /* it reads whole samples in order (rate 1, forwards): no interpolation */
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

/* Latches gate, fade, decay, pitch and reverse for repeat s->r: the transposition grows by `pitch` per repeat (from 0
   on the first pass), and a repeat sped up sounds at most as long as the slice lasts at its rate. */
DAP_INLINE void dap_stutter_repeat(dap_stutter *s) {
  uint32_t sound = (uint32_t)((double)s->gate * (double)s->len + 0.5), f = dap_stutter_fade_samples(s);
  if (s->r) {
    s->shift = dap_clamp(s->shift + s->pitch, -DAP_STUTTER_MAX_SHIFT, DAP_STUTTER_MAX_SHIFT);
    s->backward = s->reverse;
  } else {
    s->shift = 0.0f;
    s->backward = 0;
  }
  s->rate = exp2((double)s->shift / 12.0);
  s->direct = s->rate == 1.0 && !s->backward;
  if (s->rate > 1.0) { /* the last whole position that stays in the slice: k rate <= len - 1 */
    uint32_t content = (uint32_t)((double)(s->len - 1u) / s->rate) + 1u;
    if (sound > content) sound = content;
  }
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
    case DAP_STUTTER_PITCH: s->pitch = dap_clamp(value, -24.0f, 24.0f); return;
    case DAP_STUTTER_REVERSE: s->reverse = dap_clamp(value, 0.0f, 1.0f) >= 0.5f; return;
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
  s->pitch = 0.0f;
  s->reverse = 0;
  s->shift = 0.0f;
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

/* Sample k of the current repeat r >= 1 from channel buffer b: position k rate in the slice, or (S - 1 - k) rate
   backwards, between recorded samples by 4-point Hermite interpolation with the slice's ends repeated. */
DAP_INLINE float dap_stutter_read(const dap_stutter *s, const float *b, uint32_t k) {
  if (s->direct || k >= s->sound) return b[k]; /* past the sound the window is 0 */
  double p = (double)(s->backward ? s->sound - 1u - k : k) * s->rate;
  uint32_t i = (uint32_t)p, last = s->len - 1u;
  if (i > last) i = last; /* rounding at the slice's end */
  float t = (float)(p - (double)i);
  if (t == 0.0f) return b[i];
  uint32_t i0 = i ? i - 1u : 0u, i2 = i < last ? i + 1u : last, i3 = i2 < last ? i2 + 1u : last;
  return dap_hermite(b[i0], b[i], b[i2], b[i3], t);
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
    float *slice = s->buf + ch * s->capacity, *b = slice + s->k;
    float x = in[ch][i], v = s->r ? dap_stutter_read(s, slice, s->k) : (*b = x), w = v * wg;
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
      float *slice = s->buf + ch * s->capacity, *b = slice + k;
      const float *x = in[ch] + i;
      float *y = out[ch] + i, g = s->gain;
      if (!s->r)
        for (uint32_t m = 0; m < n; m++) b[m] = x[m];
      if (silent)
        for (uint32_t m = 0; m < n; m++) y[m] = 0.0f * b[m];
      else if (s->direct || !s->r)
        for (uint32_t m = 0; m < n; m++) y[m] = b[m] * g;
      else
        for (uint32_t m = 0; m < n; m++) y[m] = dap_stutter_read(s, slice, k + m) * g;
    }
    dap_stutter_advance(s, n);
    i += n;
  }
}

#endif
