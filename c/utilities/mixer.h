/* Mixer: eight input slots summed at unity into one stereo output, with a mono mode whose stereo-to-mono downmix keeps
   the low end where the two channels cancel (requested 2026-12-07: "It just adds both input signals. No additional
   logic ... The Stereo -> Mono algo should use the best known pareto algorithm that reduces low frequency band phase
   issues").

   Slots. Sixteen inputs in pairs: slot k (1 to 8) reads channels 2k - 2 and 2k - 1 when in<k> is stereo, channel 2k - 2
   alone when it is mono, nothing when it is off. Two outputs. Nothing is normalized:
     stereo output: left = sum of the stereo slots' lefts + sum of the mono slots, right likewise with the rights;
     mono output:   both channels = sum of the mono slots + sum of the stereo slots' downmixes D (below).
   mode auto (0) gives mono output when no slot is stereo (every used slot mono, or none used) and stereo otherwise;
   mono (1) and stereo (2) force it. So a mono slot is doubled onto both channels of a stereo output, and a stereo slot
   is downmixed in a mono one. Defaults: auto, in1 stereo, in2 to in8 off: the module passes slot 1 through, bit for
   bit. A value rounds to the nearest choice (1.4 mono, 1.6 stereo); NaN keeps the last one.

   Downmix of one stereo slot, no latency:
     D = (L + R) / 2 + (cL LP(L) + cR LP(R)) / 2,
   LP the bilinear first-order lowpass at 200 Hz, LP = (1 + A) / 2 with A = (a + z^-1) / (1 + a z^-1) the first-order
   allpass whose phase is 0 at DC and -90 degrees at 200 Hz. The coefficients are 0 (no flip), or one of them -2: that
   channel then reaches D through 1 - 2 LP = -A, an allpass that inverts the polarity at DC, turns it by
   180 - 2 atan(f / 200 Hz) degrees (149 at 55 Hz, 127 at 100 Hz, 90 at 200 Hz) and leaves high frequencies as they are.
   The choice among no flip, right flipped and left flipped is the one that gives D the most energy: flipping the right
   adds -E[L LP(R)] to E[D^2] (for steady signals, because Re LP = |LP|^2 for this lowpass), flipping the left
   -E[R LP(L)]. Both are one-pole averages with a 50 ms time constant. A flip replaces the current choice when it adds
   more than 0.3 times the low band's power (E[LP(L)^2] + E[LP(R)^2]) / 2 beyond what the current choice adds, and a
   flip ends when it costs more than that. The coefficients glide to a new choice with c/lib/smooth.h's two-stage glide
   (10 ms).
   Three properties follow from the first-order lowpass, and they are why it is first order:
   - while nothing is flipped, D is (L + R) / 2 exactly: L = R = x gives x bit for bit, and a stereo slot in mono mode
     stays in phase with the same signal in a mono slot;
   - the flipped channel passes an allpass, so content in one channel only, and channels that share nothing
     (decorrelated noise, wide reverb), keep the level (L + R) / 2 gives them whichever choice is made;
   - content both channels share in anti-phase comes back as LP(L): -0.32 dB at 55 Hz, -0.97 dB at 100 Hz.
   A higher-order lowpass breaks the second property (1 - 2 LP is no longer an allpass: with the fourth-order
   Linkwitz-Riley lowpass it rises to +6 dB at the corner) and lags more (LR4 at 200 Hz lags 46 degrees at 55 Hz, so its
   flip turns 105 degrees instead of 149). The Linkwitz-Riley split proper (low + high = an allpass) avoids the rise but
   puts that allpass on every mono output: L = R = x then gives AP(x), whose low and high bands are each -1/2 at the
   crossover, and AP(x) added to the same x in a mono slot cancels there completely.
   Limits, by the equations: one choice serves the whole low band, so content shared in phase loses its low end while
   a flip is on, (1 - A) / 2 being a first-order highpass at 200 Hz (-10.8 dB at 60 Hz): when a centered kick and an
   anti-phase bass share one slot, the louder low end wins. A 90 degree offset can only be turned to 59 (-1.22 dB at
   55 Hz). Delays between the channels (spaced microphones) keep the comb (L + R) / 2 gives them.

   Research (2026-12-07). Candidates, each run in double precision on 48 kHz test signals, level in dB against the
   ideal: the source itself for shared content at any phase offset, (L + R) / 2's level for decorrelated content:
     level (dB)                         (L+R)/2   LR4 polarity   STFT align   STFT align+energy   this downmix
     L = R = x                          exact     exact          2.3e-14      2.3e-14             exact
     anti-phase bass (30-120 Hz)        -inf      -0.13          0.00         0.00                -0.44
     55 Hz at 90 / -90 degrees          -3.01     -3.01          0.00         0.00                -1.22 / -1.22
     55 Hz at 135 / -135 degrees        -8.34     -3.68          0.00         0.00                -0.07 / -0.07
     bass noise turned 90 degrees       -3.01     -8.71          0.00         0.00                -1.06
     wide decorrelated noise            0.00      +0.01          +0.89        +2.37               0.00
     mix (centered mids, anti-phase     -6.60     -0.08          -0.01        +0.25               -0.38
       bass, wide pad, hard-panned)     (bass gone) (+6.2 at 159 Hz) (+2.5 at 25 Hz) (+3.0 at 6.4 kHz) (-1.5 at 126 Hz)
     latency (samples)                  0         0              2048         2048                0
   (the mix row: overall, then the worst third-octave band in parentheses). "LR4 polarity" is the split the request
   proposed: the low band below a fourth-order Linkwitz-Riley lowpass at 200 Hz, flipped by the sign of its L/R
   correlation; its flip is the 105 degree turn above, which makes a 90 degree offset worse than no flip. "STFT align"
   is the phase-aligned downmix of parametric-stereo encoders and active downmixes: 2048-point frames, hop 512,
   sqrt-Hann windows, and per bin the right channel turned to the phase of the cross-spectrum L conj(R) averaged with a
   100 ms time constant (S. Samsudin et al., "A stereo to mono downmixing scheme for MPEG-4 parametric stereo encoder",
   ICASSP 2006; T. M. N. Hoang, S. Ragot, B. Kovesi, P. Scalart, "Parametric stereo extension of ITU-T G.722 based on a
   new downmixing scheme", MMSP 2010; J. Vilkamo, A. Kuntz, S. Fug, "Reduction of spectral artifacts in multichannel
   downmixing with adaptive phase alignment", JAES 62(7/8):516-526, 2014). "+energy" also scales each bin to the
   energy (|L|^2 + |R|^2) / 2, as energy-preserving downmixes do (J. Breebaart, C. Faller, "Spatial Audio Processing:
   MPEG Surround and Other Applications", Wiley 2007; A. Adami, E. Habets, J. Herre, "Down-mixing using coherence
   suppression", ICASSP 2014): it raises decorrelated and hard-panned content by 3 dB, which is a different mix, not a
   repaired one. The papers were read as abstracts and patent summaries, not in full.
   Why this downmix: it is the zero-latency point of the Pareto front. It removes the real cancellations (anti-phase and
   offsets past 90 degrees: -inf and -8.3 dB become -0.44 and -0.07 dB) and stays exact or level-neutral for everything
   else, where the STFT costs 2048 samples (42.7 ms) in every mode, because a mode switch must not jump in time, to
   win the last 1.2 dB at 90 degrees, and adds +0.9 dB to decorrelated noise. VERIFIED: the Wasm module renders the
   same table column within 0.01 dB (float against double). Decorrelated white noise over 60 s, Welch third-octave
   bands against the expectation (P_L + P_R) / 4: worst band -0.26 dB here, -0.20 dB for (L + R) / 2 (its own
   estimation spread); bass-heavy noise -0.12 against -0.20 dB.
   Onsets: an anti-phase kick that follows 1 s of in-phase 50 Hz bass loses its first 30 ms (the averages still hold
   the bass), then -1.30 dB over 30 to 100 ms and -0.23 dB after; from silence, -11.3 dB over its first 10 ms, -2.1 dB
   over 10 to 30 ms, -0.31 dB to 100 ms. A shorter average would decide sooner and flip more often on decorrelated
   noise, where a flip changes nothing but the flipped channel's low-band phase: with the 50 ms average and the 0.3
   margin, 89 flips in 30 s of white noise and 59 in bass-heavy noise (double model), and the bass-heavy noise's
   quietest 20 ms of low band, -13.2 dB, is (L + R) / 2's own; a 0.2 margin flips 171 and 157 times and dips to
   -14.1 dB.

   Switches. Every slot has two gains, as mono and as stereo, and the output a mono weight w; each glides with the
   two-stage glide (10 ms) to 0 or 1, so a switch is a crossfade: a slot fades in or out, mono to stereo crossfades
   the two readings, and a mode change crossfades left = (1 - w) L + w D per stereo slot. All modes have no latency, so
   no switch moves in time. A slot's downmix runs only while the output is or turns mono, and starts fresh (averages,
   choice and filters cleared) each time it is used again, wherever the process calls split. Initial values and those
   set right after a reset apply at once; a reset clears every downmix and ends every crossfade at its target.
   VERIFIED (tests/utilities/mixer.test.ts): jump scores (tests/click.ts' second-difference measure, against the
   module held at either setting) of 1.00 to 1.07 for slot and mode switches, 164 to 1760 for a build without the
   glides.

   Speed. VERIFIED (2026-12-07, scripts/ab.mjs's method in a copy that loads the spec from src/: interleaved rounds,
   16 of 1 s after 10 s of warm-up, Apple M5 Max, load average 4 to 6, Node 26.13.1 / Bun 1.4.3, ns per output frame
   including the engine's copy of 16 input channels): defaults 3.8 / 5.6; eight stereo slots in stereo 4.9 / 6.9;
   eight mono slots 7.4 / 7.6; one stereo slot in mono 7.7 / 8.2; eight in mono 49.1 / 40.2, against 8.4 / 8.7 for a
   build whose downmix is (L + R) / 2 alone: each downmix costs 4 to 5 ns per sample. The STFT's three 2048-point
   transforms per 512-sample hop alone took 6.4 / 6.1 ns per sample in the package's PFFFT module (fft.wasm), before
   any per-bin work.
   VERIFIED: tests/utilities/mixer.test.ts checks the defaults bit for bit, the user's example (a mono and two stereo
   slots), auto and stereo doubling mono slots, L = R = x giving x in mono mode, a one-channel source at half, the
   losses at 55 Hz (anti-phase, +-135, +-90 degrees), the module against a double model of these equations within 1e-5,
   decorrelated noise within 0.05 dB of (L + R) / 2, the switches' scores, rounding, and a reset against a fresh
   render. */
