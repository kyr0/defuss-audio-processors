/* Pitch shifter: a phase vocoder that moves every spectral peak, with the bins around it, to its frequency times
   r = 2^((semitones + cents / 100) / 12), one output per input channel. After J. Laroche and M. Dolson, "New
   phase-vocoder techniques for pitch-shifting, harmonizing and other exotic effects", IEEE WASPAA 1999
   (https://www.ee.columbia.edu/~dpwe/papers/LaroD99-pvoc.pdf; section numbers below are that paper's), whose
   rotation keeps the bins of a region in the phase relations they had, the identity phase locking of J. Laroche and
   M. Dolson, "Improved phase vocoder time-scale modification of audio", IEEE Trans. Speech and Audio Processing 7(3),
   1999.

   Frames. n = the power of two nearest in octaves to 2048 x fs / 48000, at least 32: 2048 at 44.1 and 48 kHz (43 to
   46 ms), 4096 at 96 kHz, 1024 at 22.05 kHz. A periodic Hann window w, hop R = n/4 (the 75% overlap the paper
   requires for fractional shifts, 3.4), zero-phase frames (the frame's center sample at index 0, so a steady
   sinusoid has one phase across its main lobe). The inverse transform is windowed by w again and overlap-added; the
   sum of w^2 over the four frames that cover a sample is 3/2 for every sample, so the output is scaled by 2 / (3 n).
   A frame ends on every input sample R m - 1 (m = 1, 2, ...) counted from init or reset, and covers the n samples up
   to it.

   Per frame and channel:
   1. Peaks (3.2): bins whose magnitude exceeds both neighbours on each side (the left one of two equal bins) and
      1e-5 of the frame's largest; none in silence, the loudest bin if no other qualifies.
   2. Regions (3.2): each peak owns the bins after the previous peak's region up to the lowest bin between it and
      the next peak; the first region starts at 0 Hz, the last ends at Nyquist.
   3. Frequency f of each peak, in bins: f = k + princarg(dphi - k pi/2) 2/pi, dphi the phase advance of bin k over
      one hop, which is exact for a steady sinusoid within two bins of k. The paper takes the peak's bin or a parabola
      (3.3); neither reaches the 1-cent accuracy below. When the previous frame held under a tenth of the peak's
      magnitude at k, the vertex of a parabola through the log magnitudes of k - 1, k, k + 1 stands in.
   4. Shift (3.4): the region moves by delta = (r - 1) f bins. Each bin goes to floor(delta) bins higher and is split
      between that output bin and the next with weights 1 - fr and fr (fr = delta - floor(delta)): the paper's linear
      interpolation. Its mean gain over a hop is |M(fr)| with M(fr) = (1 - fr) G(fr) + fr G(fr - 1), G(x) the
      sum of w(j)^2 exp(-i 2 pi x j / n) over the frame over the sum of w(j)^2, 1 at whole bins and 0.906
      (-0.86 dB) at half a bin; a table of 1 / |M| in 1/64 bin steps (init) undoes it, which this library adds to
      the paper. Bins moved below 0 Hz are reflected with conjugation, bins above Nyquist dropped, overlapping
      regions added (3.4).
   5. Phase (3.5): the region is multiplied by exp(i theta), theta = theta' + (r - 1) f pi/2, theta' the rotation
      that the previous frame gave the region holding bin k; so each sinusoid's output phase advances by r times its
      own advance, and the bins of a region keep their phase differences.
   6. Onsets: a frame is an onset when its half-wave rectified magnitude flux, the sum over bins of
      max(0, |X| - |X'|), exceeds 0.4 of its magnitude sum (spectral flux, J. P. Bello et al., "A tutorial on onset
      detection in music signals", IEEE TSAP 13(5), 2005). In an onset frame, each region whose magnitude sum grew by
      more than 1.5 times since the previous frame restarts at theta = 0: its output phases are the analysis phases,
      so a new sound keeps the phase relations across regions that make it sharp. Regions that kept their level keep
      their rotation. A silent frame clears every rotation.
      HYPOTHESIS: the 0.4 threshold separates steady material from onsets; a numpy model of the frame analysis
      (2026-12-05) gave a flux share of at most 0.25 for steady white noise, 0.25 for a 440 Hz sine with 8 rad
      vibrato at 5 Hz, 0.20 for 50% tremolo, 0.04 for a triad, and 1.0 on the first frame of a sound after silence;
      falsifier: a steady sound whose flux share exceeds 0.4.
   7. Formants (formant on, r != 1): the log envelope E is a straight line, in log magnitude, between the peaks
      whose log magnitude lies above the mean log spectrum (the real cepstrum of the log magnitudes liftered to
      0.5 ms, which smooths over about 2 kHz), held flat beyond the first and last. Every bin b sent to the fractional
      position b + delta is multiplied by exp(E(b + delta) - E(b)), E interpolated: the envelope is divided out at
      the source and the unshifted envelope multiplied back at the destination. A plain liftered cepstrum averages
      the valleys between harmonics into the envelope; on the synthetic vowel of the tests (formants at 700 and
      1800 Hz, f0 110 to 330 Hz, +-7 semitones) it missed the envelope by 2.4 to 7.8 dB rms against 0.6 to 2.0 dB for
      the peak line (native builds of both, 2026-12-05).
   8. formantShift s (semitones, -12 to 12; s != 0, at any ratio, formant on or off): the envelope moves by s
      semitones from where the switch puts it. Every bin b sent to b + delta is multiplied by exp(E(q sigma') - E(b)),
      sigma' = 2^(-s / 12), E interpolated and held at its value at Nyquist: q = b + delta with formant on (the
      envelope kept in place, then moved by s), q = b with formant off (the envelope carried with the pitch, as
      without the step, and moved by s on top). At r = 1 both read the source bin, so formant on and off agree.
      Why the shift adds to the switch rather than replacing it: each control keeps one meaning, the switch where
      the envelope starts (kept or carried with the pitch) and formantShift how far it moves from there; formant on
      with a shift and semitones 0 is the plain formant shift that makes a voice sound smaller or larger on the same
      notes, and formant off keeps the envelope following an automated pitch. An absolute envelope position would
      make the switch do nothing whenever formantShift is not 0, and s = 0 leaves both paths as they were.
      VERIFIED (2026-12-06, the synthetic vowel of the tests at f0 110, 150 and 220 Hz, formantShift -5 and +4, at 0
      and +-7 semitones with formant on and at +7 with it off): the envelope shift that fits the output partials best
      (0.05 semitone steps) lies within 0.4 semitones of formantShift (worst +3.60 for +4 and -5.40 for -5); the
      partials sit 0.44 to 1.71 dB rms from the moved envelope and 5.2 to 7.0 dB from the unmoved one. A parabola
      through the partials around the first formant alone misplaces it by up to 2.3 semitones with partials 110 to
      220 Hz apart, at formantShift 0 as well, so the test fits the whole envelope. Cost (scripts/ab.mjs, 20
      rounds, stereo, +7 semitones): formantShift 4 against none, formant on: x1.03 in Node 26.13.1, x0.98 in Bun
      1.4.3 (the same envelope analysis); formant off: x1.30 and x1.34 (the envelope analysis then runs).

   Why this design. A two-tap delay-line shifter (crossfaded read heads) combs and flutters on chords; PSOLA needs
   one pitch period and so one voice. The classic phase-vocoder pitch shift time-stretches by r and resamples by 1/r,
   which costs in proportion to r and needs a resampler (2); peak shifting costs the same at every ratio and locks
   the phases of each region by construction. Linear interpolation of the fractional shift instead of whole-bin
   rounding (which 3.4 allows): with rounding, a frame's frequency jumps a bin whenever the rounding flips, which on
   the sweep of the tests (100 Hz to 2 kHz in 4 s, +5 semitones) moved the instantaneous frequency by up to 46 cents
   and the envelope by 0.97 dB, against 0.9 cents and 0.39 dB with interpolation (native builds, 2026-12-05).

   Parameters: semitones (-24 to 24), cents (-100 to 100), formant (0 off, 1 on: values from 0.5 are on), mix
   (0 to 1), formantShift (semitones, -12 to 12). The output is (1 - mix) x the delayed input + mix x the shifted
   signal; mix glides from the sample of a change along the one-pole of c/lib/smooth.h (10 ms, linear, taking the
   value within 1e-6), the same for every channel, and a mix that does not move is used as it is. semitones, cents,
   formant and formantShift take effect with the next frame, so a change anywhere in the hop before a frame's last
   sample gives the same output; they need no glide, because a new frame enters the overlap-add through its Hann
   window and the phases continue across a ratio change (step 5). Every parameter is clamped to its range, NaN to its
   lower bound. VERIFIED (2026-12-06, click probe of tests/click.ts): a mix jump to 25% and 75% scored 130.3 and
   42.8 at +7 semitones (312.3 and 135.3 at -5 semitones 30 cents) before the glide, 1.24 and 1.06 (1.24 and 1.08)
   with it; at 0 semitones the shifted path is the delayed input, so it scored 1.00 either way. The probe's 64
   samples end before a frame that saw the change reaches the output; over the latency plus 1,024 samples, jumps of
   semitones, cents and formantShift (on the synthetic vowel; formant on or off, at 0, +7 and -5 semitones) score
   0.96 to 1.00, no more than the steady signal.

   Latency: n - 1 samples (2,047 at 44.1 and 48 kHz): the output sample n - 1 samples after an input sample is the
   first that every frame covering that input has reached. The dry path of `mix` is delayed by as much. render()
   needs a tail of at least the latency to bring out the end of the input. At 0 semitones and 0 cents the shifted
   path runs as for any ratio: the rotations stay at exactly 1 and every bin stays in place, so the output is the
   delayed input up to the FFT round trip, not bit for bit. A path that skipped the vocoder at r = 1 would hide that
   round trip's error and switch paths, with a step, when an automated shift passes through 0. mix 0 gives the
   delayed input bit for bit.

   Memory, from one caller block (dap_pitch_shifter_bytes): per channel 4 n + 4 floats (input ring, overlap-add
   accumulator, previous spectrum, magnitudes, rotations), 32 KiB at n = 2048; shared, the PFFFT setup and about
   6.5 n floats of frame buffers. A reset clears every channel's state and restarts the frame count. A frame whose
   magnitudes are not numbers counts as silent and a peak frequency that is not finite falls back to the peak's bin,
   so a NaN or infinite input sample spoils the output only until it has left the frames.

   Speed, measured with Bun 1.4.3 on the author's machine (2026-12-05, other builds running): 17 to 46 ns per
   sample and channel (two sines, white noise) at +7 semitones, 29 to 59 with formant on, at 48 kHz.

   VERIFIED: per tests/effects/pitch_shifter.test.ts, at 48 kHz: sines from 100 Hz to 3 kHz shifted by -24 to +24
   semitones and -100 to +100 cents come out within 1 cent of their target frequency (measured within 0.001 cents),
   their level within 0.1 dB, the envelope ripple under 1 dB (measured at most 0.06 dB), and the residual after the
   best-fitting sine under -40 dB (measured -52.6 dB at worst, near the -51 dB hop-rate sidebands that 3.4 predicts).
   The partials of C5-E5-G5 move by the ratio within 1 cent at +7, -5, +12 and -12 semitones with levels within 0.5
   dB (measured 0.01 dB); for C4-E4-G4, whose partials lie 2.7 to 2.9 bins apart, within 1 cent and 2 dB (E4 loses up
   to 1.48 dB). A sweep from 100 Hz to 2 kHz in 4 s at +5 semitones stays within 2 cents (measured 0.9) and its
   envelope within 1 dB (measured 0.37). At 0 semitones and 0 cents, formant off or on, the output is the input
   delayed by 2,047 samples within -120 dB (measured -139.7 dB); an impulse comes out n - 1 samples late at 22.05,
   44.1, 48 and 96 kHz; mix 0 gives the delayed input bit for bit and mix 0.3 the linear blend. A pulse train after
   -60 dB noise keeps its 16 dB crest factor within 1 dB at +7, -5 and +12 semitones. On a synthetic vowel (f0 110,
   150 and 220 Hz, +-7 semitones) formant on keeps the partials on the original envelope within 2 dB rms (measured
   0.54 to 1.51), formant off moves the envelope with the pitch within 0.1 dB (measured 0.02). A shift change at
   frame 5000 and at 5119 give the same output, at 5120 and 4607 another; any split into process calls, with shift,
   cents and formant events, gives the same samples; a reset equals a fresh render of the rest; the left of a stereo
   render equals a mono render of the left. A NaN or infinite input sample at 10,000 leaves the output finite from
   10,000 + 2 n on (measured: the last non-finite sample at 12,047 for NaN, 13,822 for Inf). Each of these deliberate
   bugs fails the tests: no onset reset (crest test), no interpolation-loss gain (levels), whole-bin rounding
   (levels, sweep), the peak's bin instead of its measured frequency (frequencies). A mix glide follows the float
   one-pole as (1 - m) dry + m wet within 1e-6 at +7 semitones, and any split into process calls gives the same
   samples with formantShift and mix events.
   VERIFIED (2026-12-06): at formantShift 0 this build renders bit for bit what 5c848f2 renders (tmp/base build,
   Object.is per sample): the defaults; +7 semitones; -5 semitones 30 cents formant on mix 0.8; formant on at 0
   semitones; mono +12 formant on mix 0.3; -12 at mix 0; 44.1 kHz +3 formant on; 96 kHz +4; semitones, cents and
   formant events. scripts/ab.mjs (20 rounds, stereo, identical output): defaults 47.28 -> 46.76 ns per sample in
   Node 26.13.1, 43.94 -> 44.72 in Bun 1.4.3; +7 semitones formant on 74.05 -> 75.93 and 70.19 -> 69.91; with the mix
   gliding all the time (an event every 4,800 samples, +7 semitones) 51.29 -> 53.16 and 48.63 -> 51.64. */
