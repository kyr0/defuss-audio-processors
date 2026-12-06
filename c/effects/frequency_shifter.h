/* Frequency shifter (Bode type): two inputs (left, right), two outputs. Every frequency component moves by the same
   number of hertz, which detunes harmonics against each other, unlike a pitch shifter that multiplies frequencies.

   Analytic signal. O. Niemitalo's pair of allpass chains ("90 degree phase difference IIR allpass pair", July 2003,
   yehar.com/blog/?p=368; mirrored at mikrocontroller.net/attachment/33904/hilbert_Olli_Niemitalo.pdf) turns the input
   into I + jQ with I and Q 90 degrees apart. Each chain is four sections H(z) = (a^2 - z^-2) / (1 - a^2 z^-2), one
   multiplication each, out = a^2 (in + out[n-2]) - in[n-2]; the first chain is delayed by one more sample:
     Q: a = 0.6923878, 0.9360654322959, 0.9882295226860, 0.9987488452737, then z^-1;
     I: a = 0.4021921162426, 0.8561710882420, 0.9722909545651, 0.9952884791278.
   I leads Q by 90 degrees (Niemitalo: 90 +- 0.7 degrees "over a long range of frequencies", -44 dB stopband for the
   complex filter (I + jQ) / 2). The coefficients come from his note, which gives them without a license; the a^2
   values are rounded to float. Sixteen multiplications per sample for both channels' four chains, which run in the
   four lanes of one f32x4 (left Q, left I, right Q, right I) under SIMD128; the scalar path computes the same
   operations lane by lane. An FIR Hilbert transformer would be linear phase but needs, by Kaiser's estimate
   N = (A - 8) / (2.285 dw), about 6,000 taps for 44 dB with a 20 Hz transition at 48 kHz, and half of that in
   samples of latency; the allpass pair has no latency, only the phase response both chains share.

   Shift. A quadrature oscillator at the shift f: y = I cos(theta) - Q sin(theta) with theta advancing 2 pi f / fs per
   sample, which moves every component of the design band up by f (down for negative f). Ring mode outputs
   I cos(theta): both sidebands, each at half amplitude. The oscillator is a rotation of (cos, sin) in double by the
   per-sample angle, renormalized every sample by 1.5 - 0.5 (cos^2 + sin^2) so that rounding cannot accumulate into
   its amplitude; a change of shift changes the rotation, not the phase, so sweeps are continuous. It starts at
   theta = 0 and returns there on a reset.

   Spread: the right channel shifts by f (1 - 2 spread): 0 the same as the left, 0.5 not at all, 1 by -f, the mirror
   image, which pulls the channels apart in opposite directions.

   Feedback: the shifter's input is x + feedback F(y[n-1]), the output one sample earlier through F, a first-order
   highpass at fs / 4800 (10 Hz at 48 kHz) and a first-order lowpass at 0.45 fs, both linear trapezoidal one-poles.
   Repeated passes shift further, the barber-pole sweep. F exists because the pair is only analytic inside its design
   band: near 0 Hz and near fs / 2 the two chains are in phase (at 0 Hz both pass +1, at fs / 2 they are opposite),
   and with a slowly turning oscillator I cos - Q sin can gain up to sqrt2 there: |cos t e^(j phi) - sin t| reaches
   sqrt(1 + |cos phi|) for the phase difference phi. HYPOTHESIS (the oscillator frozen at its worst angle t, not a
   proof for a turning one): with F, feedback |F(w)| sqrt(1 + |cos phi(w)|) stays at or below 0.9557 at feedback 0.95
   for every frequency w, at any sample rate, the maximum lying in the band where phi is 90 +- 0.7 degrees (computed
   2026-12-05 on 200,001 frequencies); falsifier: an input and a shift that grow the loop without bound. Recorded
   measurement (2026-12-05, a double-precision model of this structure): without F, feedback 0.95 with a 0.1 Hz shift
   diverges on a 0.5 DC input after 9.0 s, and with -0.1 Hz on a single impulse after 2.1 s; with F, DC, Nyquist,
   5 Hz, 100 Hz and noise inputs stayed below 19 times the input peak for 15 s at shifts of 0.01, +-0.1, +-1, +-100
   and +-2000 Hz, at 44.1, 48 and 96 kHz.

   Mix: out = x (1 - mix) + y mix; mix 0 copies the input bit for bit (an explicit path, so that 0 x y cannot turn a
   -0 into +0). The dry path has no delay; the wet path has the allpass phase of the I chain, so dry and wet mixed
   comb at low frequencies, which is part of the effect.

   Glides: mix, feedback, shift and spread move to a new value along the two-stage glide of c/lib/smooth.h
   (dap_smooth2, 10 ms, linearly: the shift in Hz within 1e-3 Hz, the others within 1e-6), read per sample. While the
   shift or the spread moves, both oscillators' rotations are recomputed per sample from the glided values (a cos and
   a sin in double per channel); at the glide's end they are the rotations set for the target, bit for bit. Whether
   any glide moves is tested once per process call: at rest the loop reads the values as constants, as before the
   glides, without a test per sample (a single extra test per sample cost this module x1.11 in Bun, c/lib/smooth.h).
   Why the shift glides: shift and spread change the oscillators' rotation, not their phase, so the output stays
   continuous, but each partial's slope is proportional to its frequency, so a jump of frequency at a partial's crest
   is a corner. VERIFIED (2026-12-07, jumpScores of tests/click.ts, as in c/effects/adaa_saturate.h; jump / slow turn,
   below 3 is smooth): applied on the event's sample, shift from 0 to -1000 Hz scored 12.35 / 1.00 and spread at shift
   1000 Hz 7.79 / 1.00; the mix's one-pole, whose slope is largest on a jump's first sample, 3.10 / 1.02 from 0 to 1.
   With the glides: shift 1.00 / 1.00, spread 1.00 / 1.00 (at shift 1000 Hz), mix 1.03 / 1.00, feedback 1.11 / 1.02;
   with feedback 0.9 or in ring mode at most 1.10 (tmp/wt-archive/c-sat/probe.ts). Why a glide rather than a jump: the
   glide sweeps through the frequencies in between, but within 10 ms, where the ear hears the change of shift and not a
   sweep; a crossfade between two oscillators would not click either, but would comb while both sound.
   Earlier record: VERIFIED (clickScore of tests/click.ts, 2026-12-06): a jump from the default to 25% and 75% of the
   range scored mix 913.7 and 303.9, feedback 213.6 and 701.3 before the first glides (one-poles), 2.84 and 1.60, 1.43
   and 2.32 with them.

   Parameters: shift (Hz, -2000 to 2000, default 0), mode (0 shift, 1 ring), mix (0 to 1, 1), feedback (0 to 0.95, 0),
   spread (0 to 1, 0). A change of mode applies on the next sample; the others glide from it.
   A reset clears the chains, the feedback and its filters, ends the glides at their values, and returns the
   oscillators to theta = 0. No latency. The design band scales with the sample rate: the phase error
   stays within 0.71 degrees from 4.6e-4 fs to 0.4995 fs (22 Hz to 23,978 Hz at 48 kHz); outside it the other
   sideband grows.

   VERIFIED: per tests/effects/frequency_shifter.test.ts, the pair with its a^2 rounded to float keeps 90 degrees
   within 0.7033 degrees from 22 Hz to 23,978 Hz at 48 kHz (computed from the coefficients), a sideband rejection of
   44.25 dB. Sines from 30 Hz to 23 kHz shifted by +-25 to +-2000 Hz come out at the shifted frequency within 0.001 dB
   (measured 0.0002 dB), with the other sideband at most -44.25 dB (at 30 Hz; -49 dB at 1 kHz and 23 kHz, -165 dB at
   fs / 4), within 0.1 dB of tan(e / 2) for the pair's phase error e at the input frequency. Ring mode gives both
   sidebands of a 1 kHz sine at -6.02 dB within 0.01 dB; spread 0.25, 0.5 and 1 move the right channel to 1100,
   1000 and 800 Hz for a 200 Hz shift. Mix 0 passes noise bit for bit with feedback 0.9. On noise with shift events,
   the module follows a double-precision model of this header within 1e-5 (input peak 0.5; 6.2e-6 measured at
   feedback 0.95, below 8.1e-7 at 0.7 and less). At feedback 0.95 for 10 s the output peaks at 17.5 times the input
   for a 100 Hz sine shifted by -0.1 Hz, 1.9 for DC at 0.1 Hz, 1.4 for a Nyquist tone at 0.01 Hz and 5.2 for noise
   at 2000 Hz. The SIMD128 build equals the scalar build bit for bit in random block splits with parameter events, a
   reset and a decay through the flush threshold. Dropping the Q chain's extra sample of delay, flipping the sign of
   Q sin, or removing the loop filter each fail these tests. Mix, feedback and shift events glide as the model's float
   two-stage glide does within 1e-5 (the model's shift events glide too, so the shift model test also checks the
   shift's glide; both fail against 3d87fea's build), and mix 0 passes the input bit for bit again once its glide has
   ended, 4,005 samples after a jump from 1; a reset during the glides gives, from the reset on, the samples of a fresh
   render at their values. Shift, spread and mix jumps and slow turns score below 3 (jumpScores; fails against
   3d87fea's build).
   VERIFIED (2026-12-06): this build renders bit for bit what 5c848f2 renders (tmp/base build, Object.is per
   sample): the defaults; shift 300; shift -1200, mix 0.6, feedback 0.7, spread 0.3; ring mode at mix 0.25 and
   feedback 0.95; mix 0 with feedback; 44.1 and 96 kHz; shift, spread and mode events. scripts/ab.mjs (20 rounds,
   stereo, defaults, load average about 8): 13.37 -> 13.39 ns per sample in Node 26.13.1, 11.61 -> 11.88 in Bun
   1.4.3, identical output; with feedback gliding all the time (an event every 4,800 samples) 13.90 -> 13.28 and
   12.50 -> 12.35, within the noise.
   VERIFIED (2026-12-07): with no event this build renders bit for bit what 3d87fea renders (tmp/wt-archive/c-sat/bits.ts:
   Object.is per sample through both builds' render()): the defaults; shift 300; shift -1200, mix 0.6, feedback 0.7,
   spread 0.3; ring mode at mix 0.25, feedback 0.95, shift 50; mix 0 with feedback 0.5 and shift 100; shift 2000 with
   spread 1; each at 44.1, 48 and 96 kHz on noise and sines with -0, a subnormal and a sample at +12 dBFS (18 renders).
   scripts/ab.mjs against 3d87fea's build (2026-12-07, 20 rounds of 1 s after 20 s of warm-up, median ns per sample,
   stereo, Node 26.13.1 / Bun 1.4.3, load average about 13): the defaults 12.12 -> 12.19 / 12.70 -> 12.61 (x1.006 /
   x0.993); shift 300, feedback 0.7, mix 0.6 12.57 -> 12.10 / 12.45 -> 12.45 (x0.963 / x1.000); identical output.
   With an event every 4,800 samples toggling the shift between 100 and 300 Hz, so that it glides most of the time,
   11.85 -> 12.97 / 11.89 -> 13.45 (x1.09 / x1.13). */