#ifndef DAP_MIXER_H
#define DAP_MIXER_H

#include "../lib/smooth.h"

enum {
  DAP_MIXER_MODE = 0, DAP_MIXER_IN1, DAP_MIXER_IN2, DAP_MIXER_IN3, DAP_MIXER_IN4, DAP_MIXER_IN5, DAP_MIXER_IN6,
  DAP_MIXER_IN7, DAP_MIXER_IN8, DAP_MIXER_PARAMS
};
enum { DAP_MIXER_AUTO = 0, DAP_MIXER_MONO_OUT = 1, DAP_MIXER_STEREO_OUT = 2 }; /* values of mode */
enum { DAP_MIXER_OFF = 0, DAP_MIXER_MONO = 1, DAP_MIXER_STEREO = 2 };         /* values of in1 to in8 */

#define DAP_MIXER_SLOTS 8u
#define DAP_MIXER_CHUNK 64u
#define DAP_MIXER_CROSSOVER 200.0f /* Hz: corner of the first-order lowpass the downmix's correction acts through */
#define DAP_MIXER_AVERAGE 0.05f    /* s: time constant of the downmix's correlation averages */
#define DAP_MIXER_MARGIN 0.3f      /* hysteresis: energy gain, relative to the low band's, that changes the choice */
#define DAP_MIXER_SNAP 1e-6f       /* gains and coefficients take their target exactly within this */