#ifndef DAP_PITCH_SHIFTER_H
#define DAP_PITCH_SHIFTER_H

#include "../analysis/fft.h"
#include "../lib/smooth.h"

enum {
  DAP_PITCH_SHIFTER_SEMITONES = 0,
  DAP_PITCH_SHIFTER_CENTS = 1,
  DAP_PITCH_SHIFTER_FORMANT = 2,
  DAP_PITCH_SHIFTER_MIX = 3,
  DAP_PITCH_SHIFTER_FORMANT_SHIFT = 4,
  DAP_PITCH_SHIFTER_PARAMS = 5
};

#define DAP_PITCH_SHIFTER_GAINS 64          /* steps per bin of the interpolation-loss table */
#define DAP_PITCH_SHIFTER_FLOOR 1e-5f        /* peaks and the cepstrum's log floor: 100 dB under the frame's top */
#define DAP_PITCH_SHIFTER_ONSET 0.4f         /* frame onset: rectified flux above this share of the magnitude sum */
#define DAP_PITCH_SHIFTER_RISE 1.5f          /* region onset: its magnitude sum grew by this factor in one hop */
#define DAP_PITCH_SHIFTER_LIFTER 0.0005      /* cepstral cutoff in seconds of the mean log spectrum (formants) */
#define DAP_PITCH_SHIFTER_SNAP 1e-6f         /* mix: a glide this close takes its target */

