/* Three-band equalizer, ported from Vital (vendor/vital/src/synthesis/modules/equalizer_module.cpp and
   equalizer_module.h, EqualizerModule, Copyright 2013-2019 Matt Tytel, GPL-3.0-or-later). Three of Vital's digital
   SVFs in series (dap_digital_svf, filters/svf_filter.h), low, band, high, each in one of two modes:
   - low: a low shelf (shelving style, pass blend 0) or a 12 dB high pass (blend 2);
   - band: a peak, Vital's band shelf (shelving, blend 1), or a notch (notch/pass swap style, blend 1);
   - high: a high shelf (shelving, blend 2) or a 12 dB low pass (blend 0).
   The shelves and the peak boost or cut by their gain in dB and are flat at 0 dB; resonance sets their slope and the
   peak's width (Q = 0.5 + 15.5 resonance^3). The pass and notch modes ignore the gain and run as Vital sets them up:
   unsaturated (setBasic, no hard tanh) and without drive compensation, so they pass unity gain where they pass. Every
   voice runs Vital's processBasic12 path: no saturation anywhere.

   Each cutoff is a MIDI note, smoothed per sample as Vital smooths an audio-rate control (SmoothValue,
   vendor/vital/src/synthesis/utilities/smooth_value.cpp): a one-pole glide toward the target with a 5 Hz cutoff, which
   switches to a linear ramp across one block once the glide stalls in float, then holds still. The filters read the
   smoothed note per sample (DigitalSvf::processBasic12: the block's last note sets the base frequency, each sample
   scales it by 2^((note - base) / 12) through futils, and the integrator gain comes from the SVF's 2,048-point table).
   Why this design: it is Vital's equalizer, tested against Vital's own SVFs and smoother driven as the module drives
   them, and gliding in pitch makes a cutoff change sweep evenly instead of stepping; trapezoidal_svf next to it is the
   exact bilinear SVF for a plain filter with RBJ semantics.

   Parameters (Vital's eq_* in vendor/vital/src/common/synth_parameters.cpp, converted by their value scales):
   - lowMode 0 shelf, 1 high pass; bandMode 0 peak, 1 notch; highMode 0 shelf, 1 low pass; default 0 (indexed).
   - lowCutoff, bandCutoff, highCutoff: MIDI notes 8 to 136 (Hz = 8.1758 * 2^(note / 12)), defaults 40, 80, 100 (41.2,
     415.3, 2637.0 Hz).
   - lowGain, bandGain, highGain: dB, -15 to 15 (DigitalSvf::kMinGain, kMaxGain), default 0.
   - lowResonance, bandResonance, highResonance: 0 to 1, defaults 0.1, 0.2, 0.1. Vital stores 0.3163, 0.4473, 0.3163 on
     a quadratic scale and the filters get the square (createMonoModControl's cr::Square): 0.10005 and 0.20008; the
     port takes the squared value and its defaults are the values those 4-digit knob settings round, as the reverb's
     chorusAmount does.
   VERIFIED: the ranges and defaults above are those rows of synth_parameters.cpp; EqualizerModule::init plugs them,
   the cutoffs as audio-rate smoothed controls (createMonoModControl(name, true, true)).

   Gains glide. Vital does not smooth them (EqualizerModule::init creates eq_*_gain as plain control-rate controls,
   vendor/vital/src/synthesis/modules/equalizer_module.cpp:73-75), so a gain change reaches the SVF as one linear ramp
   across a 64-sample call, which clicks: tests/click.ts scored jumps from 0 dB to -7.5 and +7.5 dB at up to 7.3
   (bandGain) and 6.1 (lowGain). The port puts c/lib/smooth.h's one-pole in dB in front of each band's gain: one
   dap_smooth per band, stepped once per block with the 10 ms glide's coefficient at the block rate, a^64 =
   exp(-64 / (0.01 s rate)), so each block's linear ramp runs to the next point of the glide and the ramps together
   follow the one-pole (within the block's 1.3 ms). Why per block: the SVF already ramps its gain per sample within
   the block, and the target per block is all it reads. Why not Vital's 5 Hz SmoothValue, as on the cutoffs: Vital
   does not smooth the gains, and 10 ms answers a knob as fast as clean allows. A gain set before the first sample, or
   right after a reset, applies at once; a reset ends a gain's glide at its target (the cutoffs glide on, as in Vital).
   VERIFIED: tests/effects/equalizer.test.ts measures click scores below 3 for those jumps of all three gains (0.79 to
   1.03) and the 63% point of a high-shelf step 10 ms after its event within 1.4 ms. Vital's recordings feed its SVFs
   unsmoothed, so the fixture tests replay them through a build with DAP_EQUALIZER_GLIDE 0, where a change jumps at
   the next block as before; the cases without gain events also run through the shipped module.
   VERIFIED (2026-12-06): this build renders bit for bit what 5c848f2 renders at the defaults and with each parameter
   held at 25% and 75% of its range (modes at 0 and 1), stereo noise at 0.7 with a 0.25 s tail, 3,000,000 samples,
   through 5c848f2's wasm/effects/equalizer.wasm (render() with the spec's wasm overridden).
   VERIFIED (scripts/ab.mjs against 5c848f2's build, 2026-12-06, Apple M5 Max under other agents' load (load average 8
   to 13), 20 rounds of 1 s after 20 s of warm-up, median ns per sample, stereo noise, no events, Node 26.13.1 / Bun
   1.4.3): 11.45 -> 11.34 / 10.33 -> 10.04 (x0.99 / x0.97): three glides stepped once per block cost
   nothing measurable.

   Control rate: modes, gains and resonances are read at the start of each 64-sample block counted from the stream
   start, and the voices glide resonance, gain and blends across it, as Vital does across a 64-sample process() call;
   a cutoff's target is read there too and glides per sample. Only the voice a band's mode selects runs; the other
   keeps its state and its last targets, as in Vital. The state after init is Vital's after construction: the cutoffs
   at their defaults (so a cutoff set before the first sample glides there from the default), every voice at
   DigitalSvf's hardReset values (post gain 0, so the first block fades in from silence). A reset is
   EqualizerModule::hardReset: the six voices' states are cleared; glides and cutoffs go on.
   Sample rate: EqualizerModule::setSampleRate passes the rate to its six filters but not to its controls, so in Vital
   the cutoff smoothers compute their 5 Hz for 44,100 Hz times the oversampling at any host rate. The port smooths at
   the true rate; the oracle sets the smoothers' rate to the recording's.

   VERIFIED: per tests/effects/equalizer.test.ts, the port matches Vital's DigitalSvfs and SmoothValues driven as
   EqualizerModule drives them (tools/vital-oracle/cases/effects_composites.cpp): within 1e-6 on noise with gliding
   cutoffs (7.2e-7) and a sweep through the pass and notch modes (2.4e-7), 1.7e-20 in an impulse's flushed tail, bit
   for bit through a reset. libm is the cause: with Vital's recorded table the noise case comes to 7.8e-21, and the
   core compiled natively with Apple's libm and that table equals the sweep bit for bit (probe, 2026-12-04). Every
   mode's response equals the SVF prototype (low + band s + high s^2) / (1 + s / Q + s^2) through the prewarped
   bilinear transform within 2e-5 of the complex response (measured 2.3e-7 to 3.6e-6). */