/* The downmix of one stereo slot (see above). */
typedef struct {
  float xl, yl, xr, yr;       /* first-order lowpass state of left and right */
  float elr, erl, pl, pr;     /* averages of L LP(R), R LP(L), LP(L)^2, LP(R)^2 */
  uint32_t flip, live;        /* 0 none, 1 right through -A, 2 left through -A; live: state follows the stream */
  dap_smooth2 cl, cr;         /* correction coefficients: 0, or -2 for the channel flipped */
} dap_mixer_downmix;

typedef struct {
  float sample_rate, lp_b, lp_a, avg, glide;
  uint32_t mode, slot[DAP_MIXER_SLOTS];
  dap_smooth2 w;                          /* 0 stereo output, 1 mono output */
  dap_smooth2 gm[DAP_MIXER_SLOTS], gs[DAP_MIXER_SLOTS]; /* each slot's gain as mono and as stereo */
  dap_mixer_downmix dm[DAP_MIXER_SLOTS];
} dap_mixer;

/* Whether the output is mono: mode mono, or auto with no stereo slot. */
DAP_INLINE int dap_mixer_mono_out(const dap_mixer *m) {
  if (m->mode != DAP_MIXER_AUTO) return m->mode == DAP_MIXER_MONO_OUT;
  for (uint32_t k = 0; k < DAP_MIXER_SLOTS; k++)
    if (m->slot[k] == DAP_MIXER_STEREO) return 0;
  return 1;
}