#ifndef DAP_FREQUENCY_SHIFTER_H
#define DAP_FREQUENCY_SHIFTER_H

#include "../dap.h"
#include "../lib/smooth.h"
#ifdef __wasm_simd128__
#include "../lib/simd.h"
#endif

enum {
  DAP_FREQUENCY_SHIFTER_SHIFT = 0,
  DAP_FREQUENCY_SHIFTER_MODE = 1,
  DAP_FREQUENCY_SHIFTER_MIX = 2,
  DAP_FREQUENCY_SHIFTER_FEEDBACK = 3,
  DAP_FREQUENCY_SHIFTER_SPREAD = 4,
  DAP_FREQUENCY_SHIFTER_PARAMS = 5
};
enum { DAP_FREQUENCY_SHIFTER_SSB = 0, DAP_FREQUENCY_SHIFTER_RING = 1 };

#define DAP_FS_SECTIONS 4u
#define DAP_FREQUENCY_SHIFTER_SNAP 1e-6f /* mix, feedback and spread: closer than this, a glide takes its target */
#define DAP_FREQUENCY_SHIFTER_SNAP_HZ 1e-3f /* the shift's, in Hz */

/* Niemitalo's a^2 per section: lane 0 and 2 the Q chain, 1 and 3 the I chain. */
#define DAP_FS_Q(a) ((float)((a) * (a)))
static const float dap_frequency_shifter_a2[DAP_FS_SECTIONS][4] = {
  { DAP_FS_Q(0.6923878), DAP_FS_Q(0.4021921162426), DAP_FS_Q(0.6923878), DAP_FS_Q(0.4021921162426) },
  { DAP_FS_Q(0.9360654322959), DAP_FS_Q(0.8561710882420), DAP_FS_Q(0.9360654322959), DAP_FS_Q(0.8561710882420) },
  { DAP_FS_Q(0.9882295226860), DAP_FS_Q(0.9722909545651), DAP_FS_Q(0.9882295226860), DAP_FS_Q(0.9722909545651) },
  { DAP_FS_Q(0.9987488452737), DAP_FS_Q(0.9952884791278), DAP_FS_Q(0.9987488452737), DAP_FS_Q(0.9952884791278) },
};