typedef struct {
  float *ring;     /* n: the last n input samples */
  float *acc;      /* n: overlap-add accumulator, one slot per output sample still open */
  float *prev;     /* n + 2: previous frame's spectrum, bins 0 to n/2 as (re, im) pairs */
  float *mag_prev; /* half + 1: previous frame's magnitudes (onsets) */
  float *theta;    /* half + 1: phase rotation of each analysis bin's region in the previous frame */
} dap_pitch_shifter_channel;

typedef struct {
  dap_fft fft;
  dap_pitch_shifter_channel *ch;
  float *window;   /* n: zero-phase periodic Hann, 0.5 + 0.5 cos(2 pi j / n) */
  float *synth;    /* n: the same window over 1.5 n (overlap-add normalization and the unscaled inverse FFT) */
  float *x;        /* n + 2: windowed frame, then its spectrum, bins 0 to n/2 as (re, im) pairs */
  float *y;        /* n + 2: shifted spectrum (the same pairs), then the output frame */
  float *mag;      /* half + 5: magnitudes with two mirrored bins on each side */
  float *cep;      /* n: log magnitudes, their cepstrum, then the log envelope */
  float *logmag;   /* half + 1: log magnitudes (formants) */
  uint32_t *peaks; /* half + 1 */
  float gain[DAP_PITCH_SHIFTER_GAINS + 2];
  uint32_t n, half, hop, mask, channels, pos, count, lifter, formant;
  double ratio;
  float semitones, cents, mix, sample_rate;
  float formant_shift, envelope_scale; /* semitones, and 2^(-formant_shift / 12) */
  dap_smooth s_mix;                    /* the mix in use, gliding toward mix */
} dap_pitch_shifter;

