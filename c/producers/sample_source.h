/* Sample player, ported from Vital (vendor/vital/src/synthesis/producers/sample_source.cpp, Sample and SampleSource,
   Copyright 2013-2019 Matt Tytel, GPL-3.0-or-later). It plays a loaded recording (mono or stereo, at its own sample
   rate) transposed by `transpose` + `tune` semitones, once, looped, or forward and backward (`bounce`), from its start
   or from a random position (`randomStart`), and outputs it panned and scaled by level^2 in stereo.

   How it resamples. Loading builds Vital's band-limited copies of each channel: the recording itself, one copy
   upsampled 2x by a 52-tap halfband interpolator, and copies halved again and again by a 55-tap lowpass decimator
   until fewer than 4 samples remain. Looping uses a second set filtered circularly. Playback runs in the 2x domain:
   the read step is 2^(semitones / 12) * recording rate / processing rate * 2 upsampled samples per output sample,
   and each block reads copy number floor(log2(step)) (the 2x copy below a step of 2, capped at the smallest copy),
   where the step is 1 to 2 of that copy's samples, with Catmull-Rom interpolation between them. A copy's decimators
   removed what lay above its own Nyquist frequency, so content that a transpose moves more than an octave past the
   output's Nyquist frequency is filtered out, while content in the top octave of the copy read folds back.
   VERIFIED: per tests/producers/sample_source.test.ts at 48 kHz, a 9 kHz tone transposed +24 semitones (36 kHz, step 1
   in its copy) comes out at least 60 dB down (measured 61), a 13 kHz tone at +12 (26 kHz) too (measured 68), and 5 kHz
   at +24 (20 kHz) passes within 1 dB; a recording at another sample rate plays at its own pitch within 0.01 Hz.
   VERIFIED: per a probe on 2026-12-04 (render of a looped 9 kHz sine recording at 48 kHz), 9 kHz at +23 (34 kHz, step
   1.89) folds back at -2 dB.
   Rejected alternative: resampling the recording to the processing rate once and interpolating that copy alone; it
   takes a sixth of the memory, but at a step of s it folds back everything above 1/s of the Nyquist frequency, where
   the copies limit the foldover to the top octave of one copy.

   Mapping onto this library's model. Vital's inputs are control-rate values (level is audio rate but constant here)
   plus the voice's reset trigger; here they are parameters, so the module is a generator with two outputs (left,
   right). Parameters and note-ons take effect at the next 64-sample boundary counted from the stream start, where the
   port computes Vital's process(64): within a block the read step and the pan gains glide linearly from the previous
   block's values, as in Vital, and a note-on sets both without a glide and restarts playback at 0 (or a random
   position). A fresh or reset instance has a note-on pending, as a Vital voice starts with one (voice_handler.cpp
   triggers kVoiceOn on the voice's reset output when a dead voice starts). A reset also returns the bounce direction,
   the glides and the random generator (std::mt19937, seed 0) to their initial state; the loaded recording stays.
   - transpose: semitones, -96 to 96 (Vital clamps transpose + tune to this range).
   - tune: semitones, -1 to 1.
   - level: Vital's amplitude control, 0 to sqrt 2; the gain is level^2 (2, or +6 dB, at most).
   - pan: -1 (left) to 1 (right), Vital's equal-power pan: gain sqrt 2 * sin1(1/8 -+ pan / 8), 1.0013 per side at 0.
   - loop, bounce, randomStart: switches (Vital's kLoop, kBounce, kRandomPhase). With loop and bounce on, playback runs
     forward and backward without end; with bounce alone it plays forward, backward and stops.
   - noteOn: the trigger (Vital's kVoiceOn on kReset); an event setting it to 1 (0.5 or more) restarts playback.
   Left out: keytracking (a single generator has transpose for that), transpose quantize, the phase output.
   VERIFIED: the defaults are Vital's sample parameters in vendor/vital/src/common/synth_parameters.cpp, which
   SampleModule passes on unscaled (sample_level is an audio-rate control, so its quadratic scale is not applied
   there; SampleSource squares it): sample_transpose -48 to 48, default 0; sample_tune -1 to 1, default 0;
   sample_level 0 to 1, default 0.70710678 (gain 0.5); sample_pan -1 to 1, default 0; sample_loop default 1 (on);
   sample_bounce and sample_random_phase default 0; sample_keytrack default 0 (off), which is what leaving keytracking
   out gives. Two ranges stay at SampleSource's clamps, wider than the parameters', explicitly: transpose -96 to 96
   (kMinTranspose, kMaxTranspose, applied to transpose plus tune) and level 0 to sqrt 2 (kMaxAmplitude); the
   recordings drive the level to 1.3. noteOn is the voice's note event.

   Vital's quirks this port keeps, because the recordings contain them: reading starts 3 samples of the chosen copy
   late (the copies carry 4 samples of padding, read from index 0); a sample that ends without loop holds its third
   to last value; the 2x copy loops through zero padding; and the loop copies below the recording's rate take their
   leading padding from the middle of the next larger copy (createBandLimitedBuffers reads loop_buffer, the previous
   level, where it meant the new one), which shows only at loop points of pitched-up loops.

   Memory and load time: about 6 floats per frame of capacity and channel, two channels, carved from the caller's block
   (dap_sample_source_floats); loading writes channel c to dap_sample_source_staging and builds the copies in place,
   about 1.1 ms per second of stereo at 48 kHz in Node 26 (see the SIMD note below). Live, that runs in the worklet's
   constructor on the audio thread.
   VERIFIED: per tests/producers/sample_source.test.ts, the port equals Vital's output bit for bit on twelve recorded
   cases (unity, transposed up and down, recordings at 44.1 and 96 kHz, loops in the 2x copy and in the copy halved
   twice, bounce with and without loop, random starts, pan and level changes, transpose changes with a note-on), and
   the 3-sample delay, pitch, loop period, bounce order and split invariance match their formulas. */
