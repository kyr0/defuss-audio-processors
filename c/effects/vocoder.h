/* Channel vocoder after Homer Dudley (J. O. Smith III, Spectral Audio Signal Processing, W3K 2011, "Dudley's Channel
   Vocoder" and "Computing Vocoder Parameters", https://ccrma.stanford.edu/~jos/sasp/Dudley_s_Channel_Vocoder.html):
   a bank of bandpass filters splits the modulator (a voice), each band's amplitude envelope is taken by rectifying
   and lowpass filtering it, and the same bands of the carrier (a synth) are weighted by those envelopes and summed.

   Inputs: carrier left, carrier right, modulator left, modulator right; the modulator is summed to mono,
   m = (left + right) / 2. Outputs: left and right, each from its own carrier channel.

   Bands: B = bands (8 to 32) centers log-spaced from lowFrequency to highFrequency, f_i = lo * rho^i, rho =
   (hi / lo)^(1 / (B - 1)), i = 0 .. B - 1 (lo and hi limited to [1, 20000] Hz and 0.49 fs, hi >= lo). Each band is a
   fourth-order bandpass: two cascaded TPT state-variable bandpasses (A. Simper, "Linear Trap Optimised SVF", 2013;
   as c/filters/trapezoidal_svf.h) at the same center and Q, each with constant 0 dB peak gain (out = band / Q), so
   |H(f)|^2 = 1 / (1 + Q^2 (f / f_i - f_i / f)^2)^2 before the bilinear warping, which the prewarped tan(pi f / fs)
   pins at the center. The default Q puts the crossing of adjacent bands, at the geometric mean of their centers, at
   -3 dB: Q3 = sqrt(sqrt(2) - 1) / (sqrt(rho) - 1 / sqrt(rho)), so Q = q * Q3 (2.20 for the defaults), limited to
   [0.1, 100]; q above 1 narrows the bands (a more resonant, "robotic" tone), below 1 widens them. Carrier bands sit
   at f_i, one set per channel; modulator (analysis) bands at f_i * 2^(-formantShift / 12): synthesis band i is
   driven by the modulator's energy a factor 2^(formantShift / 12) lower, so positive values move the formants up.

   Envelopes: a branching one-pole follower, env = e + a (env - e) with a = exp(-1 / (attack * fs)) while e > env,
   exp(-1 / (release * fs)) otherwise (Giannoulis, Massberg and Reiss, JAES 60(6), 2012), on the band's amplitude
   e = k sqrt(max(v1^2 - v2 hp, v1^2)) from the second SVF of the band (v1 its bandpass, v2 its lowpass, hp = x - k v1
   - v2 its highpass, k = 1 / Q). For a sinusoid the three outputs satisfy BP^2 = LP HP as phasors (each is a
   polynomial in s over the same denominator), LP and HP are in antiphase and BP a quarter period from both, so
   v1^2 - v2 hp is constant: the squared amplitude of the band output k v1 at every frequency, which is what the
   analytic-signal envelope (Smith's preferred method, a Hilbert transform per band) gives, without the allpass
   pair. With several partials in a band it is no longer exact, and the max with v1^2 keeps e at least |band|. It
   lags a rising band by `attack` and lets it fall with `release`. Why not the classic rectifier, a follower on
   |band|: it ripples within each cycle, and the ripple multiplies the carrier band, which is distortion, worst in the
   low bands. VERIFIED: with the rectifier (before 2026-12-05) a steady 120 Hz sine as carrier and modulator came out
   with harmonics 37 dB below it (51 dB at 440 Hz, 63 dB at 2 kHz), heard as crackle on the docs card; with e,
   122 dB below. The cost: 9.99 -> 12.33 ns per sample, x1.23 (scripts/ab.mjs, Node 26.13.1, 10 rounds, defaults).

   Carrier normalization (`flatten`): each carrier band c_i gets its own follower with instant attack and the
   modulator follower's release on its amplitude e_i (as above), ce_i = e_i while e_i > ce_i, else e_i + r (ce_i -
   e_i), so ce_i >= e_i >= |c_i| on every sample. On |c_i| itself, the instant attack would track each crest as two
   partials beating in the band rise, and dividing by it flattens those crests: a clipper. VERIFIED: with that
   follower (before 2026-12-05), at flatten 1 two partials 3% apart at 120 Hz came out with harmonics 34 dB below
   them (flatten 0: 38 dB), and voice over the docs keys peaked at -50.5 dBFS above 12 kHz against -97 at flatten 0;
   with e, 61 dB below and -60.3 dBFS, the level of the keys' own content above 12 kHz (peaks at -59 dBFS) that
   flatten lifts by up to 30 dB. Band i is divided by limit_i = max(ce_(i-1), ce_i, ce_(i+1), floor), floor =
   max(10^(-30/20) * the largest ce of the channel on the previous sample, 1e-9), and the output is
     wet = sum_i env_i * (P + F / limit_i) * c_i + unvoiced * hp(m),   P = (1 - flatten) N_plain, F = flatten N_flat,
   where hp is a TPT highpass (Q 1/sqrt(2)) at highFrequency: the modulator's sibilance above the top band, which a
   tonal carrier lacks. out = gain * ((1 - mix) * carrier + mix * wet). flatten 0 is Dudley's plain multiplication,
   whose level scales with both inputs; flatten 1 replaces each carrier band's level by the modulator's, so the
   output follows the modulator whatever the carrier's level and spectrum, keeping only the carrier's fine structure
   (the "enhance" of a commercial vocoder). Why the largest of three neighboring envelopes rather than the band's own
   (the plain formula band / own envelope): a partial of the carrier lies in two or three overlapping bands; divided
   by their own envelopes, all of them come out at full level, and one band away the fourth-order bandpass has turned
   the phase by about 155 degrees, so the neighbors cancel the partial. VERIFIED: measured on 2026-12-05 with the
   same 0.25 sine as carrier and modulator (the modulator -15.1 dBFS), with the rectifier envelopes the own-envelope
   form gave -18.2 dBFS at a band center and -30.7 at a crossing, the neighbor form -14.0 and -19.8; the neighbor
   form gives -13.9 and -19.6 with the amplitude envelopes (16 bands; 32 bands: -14.5 and -21.0). Divided by the
   neighbors' largest envelope, a partial keeps its natural attenuation in the bands beside it, and broad slopes of
   the carrier's spectrum are still flattened. Why the floor: a band more than 30 dB below the carrier's strongest
   one is raised by 30 dB only, so the noise floor and silent bands stay down. Because every limit is at least the
   band's own envelope, itself at least |c_i|, |c_i| / limit_i <= 1: a carrier onset cannot be amplified above the
   modulator's envelope. Its coherent sum across the bands can still exceed the steady output, which partly cancels.
   VERIFIED: measured with a 0.5 sine carrier entering under a steady 0.5 sine modulator at the same band center, the
   first 50 ms peak at 1.17 (16 bands) and 1.34 (32 bands) against a steady 0.57 and 0.53 (with the rectifier
   envelopes 1.25 and 1.45; the own-envelope form then gave 1.58 against 0.036, 32 bands).

   Normalization constants. A band's share of white noise power is its noise bandwidth over fs / 2: pi f / (4 Q) for
   the analog prototype, which the bilinear warping narrows to beta = sin(2 pi f / fs) / (4 Q) (from df = (fs / 2 pi)
   sin(2 pi f_i / fs) dx near the center). Plain multiplication gives a band about kappa^2 sigma^4 beta_ana beta_syn of
   power, so N_plain = kappa_plain / (sigma_ref sqrt(sum_i beta_ana,i beta_syn,i)) with sigma_ref = 10^(-18/20). The
   flattened bands carry the modulator's band level, so the output power is the modulator's through the bank, whose
   mean power gain over log frequency is G = pi / (4 Q ln(rho)), and N_flat = kappa_flat / sqrt(G). kappa_flat = 1.58
   is fitted by measurement (the followers' levels against the bands' RMS and the bands' overlap): it puts the docs
   voice over the docs keys near the voice's level with every docs carrier's peaks below 0 dBFS at the defaults.
   kappa_plain = 0.251 matches the plain output to the flattened one on white noise and on the docs case, so flatten
   moves the timbre at about equal level. Both were refitted when the envelopes changed (2026-12-05: 1.78 and 0.316
   with the rectifier, which reads a band lower than its amplitude). VERIFIED: measured on 2026-12-05 at the defaults
   (flatten 1, 16 bands) with docs/audio/voice.wav (-19.3 dBFS RMS over the common length) as modulator: the keys
   carrier (-17.9 dBFS) gives -22.5 dBFS RMS with peaks at -3.8 dBFS, the plucks -24.2 (peaks -0.3 dBFS), the groove
   -25.0 (peaks -0.3 dBFS); at flatten 0 the same carriers give -22.3, -30.9 and -37.4 dBFS, following the carrier's
   level. Flatten 0, 0.5 and 1 give -22.3, -22.6 and -22.5 dBFS on voice over keys; white noise at -18 dBFS RMS in
   both inputs gives -30.4, -30.5 and -30.4 dBFS. Noise comes out lower than voice: about two thirds of white noise's
   power lies above 8 kHz, where only `unvoiced` passes it. At 8 and
   32 bands white noise gives -28.7 and -31.7 dBFS (flatten 1), voice over keys -23.6 and -22.2. Why a filter bank
   and not an FFT vocoder: no block latency, envelopes per band in time rather than per frame, and log spacing at any
   band count without bin grouping.

   SIMD: four bands per vector (the bands are independent), B padded to a multiple of 4 with lanes that repeat the
   last band and weigh 0; the neighbors come from lane shuffles across vectors. Each sample runs the modulator's
   bands, then each carrier channel's bands and envelopes, then the weighted sums. bands, attack and release take
   effect on the next sample (coefficients are recomputed on a change, filter states keep their values); the others
   glide (below). mix 0 at gain 0 dB passes the carrier bit for bit once their glides have ended;
   the filters keep running. No latency.

   Glides: lowFrequency, highFrequency and q move to a new value along the two-stage glide of c/lib/smooth.h
   (dap_smooth2, 10 ms) in log2, so a sweep of the band range or of q is even in octaves; formantShift in semitones;
   gain in dB; flatten, unvoiced and mix linearly. While lowFrequency, highFrequency, q or formantShift moves, every
   band's coefficients, the unvoiced highpass and both normalizations are recomputed on each sample from the gliding
   value, and from the value as set on the sample the glide ends, so the bands then equal those of a jump. A value that
   does not move is used as it is: a constant setting computes what it computed before. A reset ends every glide at
   its value. Why per sample rather than a jump: the TPT SVFs keep their states across a coefficient change, but a jump
   moves every band at once, which steps the output; recomputed per sample the bands sweep. Why two stages rather than
   a one-pole: the one-pole's slope is largest on a jump's first sample, a corner. Why bands, attack and release do
   not glide: bands is an integer, and attack and release change only how fast the envelope followers move; they score
   1.00 on 220 Hz, 1 kHz and 4 kHz test tones at flatten 0 (tmp/wt-archive/c-sat/probe-hz.ts, 2026-12-07).
   VERIFIED (clickScore of tests/click.ts, 2026-12-06; jumps from the default to 25% and 75% of the range, before and
   after the first, one-pole glides): gain 425.8 and 425.3 -> 2.08 and 0.30; lowFrequency 142.5 and 274.5 -> 1.10 and
   1.20; highFrequency 52.7 and 7.1 -> 0.74 and 1.01; q 47.7 and 210.6 -> 0.97 and 0.97; flatten 349.6 and 220.7 ->
   0.60 and 0.59; mix 394.5 and 141.9 -> 1.21 and 0.97. unvoiced scores 1.0 on the probe, whose 220 Hz sine lies far
   below the highpass at 8 kHz; with highFrequency 1 kHz and a silent carrier it scored 81.5 and 297.9, with the glide
   0.82 and 0.48.
   Clicks (plans/2026-12-06_22-30_clicks-everywhere.md). VERIFIED (2026-12-07, jumpScores of tests/click.ts, as in
   c/effects/adaa_saturate.h; jump / slow turn, below 3 is smooth): with one-poles, gain from +24 to -24 dB scored
   11.64 / 1.11, q 2.96 and flatten 2.61; formantShift, applied on its event's sample, 1.15 / 1.29 at the defaults but
   at flatten 0 up to 61.9 / 21.5 on the 220 Hz test tone and 15.8 on a 1 kHz tone: the analysis bands' coefficients
   step, and their envelope followers do not hide it (the argument this header gave before, falsified). With the
   two-stage glides gain 1.00 / 1.00, q 1.11 / 1.26, flatten 1.00 / 1.00, mix 1.02 / 1.00, lowFrequency 1.84 / 1.97,
   highFrequency 1.58 / 1.53, formantShift 1.00 / 1.29 and at flatten 0 at most 1.08 (jump). bands keeps 7.80 / 140.84:
   an integer count, which re-voices the module. Two slow turns stay above 3 on test tones other than the survey's
   220 Hz, and are sweeps, not clicks: formantShift from -12 to +12 at flatten 0 turns 3.36 on a 1 kHz tone (jump
   0.61) and 3.43 back (0.49), whose largest second difference, 3.98e-2, lies below that of the render held at 0
   semitones, 4.50e-2 (at 4 kHz: 5.50e-1 against 5.67e-1 held at +3); highFrequency from 8 to 1 kHz on a 4 kHz tone
   turns 4.39 (jump 0.46) as the top band and the unvoiced highpass cross the tone (tmp/wt-archive/c-sat/sweep.ts).
   Cost (tmp/wt-archive/c-sat/glide-cost.mjs, scripts/ab.mjs's method, 2026-12-07, an event every 4,800 samples, so a
   glide runs most of the time; ns per sample and channel, Node 26.13.1 / Bun 1.4.3): formantShift between 0 and 4
   12.59 -> 67.83 / 12.85 -> 64.27 (x5.4 / x5.0); gain between 0 and 6 dB 13.01 -> 13.87 / 12.60 -> 13.87. Earlier, for
   the one-poles (2026-12-06): lowFrequency gliding 12.8 -> 111.6 and 12.1 -> 102.5 (x8.7, x8.4), 23.1 -> 203.4 at 32
   bands (x8.8); q 15.3 -> 117.9 and 13.3 -> 116.8. The band glides cost because each sample computes, per band, exp,
   two tan and two sin in double: about 2% of one core (4% at 32 bands) for the four inputs at 48 kHz, and only until
   the glide ends: about 63 ms for a jump of two octaves within 1e-4 octaves, or of 24 semitones within 1e-3 (computed).

   Parameters: bands (8 to 32, rounded), lowFrequency (Hz, 50 to 1000), highFrequency (Hz, 1000 to 16000), q (0.25 to
   4), attack (s, 0.0005 to 0.1), release (s, 0.005 to 0.5), formantShift (semitones, -12 to 12), flatten (0 to 1),
   unvoiced (0 to 1), mix (0 to 1), gain (dB, -24 to 24).

   VERIFIED: per tests/effects/vocoder.test.ts, the output for chirp (entering after silence), noise and swelling
   sine inputs follows a double-precision model of this header within 2e-5 of its peak at 8, 13 and 32 bands, with
   formant shifts of +5 and -7 semitones, q 0.5 and 2, two follower settings, flatten 1, 0.5 and 0, unvoiced 1, mix
   0.7 and gain -6 dB. The designed bands are log-spaced from lowFrequency to highFrequency and adjacent bands cross
   within 0.1 dB of -3 dB below 2 kHz; above, the warping lowers the crossing, to -4.03 dB at most (32 bands, 7.45
   kHz); the design's band response equals the cookbook bandpass squared. A silent modulator gives exactly 0 at
   flatten 0 and 1. At flatten 0 a carrier sine at a band center falls more than 30 dB within 0.25 s after the
   modulator stops and stays more than 20 dB down for a modulator sine four bands away (the skirts of the bands
   between still meet) and 40 dB down eight bands away; flatten 1 lifts that carrier into the modulator's bands, as
   it should. At flatten 1 a carrier 20 dB quieter gives the same output within 0.2 dB (flatten 0: 20 dB less). A weak
   carrier sine twelve bands from a strong one comes out within 1.5 dB of the strong one at -20 and -30 dB, 10 dB
   below that at -40 dB within 1 dB (-9.27 dB measured: at -30 the weak band's envelope, made uneven by the strong
   tone's leak through the band, still sits a little above the floor), and 10 dB below -40 at -50 (within 0.05 dB):
   the 30 dB cap; flatten 0 keeps the -50 dB within 1 dB. Steady tones at 120, 440 and 2000 Hz as carrier and
   modulator come out with less than -80 dB of their power above twice their frequency at flatten 0 and 1 (-122 dB
   measured; -37 with the rectifier), and two partials 3% apart in a band at flatten 1 with less than -45 dB (-61;
   -34 with the rectifier).
   With the docs recordings at the defaults the output is within 3.5 dB of the voice's level with peaks below 0 dBFS,
   and flatten 0 and 0.5 within 1 dB of flatten 1. With a silent carrier the output is unvoiced times the cookbook
   highpass of the modulator within 1e-5; mix 0 passes the carrier bit for bit. With the rectifier envelopes, using
   Q3 / 2, the synthesis centers for the analysis bands at a formant shift, the band's own envelope as the limit, or
   no floor failed these tests (checked by mutation before 2026-12-05). With events of every glided parameter (and
   attack between them), at 16 and 32 bands, the output follows the model with the float two-stage glide in its
   domain within 2e-5 of the peak; 3d87fea's build (one-poles, formantShift applied at once) fails it, as the module
   with a jump instead of a glide, or a 5 ms time constant, failed the one-pole model before. A reset during seven
   glides gives, from the reset on, the samples of a fresh render at their values (bit for bit; without the
   recomputation at the reset it fails). Gain, q, flatten and formantShift jumps and slow turns, formantShift also at
   flatten 0, score below 3 (jumpScores; fails against 3d87fea's build).
   VERIFIED (2026-12-06): this build renders bit for bit what 5c848f2 renders (tmp/base build, Object.is per sample):
   the defaults; 8 bands; 32 bands from 50 Hz to 16 kHz with q 2, formantShift -7, flatten 0, unvoiced 1, mix 0.7 and
   gain -6; 13 bands with formantShift 5, q 0.5, attack 0.001, release 0.2 and flatten 0.5; mix 0; gain 12 with mix
   0.3 from 400 Hz to 3 kHz; 44.1 and 96 kHz; bands, formantShift, attack and release events. scripts/ab.mjs (20
   rounds, four inputs, defaults): 14.70 -> 14.69 ns per sample in Node 26.13.1, 12.57 -> 12.72 in Bun 1.4.3,
   identical output.
   VERIFIED (2026-12-07): with no event this build renders bit for bit what 3d87fea renders (tmp/wt-archive/c-sat/bits.ts:
   Object.is per sample through both builds' render()): the defaults; 8 bands; 32 bands from 50 Hz to 16 kHz with q 2,
   formantShift -7, flatten 0, unvoiced 1, mix 0.7 and gain -6; 13 bands with formantShift 5, q 0.5, attack 0.001,
   release 0.2 and flatten 0.5; mix 0; gain 12 with mix 0.3 from 400 Hz to 3 kHz; each at 44.1, 48 and 96 kHz on
   noise and sines with -0, a subnormal and a sample at +12 dBFS (18 renders). scripts/ab.mjs (2026-12-07, 10 rounds of
   1 s after 20 s of warm-up, four inputs, defaults, load average about 13): 12.60 -> 12.70 ns per sample in Node
   26.13.1 (x1.008), 12.53 -> 12.70 in Bun 1.4.3 (x1.014), identical output. */