/* FFT size: the power of two nearest (in octaves) to 2048 x sample_rate / 48000, at least 32. */
DAP_INLINE uint32_t dap_pitch_shifter_size(float sample_rate) {
  double target = (double)sample_rate * (2048.0 / 48000.0);
  uint32_t n = 32;
  while ((double)n * 1.4142135623730951 < target) n <<= 1;
  return n;
}

/* Latency in samples: the output is complete one frame minus one sample after its input. */
DAP_INLINE uint32_t dap_pitch_shifter_latency(float sample_rate) { return dap_pitch_shifter_size(sample_rate) - 1; }

DAP_INLINE size_t dap_pitch_shifter_align(size_t bytes) { return (bytes + 15u) & ~(size_t)15u; }

/* Bytes of caller memory for `channels` channels at `sample_rate`. */
DAP_INLINE size_t dap_pitch_shifter_bytes(float sample_rate, uint32_t channels) {
  size_t n = dap_pitch_shifter_size(sample_rate), h = n / 2, a;
  a = dap_pitch_shifter_align(dap_fft_bytes((uint32_t)n));
  a += dap_pitch_shifter_align(channels * sizeof(dap_pitch_shifter_channel));
  a += channels * (2 * dap_pitch_shifter_align(n * sizeof(float)) + dap_pitch_shifter_align((n + 2) * sizeof(float)) +
                   2 * dap_pitch_shifter_align((h + 1) * sizeof(float)));
  a += 3 * dap_pitch_shifter_align(n * sizeof(float)) + 2 * dap_pitch_shifter_align((n + 2) * sizeof(float));
  a += dap_pitch_shifter_align((h + 5) * sizeof(float));
  a += dap_pitch_shifter_align((h + 1) * sizeof(float));
  a += dap_pitch_shifter_align((h + 1) * sizeof(uint32_t));
  return a;
}

DAP_INLINE void *dap_pitch_shifter_carve(char **at, size_t bytes) {
  void *p = *at;
  *at += dap_pitch_shifter_align(bytes);
  return p;
}

DAP_INLINE void dap_pitch_shifter_ratio(dap_pitch_shifter *p) {
  p->ratio = exp2(((double)p->semitones + (double)p->cents / 100.0) / 12.0);
}

DAP_INLINE void dap_pitch_shifter_set(dap_pitch_shifter *p, uint32_t param, float value) {
  switch (param) {
    case DAP_PITCH_SHIFTER_SEMITONES: p->semitones = dap_clamp(value, -24.0f, 24.0f); dap_pitch_shifter_ratio(p); break;
    case DAP_PITCH_SHIFTER_CENTS: p->cents = dap_clamp(value, -100.0f, 100.0f); dap_pitch_shifter_ratio(p); break;
    case DAP_PITCH_SHIFTER_FORMANT: p->formant = dap_clamp(value, 0.0f, 1.0f) >= 0.5f; break;
    case DAP_PITCH_SHIFTER_MIX: dap_smooth_set(&p->s_mix, p->mix = dap_clamp(value, 0.0f, 1.0f)); break;
    case DAP_PITCH_SHIFTER_FORMANT_SHIFT:
      p->formant_shift = dap_clamp(value, -12.0f, 12.0f);
      p->envelope_scale = (float)exp2(-(double)p->formant_shift / 12.0);
      break;
    default: break;
  }
}