#ifndef DAP_SAMPLE_SOURCE_H
#define DAP_SAMPLE_SOURCE_H

#include <string.h>
#ifdef __wasm_simd128__
#include <wasm_simd128.h>
#endif

#include "../vital/futils.h"
#include "../vital/random_generator.h"

enum {
  DAP_SAMPLE_SOURCE_TRANSPOSE = 0,
  DAP_SAMPLE_SOURCE_TUNE = 1,
  DAP_SAMPLE_SOURCE_LEVEL = 2,
  DAP_SAMPLE_SOURCE_PAN = 3,
  DAP_SAMPLE_SOURCE_LOOP = 4,
  DAP_SAMPLE_SOURCE_BOUNCE = 5,
  DAP_SAMPLE_SOURCE_RANDOM_START = 6,
  DAP_SAMPLE_SOURCE_NOTE_ON = 7,
  DAP_SAMPLE_SOURCE_PARAMS = 8
};
#define DAP_SAMPLE_SOURCE_BLOCK 64u
#define DAP_SAMPLE_SOURCE_PAD 4u        /* Sample::kBufferSamples */
#define DAP_SAMPLE_SOURCE_MIN_SIZE 4u   /* Sample::kMinSize */
#define DAP_SAMPLE_SOURCE_MAX_LEVELS 40u /* 2 + one per halving of a 32-bit length */
#define DAP_SAMPLE_SOURCE_MAX_TRANSPOSE 96.0f
#define DAP_SAMPLE_SOURCE_MAX_AMPLITUDE 1.41421356237f
#define DAP_SAMPLE_SOURCE_UP_TAPS 52
#define DAP_SAMPLE_SOURCE_DOWN_TAPS 55

/* SampleSource's kUpsampleCoefficients (2x halfband interpolator) and kDownsampleCoefficients (decimating lowpass). */
static const float dap_sample_source_up[DAP_SAMPLE_SOURCE_UP_TAPS] = {
  -0.000159813115702086552469274316479186382f, 0.000225405365781280835058009159865832771f,
  -0.000378616814007205900686342525673921955f, 0.000594907533596884547516525643118256994f,
  -0.000890530515941817101682742574553230952f, 0.001284040046393844676508866342601322685f,
  -0.001796543223638378920792302295694753411f, 0.002451862103068884121692683208948437823f,
  -0.003276873018553504678107568537370752892f, 0.004302012661141991003987961050825106213f,
  -0.005561976429934398571952591794342879439f, 0.007097105459677621741576558633823879063f,
  -0.008955232561651555595050311353588767815f, 0.011195057708851860467369476737076183781f,
  -0.013890548104646217864033275191104621626f, 0.017139719620821350365424962092220084742f,
  -0.021077036318492142763503238711564335972f, 0.025897497908177177783350941808748757467f,
  -0.03189749744607761616776997470878995955f, 0.039555400754278852160084056777122896165f,
  -0.049699764879031965714162311087420675904f, 0.063901297378209126476278356676630210131f,
  -0.08553732517833501081128133591846562922f, 0.123410206086688845061871688812971115112f,
  -0.209837893291539345774765479291090741754f, 0.63582677174146173815216798175242729485f,
  0.63582677174146173815216798175242729485f, -0.209837893291539345774765479291090741754f,
  0.123410206086688845061871688812971115112f, -0.08553732517833501081128133591846562922f,
  0.063901297378209126476278356676630210131f, -0.049699764879031965714162311087420675904f,
  0.039555400754278852160084056777122896165f, -0.03189749744607761616776997470878995955f,
  0.025897497908177177783350941808748757467f, -0.021077036318492142763503238711564335972f,
  0.017139719620821350365424962092220084742f, -0.013890548104646217864033275191104621626f,
  0.011195057708851860467369476737076183781f, -0.008955232561651555595050311353588767815f,
  0.007097105459677621741576558633823879063f, -0.005561976429934398571952591794342879439f,
  0.004302012661141991003987961050825106213f, -0.003276873018553504678107568537370752892f,
  0.002451862103068884121692683208948437823f, -0.001796543223638378920792302295694753411f,
  0.001284040046393844676508866342601322685f, -0.000890530515941817101682742574553230952f,
  0.000594907533596884547516525643118256994f, -0.000378616814007205900686342525673921955f,
  0.000225405365781280835058009159865832771f, -0.000159813115702086552469274316479186382f};

