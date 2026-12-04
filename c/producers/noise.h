/* Noise generator: white, pink or brown noise at a set RMS level, one independent, seeded stream per channel.

   White: PCG32 (M. E. O'Neill, "PCG: A Family of Simple Fast Space-Efficient Statistically Good Algorithms for Random
   Number Generation", Harvey Mudd College HMC-CS-2014-0905, 2014): a 64-bit LCG (multiplier 6364136223846793005,
   increment 1442695040888963407) with the XSH-RR output permutation. The top 24 bits of each 32-bit output, as a signed
   integer times 2^-23, give a sample on a uniform grid in [-1, 1) without rounding; its variance is 1/3. A stream's
   state is the splitmix64 mix (Steele, Lea and Flood, "Fast splittable pseudorandom number generators", OOPSLA 2014) of
   seed * 2^32 + stream: every (seed, stream) pair starts at its own pseudorandom point of the one 2^64-sample cycle,
   so two streams overlap within an hour at 768 kHz with a chance of about 3e-10 (2 * 2.8e9 / 2^64). PCG's own stream
   selection, one increment per channel, was the alternative; S. Vigna's critique of PCG (pcg.di.unimi.it) shows that
   streams differing only in their increment can be strongly correlated, so all channels share one increment.

   Pink: Paul Kellet's refined pink filter (music-dsp mailing list, archived at musicdsp.org as "Pink noise filter"):
   six one-pole sections and a one-sample delay of the white input, summed. Kellet states it lies within 0.05 dB of a
   -10 dB/decade (-3.01 dB/octave) line above 9.2 Hz at 44.1 kHz. The coefficients act per sample, so the band scales
   with the sample rate: it starts at 9.2 Hz * fs / 44.1 kHz, 10 Hz at 48 kHz, 20 Hz at 96 kHz, 40 Hz at 192 kHz.
   Voss-McCartney, the other common method, sums random generators updated at octave-spaced rates, and its spectrum
   depends on that update pattern; the filter is one fixed linear filter, seven multiply-adds per sample, whose
   response follows from its coefficients, so the test can hold the module to it sample for sample.

   Brown: a leaky integrator of white noise, y[n] = a y[n-1] + x[n] + c x[n-1], with a = exp(-2 pi 5 Hz / fs), so the
   -6.02 dB/octave slope of Brownian motion holds above about 20 Hz and the output stays bounded. Half of the power of
   a one-pole spectrum lies below its corner, so brown noise at a given RMS level is quieter in the audio band than
   white. The zero at -c, c = 0.152, corrects the integrator near Nyquist: 1 / (1 - z^-1) has the gain
   1 / (2 sin(w / 2)), not 1 / w, which puts a plain random walk 1.7 dB above the 1/f^2 line in the 16 kHz octave at
   48 kHz; with the zero the gain stays within 0.23 dB of 1 / w up to 0.417 fs. Both numbers and the minimax choice
   of c for that band come from the transfer functions (computed 2026-12-04). The zero costs one multiply-add.

   Parameters: color (0 white, 1 pink, 2 brown, rounded to the nearest), level in dB RMS (-120 to 0; the stationary
   RMS of each channel; peaks are higher: 4.8 dB above the RMS for white, more for pink and brown), seed (0 to
   16777215, its integer part). A seed change restarts the random sequence on the next sample and keeps the filter
   state; a color change clears the new color's filter; a reset restarts the sequence and clears the filters. The
   pink and brown filters start at rest, so their level builds up over the first tens of milliseconds (time constant
   of the slowest pole at 48 kHz: brown 32 ms, pink 18 ms). The level gain is the RMS target over the color's
   stationary RMS, sqrt(sum h^2 / 3), computed once in double from the coefficients as they are rounded to float.

   No libm call runs per sample. The filter states are driven by noise and never decay toward subnormal values: that
   would take thousands of zero draws in a row, and a draw is zero with probability 2^-24. So they skip dap_flush.
   No latency (a generator).

   VERIFIED: per tests/producers/noise.test.ts, a BigInt PCG32 and splitmix64 reproduce the published outputs of
   pcg-c-basic's pcg32-demo (seed 42, stream 54) and of splitmix64 from 0, and the module's white noise equals that
   reference's top 24 bits, scaled, bit for bit for three seeds on both channels. Pink and brown equal Kellet's filter
   and the integrator with its zero, run in double on the same draws, within 1e-5 of the level at 44.1, 48 and 96 kHz.
   Welch spectra of 40 s (library FFT, both channels, seed 3), in the ten octave bands from 31.25 Hz to 16 kHz (22 Hz
   to 22.6 kHz), fit slopes of -0.0004, -3.006 and -6.013 dB/octave at 48 kHz and -0.012, -3.018 and -6.024 dB/octave
   at 96 kHz, with no band farther than 0.1 dB from its line; over 20 other seeds the worst were 0.021 dB/octave and
   0.24 dB, which bounds the test at 0.04 and 0.35. The RMS of 60 s at -12 dB measures -11.999, -12.001 and -12.025
   dB; the same draws at -120 dB and 0 dB differ by the factor 1e-6. Channels and seeds are uncorrelated: |r| < 5 /
   sqrt(n) at every lag from 0 to 1,000 over one second. The same seed repeats its samples, and a reset repeats them
   from the start. */