#ifndef DAP_EQUALIZER_H
#define DAP_EQUALIZER_H

#include "../filters/svf_filter.h"
#include "../lib/smooth.h"

enum {
  DAP_EQUALIZER_LOW_MODE = 0,       /* 0 shelf, 1 high pass */
  DAP_EQUALIZER_LOW_CUTOFF = 1,     /* MIDI note */
  DAP_EQUALIZER_LOW_GAIN = 2,       /* dB */
  DAP_EQUALIZER_LOW_RESONANCE = 3,  /* 0 to 1 */
  DAP_EQUALIZER_BAND_MODE = 4,      /* 0 peak, 1 notch */
  DAP_EQUALIZER_BAND_CUTOFF = 5,    /* MIDI note */
  DAP_EQUALIZER_BAND_GAIN = 6,      /* dB */
  DAP_EQUALIZER_BAND_RESONANCE = 7, /* 0 to 1 */
  DAP_EQUALIZER_HIGH_MODE = 8,      /* 0 shelf, 1 low pass */
  DAP_EQUALIZER_HIGH_CUTOFF = 9,    /* MIDI note */
  DAP_EQUALIZER_HIGH_GAIN = 10,     /* dB */
  DAP_EQUALIZER_HIGH_RESONANCE = 11, /* 0 to 1 */
  DAP_EQUALIZER_PARAMS = 12
};
#define DAP_EQUALIZER_BLOCK 64u
#define DAP_EQUALIZER_BANDS 3u
/* The gains' glide in seconds (c/lib/smooth.h's default). Test builds set 0, which makes every change a jump at the
   next block, to replay Vital's recordings, whose gain steps reach the filters unsmoothed. */