static const float dap_sample_source_down[DAP_SAMPLE_SOURCE_DOWN_TAPS] = {
  -0.0013796309221920304f, -0.0008322130675804714f, 0.0030100376204235577f, 0.00666031332700994f,
  0.0040620073330527315f, -0.003019073425031439f, -0.004450269579432283f, 0.0030526281279541555f,
  0.007614361286489334f, -0.000546514301955849f, -0.010099270019478761f, -0.003465846383906444f,
  0.011760981765402261f, 0.009402148654924303f, -0.011429260748035207f, -0.016935843679984037f,
  0.008026778073943279f, 0.025557280950428782f, -0.0002093220301655805f, -0.03448379812688787f,
  -0.013983156365753766f, 0.04279770831566429f, 0.03889228625534586f, -0.049566024787935245f, -0.09025827224454164f,
  0.05398926693924448f, 0.31285587793730246f, 0.4444714418837066f, 0.31285587793730246f, 0.05398926693924448f,
  -0.09025827224454164f, -0.049566024787935245f, 0.03889228625534586f, 0.04279770831566429f, -0.013983156365753766f,
  -0.03448379812688787f, -0.0002093220301655805f, 0.025557280950428782f, 0.008026778073943279f,
  -0.016935843679984037f, -0.011429260748035207f, 0.009402148654924303f, 0.011760981765402261f,
  -0.003465846383906444f, -0.010099270019478761f, -0.000546514301955849f, 0.007614361286489334f,
  0.0030526281279541555f, -0.004450269579432283f, -0.003019073425031439f, 0.0040620073330527315f,
  0.00666031332700994f, 0.0030100376204235577f, -0.0008322130675804714f, -0.0013796309221920304f};

/* Vital's Sample: the loaded recording as band-limited copies per channel. Level 0 is the 2x copy, level 1 the
   recording, level k >= 2 holds ceil(length / 2^(k-1)) samples; every copy has DAP_SAMPLE_SOURCE_PAD samples of
   padding on each side. play[] are zero padded and filtered as one-shots, loop[] wrap around. */
typedef struct {
  float *mem[2];     /* per channel, dap_sample_source_floats(capacity) floats */
  uint32_t capacity; /* frames per channel */
  uint32_t length;   /* frames of the loaded recording, 0 for none */
  uint32_t stereo, levels;
  float sample_rate; /* of the recording */
  const float *play[2][DAP_SAMPLE_SOURCE_MAX_LEVELS], *loop[2][DAP_SAMPLE_SOURCE_MAX_LEVELS];
} dap_sample_source_sample;

typedef struct {
  float transpose, tune, level, pan;
  uint32_t loop, bounce, random_start;
} dap_sample_source_params;

/* Vital's SampleSource for one voice: lane 0 (left) and lane 1 (right) share the playback position. */
typedef struct {
  dap_sample_source_sample *sample;
  dap_vital_random_generator *random;
  float sample_rate;
  dap_sample_source_params next, cur; /* next: set since the last boundary; cur: applied at it */
  uint32_t note_on;                   /* a note-on waits for the next boundary */
  float pan_amplitude[2], phase_inc;  /* the targets of the current block */
  float index, fraction;              /* position in the 2x domain: whole samples and the fraction */
  uint32_t bouncing;                  /* playing backward */
  /* Per block: the glides, the copy read and the loop switches. */
  float cur_pan[2], delta_pan[2], cur_phase_inc, delta_phase_inc, phase_mult, audio_length, gain_level;
  const float *buffer[2];
  uint32_t loop_on, bounce_on;
  uint32_t phase; /* samples into the current 64-sample block */
} dap_sample_source;