#ifndef DAP_VOCODER_H
#define DAP_VOCODER_H

#include "../dap.h"
#include "../lib/smooth.h"

enum {
  DAP_VOCODER_BANDS = 0,
  DAP_VOCODER_LOW = 1,
  DAP_VOCODER_HIGH = 2,
  DAP_VOCODER_Q = 3,
  DAP_VOCODER_ATTACK = 4,
  DAP_VOCODER_RELEASE = 5,
  DAP_VOCODER_FORMANT = 6,
  DAP_VOCODER_FLATTEN = 7,
  DAP_VOCODER_UNVOICED = 8,
  DAP_VOCODER_MIX = 9,
  DAP_VOCODER_GAIN = 10,
  DAP_VOCODER_PARAMS = 11
};
#define DAP_VOCODER_VECTORS 8u /* 32 bands */
#define DAP_VOCODER_KAPPA 0.251 /* plain multiplication (flatten 0) */
#define DAP_VOCODER_KAPPA_FLAT 1.58 /* full normalization (flatten 1) */
#define DAP_VOCODER_REFERENCE 0.12589254117941673 /* 10^(-18/20) */
#define DAP_VOCODER_CAP 0.031622776601683794f    /* 10^(-30/20): a band is raised by 30 dB at most */
#define DAP_VOCODER_EPSILON 1e-9f
#define DAP_VOCODER_SNAP_LOG 1e-4f /* octaves (and log2 q): a glide this close takes its target */
#define DAP_VOCODER_SNAP_DB 1e-4f  /* dB, the gain's */
#define DAP_VOCODER_SNAP_SEMITONES 1e-3f /* the formant shift's (1e-4 octaves is 1.2e-3 semitones) */
#define DAP_VOCODER_SNAP 1e-6f     /* flatten, unvoiced and mix */

