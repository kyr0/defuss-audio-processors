/* Eight-band parametric equalizer, one output per input channel. The bands run in series, b1 first, each one of:
   - 1 bell, 2 low shelf, 3 high shelf: M. Vicanek's matched second-order designs (c/lib/matched_biquad.h: "Matched
     Second Order Digital Filters", 2016, and "Matched Two-Pole Digital Shelving Filters", 2025), realized as a TPT
     state-variable filter whose g and k carry the poles and whose output mix carries the zeros. The bell matches its
     analog prototype at DC and in value and slope at its center frequency, with impulse-invariant poles; the shelves
     are Butterworth shelves fitted at DC, Nyquist and two frequencies in between.
   - 4 low cut, 5 high cut: Butterworth high- or lowpass of order 2, 4, 6 or 8 (`slope` 0 to 3: 12, 24, 36 or 48 dB per
     octave) as a cascade of prewarped bilinear TPT SVF sections with the Butterworth section Qs 1/(2 cos((2i - 1) pi /
     (4N))), i = 1 to N, lowest first. Q shapes the knee: the last, most resonant section's Q is multiplied by
     Q sqrt(2), so the default Q = 1/sqrt(2) gives the Butterworth response (-3.01 dB at `frequency`), a higher Q a
     resonant peak there, a lower one a softer knee.
   - 6 notch, 7 band pass: one prewarped bilinear TPT SVF section (the RBJ cookbook responses), Q the quality, the band
     pass 0 dB at `frequency`.
   - 0 off.
   Why this design: a bilinear bell or shelf cramps toward Nyquist (a 10 kHz bell at 48 kHz comes out narrower and its
   upper skirt too steep), the matched designs follow the analog curve; and the SVF form, unlike a direct-form biquad,
   keeps its state meaningful when coefficients change, so an automated sweep stays smooth instead of zipping.

   Parameters, per band k = 1 to 8 (index 5 (k - 1) + field): b<k>Type (0 to 7, above; default 0, off), b<k>Frequency
   (Hz, 20 to 20000, clamped to 0.49 of the sample rate; defaults 50, 120, 300, 700, 1600, 3600, 8000, 15000),
   b<k>Gain (dB, -24 to 24, default 0; bells and shelves only), b<k>Q (0.1 to 18, default 1/sqrt(2); bells, cuts,
   notch and band pass; the shelves are Butterworth and ignore it), b<k>Slope (0 to 3, default 1 = 24 dB per octave;
   cuts only). Types and slopes round to the nearest integer. A change applies from the next sample on: the band's
   coefficients are recomputed and its sections keep their state, so a sweep is continuous. A section that starts
   to run (a band switched on, a steeper slope, a bell or shelf leaving 0 dB) starts from zero state. A bell or shelf
   at 0 dB gain is exactly flat and runs no section.

   Channels: up to four per f32x4 vector (stereo fills two lanes); each band's coefficients are shared by all lanes.
   The module processes in chunks of 64 frames: every active section runs through the chunk in turn, so no
   per-sample branch selects a type. With every band off (or flat) the input is copied: bit for bit. No latency.

   Accuracy contract of the matched bands against their analog prototypes, up to 0.4 fs at 44.1 and 48 kHz (tested, see
   VERIFIED): shelves within 0.1 dB for corners up to 5 kHz at any gain (0.0003 dB up to 1 kHz); bells within 0.1 dB in
   three regions: Q >= 0.707 up to 1 kHz at any gain, Q >= 2 up to 5 kHz at gains within +-12 dB, Q >= 5 up to 11 kHz at
   gains within +-12 dB; and across the whole range (f0 20 Hz to 20 kHz, Q 0.1 to 18, +-24 dB; 672 settings tested) a
   bell is never further from its prototype than the bilinear (RBJ) bell of the same setting. Outside the regions, worst
   measured errors (author's scan of the double-precision design, 2026-12-05): shelves 0.35 dB up to 20 kHz at +-24 dB;
   bells 2.8 dB at 48 kHz and 4.2 dB at 44.1 kHz, for wide bells and bells near the top at +-24 dB, where the analog
   bell still rises or falls above Nyquist, which this second-order fit (DC, value and slope at the center) does not
   follow. On the same kind of grid (3,240 settings per rate) the RBJ bell errs by up to 11.3 and 13.5 dB, and on 6,000
   settings per rate the matched bell was never the further off of the two.
   VERIFIED: per tests/effects/nonfinite.test.ts, one NaN and one infinite input sample leave the output finite again
   from the next process block on, at the clean render's level (fix of the 2026-12-05 review).
   VERIFIED: tests/effects/parametric_eq.test.ts checks: every band off, and bells and shelves at 0 dB, pass the input
   bit for bit (-0 included); the module's impulse responses for 11 bells and shelves at 44.1 and 48 kHz equal the
   matched biquads, computed independently in double from the papers' own equations, within 2e-6 of their peak; those
   biquads meet the analog prototypes within 0.1 dB up to 0.4 fs on the regions above (shelves: 0.0003 dB up to 1 kHz)
   and are never further off than the RBJ bell on a grid of 672 settings; end to end, the module's magnitude meets the
   analog bell and shelves within 0.1 dB for five settings; the cuts meet the bilinear Butterworth magnitude within
   0.01 dB down to -80 dB, -3.01 dB at the corner, and drop 11.3, 23.9, 36.1 and 48.2 dB over the warped octave from
   1.5 to 3 times the corner; the resonant cut, notch and band pass meet their RBJ responses within 0.01 dB; two bands
   multiply their responses; six channels give what each gives alone, bit for bit; and a bell swept from 200 Hz to
   10 kHz in 480 steps never moves the output by more than the boosted input's own largest step. */