/* Samples in the copy that halves one of `size` samples. */
DAP_INLINE uint32_t dap_sample_source_next_size(uint32_t size) { return (size + 1u) / 2u; }

/* Floats per channel that a recording of `frames` frames takes, in the order dap_sample_source_build carves them:
   level 1 played and looped, level 0, then each halving played and looped, every copy with its padding. Each term
   and the number of halvings grow with `frames`, so the capacity's count fits every shorter recording. */
DAP_INLINE uint64_t dap_sample_source_floats(uint32_t frames) {
  const uint64_t pad = 2u * DAP_SAMPLE_SOURCE_PAD;
  uint64_t total = 2u * (frames + pad) + (2u * (uint64_t)frames + pad);
  for (uint32_t size = frames; size >= DAP_SAMPLE_SOURCE_MIN_SIZE; size = dap_sample_source_next_size(size))
    total += 2u * (dap_sample_source_next_size(size) + pad);
  return total;
}

/* getInterpolatedSample: the halfband value between x[index] and x[index + 1], the taps truncated at the ends. */
DAP_INLINE float dap_sample_source_interpolated(const float *x, int32_t index, int32_t size) {
  const int32_t radius = DAP_SAMPLE_SOURCE_UP_TAPS / 2;
  int32_t start = index - radius + 1 > 0 ? index - radius + 1 : 0;
  int32_t end = index + radius < size - 1 ? index + radius : size - 1;
  float total = 0.0f;
  for (int32_t i = start; i <= end; i++) total += dap_sample_source_up[i - index + radius - 1] * x[i];
  return total;
}

/* getFilteredSample: the decimator's value at x[index], the taps truncated at the ends. */
DAP_INLINE float dap_sample_source_filtered(const float *x, int32_t index, int32_t size) {
  const int32_t radius = DAP_SAMPLE_SOURCE_DOWN_TAPS / 2;
  int32_t start = index - radius > 0 ? index - radius : 0;
  int32_t end = index + radius < size - 1 ? index + radius : size - 1;
  float total = 0.0f;
  for (int32_t i = start; i <= end; i++) total += dap_sample_source_down[i - index + radius] * x[i];
  return total;
}

/* getFilteredLoopSample: the same with the taps wrapped around the recording. */
DAP_INLINE float dap_sample_source_filtered_loop(const float *x, int32_t index, int32_t size) {
  const int32_t radius = DAP_SAMPLE_SOURCE_DOWN_TAPS / 2;
  float total = 0.0f;
  if (index - radius >= 0 && index + radius < size) /* inside: the wrap is the identity */
    for (int32_t i = index - radius; i <= index + radius; i++) total += dap_sample_source_down[i - index + radius] * x[i];
  else
    for (int32_t i = index - radius; i <= index + radius; i++)
      total += dap_sample_source_down[i - index + radius] * x[((int64_t)i + (int64_t)size * radius) % size];
  return total;
}

/* Building the copies takes about 160 multiply-adds per recorded frame and channel. Neighboring outputs are independent
   sums, so with Wasm SIMD eight of them run in the lanes of two f32x4, each lane adding its taps in the scalar order:
   the same floats bit for bit. Two vectors instead of one hide the latency of the add chains. Only outputs whose taps
   all lie inside the recording go through the lanes; the ends stay scalar.
   VERIFIED: per an interleaved A/B on 2026-12-04 (10 s of stereo at 48 kHz, median of 8 loads), the scalar build takes
   38.1 ms, one f32x4 15.7 ms and two 10.9 ms in Node 26 (45.5, 16.7 and 12.9 ms in Bun 1.4.3), and every recorded case
   stays equal to Vital's output. */

/* The odd samples of the 2x copy for x[i], i in [from, to), every tap inside x (from >= 25, to <= size - 26), written
   between the even ones (x itself) at dst[2i], dst[2i + 1]. Returns where it stopped. */