DAP_INLINE void dap_mixer_targets(dap_mixer *m) {
  dap_smooth2_set(&m->w, dap_mixer_mono_out(m) ? 1.0f : 0.0f);
  for (uint32_t k = 0; k < DAP_MIXER_SLOTS; k++) {
    dap_smooth2_set(&m->gm[k], m->slot[k] == DAP_MIXER_MONO ? 1.0f : 0.0f);
    dap_smooth2_set(&m->gs[k], m->slot[k] == DAP_MIXER_STEREO ? 1.0f : 0.0f);
  }
}

DAP_INLINE void dap_mixer_reset(dap_mixer *m) {
  dap_smooth2_reset(&m->w);
  for (uint32_t k = 0; k < DAP_MIXER_SLOTS; k++) {
    dap_smooth2_reset(&m->gm[k]);
    dap_smooth2_reset(&m->gs[k]);
    m->dm[k].live = 0;
  }
}

DAP_INLINE void dap_mixer_init(dap_mixer *m, float sample_rate) {
  m->sample_rate = sample_rate;
  const double k = tan(DAP_PI * (double)DAP_MIXER_CROSSOVER / (double)sample_rate);
  m->lp_b = (float)(k / (1.0 + k));
  m->lp_a = (float)((k - 1.0) / (k + 1.0));
  m->avg = (float)(1.0 - exp(-1.0 / ((double)DAP_MIXER_AVERAGE * (double)sample_rate)));
  m->glide = dap_smooth_coefficient2(DAP_SMOOTH_SECONDS, sample_rate);
  m->mode = DAP_MIXER_AUTO;
  for (uint32_t k = 0; k < DAP_MIXER_SLOTS; k++) m->slot[k] = k == 0 ? DAP_MIXER_STEREO : DAP_MIXER_OFF;
  dap_smooth2_init(&m->w, 0.0f, m->glide, DAP_MIXER_SNAP);
  for (uint32_t k = 0; k < DAP_MIXER_SLOTS; k++) {
    dap_smooth2_init(&m->gm[k], 0.0f, m->glide, DAP_MIXER_SNAP);
    dap_smooth2_init(&m->gs[k], 0.0f, m->glide, DAP_MIXER_SNAP);
    m->dm[k].live = 0;
  }
  dap_mixer_targets(m); /* fresh: the defaults apply at once */
}