#ifndef DAP_PARAMETRIC_EQ_H
#define DAP_PARAMETRIC_EQ_H

#include "../lib/matched_biquad.h"

enum {
  DAP_PARAMETRIC_EQ_BANDS = 8,
  DAP_PARAMETRIC_EQ_FIELDS = 5,
  DAP_PARAMETRIC_EQ_PARAMS = DAP_PARAMETRIC_EQ_BANDS * DAP_PARAMETRIC_EQ_FIELDS
};
enum { DAP_PARAMETRIC_EQ_TYPE, DAP_PARAMETRIC_EQ_FREQUENCY, DAP_PARAMETRIC_EQ_GAIN, DAP_PARAMETRIC_EQ_Q, DAP_PARAMETRIC_EQ_SLOPE };
enum {
  DAP_PARAMETRIC_EQ_OFF,
  DAP_PARAMETRIC_EQ_BELL,
  DAP_PARAMETRIC_EQ_LOW_SHELF,
  DAP_PARAMETRIC_EQ_HIGH_SHELF,
  DAP_PARAMETRIC_EQ_LOW_CUT,
  DAP_PARAMETRIC_EQ_HIGH_CUT,
  DAP_PARAMETRIC_EQ_NOTCH,
  DAP_PARAMETRIC_EQ_BAND_PASS
};
#define DAP_PARAMETRIC_EQ_SECTIONS 4u
#define DAP_PARAMETRIC_EQ_CHUNK 64u

typedef struct {
  uint32_t type, slope, sections; /* sections: how many of coef[] run */
  float frequency, gain_db, q;
  dap_svf_coefs coef[DAP_PARAMETRIC_EQ_SECTIONS];
} dap_parametric_eq_band;

typedef struct {
  float sample_rate;
  uint32_t groups; /* f32x4 vectors per frame: ceil(channels / 4) */
  dap_parametric_eq_band band[DAP_PARAMETRIC_EQ_BANDS];
  dap_svf4 *state; /* [group][band][section] */
} dap_parametric_eq;