DAP_INLINE uint32_t dap_sample_source_upsample_inside(const float *x, float *dst, uint32_t from, uint32_t to) {
  uint32_t i = from;
#ifdef __wasm_simd128__
  for (; i + 8u <= to; i += 8u) {
    const float *p = x + i - (DAP_SAMPLE_SOURCE_UP_TAPS / 2 - 1);
    v128_t total0 = wasm_f32x4_splat(0.0f), total1 = total0;
    for (int k = 0; k < DAP_SAMPLE_SOURCE_UP_TAPS; k++) {
      v128_t c = wasm_f32x4_splat(dap_sample_source_up[k]);
      total0 = wasm_f32x4_add(total0, wasm_f32x4_mul(c, wasm_v128_load(p + k)));
      total1 = wasm_f32x4_add(total1, wasm_f32x4_mul(c, wasm_v128_load(p + k + 4)));
    }
    v128_t even0 = wasm_v128_load(x + i), even1 = wasm_v128_load(x + i + 4u);
    wasm_v128_store(dst + 2u * i, wasm_i32x4_shuffle(even0, total0, 0, 4, 1, 5));
    wasm_v128_store(dst + 2u * i + 4u, wasm_i32x4_shuffle(even0, total0, 2, 6, 3, 7));
    wasm_v128_store(dst + 2u * i + 8u, wasm_i32x4_shuffle(even1, total1, 0, 4, 1, 5));
    wasm_v128_store(dst + 2u * i + 12u, wasm_i32x4_shuffle(even1, total1, 2, 6, 3, 7));
  }
#else
  (void)x, (void)dst, (void)to;
#endif
  return i;
}

/* dst[i] = the decimator at x[2i] for i in [from, to), every tap inside x (2 from >= 27, 2 to + 26 <= size), where
   the played and the looped filter agree. It reads one float past the last tap, which the padding holds. */
DAP_INLINE uint32_t dap_sample_source_decimate_inside(const float *x, float *dst, uint32_t from, uint32_t to) {
  uint32_t i = from;
#ifdef __wasm_simd128__
  for (; i + 8u <= to; i += 8u) {
    const float *p = x + 2u * i - DAP_SAMPLE_SOURCE_DOWN_TAPS / 2;
    v128_t total0 = wasm_f32x4_splat(0.0f), total1 = total0;
    for (int k = 0; k < DAP_SAMPLE_SOURCE_DOWN_TAPS; k++) {
      v128_t c = wasm_f32x4_splat(dap_sample_source_down[k]);
      v128_t a = wasm_v128_load(p + k), b = wasm_v128_load(p + k + 4), d = wasm_v128_load(p + k + 8);
      v128_t e = wasm_v128_load(p + k + 12);
      total0 = wasm_f32x4_add(total0, wasm_f32x4_mul(c, wasm_i32x4_shuffle(a, b, 0, 2, 4, 6)));
      total1 = wasm_f32x4_add(total1, wasm_f32x4_mul(c, wasm_i32x4_shuffle(d, e, 0, 2, 4, 6)));
    }
    wasm_v128_store(dst + i, total0);
    wasm_v128_store(dst + i + 4u, total1);
  }
#else
  (void)x, (void)dst, (void)to;
#endif
  return i;
}

/* One halving: dst[i] for i < count from x of `size` samples, wrapped at the ends when `loop`. */
DAP_INLINE void dap_sample_source_decimate(const float *x, float *dst, int32_t size, int32_t count, int loop) {
  const int32_t radius = DAP_SAMPLE_SOURCE_DOWN_TAPS / 2;
  int32_t inside_from = (radius + 1) / 2, inside_to = size >= 2 * radius + 1 ? (size - 1 - radius) / 2 + 1 : 0;
  if (inside_to > count) inside_to = count;
  int32_t i = 0;
  for (; i < count; i++) {
    if (i >= inside_from && i < inside_to) {
      int32_t next = (int32_t)dap_sample_source_decimate_inside(x, dst, (uint32_t)i, (uint32_t)inside_to);
      if (next > i) {
        i = next - 1;
        continue;
      }
    }
    dst[i] = loop ? dap_sample_source_filtered_loop(x, 2 * i, size) : dap_sample_source_filtered(x, 2 * i, size);
  }
}

/* createBandLimitedBuffers for one channel whose recording already sits at mem + PAD (dap_sample_source_staging).
   Fills play[]/loop[] and returns the number of levels. Every copy is zeroed first, as Vital's fresh arrays are. */