DAP_INLINE void dap_mixer_set(dap_mixer *m, uint32_t param, float value) {
  if (!(value == value)) return; /* NaN: keep the last value */
  const uint32_t v = (uint32_t)dap_clamp(value + 0.5f, 0.0f, 2.0f);
  if (param == DAP_MIXER_MODE) m->mode = v;
  else if (param < DAP_MIXER_PARAMS) m->slot[param - DAP_MIXER_IN1] = v;
  else return;
  dap_mixer_targets(m);
}

/* The downmix's choice: flip 0, 1 or 2, and the coefficient targets that go with it. */
DAP_INLINE void dap_mixer_choose(dap_mixer_downmix *s, uint32_t flip) {
  s->flip = flip;
  dap_smooth2_set(&s->cl, flip == 2 ? -2.0f : 0.0f);
  dap_smooth2_set(&s->cr, flip == 1 ? -2.0f : 0.0f);
}

/* One stereo slot's mono downmix of n samples into d. */
DAP_INLINE void dap_mixer_downmix_run(const dap_mixer *m, dap_mixer_downmix *s, const float *x, const float *y,
                                      float *d, uint32_t n) {
  if (!s->live) { /* a fresh start: nothing of an earlier stretch of the stream */
    s->xl = s->yl = s->xr = s->yr = 0.0f;
    s->elr = s->erl = s->pl = s->pr = 0.0f;
    s->flip = 0;
    dap_smooth2_init(&s->cl, 0.0f, m->glide, DAP_MIXER_SNAP);
    dap_smooth2_init(&s->cr, 0.0f, m->glide, DAP_MIXER_SNAP);
    s->cl.fresh = s->cr.fresh = 0; /* a choice glides even on the first sample */
    s->live = 1;
  }
  const float b = m->lp_b, a = m->lp_a, k = m->avg;
  float xl = s->xl, yl = s->yl, xr = s->xr, yr = s->yr, elr = s->elr, erl = s->erl, pl = s->pl, pr = s->pr;
  for (uint32_t i = 0; i < n; i++) {
    const float l = x[i], r = y[i];
    const float lpl = b * (l + xl) - a * yl, lpr = b * (r + xr) - a * yr;
    xl = l, yl = lpl, xr = r, yr = lpr;
    elr += k * (l * lpr - elr);
    erl += k * (r * lpl - erl);
    pl += k * (lpl * lpl - pl);
    pr += k * (lpr * lpr - pr);
    const float ref = 0.5f * (pl + pr);
    if (ref > 1e-20f) {
      const float gr = -elr, gl = -erl, margin = DAP_MIXER_MARGIN * ref;
      const float now = s->flip == 1 ? gr : s->flip == 2 ? gl : 0.0f;
      const uint32_t best = gr >= gl ? 1u : 2u;
      if ((best == 1u ? gr : gl) > now + margin && best != s->flip) dap_mixer_choose(s, best);
      else if (s->flip && now < -margin) dap_mixer_choose(s, 0);
    }
    const float cl = dap_smooth2_next(&s->cl), cr = dap_smooth2_next(&s->cr);
    float v = 0.5f * (l + r);
    if (cl != 0.0f || cr != 0.0f) v += 0.5f * (cl * lpl + cr * lpr);
    d[i] = v;
  }
  s->xl = xl, s->yl = dap_flush(yl), s->xr = xr, s->yr = dap_flush(yr);
  s->elr = dap_flush(elr), s->erl = dap_flush(erl), s->pl = dap_flush(pl), s->pr = dap_flush(pr);
}