typedef struct {
  float sample_rate;
  float shift, mix, feedback, spread;
  uint32_t mode;
  dap_smooth2 s_mix, s_feedback; /* the mix and the feedback as they glide toward mix and feedback */
  dap_smooth2 s_shift, s_spread; /* the shift and the spread as they glide; rc and rs follow them */
  /* allpass sections: [section][lane] past inputs and outputs, lanes as in dap_frequency_shifter_a2 */
  float x1[DAP_FS_SECTIONS][4], x2[DAP_FS_SECTIONS][4], y1[DAP_FS_SECTIONS][4], y2[DAP_FS_SECTIONS][4];
  float q[2];            /* the Q chain's last output per channel: its extra sample of delay */
  float wet[2];          /* y[n - 1] per channel */
  float hp[2], lp[2];    /* feedback one-pole states */
  float hp_g, lp_g;      /* their coefficients g / (1 + g) */
  double c[2], s[2];     /* oscillators: cos and sin of theta */
  double rc[2], rs[2];   /* their per-sample rotations */
} dap_frequency_shifter;

/* The per-sample rotations of both oscillators: the shift on the left, shift (1 - 2 spread) on the right. */
DAP_INLINE void dap_frequency_shifter_rotation(dap_frequency_shifter *f, float shift, float spread) {
  double hz[2] = { (double)shift, (double)shift * (1.0 - 2.0 * (double)spread) };
  for (int ch = 0; ch < 2; ch++) {
    double w = 2.0 * DAP_PI * hz[ch] / (double)f->sample_rate;
    f->rc[ch] = cos(w);
    f->rs[ch] = sin(w);
  }
}