DAP_INLINE void dap_pitch_shifter_reset(dap_pitch_shifter *p) {
  uint32_t n = p->n, h = p->half;
  for (uint32_t c = 0; c < p->channels; c++) {
    dap_pitch_shifter_channel *ch = &p->ch[c];
    for (uint32_t j = 0; j < n; j++) ch->ring[j] = ch->acc[j] = 0.0f;
    for (uint32_t j = 0; j < n + 2; j++) ch->prev[j] = 0.0f;
    for (uint32_t k = 0; k <= h; k++) ch->mag_prev[k] = ch->theta[k] = 0.0f;
  }
  p->pos = p->count = 0;
  dap_smooth_reset(&p->s_mix);
}

/* Builds the shifter in `memory` (dap_pitch_shifter_bytes, 16-byte aligned). Returns 0, or -1 if the FFT fails. */
DAP_INLINE int dap_pitch_shifter_init(dap_pitch_shifter *p, float sample_rate, uint32_t channels, void *memory) {
  uint32_t n = dap_pitch_shifter_size(sample_rate), h = n / 2;
  char *at = (char *)memory;
  if (dap_fft_init(&p->fft, n, dap_pitch_shifter_carve(&at, dap_fft_bytes(n)))) return -1;
  p->n = n, p->half = h, p->hop = n / 4, p->mask = n - 1, p->channels = channels, p->sample_rate = sample_rate;
  p->ch = dap_pitch_shifter_carve(&at, channels * sizeof(dap_pitch_shifter_channel));
  for (uint32_t c = 0; c < channels; c++) {
    p->ch[c].ring = dap_pitch_shifter_carve(&at, n * sizeof(float));
    p->ch[c].acc = dap_pitch_shifter_carve(&at, n * sizeof(float));
    p->ch[c].prev = dap_pitch_shifter_carve(&at, (n + 2) * sizeof(float));
    p->ch[c].mag_prev = dap_pitch_shifter_carve(&at, (h + 1) * sizeof(float));
    p->ch[c].theta = dap_pitch_shifter_carve(&at, (h + 1) * sizeof(float));
  }
  p->window = dap_pitch_shifter_carve(&at, n * sizeof(float));
  p->synth = dap_pitch_shifter_carve(&at, n * sizeof(float));
  p->x = dap_pitch_shifter_carve(&at, (n + 2) * sizeof(float));
  p->y = dap_pitch_shifter_carve(&at, (n + 2) * sizeof(float));
  p->cep = dap_pitch_shifter_carve(&at, n * sizeof(float));
  p->logmag = dap_pitch_shifter_carve(&at, (h + 1) * sizeof(float));
  p->mag = dap_pitch_shifter_carve(&at, (h + 5) * sizeof(float));
  p->peaks = dap_pitch_shifter_carve(&at, (h + 1) * sizeof(uint32_t));
  for (uint32_t j = 0; j < n; j++) {
    double w = 0.5 + 0.5 * cos(2.0 * DAP_PI * (double)j / (double)n);
    p->window[j] = (float)w;
    p->synth[j] = (float)(w / (1.5 * (double)n));
  }
  /* gain[t] = 1 / |M(t / GAINS)|, the inverse of the mean gain of a frame shifted by a fraction f of a bin through
     linear interpolation: M(f) = (1 - f) G(f) + f G(f - 1), G(x) = sum_j w(j)^2 exp(-i 2 pi x j / n) / sum_j w(j)^2
     over the centered frame j in [-n/2, n/2). With z = exp(i 2 pi j / n), w^2 = 3/8 + (z + 1/z) / 4 +
     (z^2 + 1/z^2) / 16, and sum_j exp(-i 2 pi x j / n) = exp(i pi x / n) sin(pi x) / sin(pi x / n), which is n at
     x = 0 and 0 at the other integers. */
  static const double coef[5] = {1.0 / 16.0, 0.25, 0.375, 0.25, 1.0 / 16.0};
  for (uint32_t t = 0; t <= DAP_PITCH_SHIFTER_GAINS + 1; t++) {
    double f = (double)t / DAP_PITCH_SHIFTER_GAINS, re = 0.0, im = 0.0;
    for (int part = 0; part < 2; part++)
      for (int a = -2; a <= 2; a++) {
        double x = f - part - a, ph = DAP_PI * x / (double)n, d;
        if (x == floor(x)) d = x == 0.0 ? (double)n : 0.0;
        else d = sin(DAP_PI * x) / sin(ph);
        d *= coef[a + 2] * (part ? f : 1.0 - f);
        re += d * cos(ph), im += d * sin(ph);
      }
    p->gain[t] = (float)(0.375 * (double)n / sqrt(re * re + im * im));
  }
  uint32_t q = (uint32_t)(DAP_PITCH_SHIFTER_LIFTER * (double)sample_rate + 0.5);
  p->lifter = q < 1 ? 1 : q > h - 1 ? h - 1 : q;
  p->semitones = p->cents = 0.0f;
  p->ratio = 1.0;
  p->formant = 0;
  p->mix = 1.0f;
  p->formant_shift = 0.0f;
  p->envelope_scale = 1.0f;
  dap_smooth_init(&p->s_mix, p->mix, dap_smooth_coefficient(DAP_SMOOTH_SECONDS, sample_rate), DAP_PITCH_SHIFTER_SNAP);
  dap_pitch_shifter_reset(p);
  return 0;
}