#ifndef DAP_NOISE_H
#define DAP_NOISE_H

#include "../dap.h"

enum { DAP_NOISE_COLOR = 0, DAP_NOISE_LEVEL = 1, DAP_NOISE_SEED = 2, DAP_NOISE_PARAMS = 3 };
enum { DAP_NOISE_WHITE = 0, DAP_NOISE_PINK = 1, DAP_NOISE_BROWN = 2 };
#define DAP_NOISE_MAX_SEED 16777215.0f
#define DAP_NOISE_BROWN_CORNER 5.0     /* Hz, the leak of the integrator */
#define DAP_NOISE_BROWN_ZERO 0.152f    /* c: the zero at -c */

/* Kellet's refined filter: pole and input gain of each one-pole section, the direct gain and the delayed gain. */
static const float dap_noise_pink_pole[6] = {0.99886f, 0.99332f, 0.96900f, 0.86650f, 0.55000f, -0.7616f};
static const float dap_noise_pink_gain[6] = {0.0555179f, 0.0750759f, 0.1538520f, 0.3104856f, 0.5329522f, -0.0168980f};
#define DAP_NOISE_PINK_DIRECT 0.5362f
#define DAP_NOISE_PINK_DELAYED 0.115926f

typedef struct {
  uint64_t state; /* PCG32 state */
  uint32_t stream, seed, color;
  float level;    /* 10^(dB / 20) */
  float gain;     /* level * norm[color] */
  float norm[3];  /* 1 / stationary RMS of each color for the uniform input */
  float leak;     /* a of the brown integrator */
  float pink[7];  /* Kellet's b0..b6 */
  float brown, previous; /* integrator output and the previous white sample */
} dap_noise;

/* splitmix64's output function: a bijection of 64-bit words. */
DAP_INLINE uint64_t dap_noise_mix(uint64_t z) {
  z += 0x9e3779b97f4a7c15ull;
  z = (z ^ (z >> 30)) * 0xbf58476d1ce4e5b9ull;
  z = (z ^ (z >> 27)) * 0x94d049bb133111ebull;
  return z ^ (z >> 31);
}

/* PCG32, XSH-RR: one 32-bit output. */
DAP_INLINE uint32_t dap_noise_next(dap_noise *s) {
  uint64_t old = s->state;
  s->state = old * 6364136223846793005ull + 1442695040888963407ull;
  uint32_t shifted = (uint32_t)(((old >> 18) ^ old) >> 27), rot = (uint32_t)(old >> 59);
  return (shifted >> rot) | (shifted << ((32u - rot) & 31u));
}

/* Uniform on the grid k * 2^-23, k in [-2^23, 2^23): the top 24 bits, exact in float. */
DAP_INLINE float dap_noise_white(dap_noise *s) { return (float)((int32_t)dap_noise_next(s) >> 8) * 0x1p-23f; }

DAP_INLINE void dap_noise_clear(dap_noise *s) {
  for (int k = 0; k < 7; k++) s->pink[k] = 0.0f;
  s->brown = s->previous = 0.0f;
}

DAP_INLINE void dap_noise_reseed(dap_noise *s) { s->state = dap_noise_mix(((uint64_t)s->seed << 32) | s->stream); }

DAP_INLINE void dap_noise_reset(dap_noise *s) {
  dap_noise_reseed(s);
  dap_noise_clear(s);
}