#ifndef DAP_EQUALIZER_GLIDE
#define DAP_EQUALIZER_GLIDE DAP_SMOOTH_SECONDS
#endif
#define DAP_EQUALIZER_SNAP 1e-4f /* dB: closer than this, a gain's glide takes its target */

typedef struct {
  uint32_t mode;
  float cutoff, gain, resonance;
} dap_equalizer_band;

/* An audio-rate SmoothValue: value_ (the target), current_value_ and the block's output. */
typedef struct {
  float value, current;
  float buffer[DAP_EQUALIZER_BLOCK];
} dap_equalizer_smooth;

typedef struct {
  dap_lib_lookup lookup; /* the SVF table, shared */
  float inv_sample_rate;
  float decay; /* the smoother's per-sample factor */
  dap_equalizer_band next[DAP_EQUALIZER_BANDS]; /* set since the last block boundary */
  dap_equalizer_smooth cutoff[DAP_EQUALIZER_BANDS];
  dap_smooth gain[DAP_EQUALIZER_BANDS]; /* dB, stepped once per block */
  dap_digital_svf svf[DAP_EQUALIZER_BANDS][2]; /* [band][mode] */
  uint32_t mode[DAP_EQUALIZER_BANDS];          /* this block's */
  float coefficient[DAP_EQUALIZER_BANDS][DAP_EQUALIZER_BLOCK];
  uint32_t block; /* samples into the current 64-sample block */
} dap_equalizer;

DAP_INLINE void dap_equalizer_set(dap_equalizer *e, uint32_t param, float value) {
  if (param >= DAP_EQUALIZER_PARAMS) return;
  dap_equalizer_band *b = &e->next[param / 4u];
  switch (param % 4u) {
    case 0: b->mode = (uint32_t)(dap_clamp(value, 0.0f, 1.0f) + 0.5f); break;
    case 1: b->cutoff = dap_clamp(value, 8.0f, 136.0f); break;
    case 2: b->gain = dap_clamp(value, -15.0f, 15.0f); break;
    default: b->resonance = dap_clamp(value, 0.0f, 1.0f); break;
  }
}

/* EqualizerModule::hardReset: each voice's reset(kFullMask), its state only; the gains' glides end at their targets. */
DAP_INLINE void dap_equalizer_reset(dap_equalizer *e) {
  for (uint32_t b = 0; b < DAP_EQUALIZER_BANDS; ++b) {
    for (int m = 0; m < 2; ++m) dap_digital_svf_reset(&e->svf[b][m]);
    dap_smooth_reset(&e->gain[b]);
  }
}

/* lookup: filled by dap_svf_filter_lookup_init; its table must outlive the core. */
DAP_INLINE void dap_equalizer_init(dap_equalizer *e, float sample_rate, const dap_lib_lookup *lookup) {
  static const float cutoff[DAP_EQUALIZER_BANDS] = { 40.0f, 80.0f, 100.0f };
  static const float resonance[DAP_EQUALIZER_BANDS] = { 0.1f, 0.2f, 0.1f };
  *e = (dap_equalizer){ .lookup = *lookup, .inv_sample_rate = 1.0f / sample_rate };
  e->decay = dap_lib_f_exp(-2.0f * DAP_LIB_PI * 5.0f / sample_rate); /* SmoothValue::kSmoothCutoff */
  for (uint32_t b = 0; b < DAP_EQUALIZER_BANDS; ++b) {
    e->next[b] = (dap_equalizer_band){ .cutoff = cutoff[b], .resonance = resonance[b] };
    e->cutoff[b].value = e->cutoff[b].current = cutoff[b];
    for (uint32_t i = 0; i < DAP_EQUALIZER_BLOCK; ++i) e->cutoff[b].buffer[i] = cutoff[b];
    for (int m = 0; m < 2; ++m) dap_digital_svf_init(&e->svf[b][m], 0.5f, 16.0f); /* kDefaultMin/MaxResonance */
    /* one step per block: the per-sample glide's coefficient at the block rate */
    dap_smooth_init(&e->gain[b], 0.0f, dap_smooth_coefficient(DAP_EQUALIZER_GLIDE, sample_rate / DAP_EQUALIZER_BLOCK),
                    DAP_EQUALIZER_SNAP);
  }
}