DAP_INLINE double dap_pitch_shifter_wrap(double a) { return a - 2.0 * DAP_PI * floor(a / (2.0 * DAP_PI) + 0.5); }

/* atan2(y, x) for the phase advance of a peak, in double: the octant reduction z = min / max in [0, 1], then atan z =
   pi/4 + atan((z - 1) / (z + 1)) above tan(pi/8), so the series t - t^3/3 + ... runs on |t| <= 0.4142, where eleven
   terms leave under 4e-10 rad. VERIFIED (2026-12-06, 2,000,000 random pairs over 12 decades against Math.atan2):
   worst error 5.9e-11 rad; signed zeros, the axes and NaN match libm exactly; an infinite argument gives NaN, which
   the caller turns into the peak's own bin. Why not libm: per scripts/ab.mjs against libm's atan2 (2026-12-07, two
   runs of 16 rounds, load average 7 to 8, Node 26.13.1 / Bun 1.4.3) this module runs x0.98 / x0.95 and x0.97 /
   x0.97, faster in both runtimes, where float atan2f helped Node only (x0.93 Node, x1.02 Bun, 2026-12-06). The call
   stubbed out entirely ran x0.80, an upper bound the polynomial cannot reach: it still divides and evaluates eleven
   terms. */
DAP_INLINE double dap_pitch_shifter_atan2(double y, double x) {
  const double ax = fabs(x), ay = fabs(y), mx = ax > ay ? ax : ay, mn = ax > ay ? ay : ax;
  if (mx == 0.0) return signbit(x) ? copysign(DAP_PI, y) : copysign(0.0, y);
  double z = mn / mx, base = 0.0;
  if (z > 0.41421356237309503) base = 0.25 * DAP_PI, z = (z - 1.0) / (z + 1.0);
  const double z2 = z * z;
  double r = 1.0 / 21.0;
  r = -1.0 / 19.0 + z2 * r;
  r = 1.0 / 17.0 + z2 * r;
  r = -1.0 / 15.0 + z2 * r;
  r = 1.0 / 13.0 + z2 * r;
  r = -1.0 / 11.0 + z2 * r;
  r = 1.0 / 9.0 + z2 * r;
  r = -1.0 / 7.0 + z2 * r;
  r = 1.0 / 5.0 + z2 * r;
  r = -1.0 / 3.0 + z2 * r;
  r = base + z + z * z2 * r;
  if (ay > ax) r = 0.5 * DAP_PI - r;
  if (signbit(x)) r = DAP_PI - r;
  return copysign(r, y);
}