/* Bytes of caller memory, 16-byte aligned, for `channels` channels. */
DAP_INLINE size_t dap_parametric_eq_bytes(uint32_t channels) {
  return (size_t)((channels + 3u) / 4u) * DAP_PARAMETRIC_EQ_BANDS * DAP_PARAMETRIC_EQ_SECTIONS * sizeof(dap_svf4);
}

DAP_INLINE dap_svf4 *dap_parametric_eq_state(dap_parametric_eq *eq, uint32_t group, uint32_t band) {
  return eq->state + (group * DAP_PARAMETRIC_EQ_BANDS + band) * DAP_PARAMETRIC_EQ_SECTIONS;
}

DAP_INLINE void dap_parametric_eq_update(dap_parametric_eq *eq, uint32_t b) {
  dap_parametric_eq_band *p = &eq->band[b];
  double w0 = 2.0 * DAP_PI * (double)p->frequency / (double)eq->sample_rate, g = tan(0.5 * w0);
  double gain = exp((double)p->gain_db * (2.302585092994045684 / 20.0));
  dap_matched_biquad c;
  uint32_t n = 1;
  switch (p->type) {
    case DAP_PARAMETRIC_EQ_BELL:
    case DAP_PARAMETRIC_EQ_LOW_SHELF:
    case DAP_PARAMETRIC_EQ_HIGH_SHELF:
      if (p->gain_db == 0.0f) {
        n = 0;
        break;
      }
      if (p->type == DAP_PARAMETRIC_EQ_BELL) dap_matched_bell(&c, w0, p->q, gain);
      else dap_matched_shelf(&c, w0, gain, p->type == DAP_PARAMETRIC_EQ_LOW_SHELF);
      dap_matched_to_svf(&p->coef[0], &c);
      break;
    case DAP_PARAMETRIC_EQ_LOW_CUT:
    case DAP_PARAMETRIC_EQ_HIGH_CUT:
      n = p->slope + 1;
      for (uint32_t i = 0; i < n; i++) {
        double q = 0.5 / cos((double)(2 * i + 1) * DAP_PI / (double)(4 * n));
        if (i == n - 1) q *= (double)p->q * 1.41421356237309504880;
        if (p->type == DAP_PARAMETRIC_EQ_LOW_CUT) dap_svf_highpass(&p->coef[i], g, 1.0 / q);
        else dap_svf_lowpass(&p->coef[i], g, 1.0 / q);
      }
      break;
    case DAP_PARAMETRIC_EQ_NOTCH: dap_svf_notch(&p->coef[0], g, 1.0 / p->q); break;
    case DAP_PARAMETRIC_EQ_BAND_PASS: dap_svf_bandpass(&p->coef[0], g, 1.0 / p->q); break;
    default: n = 0; break;
  }
  for (uint32_t grp = 0; grp < eq->groups; grp++) /* sections that start to run start from zero */
    for (uint32_t s = p->sections; s < n; s++) dap_parametric_eq_state(eq, grp, b)[s] = (dap_svf4){ 0 };
  p->sections = n;
}

DAP_INLINE void dap_parametric_eq_set(dap_parametric_eq *eq, uint32_t param, float value) {
  if (param >= DAP_PARAMETRIC_EQ_PARAMS) return;
  uint32_t b = param / DAP_PARAMETRIC_EQ_FIELDS;
  dap_parametric_eq_band *p = &eq->band[b];
  switch (param % DAP_PARAMETRIC_EQ_FIELDS) {
    case DAP_PARAMETRIC_EQ_TYPE: p->type = (uint32_t)dap_clamp(value + 0.5f, 0.0f, (float)DAP_PARAMETRIC_EQ_BAND_PASS); break;
    case DAP_PARAMETRIC_EQ_FREQUENCY: p->frequency = dap_hz(value, 20.0f, 20000.0f, eq->sample_rate); break;
    case DAP_PARAMETRIC_EQ_GAIN: p->gain_db = dap_clamp(value, -24.0f, 24.0f); break;
    case DAP_PARAMETRIC_EQ_Q: p->q = dap_clamp(value, 0.1f, 18.0f); break;
    default: p->slope = (uint32_t)dap_clamp(value + 0.5f, 0.0f, 3.0f); break;
  }
  dap_parametric_eq_update(eq, b);
}