DAP_INLINE void dap_frequency_shifter_set(dap_frequency_shifter *f, uint32_t param, float value) {
  switch (param) {
    case DAP_FREQUENCY_SHIFTER_SHIFT: dap_smooth2_set(&f->s_shift, f->shift = dap_clamp(value, -2000.0f, 2000.0f)); break;
    case DAP_FREQUENCY_SHIFTER_SPREAD: dap_smooth2_set(&f->s_spread, f->spread = dap_clamp(value, 0.0f, 1.0f)); break;
    case DAP_FREQUENCY_SHIFTER_MODE: f->mode = (uint32_t)dap_clamp(value + 0.5f, 0.0f, 1.0f); return;
    case DAP_FREQUENCY_SHIFTER_MIX: dap_smooth2_set(&f->s_mix, f->mix = dap_clamp(value, 0.0f, 1.0f)); return;
    case DAP_FREQUENCY_SHIFTER_FEEDBACK:
      dap_smooth2_set(&f->s_feedback, f->feedback = dap_clamp(value, 0.0f, 0.95f));
      return;
    default: return;
  }
  /* While fresh the rotation applies at once; otherwise the process loop glides it from sample to sample. */
  if (!dap_smooth2_moving(&f->s_shift) && !dap_smooth2_moving(&f->s_spread))
    dap_frequency_shifter_rotation(f, f->shift, f->spread);
}