DAP_INLINE uint32_t dap_sample_source_build(float *mem, uint32_t frames, const float **play, const float **loop) {
  const uint32_t P = DAP_SAMPLE_SOURCE_PAD;
  float *p1 = mem, *l1 = p1 + frames + 2u * P, *p0 = l1 + frames + 2u * P, *next = p0 + 2u * frames + 2u * P;
  for (uint32_t i = 0; i < P; i++) p1[i] = p1[frames + P + i] = 0.0f;
  memset(l1, 0, (frames + 2u * P) * sizeof(float));
  memcpy(l1 + P, p1 + P, frames * sizeof(float));
  for (uint32_t i = 0; i < P; i++) {
    l1[i] = l1[frames + i];
    l1[frames + P + i] = l1[P + i];
  }
  /* Level 0: the 2x copy of the played recording; Vital's loop copy of it is the same array, zero padding included. */
  memset(p0, 0, (2u * frames + 2u * P) * sizeof(float));
  const uint32_t inside_from = DAP_SAMPLE_SOURCE_UP_TAPS / 2 - 1;
  const uint32_t inside_to = frames > DAP_SAMPLE_SOURCE_UP_TAPS / 2 ? frames - DAP_SAMPLE_SOURCE_UP_TAPS / 2 : 0;
  for (uint32_t i = 0; i < frames; i++) {
    if (i >= inside_from && i < inside_to) {
      uint32_t next = dap_sample_source_upsample_inside(p1 + P, p0 + P, i, inside_to);
      if (next > i) {
        i = next - 1u;
        continue;
      }
    }
    p0[P + 2u * i] = p1[P + i];
    p0[P + 2u * i + 1u] = dap_sample_source_interpolated(p1 + P, (int32_t)i, (int32_t)frames);
  }
  play[0] = loop[0] = p0;
  play[1] = p1;
  loop[1] = l1;
  uint32_t levels = 2;
  const float *pb = p1, *lb = l1;
  for (uint32_t size = frames; size >= DAP_SAMPLE_SOURCE_MIN_SIZE; size = dap_sample_source_next_size(size)) {
    uint32_t next_size = dap_sample_source_next_size(size);
    float *np = next, *nl = next + next_size + 2u * P;
    next = nl + next_size + 2u * P;
    memset(np, 0, 2u * (next_size + 2u * P) * sizeof(float));
    dap_sample_source_decimate(pb + P, np + P, (int32_t)size, (int32_t)next_size, 0);
    dap_sample_source_decimate(lb + P, nl + P, (int32_t)size, (int32_t)next_size, 1);
    for (uint32_t i = 0; i < P; i++) {
      nl[i] = lb[next_size + i]; /* Vital's: the previous copy, see the header */
      nl[next_size + P + i] = nl[P + i];
    }
    play[levels] = np;
    loop[levels] = nl;
    levels++;
    pb = np;
    lb = nl;
  }
  return levels;
}

DAP_INLINE void dap_sample_source_sample_init(dap_sample_source_sample *b, float *left, float *right, uint32_t capacity) {
  b->mem[0] = left;
  b->mem[1] = right;
  b->capacity = capacity;
  b->length = b->stereo = b->levels = 0;
  b->sample_rate = 0.0f;
}

/* Where channel `channel` of a recording of `frames` frames goes before dap_sample_source_load, or 0 if it does not
   fit. Writing there overwrites the loaded recording, so asking unloads it. */
DAP_INLINE float *dap_sample_source_staging(dap_sample_source_sample *b, uint32_t channel, uint32_t frames) {
  if (channel >= 2u || frames > b->capacity) return 0;
  b->length = 0;
  return b->mem[channel] + DAP_SAMPLE_SOURCE_PAD;
}

/* Sample::loadSample for the recording staged in channels 0 .. channels - 1: 1 (mono) or 2 (stereo) channels, at most
   the capacity in frames, recorded at 1 kHz to 768 kHz. 0 frames unloads. Returns 0 on success, -1 if rejected. The
   playback position is kept, as in Vital, and clamped to the new length at the next block. */
DAP_INLINE int dap_sample_source_load(dap_sample_source_sample *b, uint32_t channels, uint32_t frames, float sample_rate) {
  b->length = 0;
  if (channels < 1u || channels > 2u || frames > b->capacity || !(sample_rate >= 1000.0f && sample_rate <= 768000.0f))
    return -1;
  for (uint32_t c = 0; c < channels; c++) b->levels = dap_sample_source_build(b->mem[c], frames, b->play[c], b->loop[c]);
  if (channels == 1u)
    for (uint32_t k = 0; k < b->levels; k++) {
      b->play[1][k] = b->play[0][k];
      b->loop[1][k] = b->loop[0][k];
    }
  b->stereo = channels == 2u;
  b->sample_rate = sample_rate;
  b->length = frames;
  return 0;
}