/* One analysis-modification-synthesis frame of channel ch over its last n input samples. */
static inline void dap_pitch_shifter_frame(dap_pitch_shifter *p, dap_pitch_shifter_channel *ch) {
  const uint32_t n = p->n, h = p->half, start = (p->pos + 1 + h) & p->mask;
  float *x = p->x, *y = p->y, *mag = p->mag + 2, *mag_prev = ch->mag_prev, *theta = ch->theta;
  const float *ring = ch->ring, *window = p->window;
  for (uint32_t j = 0, wrap = n - start; j < n; j++) x[j] = ring[j < wrap ? start + j : j - wrap] * window[j];
  dap_fft_forward(&p->fft, x, x);
  /* PFFFT's ordered layout keeps the real Nyquist bin in DC's imaginary slot; move it to the end, so that bins 0 to
     n/2 are uniform (re, im) pairs. */
  x[n] = x[1], x[n + 1] = x[1] = 0.0f;
  for (uint32_t k = 0; k <= h; k++) mag[k] = sqrtf(x[2 * k] * x[2 * k] + x[2 * k + 1] * x[2 * k + 1]);
  mag[-1] = mag[1], mag[-2] = mag[2], mag[h + 1] = mag[h - 1], mag[h + 2] = mag[h - 2];
  float top = 0.0f, total = 0.0f, flux = 0.0f;
  uint32_t loudest = 0;
  for (uint32_t k = 0; k <= h; k++) {
    if (mag[k] > top) top = mag[k], loudest = k;
    total += mag[k];
    flux += fmaxf(mag[k] - mag_prev[k], 0.0f);
  }
  if (!(top > 0.0f)) { /* silence: nothing to add; the next sound starts from its own phases */
    for (uint32_t k = 0; k <= h; k++) theta[k] = mag_prev[k] = 0.0f;
    for (uint32_t j = 0; j < n + 2; j++) ch->prev[j] = 0.0f;
    return;
  }
  /* Peaks: above both neighbours on each side (Laroche and Dolson 1999, 3.2), the left of two equal bins. */
  const float low = top * DAP_PITCH_SHIFTER_FLOOR;
  uint32_t np = 0;
  for (uint32_t k = 0; k <= h; k++) {
    float m = mag[k];
    if (m > low && m > mag[(int)k - 1] && m > mag[(int)k - 2] && m >= mag[k + 1] && m >= mag[k + 2]) p->peaks[np++] = k;
  }
  if (!np) p->peaks[np++] = loudest;
  /* Formant envelope (log): straight lines between the log magnitudes of the peaks that stand above the mean log
     spectrum, the real cepstrum of the log magnitudes liftered to its first `lifter` quefrencies. */
  const int moved = p->formant_shift != 0.0f, formant = (p->formant && p->ratio != 1.0) || moved;
  float *logenv = p->cep;
  if (formant) {
    float *lg = p->logmag, *cep = p->cep, *mean = y;
    for (uint32_t k = 0; k <= h; k++) lg[k] = cep[k] = logf(fmaxf(mag[k], low));
    for (uint32_t k = 1; k < h; k++) cep[n - k] = cep[k];
    dap_fft_forward(&p->fft, cep, cep); /* n x the cepstrum, real because the sequence is even */
    for (uint32_t j = 0; j < n; j++) mean[j] = 0.0f;
    mean[0] = cep[0];
    for (uint32_t q = 1; q <= p->lifter; q++) mean[q] = mean[n - q] = cep[2 * q];
    dap_fft_forward(&p->fft, mean, mean); /* n x the mean log magnitudes: bin k at [2k], DC [0], Nyquist [1] */
    const float scale = (float)n;
    uint32_t last = h + 1; /* the previous peak above the mean, none yet */
    for (uint32_t i = 0; i < np; i++) {
      const uint32_t k = p->peaks[i];
      if (!(lg[k] * scale > (k == 0 ? mean[0] : k == h ? mean[1] : mean[2 * k]))) continue;
      if (last > h)
        for (uint32_t b = 0; b < k; b++) logenv[b] = lg[k];
      else
        for (uint32_t b = last; b < k; b++)
          logenv[b] = lg[last] + (lg[k] - lg[last]) * (float)(b - last) / (float)(k - last);
      last = k;
    }
    if (last > h) /* no peak above the mean: a flat envelope */
      for (uint32_t b = 0; b <= h; b++) logenv[b] = lg[loudest];
    else
      for (uint32_t b = last; b <= h; b++) logenv[b] = lg[last];
  }
  for (uint32_t j = 0; j < n + 2; j++) y[j] = 0.0f;
  const double r1 = p->ratio - 1.0;
  const int onset = flux > DAP_PITCH_SHIFTER_ONSET * total;
  uint32_t lo = 0;
  for (uint32_t i = 0; i < np; i++) {
    const uint32_t k = p->peaks[i];
    uint32_t hi = h;
    if (i + 1 < np) { /* the region ends at the lowest bin before the next peak */
      hi = k + 1;
      for (uint32_t b = k + 2; b < p->peaks[i + 1]; b++)
        if (mag[b] < mag[hi]) hi = b;
    }
    /* The peak's frequency in bins: from the phase advance over one hop when the previous frame had it, else a
       parabola through the log magnitudes around it. */
    double f;
    const float xr = x[2 * k], xi = x[2 * k + 1];
    if (mag_prev[k] > 0.1f * mag[k]) {
      const float pr = ch->prev[2 * k], pim = ch->prev[2 * k + 1];
      double advance = dap_pitch_shifter_atan2((double)xi * pr - (double)xr * pim, (double)xr * pr + (double)xi * pim);
      f = (double)k + dap_pitch_shifter_wrap(advance - (double)(k & 3u) * (0.5 * DAP_PI)) * (2.0 / DAP_PI);
    } else {
      double a = log(fmax((double)mag[(int)k - 1], 1e-30)), b = log((double)mag[k]);
      double c = log(fmax((double)mag[k + 1], 1e-30));
      double den = a - 2.0 * b + c, off = den < 0.0 ? 0.5 * (a - c) / den : 0.0;
      f = (double)k + (off > 0.5 ? 0.5 : off < -0.5 ? -0.5 : off);
    }
    if (!(fabs(f - (double)k) <= 2.0)) f = (double)k; /* NaN or Inf input: keep the rotations finite */
    /* The region moves by delta bins: d whole bins, then a fraction fr by linear interpolation (3.4), each bin split
       between two output bins with the weights 1 - fr and fr; g undoes the interpolation's mean loss. */
    const double delta = r1 * f;
    const int d = (int)floor(delta);
    const double frac = (delta - (double)d) * DAP_PITCH_SHIFTER_GAINS;
    const uint32_t gi = (uint32_t)frac;
    const float fr = (float)(delta - (double)d);
    const float g = p->gain[gi] + (float)(frac - (double)gi) * (p->gain[gi + 1] - p->gain[gi]);
    float before = 0.0f, now = 0.0f;
    for (uint32_t b = lo; b <= hi; b++) before += mag_prev[b], now += mag[b];
    /* The rotation accumulates the frequency change times the hop (3.5); it restarts from 0, the analysis phases, on a
       region whose magnitudes rose by RISE in a frame whose flux exceeds ONSET. */
    const double th = onset && now > DAP_PITCH_SHIFTER_RISE * before ? 0.0
                      : dap_pitch_shifter_wrap((double)theta[k] + r1 * f * (0.5 * DAP_PI));
    const float zr = g * (float)cos(th), zi = g * (float)sin(th), w0 = 1.0f - fr;
    for (uint32_t b = lo; b <= hi; b++) {
      theta[b] = (float)th;
      int dest = (int)b + d;
      if (dest > (int)h) continue;
      float br = x[2 * b], bi = x[2 * b + 1];
      float vr = zr * br - zi * bi, vi = zi * br + zr * bi;
      if (formant) { /* the envelope wanted at the destination over the envelope at the source */
        float at;
        if (!moved) { /* formant on: the envelope at the fractional destination */
          int e0 = dest < 0 ? -dest : dest, e1 = dest + 1 < 0 ? -(dest + 1) : dest + 1 > (int)h ? (int)h : dest + 1;
          at = logenv[e0] + fr * (logenv[e1] - logenv[e0]);
        } else { /* formantShift: at the destination (formant on) or the source (off), moved by the shift */
          float q = (p->formant ? fabsf((float)dest + fr) : (float)b) * p->envelope_scale;
          q = q < (float)h ? q : (float)h;
          int e0 = (int)q, e1 = e0 < (int)h ? e0 + 1 : (int)h;
          at = logenv[e0] + (q - (float)e0) * (logenv[e1] - logenv[e0]);
        }
        float s = expf(at - logenv[b]);
        vr *= s, vi *= s;
      }
      for (int part = 0; part < 2; part++, dest++) {
        const float wgt = part ? fr : w0;
        float ur = vr * wgt, ui = vi * wgt;
        int to = dest;
        if (to > (int)h) break;
        if (to < 0) to = -to, ui = -ui; /* spilled below 0 Hz: reflected with conjugation (3.4) */
        y[2 * to] += ur, y[2 * to + 1] += ui; /* the imaginary parts at DC and Nyquist are dropped below */
      }
    }
    lo = hi + 1;
  }
  y[1] = y[n];
  dap_fft_inverse(&p->fft, y, y);
  float *acc = ch->acc;
  const float *synth = p->synth;
  for (uint32_t j = 0, wrap = n - start; j < n; j++) acc[j < wrap ? start + j : j - wrap] += y[j] * synth[j];
  for (uint32_t j = 0; j < n + 2; j++) ch->prev[j] = x[j];
  for (uint32_t k = 0; k <= h; k++) mag_prev[k] = mag[k];
}