DAP_INLINE void dap_frequency_shifter_reset(dap_frequency_shifter *f) {
  for (uint32_t j = 0; j < DAP_FS_SECTIONS; j++)
    for (uint32_t l = 0; l < 4; l++) f->x1[j][l] = f->x2[j][l] = f->y1[j][l] = f->y2[j][l] = 0.0f;
  for (int ch = 0; ch < 2; ch++) {
    f->q[ch] = f->wet[ch] = f->hp[ch] = f->lp[ch] = 0.0f;
    f->c[ch] = 1.0;
    f->s[ch] = 0.0;
  }
  dap_smooth2_reset(&f->s_mix);
  dap_smooth2_reset(&f->s_feedback);
  dap_smooth2_reset(&f->s_shift);
  dap_smooth2_reset(&f->s_spread);
  dap_frequency_shifter_rotation(f, f->shift, f->spread);
}

DAP_INLINE float dap_frequency_shifter_one_pole_g(double hz, float sample_rate) {
  double g = tan(DAP_PI * hz / (double)sample_rate);
  return (float)(g / (1.0 + g));
}

DAP_INLINE void dap_frequency_shifter_init(dap_frequency_shifter *f, float sample_rate) {
  f->sample_rate = sample_rate;
  f->hp_g = dap_frequency_shifter_one_pole_g((double)sample_rate / 4800.0, sample_rate);
  f->lp_g = dap_frequency_shifter_one_pole_g(0.45 * (double)sample_rate, sample_rate);
  f->mode = DAP_FREQUENCY_SHIFTER_SSB;
  f->mix = 1.0f;
  f->feedback = 0.0f;
  f->spread = 0.0f;
  float a = dap_smooth_coefficient2(DAP_SMOOTH_SECONDS, sample_rate);
  dap_smooth2_init(&f->s_mix, f->mix, a, DAP_FREQUENCY_SHIFTER_SNAP);
  dap_smooth2_init(&f->s_feedback, f->feedback, a, DAP_FREQUENCY_SHIFTER_SNAP);
  dap_smooth2_init(&f->s_shift, 0.0f, a, DAP_FREQUENCY_SHIFTER_SNAP_HZ);
  dap_smooth2_init(&f->s_spread, f->spread, a, DAP_FREQUENCY_SHIFTER_SNAP);
  dap_frequency_shifter_set(f, DAP_FREQUENCY_SHIFTER_SHIFT, 0.0f);
  dap_frequency_shifter_reset(f);
}

/* The feedback signal of channel ch: y[n - 1] through the highpass and the lowpass (linear trapezoidal one-poles). */
DAP_INLINE float dap_frequency_shifter_loop(dap_frequency_shifter *f, int ch) {
  float x = f->wet[ch];
  float v = (x - f->hp[ch]) * f->hp_g, low = v + f->hp[ch];
  f->hp[ch] = dap_flush(low + v);
  float high = x - low;
  v = (high - f->lp[ch]) * f->lp_g;
  low = v + f->lp[ch];
  f->lp[ch] = dap_flush(low + v);
  return low;
}

/* Advances both oscillators by one sample. */
DAP_INLINE void dap_frequency_shifter_rotate(dap_frequency_shifter *f) {
  for (int ch = 0; ch < 2; ch++) {
    double c = f->c[ch] * f->rc[ch] - f->s[ch] * f->rs[ch];
    double s = f->s[ch] * f->rc[ch] + f->c[ch] * f->rs[ch];
    double k = 1.5 - 0.5 * (c * c + s * s);
    f->c[ch] = c * k;
    f->s[ch] = s * k;
  }
}

/* The process loop; `glide` (a constant in each of its two instances) advances the four glides per sample, else their
   values are constant for the call. */