/* Generic vectors: f32x4 under -msimd128, scalar code elsewhere. */
typedef float dap_vocoder_f4 __attribute__((__vector_size__(16), __aligned__(16)));
typedef int32_t dap_vocoder_i4 __attribute__((__vector_size__(16), __aligned__(16)));

typedef struct { dap_vocoder_f4 a1, a2, a3, k; } dap_vocoder_band; /* SVF coefficients of four bands */
typedef struct { dap_vocoder_f4 s1, s2; } dap_vocoder_state;       /* SVF integrator states of four bands */

typedef struct {
  float sample_rate, low, high, q, attack, release, formant, flatten, unvoiced, mix, gain_db;
  uint32_t bands, vectors;
  dap_vocoder_band syn[DAP_VOCODER_VECTORS], ana[DAP_VOCODER_VECTORS];
  float plain, flat;                          /* (1 - flatten) N_plain and flatten N_flat */
  dap_vocoder_f4 lanes[DAP_VOCODER_VECTORS];  /* 1 in real lanes, 0 in padding */
  dap_vocoder_f4 a_plain[DAP_VOCODER_VECTORS], a_flat[DAP_VOCODER_VECTORS]; /* the two weights per lane */
  float att, rel, wet, dry;
  uint32_t bypass;
  float h_a1, h_a2, h_a3, h_k; /* unvoiced highpass */
  dap_vocoder_state car[2][2][DAP_VOCODER_VECTORS], mod[2][DAP_VOCODER_VECTORS];
  dap_vocoder_f4 env[DAP_VOCODER_VECTORS], car_env[2][DAP_VOCODER_VECTORS];
  float peak[2]; /* the strongest carrier band envelope of the previous sample, per channel */
  float h1, h2;
  /* Glides: low, high, q, flatten, unvoiced, mix and gain_db above are the values in use, which glide toward the
     values set; low_to, high_to and q_to keep those exactly, because their glides run in log2. */
  float low_to, high_to, q_to, formant_to;
  dap_smooth2 s_low, s_high, s_q, s_formant, s_flatten, s_unvoiced, s_mix, s_gain;
  uint32_t gliding; /* some glide still moves */
} dap_vocoder;