DAP_INLINE void dap_sample_source_set(dap_sample_source *s, uint32_t param, float value) {
  dap_sample_source_params *n = &s->next;
  switch (param) {
    case DAP_SAMPLE_SOURCE_TRANSPOSE:
      n->transpose = dap_clamp(value, -DAP_SAMPLE_SOURCE_MAX_TRANSPOSE, DAP_SAMPLE_SOURCE_MAX_TRANSPOSE);
      break;
    case DAP_SAMPLE_SOURCE_TUNE: n->tune = dap_clamp(value, -1.0f, 1.0f); break;
    case DAP_SAMPLE_SOURCE_LEVEL: n->level = dap_clamp(value, 0.0f, DAP_SAMPLE_SOURCE_MAX_AMPLITUDE); break;
    case DAP_SAMPLE_SOURCE_PAN: n->pan = dap_clamp(value, -1.0f, 1.0f); break;
    case DAP_SAMPLE_SOURCE_LOOP: n->loop = dap_clamp(value, 0.0f, 1.0f) >= 0.5f; break;
    case DAP_SAMPLE_SOURCE_BOUNCE: n->bounce = dap_clamp(value, 0.0f, 1.0f) >= 0.5f; break;
    case DAP_SAMPLE_SOURCE_RANDOM_START: n->random_start = dap_clamp(value, 0.0f, 1.0f) >= 0.5f; break;
    case DAP_SAMPLE_SOURCE_NOTE_ON: s->note_on |= dap_clamp(value, 0.0f, 1.0f) >= 0.5f; break;
    default: break;
  }
}

/* Back to the state of a fresh SampleSource whose voice starts: position 0, forward, no glide, seed 0, a note-on
   pending. The loaded recording stays. */
DAP_INLINE void dap_sample_source_reset(dap_sample_source *s) {
  s->index = s->fraction = 0.0f;
  s->bouncing = 0;
  s->pan_amplitude[0] = s->pan_amplitude[1] = s->phase_inc = 0.0f;
  s->note_on = 1;
  dap_vital_random_init(s->random, 0.0f, 1.0f, 0u);
}

DAP_INLINE void dap_sample_source_init(dap_sample_source *s, float sample_rate, dap_sample_source_sample *sample,
                                       dap_vital_random_generator *random) {
  s->sample = sample;
  s->random = random;
  s->sample_rate = sample_rate;
  s->next = (dap_sample_source_params){ .level = 0.70710678f, .loop = 1 };
  s->cur = s->next;
  s->phase = 0;
  dap_sample_source_reset(s);
}

/* SampleSource::process up to its per-sample loop, for one 64-sample block with the parameters latched at its start:
   the new targets, the note-on, the copy to read and the glides. Keytracking and transpose quantize are off. */