/* Fills v with n values of a smoother; returns whether it moved (else v holds its constant value). */
DAP_INLINE int dap_mixer_glide(dap_smooth2 *g, float *v, uint32_t n) {
  if (!dap_smooth2_moving(g)) {
    for (uint32_t i = 0; i < n; i++) v[i] = g->value;
    return 0;
  }
  for (uint32_t i = 0; i < n; i++) v[i] = dap_smooth2_next(g);
  return 1;
}

DAP_INLINE void dap_mixer_chunk(dap_mixer *m, const float *const *in, uint32_t at, float *out_l, float *out_r,
                                uint32_t n) {
  float w[DAP_MIXER_CHUNK], g[DAP_MIXER_CHUNK], d[DAP_MIXER_CHUNK];
  /* the downmix runs while the output is or turns mono, or turns stereo */
  const int need = !(m->w.value == 0.0f && m->w.mid == 0.0f && m->w.target == 0.0f);
  const int all_mono = m->w.value == 1.0f && m->w.mid == 1.0f && m->w.target == 1.0f;
  dap_mixer_glide(&m->w, w, n);
  for (uint32_t i = 0; i < n; i++) out_l[i] = out_r[i] = 0.0f;
  for (uint32_t k = 0; k < DAP_MIXER_SLOTS; k++) {
    const float *x = in[2 * k] + at, *y = in[2 * k + 1] + at;
    if (dap_smooth2_moving(&m->gm[k]) || m->gm[k].value != 0.0f) {
      dap_mixer_glide(&m->gm[k], g, n);
      for (uint32_t i = 0; i < n; i++) {
        const float v = g[i] * x[i];
        out_l[i] += v;
        out_r[i] += v;
      }
    }
    if (!dap_smooth2_moving(&m->gs[k]) && m->gs[k].value == 0.0f) {
      m->dm[k].live = 0;
      continue;
    }
    dap_mixer_glide(&m->gs[k], g, n);
    if (!need) {
      m->dm[k].live = 0;
      for (uint32_t i = 0; i < n; i++) {
        out_l[i] += g[i] * x[i];
        out_r[i] += g[i] * y[i];
      }
      continue;
    }
    dap_mixer_downmix_run(m, &m->dm[k], x, y, d, n);
    if (all_mono)
      for (uint32_t i = 0; i < n; i++) {
        const float v = g[i] * d[i];
        out_l[i] += v;
        out_r[i] += v;
      }
    else
      for (uint32_t i = 0; i < n; i++) {
        const float u = 1.0f - w[i];
        out_l[i] += g[i] * (u * x[i] + w[i] * d[i]);
        out_r[i] += g[i] * (u * y[i] + w[i] * d[i]);
      }
  }
  /* A downmix that the output no longer uses starts fresh when it is used again, wherever the calls split. */
  if (m->w.value == 0.0f && m->w.mid == 0.0f && m->w.target == 0.0f)
    for (uint32_t k = 0; k < DAP_MIXER_SLOTS; k++) m->dm[k].live = 0;
}

/* in: 16 channel pointers (slot k's left and right at 2k and 2k + 1; a mono slot reads 2k). */
DAP_INLINE void dap_mixer_process(dap_mixer *m, const float *const *in, float *out_l, float *out_r, uint32_t frames) {
  m->w.fresh = 0;
  for (uint32_t k = 0; k < DAP_MIXER_SLOTS; k++) m->gm[k].fresh = m->gs[k].fresh = 0;
  for (uint32_t at = 0; at < frames; at += DAP_MIXER_CHUNK) {
    const uint32_t n = frames - at < DAP_MIXER_CHUNK ? frames - at : DAP_MIXER_CHUNK;
    dap_mixer_chunk(m, in, at, out_l + at, out_r + at, n);
  }
}

#endif