DAP_INLINE float dap_vocoder_coefficient(float seconds, float sample_rate) {
  return (float)exp(-1.0 / ((double)seconds * (double)sample_rate));
}

/* The per-lane weights from the two normalizations and flatten. */
DAP_INLINE void dap_vocoder_weights(dap_vocoder *v) {
  float plain = (1.0f - v->flatten) * v->plain, flat = v->flatten * v->flat;
  for (uint32_t j = 0; j < DAP_VOCODER_VECTORS; j++) {
    v->a_plain[j] = v->lanes[j] * plain;
    v->a_flat[j] = v->lanes[j] * flat;
  }
}

/* Band centers, Q, coefficients and the normalizations from the current parameters. */
DAP_INLINE void dap_vocoder_update(dap_vocoder *v) {
  double fs = v->sample_rate, lo = dap_hz(v->low, 1.0f, 20000.0f, v->sample_rate);
  double hi = dap_hz(v->high, 1.0f, 20000.0f, v->sample_rate);
  if (hi < lo) hi = lo;
  uint32_t b = v->bands;
  double rho = exp(log(hi / lo) / (double)(b - 1u)), root = sqrt(rho), d = root - 1.0 / root;
  double q = d > 0.0 ? (double)v->q * sqrt(1.4142135623730951 - 1.0) / d : 100.0;
  q = q < 0.1 ? 0.1 : q > 100.0 ? 100.0 : q;
  double shift = exp(-(double)v->formant * (0.6931471805599453 / 12.0)), k = 1.0 / q, power = 0.0;
  float a1[2][4 * DAP_VOCODER_VECTORS], a2[2][4 * DAP_VOCODER_VECTORS], a3[2][4 * DAP_VOCODER_VECTORS];
  v->vectors = (b + 3u) / 4u;
  for (uint32_t i = 0; i < 4u * v->vectors; i++) {
    double f = lo * exp(log(rho) * (double)(i < b ? i : b - 1u));
    for (int s = 0; s < 2; s++) {
      float hz = (float)(s ? f * shift : f);
      double g = dap_prewarp(hz, v->sample_rate), a = 1.0 / (1.0 + g * (g + k));
      a1[s][i] = (float)a;
      a2[s][i] = (float)(g * a);
      a3[s][i] = (float)(g * g * a);
    }
    double fa = dap_hz((float)(f * shift), 1.0f, 20000.0f, v->sample_rate);
    double bs = sin(2.0 * DAP_PI * dap_hz((float)f, 1.0f, 20000.0f, v->sample_rate) / fs) / (4.0 * q);
    double ba = sin(2.0 * DAP_PI * fa / fs) / (4.0 * q);
    if (i < b) power += ba * bs;
  }
  /* The bank's mean power gain over log frequency: pi / (4 Q) per band, ln(rho) apart. */
  double bank = log(rho) > 1e-9 ? DAP_PI / (4.0 * q * log(rho)) : (double)b;
  v->plain = (float)(DAP_VOCODER_KAPPA / (DAP_VOCODER_REFERENCE * sqrt(power)));
  v->flat = (float)(DAP_VOCODER_KAPPA_FLAT / sqrt(bank));
  for (uint32_t j = 0; j < v->vectors; j++) {
    for (int s = 0; s < 2; s++) {
      dap_vocoder_band *band = s ? &v->ana[j] : &v->syn[j];
      for (int l = 0; l < 4; l++) {
        band->a1[l] = a1[s][4 * j + l];
        band->a2[l] = a2[s][4 * j + l];
        band->a3[l] = a3[s][4 * j + l];
        band->k[l] = (float)k;
      }
    }
  }
  for (uint32_t j = 0; j < DAP_VOCODER_VECTORS; j++)
    for (int l = 0; l < 4; l++) v->lanes[j][l] = 4u * j + (uint32_t)l < b ? 1.0f : 0.0f;
  dap_vocoder_weights(v);
  double g = dap_prewarp((float)hi, v->sample_rate), hk = 1.4142135623730951, a = 1.0 / (1.0 + g * (g + hk));
  v->h_a1 = (float)a;
  v->h_a2 = (float)(g * a);
  v->h_a3 = (float)(g * g * a);
  v->h_k = (float)hk;
}