DAP_INLINE void dap_frequency_shifter_run(dap_frequency_shifter *f, const float *l, const float *r, float *out_l,
                                          float *out_r, uint32_t frames, const int glide) {
  const int ring = f->mode == DAP_FREQUENCY_SHIFTER_RING;
#ifdef __wasm_simd128__
  dap_f32x4 a2[DAP_FS_SECTIONS], x1[DAP_FS_SECTIONS], x2[DAP_FS_SECTIONS], y1[DAP_FS_SECTIONS], y2[DAP_FS_SECTIONS];
  for (uint32_t j = 0; j < DAP_FS_SECTIONS; j++) {
    a2[j] = dap_lib4_load(dap_frequency_shifter_a2[j]);
    x1[j] = dap_lib4_load(f->x1[j]), x2[j] = dap_lib4_load(f->x2[j]);
    y1[j] = dap_lib4_load(f->y1[j]), y2[j] = dap_lib4_load(f->y2[j]);
  }
#endif
  float feedback = f->s_feedback.value, mix = f->s_mix.value;
  for (uint32_t i = 0; i < frames; i++) {
    if (glide) {
      feedback = dap_smooth2_next(&f->s_feedback), mix = dap_smooth2_next(&f->s_mix);
      if (dap_smooth2_moving(&f->s_shift) || dap_smooth2_moving(&f->s_spread)) {
        float shift = dap_smooth2_next(&f->s_shift), spread = dap_smooth2_next(&f->s_spread);
        dap_frequency_shifter_rotation(f, shift, spread);
      }
    }
    const float dry = 1.0f - mix;
    const int bypass = mix == 0.0f;
    float xl = l[i], xr = r[i];
    float ul = xl + feedback * dap_frequency_shifter_loop(f, 0);
    float ur = xr + feedback * dap_frequency_shifter_loop(f, 1);
    float chain[4];
#ifdef __wasm_simd128__
    dap_f32x4 v = dap_lib4_make(ul, ul, ur, ur);
    for (uint32_t j = 0; j < DAP_FS_SECTIONS; j++) {
      dap_f32x4 y = dap_lib4_flush(a2[j] * (v + y2[j]) - x2[j]);
      x2[j] = x1[j], x1[j] = v, y2[j] = y1[j], y1[j] = y;
      v = y;
    }
    dap_lib4_store(chain, v);
#else
    float v[4] = { ul, ul, ur, ur };
    for (uint32_t j = 0; j < DAP_FS_SECTIONS; j++)
      for (uint32_t k = 0; k < 4; k++) {
        float y = dap_flush(dap_frequency_shifter_a2[j][k] * (v[k] + f->y2[j][k]) - f->x2[j][k]);
        f->x2[j][k] = f->x1[j][k], f->x1[j][k] = v[k], f->y2[j][k] = f->y1[j][k], f->y1[j][k] = y;
        v[k] = y;
      }
    for (uint32_t k = 0; k < 4; k++) chain[k] = v[k];
#endif
    float ql = f->q[0], qr = f->q[1], il = chain[1], ir = chain[3];
    f->q[0] = chain[0];
    f->q[1] = chain[2];
    float cl = (float)f->c[0], sl = (float)f->s[0], cr = (float)f->c[1], sr = (float)f->s[1];
    float wl = ring ? il * cl : il * cl - ql * sl;
    float wr = ring ? ir * cr : ir * cr - qr * sr;
    f->wet[0] = wl;
    f->wet[1] = wr;
    dap_frequency_shifter_rotate(f);
    out_l[i] = bypass ? xl : xl * dry + wl * mix;
    out_r[i] = bypass ? xr : xr * dry + wr * mix;
  }
#ifdef __wasm_simd128__
  for (uint32_t j = 0; j < DAP_FS_SECTIONS; j++) {
    dap_lib4_store(f->x1[j], x1[j]), dap_lib4_store(f->x2[j], x2[j]);
    dap_lib4_store(f->y1[j], y1[j]), dap_lib4_store(f->y2[j], y2[j]);
  }
#endif
}

/* l, r in; out_l, out_r out (they may alias the inputs). Whether a glide moves is checked once per call: at rest the
   loop reads constants, as before the glides. */
DAP_INLINE void dap_frequency_shifter_process(dap_frequency_shifter *f, const float *l, const float *r, float *out_l,
                                              float *out_r, uint32_t frames) {
  if (!frames) return;
  f->s_mix.fresh = f->s_feedback.fresh = f->s_shift.fresh = f->s_spread.fresh = 0; /* from now on a change glides */
  if (dap_smooth2_moving(&f->s_mix) || dap_smooth2_moving(&f->s_feedback) || dap_smooth2_moving(&f->s_shift) ||
      dap_smooth2_moving(&f->s_spread))
    dap_frequency_shifter_run(f, l, r, out_l, out_r, frames, 1);
  else
    dap_frequency_shifter_run(f, l, r, out_l, out_r, frames, 0);
}

#endif