DAP_INLINE void dap_noise_set(dap_noise *s, uint32_t param, float value) {
  switch (param) {
    case DAP_NOISE_COLOR: {
      uint32_t color = (uint32_t)dap_clamp(value + 0.5f, 0.0f, (float)DAP_NOISE_BROWN);
      if (color != s->color) dap_noise_clear(s);
      s->color = color;
      break;
    }
    case DAP_NOISE_LEVEL: /* 10^(dB / 20) through exp: musl's pow would almost double the module (10.8 KB, 6.0 KB) */
      s->level = (float)exp((double)dap_clamp(value, -120.0f, 0.0f) * (2.302585092994045684 / 20.0));
      break;
    case DAP_NOISE_SEED:
      s->seed = (uint32_t)dap_clamp(value, 0.0f, DAP_NOISE_MAX_SEED);
      dap_noise_reseed(s);
      break;
    default: return;
  }
  s->gain = s->level * s->norm[s->color];
}

/* Sum of h[n]^2 of Kellet's filter: sum_j sum_k g_j g_k / (1 - p_j p_k) for the sections, plus the direct term d at
   n = 0 and the delayed term e at n = 1 with their cross terms. */
DAP_INLINE double dap_noise_pink_energy(void) {
  double e = 0.0, h0 = 0.0, h1 = 0.0;
  for (int j = 0; j < 6; j++) {
    double gj = dap_noise_pink_gain[j], pj = dap_noise_pink_pole[j];
    h0 += gj, h1 += gj * pj;
    for (int k = 0; k < 6; k++) e += gj * dap_noise_pink_gain[k] / (1.0 - pj * dap_noise_pink_pole[k]);
  }
  double d = DAP_NOISE_PINK_DIRECT, l = DAP_NOISE_PINK_DELAYED;
  return e + d * d + 2.0 * d * h0 + l * l + 2.0 * l * h1;
}

/* `stream` tells the channels apart: the same seed on another stream is another, independent sequence. */
DAP_INLINE void dap_noise_init(dap_noise *s, float sample_rate, uint32_t stream) {
  s->stream = stream;
  s->seed = 0;
  s->color = DAP_NOISE_WHITE;
  s->leak = (float)exp(-2.0 * DAP_PI * DAP_NOISE_BROWN_CORNER / (double)sample_rate);
  /* Stationary variance for input variance 1/3: (1/3) sum h^2. Brown: h[0] = 1, h[n] = a^(n-1) (a + c). */
  double a = s->leak, c = DAP_NOISE_BROWN_ZERO;
  double brown = 1.0 + (a + c) * (a + c) / (1.0 - a * a);
  s->norm[DAP_NOISE_WHITE] = (float)sqrt(3.0);
  s->norm[DAP_NOISE_PINK] = (float)sqrt(3.0 / dap_noise_pink_energy());
  s->norm[DAP_NOISE_BROWN] = (float)sqrt(3.0 / brown);
  s->level = 0.0f;
  dap_noise_set(s, DAP_NOISE_LEVEL, -20.0f);
  dap_noise_reset(s);
}

DAP_INLINE float dap_noise_pink_tick(dap_noise *s, float x) {
  float *b = s->pink;
  for (int k = 0; k < 6; k++) b[k] = dap_noise_pink_pole[k] * b[k] + x * dap_noise_pink_gain[k];
  float y = b[0] + b[1] + b[2] + b[3] + b[4] + b[5] + b[6] + x * DAP_NOISE_PINK_DIRECT;
  b[6] = x * DAP_NOISE_PINK_DELAYED;
  return y;
}

DAP_INLINE float dap_noise_brown_tick(dap_noise *s, float x) {
  s->brown = s->leak * s->brown + (x + DAP_NOISE_BROWN_ZERO * s->previous);
  s->previous = x;
  return s->brown;
}

DAP_INLINE float dap_noise_tick(dap_noise *s) {
  float x = dap_noise_white(s);
  switch (s->color) {
    case DAP_NOISE_PINK: x = dap_noise_pink_tick(s, x); break;
    case DAP_NOISE_BROWN: x = dap_noise_brown_tick(s, x); break;
    default: break;
  }
  return s->gain * x;
}

DAP_INLINE void dap_noise_process(dap_noise *s, float *out, uint32_t frames) {
  dap_noise st = *s;
  switch (st.color) {
    case DAP_NOISE_PINK:
      for (uint32_t i = 0; i < frames; i++) out[i] = st.gain * dap_noise_pink_tick(&st, dap_noise_white(&st));
      break;
    case DAP_NOISE_BROWN:
      for (uint32_t i = 0; i < frames; i++) out[i] = st.gain * dap_noise_brown_tick(&st, dap_noise_white(&st));
      break;
    default:
      for (uint32_t i = 0; i < frames; i++) out[i] = st.gain * dap_noise_white(&st);
  }
  *s = st;
}

#endif