/* wet and dry from mix and gain_db. */
DAP_INLINE void dap_vocoder_output(dap_vocoder *v) {
  float gain = (float)exp((double)v->gain_db * (2.302585092994045684 / 20.0));
  v->wet = v->mix * gain;
  v->dry = (1.0f - v->mix) * gain;
  v->bypass = v->mix == 0.0f && v->gain_db == 0.0f;
}

DAP_INLINE int dap_vocoder_moving(const dap_vocoder *v) {
  return dap_smooth2_moving(&v->s_low) || dap_smooth2_moving(&v->s_high) || dap_smooth2_moving(&v->s_q) ||
         dap_smooth2_moving(&v->s_formant) || dap_smooth2_moving(&v->s_flatten) || dap_smooth2_moving(&v->s_unvoiced) || dap_smooth2_moving(&v->s_mix) ||
         dap_smooth2_moving(&v->s_gain);
}

/* One sample of every moving glide, and what depends on it: the bands for low, high and q (in log2, the exact value
   as set once the glide ends), the weights for flatten, wet and dry for mix and gain. */
DAP_INLINE void dap_vocoder_step(dap_vocoder *v) {
  int bands = 0, output = 0;
  if (dap_smooth2_moving(&v->s_low)) {
    float x = dap_smooth2_next(&v->s_low);
    v->low = dap_smooth2_moving(&v->s_low) ? exp2f(x) : v->low_to;
    bands = 1;
  }
  if (dap_smooth2_moving(&v->s_high)) {
    float x = dap_smooth2_next(&v->s_high);
    v->high = dap_smooth2_moving(&v->s_high) ? exp2f(x) : v->high_to;
    bands = 1;
  }
  if (dap_smooth2_moving(&v->s_q)) {
    float x = dap_smooth2_next(&v->s_q);
    v->q = dap_smooth2_moving(&v->s_q) ? exp2f(x) : v->q_to;
    bands = 1;
  }
  if (dap_smooth2_moving(&v->s_formant)) { /* in semitones, linearly: it ends on formant_to itself */
    v->formant = dap_smooth2_next(&v->s_formant);
    bands = 1;
  }
  if (dap_smooth2_moving(&v->s_flatten)) {
    v->flatten = dap_smooth2_next(&v->s_flatten);
    if (!bands) dap_vocoder_weights(v);
  }
  if (dap_smooth2_moving(&v->s_unvoiced)) v->unvoiced = dap_smooth2_next(&v->s_unvoiced);
  if (dap_smooth2_moving(&v->s_mix)) v->mix = dap_smooth2_next(&v->s_mix), output = 1;
  if (dap_smooth2_moving(&v->s_gain)) v->gain_db = dap_smooth2_next(&v->s_gain), output = 1;
  if (bands) dap_vocoder_update(v);
  if (output) dap_vocoder_output(v);
  v->gliding = (uint32_t)dap_vocoder_moving(v);
}