/* in[c] and out[c] for c < channels; out may alias in. */
DAP_INLINE void dap_pitch_shifter_process(dap_pitch_shifter *p, const float *const *in, float *const *out,
                                          uint32_t frames) {
  const uint32_t mask = p->mask, hop = p->hop, channels = p->channels;
  uint32_t i = 0;
  while (i < frames) {
    uint32_t run = frames - i < hop - p->count ? frames - i : hop - p->count;
    uint32_t boundary = p->count + run == hop, plain = run - boundary;
    if (!dap_smooth_moving(&p->s_mix)) { /* a steady mix: each channel's run at once */
      const float wet = dap_smooth_next(&p->s_mix), dry = 1.0f - wet;
      for (uint32_t c = 0; c < channels; c++) {
        float *ring = p->ch[c].ring, *acc = p->ch[c].acc;
        const float *src = in[c] + i;
        float *dst = out[c] + i;
        for (uint32_t j = 0, pos = p->pos; j < plain; j++) {
          uint32_t w = (pos + j) & mask, r = (w + 1) & mask;
          ring[w] = src[j];
          dst[j] = ring[r] * dry + acc[r] * wet;
          acc[r] = 0.0f;
        }
      }
    } else { /* a gliding mix: sample by sample, every channel at the same mix */
      for (uint32_t j = 0, pos = p->pos; j < plain; j++) {
        const float wet = dap_smooth_next(&p->s_mix), dry = 1.0f - wet;
        uint32_t w = (pos + j) & mask, r = (w + 1) & mask;
        for (uint32_t c = 0; c < channels; c++) {
          float *ring = p->ch[c].ring, *acc = p->ch[c].acc;
          ring[w] = in[c][i + j];
          out[c][i + j] = ring[r] * dry + acc[r] * wet;
          acc[r] = 0.0f;
        }
      }
    }
    p->pos = (p->pos + plain) & mask;
    i += plain;
    if (!boundary) {
      p->count += plain;
      continue;
    }
    /* The sample that completes a hop: every channel's frame first, then its output. */
    const uint32_t r = (p->pos + 1) & mask;
    for (uint32_t c = 0; c < channels; c++) p->ch[c].ring[p->pos] = in[c][i];
    for (uint32_t c = 0; c < channels; c++) dap_pitch_shifter_frame(p, &p->ch[c]);
    const float wet = dap_smooth_next(&p->s_mix), dry = 1.0f - wet;
    for (uint32_t c = 0; c < channels; c++) {
      out[c][i] = p->ch[c].ring[r] * dry + p->ch[c].acc[r] * wet;
      p->ch[c].acc[r] = 0.0f;
    }
    p->pos = r;
    p->count = 0;
    i++;
  }
}

#endif