DAP_INLINE void dap_parametric_eq_reset(dap_parametric_eq *eq) {
  uint32_t n = eq->groups * DAP_PARAMETRIC_EQ_BANDS * DAP_PARAMETRIC_EQ_SECTIONS;
  for (uint32_t i = 0; i < n; i++) eq->state[i] = (dap_svf4){ 0 };
}

/* memory: dap_parametric_eq_bytes(channels) bytes, 16-byte aligned. */
DAP_INLINE void dap_parametric_eq_init(dap_parametric_eq *eq, float sample_rate, uint32_t channels, void *memory) {
  static const float frequencies[DAP_PARAMETRIC_EQ_BANDS] = { 50, 120, 300, 700, 1600, 3600, 8000, 15000 };
  eq->sample_rate = sample_rate;
  eq->groups = (channels + 3u) / 4u;
  eq->state = (dap_svf4 *)memory;
  dap_parametric_eq_reset(eq);
  for (uint32_t b = 0; b < DAP_PARAMETRIC_EQ_BANDS; b++) {
    dap_parametric_eq_band *p = &eq->band[b];
    p->type = DAP_PARAMETRIC_EQ_OFF;
    p->sections = 0;
    p->frequency = dap_hz(frequencies[b], 20.0f, 20000.0f, sample_rate);
    p->gain_db = 0.0f;
    p->q = 0.70710678f;
    p->slope = 1;
    dap_parametric_eq_update(eq, b);
  }
}

/* in[c] and out[c] for c < channels (the count given to init); out may alias in. */
DAP_INLINE void dap_parametric_eq_process(dap_parametric_eq *eq, const float *const *in, float *const *out,
                                          uint32_t channels, uint32_t frames) {
  uint32_t active = 0;
  for (uint32_t b = 0; b < DAP_PARAMETRIC_EQ_BANDS; b++) active += eq->band[b].sections;
  if (!active) {
    for (uint32_t c = 0; c < channels; c++)
      if (out[c] != in[c])
        for (uint32_t i = 0; i < frames; i++) out[c][i] = in[c][i];
    return;
  }
  for (uint32_t grp = 0; grp < eq->groups; grp++) {
    uint32_t c0 = 4 * grp, lanes = channels - c0 < 4 ? channels - c0 : 4;
    for (uint32_t start = 0; start < frames; start += DAP_PARAMETRIC_EQ_CHUNK) {
      uint32_t n = frames - start < DAP_PARAMETRIC_EQ_CHUNK ? frames - start : DAP_PARAMETRIC_EQ_CHUNK;
      dap_v4 buf[DAP_PARAMETRIC_EQ_CHUNK];
      for (uint32_t i = 0; i < n; i++) {
        dap_v4 v = { 0.0f, 0.0f, 0.0f, 0.0f };
        for (uint32_t l = 0; l < lanes; l++) v[l] = in[c0 + l][start + i];
        buf[i] = v;
      }
      for (uint32_t b = 0; b < DAP_PARAMETRIC_EQ_BANDS; b++) {
        dap_svf4 *st = dap_parametric_eq_state(eq, grp, b);
        for (uint32_t s = 0; s < eq->band[b].sections; s++) dap_svf4_run(&st[s], &eq->band[b].coef[s], buf, n);
      }
      for (uint32_t l = 0; l < lanes; l++)
        for (uint32_t i = 0; i < n; i++) out[c0 + l][start + i] = buf[i][l];
    }
  }
}

#endif