/* Starts a glide of `s` to `target` (in its domain). Returns 1 when the value jumped there instead (a fresh smoother,
   or the value already there), so the caller applies it at once. */
DAP_INLINE int dap_vocoder_glide(dap_vocoder *v, dap_smooth2 *s, float target) {
  dap_smooth2_set(s, target);
  if (dap_smooth2_moving(s)) {
    v->gliding = 1;
    return 0;
  }
  return 1;
}

DAP_INLINE void dap_vocoder_set(dap_vocoder *v, uint32_t param, float value) {
  switch (param) {
    case DAP_VOCODER_BANDS: v->bands = (uint32_t)(dap_clamp(value, 8.0f, 32.0f) + 0.5f); break;
    case DAP_VOCODER_LOW:
      v->low_to = dap_clamp(value, 50.0f, 1000.0f);
      if (!dap_vocoder_glide(v, &v->s_low, log2f(v->low_to))) return;
      v->low = v->low_to;
      break;
    case DAP_VOCODER_HIGH:
      v->high_to = dap_clamp(value, 1000.0f, 16000.0f);
      if (!dap_vocoder_glide(v, &v->s_high, log2f(v->high_to))) return;
      v->high = v->high_to;
      break;
    case DAP_VOCODER_Q:
      v->q_to = dap_clamp(value, 0.25f, 4.0f);
      if (!dap_vocoder_glide(v, &v->s_q, log2f(v->q_to))) return;
      v->q = v->q_to;
      break;
    case DAP_VOCODER_FORMANT:
      v->formant_to = dap_clamp(value, -12.0f, 12.0f);
      if (!dap_vocoder_glide(v, &v->s_formant, v->formant_to)) return;
      v->formant = v->formant_to;
      break;
    case DAP_VOCODER_ATTACK:
      v->attack = dap_clamp(value, 0.0005f, 0.1f);
      v->att = dap_vocoder_coefficient(v->attack, v->sample_rate);
      return;
    case DAP_VOCODER_RELEASE:
      v->release = dap_clamp(value, 0.005f, 0.5f);
      v->rel = dap_vocoder_coefficient(v->release, v->sample_rate);
      return;
    case DAP_VOCODER_FLATTEN:
      value = dap_clamp(value, 0.0f, 1.0f);
      if (dap_vocoder_glide(v, &v->s_flatten, value)) v->flatten = value, dap_vocoder_weights(v);
      return;
    case DAP_VOCODER_UNVOICED:
      value = dap_clamp(value, 0.0f, 1.0f);
      if (dap_vocoder_glide(v, &v->s_unvoiced, value)) v->unvoiced = value;
      return;
    case DAP_VOCODER_MIX:
      value = dap_clamp(value, 0.0f, 1.0f);
      if (dap_vocoder_glide(v, &v->s_mix, value)) v->mix = value, dap_vocoder_output(v);
      return;
    case DAP_VOCODER_GAIN:
      value = dap_clamp(value, -24.0f, 24.0f);
      if (dap_vocoder_glide(v, &v->s_gain, value)) v->gain_db = value, dap_vocoder_output(v);
      return;
    default: return;
  }
  dap_vocoder_update(v);
}

DAP_INLINE void dap_vocoder_reset(dap_vocoder *v) {
  dap_vocoder_f4 zero = {0.0f, 0.0f, 0.0f, 0.0f};
  for (uint32_t j = 0; j < DAP_VOCODER_VECTORS; j++) {
    for (int s = 0; s < 2; s++) {
      v->mod[s][j].s1 = v->mod[s][j].s2 = zero;
      for (int c = 0; c < 2; c++) v->car[c][s][j].s1 = v->car[c][s][j].s2 = zero;
    }
    v->env[j] = v->car_env[0][j] = v->car_env[1][j] = zero;
  }
  v->peak[0] = v->peak[1] = 0.0f;
  v->h1 = v->h2 = 0.0f;
  /* Every glide ends at its value, and a parameter set before the next sample applies at once. */
  dap_smooth2 *all[8] = {&v->s_low, &v->s_high, &v->s_q, &v->s_formant, &v->s_flatten, &v->s_unvoiced, &v->s_mix, &v->s_gain};
  for (int k = 0; k < 8; k++) dap_smooth2_reset(all[k]);
  if (v->gliding) {
    v->low = v->low_to, v->high = v->high_to, v->q = v->q_to, v->formant = v->formant_to;
    v->flatten = v->s_flatten.value, v->unvoiced = v->s_unvoiced.value;
    v->mix = v->s_mix.value, v->gain_db = v->s_gain.value;
    dap_vocoder_update(v);
    dap_vocoder_output(v);
    v->gliding = 0;
  }
}