DAP_INLINE void dap_sample_source_block(dap_sample_source *s) {
  const dap_sample_source_params *c = &s->cur;
  const dap_sample_source_sample *b = s->sample;
  int reset = (int)s->note_on;
  s->note_on = 0;
  if (!b->length) return;

  float current_pan[2] = {s->pan_amplitude[0], s->pan_amplitude[1]};
  float pan = dap_vital_clamp(c->pan, -1.0f, 1.0f);
  s->pan_amplitude[0] = dap_vital_f_pan_amplitude(pan, 0);
  s->pan_amplitude[1] = dap_vital_f_pan_amplitude(pan, 1);

  float transpose = 0.0f + c->transpose; /* input_midi (0 without keytracking) + transpose */
  transpose = dap_vital_clamp(transpose + c->tune, -DAP_SAMPLE_SOURCE_MAX_TRANSPOSE, DAP_SAMPLE_SOURCE_MAX_TRANSPOSE);
  float sample_rate_ratio = (1.0f * b->sample_rate) / s->sample_rate;
  float current_phase_inc = s->phase_inc;
  s->phase_inc = dap_vital_cents_to_ratio(transpose * DAP_VITAL_CENTS_PER_NOTE) * sample_rate_ratio * 2.0f;

  float audio_length = (float)(int32_t)(b->length * 2u);
  for (int k = 0; k < 2; k++) current_pan[k] = dap_vital_mask_load(current_pan[k], s->pan_amplitude[k], reset);
  current_phase_inc = dap_vital_mask_load(current_phase_inc, s->phase_inc, reset);
  s->bouncing = s->bouncing && !reset;
  float reset_offset = 0.0f * current_phase_inc; /* the trigger offset: note-ons land on block starts */
  float reset_value = -reset_offset;
  if (c->random_start) {
    float other_voice = dap_vital_random_next(s->random) * audio_length; /* lanes 2 and 3, not played here */
    reset_value = dap_vital_mask_load(other_voice, dap_vital_random_next(s->random) * audio_length, 1);
    reset_value -= reset_offset;
  }
  s->index = dap_vital_mask_load(s->index, dap_vital_floor(reset_value), reset);
  s->fraction = dap_vital_mask_load(s->fraction, reset_value - s->index, reset);

  s->loop_on = c->loop;
  s->bounce_on = c->bounce;
  if (!c->bounce) s->bouncing = 0;

  /* getActiveIndex: octaves = ilog2(max((int)step, 1)), capped at the smallest copy. */
  int32_t step = dap_vital_to_int(s->phase_inc);
  uint32_t octave = 31u - (uint32_t)__builtin_clz((uint32_t)(step > 1 ? step : 1));
  if (octave > b->levels - 1u) octave = b->levels - 1u;
  int use_loop = c->loop && !c->bounce;
  for (int k = 0; k < 2; k++) s->buffer[k] = use_loop ? b->loop[k][octave] : b->play[k][octave];
  s->phase_mult = 1.0f / (float)(1u << octave);

  const float sample_inc = 1.0f / (float)DAP_SAMPLE_SOURCE_BLOCK;
  for (int k = 0; k < 2; k++) {
    s->delta_pan[k] = (s->pan_amplitude[k] - current_pan[k]) * sample_inc;
    s->cur_pan[k] = current_pan[k];
  }
  s->delta_phase_inc = (s->phase_inc - current_phase_inc) * sample_inc;
  s->cur_phase_inc = current_phase_inc;
  s->index = dap_vital_min(s->index, audio_length);
  s->audio_length = audio_length;
  s->gain_level = dap_vital_clamp(c->level, 0.0f, DAP_SAMPLE_SOURCE_MAX_AMPLITUDE);
}

/* One sample of SampleSource::process: the raw value from the chosen copy, the step, the loop or bounce at the end,
   then the levelled output. */
DAP_INLINE void dap_sample_source_tick(dap_sample_source *s, float *left, float *right) {
  if (s->phase == 0) {
    s->cur = s->next;
    dap_sample_source_block(s);
  }
  s->phase = (s->phase + 1u) % DAP_SAMPLE_SOURCE_BLOCK;
  if (!s->sample->length) {
    *left = *right = 0.0f;
    return;
  }
  float audio_length = s->audio_length;
  int bouncing = (int)s->bouncing;
  s->cur_phase_inc += s->delta_phase_inc;

  float adjusted = dap_vital_mask_load(s->index, audio_length - s->index, bouncing);
  float index_phase = dap_vital_max(adjusted, 0.0f) * s->phase_mult;
  float fraction_phase = s->fraction * s->phase_mult;
  int32_t start = dap_vital_floor_to_int(index_phase);
  float t = index_phase - dap_vital_to_float(start) + fraction_phase;
  t = dap_vital_mask_load(t, 1.0f - t, bouncing);
  float w[4];
  dap_vital_catmull_weights(t, w);
  float raw_left = dap_vital_weighted_sum(w, s->buffer[0] + start);
  float raw_right = dap_vital_weighted_sum(w, s->buffer[1] + start);

  s->fraction += s->cur_phase_inc;
  float increment = dap_vital_floor(s->fraction);
  s->fraction -= increment;
  s->index += increment;
  int done = s->index >= audio_length;
  int bounced = done && !bouncing && s->bounce_on;
  int loop_over = done && (bouncing || !s->bounce_on) && s->loop_on;
  s->bouncing = (bounced || bouncing) && !loop_over;
  s->index = dap_vital_mask_load(s->index, s->index - audio_length, bounced || loop_over);
  s->index = dap_vital_min(audio_length, s->index);
  if (done) s->fraction = 0.0f;

  s->cur_pan[0] += s->delta_pan[0];
  s->cur_pan[1] += s->delta_pan[1];
  float level = s->gain_level;
  *left = s->cur_pan[0] * level * level * raw_left;
  *right = s->cur_pan[1] * level * level * raw_right;
}

DAP_INLINE void dap_sample_source_process(dap_sample_source *s, float *left, float *right, uint32_t frames) {
  dap_sample_source st = *s;
  for (uint32_t i = 0; i < frames; i++) dap_sample_source_tick(&st, &left[i], &right[i]);
  *s = st;
}

#endif