/* SmoothValue::process for one block; returns 0 if the smoother is at rest (its buffer then holds the target). */
DAP_INLINE int dap_equalizer_smooth_block(dap_equalizer_smooth *s, float decay) {
  float *out = s->buffer;
  if (s->current == s->value && s->current == out[0] && s->current == out[DAP_EQUALIZER_BLOCK - 1]) return 0;
  float current = s->current, target = s->value;
  for (uint32_t i = 0; i < DAP_EQUALIZER_BLOCK; ++i) {
    current = dap_lib_interpolate(target, current, decay);
    out[i] = current;
  }
  if (current == s->current || target == s->current) { /* linearInterpolate */
    float value = s->current, delta = (target - value) * (1.0f / (float)DAP_EQUALIZER_BLOCK);
    for (uint32_t i = 0; i < DAP_EQUALIZER_BLOCK; ++i) {
      value += delta;
      out[i] = value;
    }
    s->current = target;
  } else {
    s->current = current;
  }
  return 1;
}

/* The block prologue: the smoothers run (all three, as in Vital), then the selected voice of each band sets up. */
DAP_INLINE void dap_equalizer_begin(dap_equalizer *e) {
  static const int32_t style[DAP_EQUALIZER_BANDS][2] = { { DAP_LIB_FILTER_SHELVING, DAP_LIB_FILTER_12DB },
                                                         { DAP_LIB_FILTER_SHELVING, DAP_LIB_FILTER_NOTCH_PASS_SWAP },
                                                         { DAP_LIB_FILTER_SHELVING, DAP_LIB_FILTER_12DB } };
  static const float blend[DAP_EQUALIZER_BANDS][2] = { { 0.0f, 2.0f }, { 1.0f, 1.0f }, { 2.0f, 0.0f } };
  for (uint32_t b = 0; b < DAP_EQUALIZER_BANDS; ++b) {
    const dap_equalizer_band *n = &e->next[b];
    dap_equalizer_smooth *s = &e->cutoff[b];
    s->value = n->cutoff;
    int moving = dap_equalizer_smooth_block(s, e->decay);

    /* processBasic12's coefficients: per sample while the cutoff moves, else one for the block. */
    float base_midi = s->buffer[DAP_EQUALIZER_BLOCK - 1];
    float base_frequency = dap_lib_midi_note_to_frequency(base_midi) * e->inv_sample_rate;
    float *g = e->coefficient[b];
    if (moving) {
      for (uint32_t i = 0; i < DAP_EQUALIZER_BLOCK; ++i) {
        float midi_delta = s->buffer[i] - base_midi;
        float frequency = dap_lib_min(base_frequency * dap_lib_f_midi_offset_to_ratio(midi_delta), 1.0f);
        g[i] = dap_lib_lookup_cubic(&e->lookup, frequency);
      }
    } else {
      float frequency = dap_lib_min(base_frequency * dap_lib_f_midi_offset_to_ratio(0.0f), 1.0f);
      float coefficient = dap_lib_lookup_cubic(&e->lookup, frequency);
      for (uint32_t i = 0; i < DAP_EQUALIZER_BLOCK; ++i) g[i] = coefficient;
    }

    dap_smooth_set(&e->gain[b], n->gain);
    float gain = dap_smooth_next(&e->gain[b]);
    uint32_t m = n->mode;
    e->mode[b] = m;
    dap_digital_svf *svf = &e->svf[b][m];
    dap_lib_filter_state fs;
    dap_lib_filter_state_init(&fs);
    /* The pass and notch voices leave kGain unplugged (0 dB). */
    dap_lib_filter_state_load(&fs, base_midi, 0, n->resonance, 0.0f, m ? 0.0f : gain, (float)style[b][m],
                              blend[b][m], 0.5f, 0.5f, 0.0f);
    dap_digital_svf_begin(svf, &fs, 0);
    if (m) { /* setDriveCompensation(false): the drive stays the input drive (exact in these two styles) */
      svf->drive = fs.drive;
      svf->d_drive = (svf->drive - svf->cur_drive) * DAP_SVF_FILTER_INCREMENT;
    }
  }
}

DAP_INLINE float dap_equalizer_tick(dap_equalizer *e, float x) {
  if (e->block == 0) dap_equalizer_begin(e);
  for (uint32_t b = 0; b < DAP_EQUALIZER_BANDS; ++b) /* processBasic12: shelving, or basic for the others */
    x = dap_digital_svf_tick_style(&e->svf[b][e->mode[b]], x, e->coefficient[b][e->block], DAP_LIB_FILTER_SHELVING);
  e->block = (e->block + 1u) & (DAP_EQUALIZER_BLOCK - 1u);
  return x;
}

DAP_INLINE void dap_equalizer_process(dap_equalizer *e, const float *in, float *out, uint32_t frames) {
  for (uint32_t i = 0; i < frames; i++) out[i] = dap_equalizer_tick(e, in[i]);
}

#endif