DAP_INLINE void dap_vocoder_init(dap_vocoder *v, float sample_rate) {
  v->sample_rate = sample_rate;
  v->bands = 16;
  v->low = v->low_to = 100.0f;
  v->high = v->high_to = 8000.0f;
  v->q = v->q_to = 1.0f;
  v->formant = v->formant_to = 0.0f;
  v->flatten = 1.0f;
  v->gain_db = 0.0f;
  v->gliding = 0;
  float a = dap_smooth_coefficient2(DAP_SMOOTH_SECONDS, sample_rate);
  dap_smooth2_init(&v->s_low, log2f(v->low), a, DAP_VOCODER_SNAP_LOG);
  dap_smooth2_init(&v->s_high, log2f(v->high), a, DAP_VOCODER_SNAP_LOG);
  dap_smooth2_init(&v->s_q, log2f(v->q), a, DAP_VOCODER_SNAP_LOG);
  dap_smooth2_init(&v->s_formant, 0.0f, a, DAP_VOCODER_SNAP_SEMITONES);
  dap_smooth2_init(&v->s_flatten, v->flatten, a, DAP_VOCODER_SNAP);
  dap_smooth2_init(&v->s_unvoiced, 0.2f, a, DAP_VOCODER_SNAP);
  dap_smooth2_init(&v->s_mix, 1.0f, a, DAP_VOCODER_SNAP);
  dap_smooth2_init(&v->s_gain, 0.0f, a, DAP_VOCODER_SNAP_DB);
  dap_vocoder_set(v, DAP_VOCODER_ATTACK, 0.005f);
  dap_vocoder_set(v, DAP_VOCODER_RELEASE, 0.05f);
  dap_vocoder_set(v, DAP_VOCODER_UNVOICED, 0.2f);
  dap_vocoder_set(v, DAP_VOCODER_MIX, 1.0f);
  dap_vocoder_set(v, DAP_VOCODER_GAIN, 0.0f);
  dap_vocoder_update(v);
  dap_vocoder_reset(v);
}

/* One TPT SVF bandpass tick of four bands, constant 0 dB peak gain. */
DAP_INLINE dap_vocoder_f4 dap_vocoder_bandpass(dap_vocoder_state *s, const dap_vocoder_band *c, dap_vocoder_f4 x) {
  dap_vocoder_f4 v3 = x - s->s2;
  dap_vocoder_f4 v1 = c->a1 * s->s1 + c->a2 * v3;
  dap_vocoder_f4 v2 = s->s2 + c->a2 * s->s1 + c->a3 * v3;
  s->s1 = 2.0f * v1 - s->s1;
  s->s2 = 2.0f * v2 - s->s2;
  return c->k * v1;
}

DAP_INLINE dap_vocoder_f4 dap_vocoder_abs4(dap_vocoder_f4 x) {
  return (dap_vocoder_f4)((dap_vocoder_i4)x & 0x7fffffff);
}

/* Lanes of a where mask is set, else of b. */
DAP_INLINE dap_vocoder_f4 dap_vocoder_select4(dap_vocoder_i4 mask, dap_vocoder_f4 a, dap_vocoder_f4 b) {
  return (dap_vocoder_f4)(((dap_vocoder_i4)a & mask) | ((dap_vocoder_i4)b & ~mask));
}

DAP_INLINE dap_vocoder_f4 dap_vocoder_flush4(dap_vocoder_f4 x) {
  return dap_vocoder_select4(dap_vocoder_abs4(x) < 1e-20f, (dap_vocoder_f4){0.0f, 0.0f, 0.0f, 0.0f}, x);
}

DAP_INLINE dap_vocoder_f4 dap_vocoder_max4(dap_vocoder_f4 a, dap_vocoder_f4 b) {
  return dap_vocoder_select4(a > b, a, b);
}

/* The same tick, also giving the band's envelope k sqrt(max(v1^2 - v2 hp, v1^2)), hp = x - k v1 - v2 the highpass.
   For a sinusoid the three outputs satisfy BP^2 = LP HP as phasors (each is a polynomial in s over the same
   denominator), LP and HP are in antiphase and BP a quarter period from both, so v1^2 - v2 hp is constant: the
   band's squared amplitude at every frequency, without ripple and without the lowpass's leak of distant content.
   With several partials it is no longer exact; the max with v1^2 keeps it at least |band|. */
DAP_INLINE dap_vocoder_f4 dap_vocoder_bandpass_mag(dap_vocoder_state *s, const dap_vocoder_band *c, dap_vocoder_f4 x,
                                                   dap_vocoder_f4 *magnitude) {
  dap_vocoder_f4 v3 = x - s->s2;
  dap_vocoder_f4 v1 = c->a1 * s->s1 + c->a2 * v3;
  dap_vocoder_f4 v2 = s->s2 + c->a2 * s->s1 + c->a3 * v3;
  s->s1 = 2.0f * v1 - s->s1;
  s->s2 = 2.0f * v2 - s->s2;
  dap_vocoder_f4 square = v1 * v1, hp = x - c->k * v1 - v2, energy = square - v2 * hp;
  *magnitude = c->k * __builtin_elementwise_sqrt(dap_vocoder_max4(energy, square));
  return c->k * v1;
}

/* One carrier channel's bands: the bandpasses into band[], instant-attack followers of their envelopes
   (dap_vocoder_bandpass_mag) into env[], the strongest envelope into *peak. */
DAP_INLINE void dap_vocoder_carrier(dap_vocoder *v, int c, dap_vocoder_f4 x, dap_vocoder_f4 rel, dap_vocoder_f4 *band,
                                    dap_vocoder_f4 *env, float *peak) {
  dap_vocoder_f4 top = {0.0f, 0.0f, 0.0f, 0.0f};
  for (uint32_t j = 0; j < v->vectors; j++) {
    const dap_vocoder_band *syn = &v->syn[j];
    dap_vocoder_f4 e, prev = v->car_env[c][j];
    dap_vocoder_f4 stage = dap_vocoder_bandpass(&v->car[c][0][j], syn, x);
    dap_vocoder_f4 b = dap_vocoder_bandpass_mag(&v->car[c][1][j], syn, stage, &e);
    band[j] = b;
    env[j] = v->car_env[c][j] = dap_vocoder_select4(e > prev, e, e + rel * (prev - e));
    top = dap_vocoder_max4(top, env[j]);
  }
  *peak = fmaxf(fmaxf(top[0], top[1]), fmaxf(top[2], top[3]));
}

/* The weighted sum of one carrier channel's bands: band i times the modulator's envelope times plain + flat / limit,
   limit the largest carrier envelope of bands i - 1, i and i + 1, at least `floor`. */
DAP_INLINE float dap_vocoder_sum(const dap_vocoder *v, const dap_vocoder_f4 *band, const dap_vocoder_f4 *env,
                                 float floor) {
  dap_vocoder_f4 zero = {0.0f, 0.0f, 0.0f, 0.0f}, acc = zero, low = {floor, floor, floor, floor};
  for (uint32_t j = 0; j < v->vectors; j++) {
    dap_vocoder_f4 before = j ? env[j - 1] : zero, after = j + 1 < v->vectors ? env[j + 1] : zero;
    dap_vocoder_f4 left = __builtin_shufflevector(before, env[j], 3, 4, 5, 6);
    dap_vocoder_f4 right = __builtin_shufflevector(env[j], after, 1, 2, 3, 4);
    dap_vocoder_f4 limit = dap_vocoder_max4(dap_vocoder_max4(env[j], dap_vocoder_max4(left, right)), low);
    acc += v->env[j] * ((v->a_plain[j] + v->a_flat[j] / limit) * band[j]);
  }
  return (acc[0] + acc[1]) + (acc[2] + acc[3]);
}

DAP_INLINE void dap_vocoder_process(dap_vocoder *v, const float *car_l, const float *car_r, const float *mod_l,
                                    const float *mod_r, float *out_l, float *out_r, uint32_t frames) {
  uint32_t vectors = v->vectors;
  dap_vocoder_f4 att = {v->att, v->att, v->att, v->att}, rel = {v->rel, v->rel, v->rel, v->rel};
  float h1 = v->h1, h2 = v->h2;
  dap_vocoder_f4 band[2][DAP_VOCODER_VECTORS], env[2][DAP_VOCODER_VECTORS];
  if (frames) { /* a set after the first sample glides: end the smoothers' fresh state */
    dap_smooth2 *all[8] = {&v->s_low, &v->s_high, &v->s_q, &v->s_formant, &v->s_flatten, &v->s_unvoiced, &v->s_mix, &v->s_gain};
    for (int k = 0; k < 8; k++)
      if (!dap_smooth2_moving(all[k])) (void)dap_smooth2_next(all[k]);
  }
  for (uint32_t i = 0; i < frames; i++) {
    if (v->gliding) dap_vocoder_step(v);
    float cl = car_l[i], cr = car_r[i], m = 0.5f * (mod_l[i] + mod_r[i]);
    float fl = fmaxf(v->peak[0] * DAP_VOCODER_CAP, DAP_VOCODER_EPSILON);
    float fr = fmaxf(v->peak[1] * DAP_VOCODER_CAP, DAP_VOCODER_EPSILON);
    dap_vocoder_f4 mv = {m, m, m, m}, lv = {cl, cl, cl, cl}, rv = {cr, cr, cr, cr};
    for (uint32_t j = 0; j < vectors; j++) {
      const dap_vocoder_band *ana = &v->ana[j];
      dap_vocoder_f4 e, envelope = v->env[j];
      (void)dap_vocoder_bandpass_mag(&v->mod[1][j], ana, dap_vocoder_bandpass(&v->mod[0][j], ana, mv), &e);
      v->env[j] = e + dap_vocoder_select4(e > envelope, att, rel) * (envelope - e);
    }
    dap_vocoder_carrier(v, 0, lv, rel, band[0], env[0], &v->peak[0]);
    dap_vocoder_carrier(v, 1, rv, rel, band[1], env[1], &v->peak[1]);
    float sum_l = dap_vocoder_sum(v, band[0], env[0], fl), sum_r = dap_vocoder_sum(v, band[1], env[1], fr);
    /* Unvoiced: TPT highpass of the modulator, x - k band - low. */
    float v3 = m - h2, v1 = v->h_a1 * h1 + v->h_a2 * v3, v2 = h2 + v->h_a2 * h1 + v->h_a3 * v3;
    h1 = 2.0f * v1 - h1;
    h2 = 2.0f * v2 - h2;
    float hp = v->unvoiced * (m - v->h_k * v1 - v2);
    float wl = sum_l + hp, wr = sum_r + hp;
    if (v->bypass) {
      out_l[i] = cl;
      out_r[i] = cr;
    } else {
      out_l[i] = v->dry * cl + v->wet * wl;
      out_r[i] = v->dry * cr + v->wet * wr;
    }
  }
  v->h1 = dap_flush(h1);
  v->h2 = dap_flush(h2);
  v->peak[0] = dap_flush(v->peak[0]);
  v->peak[1] = dap_flush(v->peak[1]);
  for (uint32_t j = 0; j < DAP_VOCODER_VECTORS; j++) {
    v->env[j] = dap_vocoder_flush4(v->env[j]);
    for (int s = 0; s < 2; s++) {
      v->car_env[s][j] = dap_vocoder_flush4(v->car_env[s][j]);
      v->mod[s][j].s1 = dap_vocoder_flush4(v->mod[s][j].s1);
      v->mod[s][j].s2 = dap_vocoder_flush4(v->mod[s][j].s2);
      for (int c = 0; c < 2; c++) {
        v->car[c][s][j].s1 = dap_vocoder_flush4(v->car[c][s][j].s1);
        v->car[c][s][j].s2 = dap_vocoder_flush4(v->car[c][s][j].s2);
      }
    }
  }
}

#endif
