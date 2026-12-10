/* Noise gate with channel-linked detection, hysteresis and hold. Every channel gets the same gain, computed from the
   largest |x| across the channels on each sample, so a stereo image never shifts when one side crosses the threshold.

   Detection: the instantaneous sample peak, max over channels of |x[n]|, against two thresholds. A closed gate opens
   on the first sample at or above `threshold`; an open gate stays open while the peak is at or above `threshold` -
   `hysteresis`, and for `hold` seconds (rounded to whole samples) after the last sample that reached that lower
   threshold; on the next sample it closes. A level between the two thresholds therefore keeps the gate as it is.
   Hold also bridges the zero crossings of a waveform, whose instantaneous |x| dips below any threshold twice per
   period: a hold of at least half the period of the lowest frequency to pass (25 ms for 20 Hz) keeps a tone near the
   lower threshold from chattering. The default, 50 ms, covers 10 Hz.

   Gain: a one-pole follower toward 1 (open) or the `range` gain (closed), with separate coefficients for rising and
   falling, a = exp(-1 / (time * fs)), 0 for a time of 0: the smooth branching detector of Giannoulis, Massberg and
   Reiss ("Digital Dynamic Range Compressor Design - A Tutorial and Analysis", JAES 60(6), 2012), applied to the
   gate's target instead of the level, as Faust's gate_mono does (misceffects.lib, Julius O. Smith III). `attack` and
   `release` are time constants: after opening, the gain is 1 - (1 - range) a^k on the k-th sample counted from 1;
   after closing, range + (1 - range) a^k. So the gain covers 63% of the way in one time constant and 99.9% in 6.9.
   The gain changes on the sample of the event: y[n] = g[n] x[n] with g[n] already updated.

   The alternative design, Faust's, smooths the detector itself (|x| through a one-pole of min(attack, release)). That
   delays the opening by up to one time constant and makes the opening sample depend on the burst's waveform. The
   instantaneous peak opens on the first sample at the threshold, which a test can state exactly; hold takes over the
   smoothing. The gain is smoothed in the linear domain, not in dB, so no exp runs per sample. There is no lookahead
   and no latency: the attack starts on the sample that crosses the threshold, so a transient's first samples pass
   attenuated.

   Parameters: threshold (dB, -100 to 0, the opening peak level in dBFS), hysteresis (dB, 0 to 40, how far below the
   threshold the gate closes), attack (s, 0 to 1), hold (s, 0 to 4), release (s, 0 to 10), range (dB, -100 to 0, the
   gain of the closed gate; 0 passes everything unchanged), keyHighpass (Hz, 0 to 2000, default 0: off, as is every
   value below 20 Hz). A change applies on the next sample, attack and release as glides (below); a shorter hold also
   shortens a hold in progress, and a new range is approached with the release or attack time constant, except before
   the first sample after init or a reset, where the gate starts at it, as attack and release then do. A reset closes
   the gate with its gain at range and ends both glides at their targets.

   Detector highpass: from keyHighpass 20 Hz on, each channel reaches the detector through a second-order Butterworth
   highpass at that frequency, and the level is the largest |highpass| of any channel; the audio passes unfiltered.
   The filter is the sidechain compressor's key filter: the linear trapezoidal SVF of c/lib/dynamics.h with Q =
   1/sqrt 2, prewarped at the cutoff, so 3.01 dB down there and 12 dB per octave below it. Why: on a hi-hat or snare
   mic the kick bleeds in, and its low end alone reaches the threshold and holds the gate open; at 500 Hz the detector
   reads a 60 Hz kick 36.84 dB lower and a 5 kHz hat 0.0004 dB lower. 0 means off, as dynamic_eq's detectorFrequency,
   and off the module runs no filter at all. A reset clears the filter, and so does switching it on from off: it then
   starts from silence like a fresh instance's, so no state left from earlier audio can ring into the detector. The
   price: switched on in the middle of a loud signal, the highpass's first samples pass that signal's instant value,
   which can open the gate for a moment (the detector hears it, the audio does not change). Its state, 2 floats per
   channel, lives in caller memory (dap_gate_bytes). VERIFIED: per make wasm on 2026-12-06, the prewarp's libm tan
   grows the module from 6,161 to 14,506 bytes.

   The follower keeps the distance to its target, error = gain - target, as its state and multiplies it by the
   coefficient each sample: rising while it is negative (attack), falling while it is positive (release). Kept as the
   gain itself, it would stop one float step short of its target, at 1 - 2^-24 for an open gate; the distance shrinks
   until target + error rounds to the target, so a settled open gate passes its input bit for bit. The distance goes
   through dap_flush.

   Glides: attack and release glide their coefficients (c/lib/dynamics.h, dap_dyn_glide_init: two stages over 10 ms on
   a itself), read per sample while either moves; a block that starts with both at rest takes the loop of the build
   before. Why: a time constant that stepped changed the gain's speed at once, and a step to 0 snapped the gain onto
   its target in one sample. VERIFIED (2026-12-06, tests/click.ts' jumpScores, a 220 Hz sine at 0.5 changed at its
   crest): attack from 1 s to 0 scored jump 8.42 and slow turn 86.85, where the turn's last step, 0.01 s to 0, closed
   the gain's remaining gap at once (a second difference of 3.6e-2 against 4.2e-4 steady); now 1.12 and 1.01, and 1.19
   and 1.15 at the worst of 16 phases of the sine (the change moved 0 to 210 frames past the crest in 14-frame steps).
   Release jumped from 10 s to 0 while the gate closes on a tone 44 dB under the threshold moved the gain from 0.97 to
   the range in one sample (a second difference of 3.09e-3 against 2.59e-6 before the jump); now 2.97e-6. Hold,
   hysteresis and range need no glide: hold and hysteresis move nothing at once, and the follower already approaches a
   new range.
   Threshold stays above 3 by design. VERIFIED (same probe): a slow turn from 0 to -100 dB scores 22.32 (24.75 at the
   worst phase), the jump 1.11. The turn's peak, 9.26e-3 at +311 frames, is the gate opening where the threshold
   passes the tone's crest level (-7 dB, |x| = 0.447): the attack starts at its steepest slope, (1 - range)(1 - a)
   |x| per sample. Held at -7 dB from the start, the gate's first opening (frame 39, |x| = 0.451) makes the same
   9.29e-3: the turn opens the gate on the tone as a tone that reaches a held threshold does, and a threshold glide
   would only move the moment. A longer attack softens it.

   VERIFIED: per tests/effects/gate.test.ts, a -20 dB step opens the gate on its first sample, the gain then follows
   1 - (1 - range) a^k within 1e-6, stays 1 through the hold and starts falling hold + 1 samples after the last sample
   at the level, following range + (1 - range) a^k within 1e-6 (attack 2 ms, hold 10 ms, release 20 ms). A step at the
   threshold opens it, 0.1 dB below it leaves it closed at range, at -60, -40 and -12 dB. With threshold -40 and
   hysteresis 6 dB, a -43 dB level keeps a closed gate closed and an open gate open for 0.5 s, ten times the hold, and
   -47 dB closes it. A burst in one channel opens both. Sine bursts (50 Hz, 3 kHz) and noise bursts under three
   settings, among them all times 0, follow a double-precision model of this header within 1e-5 of their peak; a
   50 Hz tone near the lower threshold stays open with a 10 ms hold (gain above 0.999), and without one its gain falls
   below 0.95 in the zero crossings. Range 0 dB, and a fully open gate, pass the input bit for bit; a reset closes the
   gate at range. Swapping the attack and release coefficients, or closing one sample early, fails these tests.
   VERIFIED (2026-12-06): with keyHighpass 0 this build renders bit for bit what the build without the parameter
   (413b400, compiled into tmp/) renders: 44.1, 48 and 96 kHz; 1, 2 and 5 channels of sine and noise bursts, with NaN,
   infinities and subnormals; the default and the test settings; range, hold and threshold events and a reset;
   keyHighpass unset and set to 0 (192 output channels, NaN compared as NaN). scripts/ab.mjs also reports identical
   output at the defaults, at the same speed: 2.91 -> 2.91 ns per sample (Node 26.13.1, 12 rounds, stereo).
   VERIFIED: tests/effects/gate.test.ts, keyHighpass, at 48 kHz: a 60 Hz kick at -6 dBFS under 20 ms hats at 5 kHz and
   -20 dBFS (threshold -30 dB, hold and release 10 ms) holds the gate open throughout (gain 1 from 20 ms on); with
   keyHighpass 500 Hz the gate stays at range until the first hat, is back at -80.0 dB 1 ms before each later hat, and
   above 0.99999 at the end of each hat. With keyHighpass 1 kHz and threshold -40 dB, tones at 1 kHz and 500 Hz (faded
   in over 20 ms) 0.5 dB above the level that reaches the threshold through |H| (-3.01 and -12.32 dB) open the gate,
   and 0.5 dB below it leave it closed at range, while without the highpass every one of them opens it. An open gate
   passes the input bit for bit, with a 60 Hz tone in it. Sine and noise bursts with keyHighpass 100 Hz and 1 kHz,
   under two settings, follow the double-precision model, whose highpass is the RBJ cookbook's, within 1e-5 of their
   peak (5.9e-7 measured); after a reset, and after switching the filter off and back on, the output equals a fresh
   instance's. Feeding the highpass to the audio, Q 0.5, a bandpass, one filter state for all channels, keeping the
   state on reset or on switching on, and ignoring keyHighpass each fail these tests (checked by mutation,
   2026-12-06).
   VERIFIED: tests/effects/gate.test.ts, glides (2026-12-06): attack jumped and turned from 1 s to 0 scores below 3;
   release jumped from 10 s to 0 while the gate closes on the quiet tone above keeps the largest second difference
   below 3 times the one before the jump, and the gate then holds the range. 3d87fea's build fails both.
   VERIFIED (2026-12-06): without events this build renders bit for bit what 3d87fea renders (compiled into tmp/):
   44.1, 48 and 96 kHz; 1, 2 and 5 channels of noise and kick-like bursts with NaN, infinities, a subnormal and -0;
   the defaults, every parameter held at 0, 25, 75 and 100% of its range and two combinations; with and without a
   reset (1,440 output channels, compared with Object.is).
   VERIFIED (scripts/ab.mjs against 3d87fea's build in tmp/, 2026-12-06, Apple M5 Max under other agents' load (load
   average 8 to 10), two runs of 20 and 30 rounds of 1 s after 20 s of warm-up, stereo noise at the defaults, median
   ns per sample, Node 26.13.1 / Bun 1.4.3, identical output): 2.74 -> 2.81 and 3.45 -> 3.63 / 2.97 -> 2.85 and 2.96
   -> 2.96 (x1.03 and x1.05 / x0.96 and x1.00): no cost above the noise; a block at rest checks the glides once and
   takes the loop of the build before. */
/* Downward expander (plans/01-existing-processors-20261210-bfd26955.md A5): `mode` 1 keeps the detection above, open
   while the gate would be open, and closed sets the target to the expansion of the held peak instead of the range:
   gain dB = max(range, (ratio - 1) (peak dB - threshold)), so a level 12 dB under the threshold gets -12 dB at 2:1 and
   0 dB at 1:1. The held peak is the largest |x| (through the detector highpass when on), held for `hold` after it and
   then following |x| down until a new peak: a steady tone reads its amplitude when hold covers half its period, as the
   gate's hold does. The gain follows the target through the gate's attack and release follower. The target is
   recomputed only when the held peak changes, so the expansion's exp and log run once per new peak, not per sample.
   Why the held peak rather than the instantaneous |x|: |x| falls to 0 twice per period, and a target that follows it
   modulates the tone at twice its frequency. Gate mode (0, the default) is unchanged.
   Parameters: mode (0 gate, 1 expander; 0), ratio (1 to 10; 2). */
#ifndef DAP_GATE_H
#define DAP_GATE_H

#include "../lib/dynamics.h"

enum {
  DAP_GATE_THRESHOLD = 0,
  DAP_GATE_HYSTERESIS = 1,
  DAP_GATE_ATTACK = 2,
  DAP_GATE_HOLD = 3,
  DAP_GATE_RELEASE = 4,
  DAP_GATE_RANGE = 5,
  DAP_GATE_KEY_HIGHPASS = 6,
  DAP_GATE_MODE = 7,
  DAP_GATE_RATIO = 8,
  DAP_GATE_PARAMS = 9
};

#define DAP_GATE_KEY_MIN 20.0f /* Hz: a keyHighpass below this is off */

typedef struct {
  float sample_rate;
  float threshold_db, hysteresis_db;
  float open_level, close_level; /* linear thresholds */
  float attack, release;         /* one-pole coefficients (their targets) */
  dap_smooth2 glide_attack, glide_release; /* the coefficients while they glide (c/lib/dynamics.h) */
  float closed;                  /* range as a gain */
  uint32_t hold;                 /* samples */
  uint32_t open, count, fresh;   /* state: open flag, hold samples left, no sample since init or reset */
  float target, error;           /* the gain is target + error */
  float key_hz;                  /* keyHighpass, below DAP_GATE_KEY_MIN off */
  dap_dyn_svf key;               /* the detector highpass */
  float *key_state;              /* its state, 2 floats per channel (caller memory) */
  uint32_t channels;
  uint32_t expander;             /* mode 1 */
  float ratio;
  float peak;                    /* expander: the held peak */
  float min_gain;                /* telemetry: the smallest gain the last process call applied */
  uint32_t peak_count;           /* samples its hold has left */
  float expanded, expanded_for;  /* the expansion gain and the peak it was computed for */
} dap_gate;

/* Bytes of caller memory for `channels` channels: the detector highpass state. */
DAP_INLINE size_t dap_gate_bytes(uint32_t channels) { return (size_t)channels * 2u * sizeof(float); }

DAP_INLINE void dap_gate_key_clear(dap_gate *g) {
  for (uint32_t i = 0; i < 2u * g->channels; i++) g->key_state[i] = 0.0f;
}

/* 10^(db / 20) through exp. VERIFIED: per make wasm on 2026-12-04, musl's pow made this module 11,071 bytes, exp
   6,161. */
DAP_INLINE float dap_gate_db(float db) { return (float)exp((double)db * (2.302585092994045684 / 20.0)); }

DAP_INLINE float dap_gate_coefficient(float seconds, float sample_rate) {
  return seconds > 0.0f ? (float)exp(-1.0 / ((double)seconds * (double)sample_rate)) : 0.0f;
}

DAP_INLINE void dap_gate_set(dap_gate *g, uint32_t param, float value) {
  switch (param) {
    case DAP_GATE_THRESHOLD: g->threshold_db = dap_clamp(value, -100.0f, 0.0f); break;
    case DAP_GATE_HYSTERESIS: g->hysteresis_db = dap_clamp(value, 0.0f, 40.0f); break;
    case DAP_GATE_ATTACK:
      g->attack = dap_gate_coefficient(dap_clamp(value, 0.0f, 1.0f), g->sample_rate);
      dap_smooth2_set(&g->glide_attack, g->attack);
      return;
    case DAP_GATE_HOLD:
      g->hold = (uint32_t)((double)dap_clamp(value, 0.0f, 4.0f) * (double)g->sample_rate + 0.5);
      if (g->count > g->hold) g->count = g->hold;
      return;
    case DAP_GATE_RELEASE:
      g->release = dap_gate_coefficient(dap_clamp(value, 0.0f, 10.0f), g->sample_rate);
      dap_smooth2_set(&g->glide_release, g->release);
      return;
    case DAP_GATE_RANGE:
      g->closed = dap_gate_db(dap_clamp(value, -100.0f, 0.0f));
      if (g->fresh) g->target = g->closed; /* before the first sample the gate starts at the new range */
      g->expanded_for = -1.0f;
      return;
    case DAP_GATE_MODE: g->expander = value >= 0.5f; g->expanded_for = -1.0f; return;
    case DAP_GATE_RATIO: g->ratio = dap_clamp(value, 1.0f, 10.0f); g->expanded_for = -1.0f; return;
    case DAP_GATE_KEY_HIGHPASS: {
      float hz = dap_clamp(value, 0.0f, 2000.0f);
      if (hz >= DAP_GATE_KEY_MIN) {
        if (g->key_hz < DAP_GATE_KEY_MIN) dap_gate_key_clear(g); /* switched on: the filter starts from silence */
        dap_dyn_svf_set(&g->key, hz, 0.70710678f, g->sample_rate);
      }
      g->key_hz = hz;
      return;
    }
    default: return;
  }
  g->open_level = dap_gate_db(g->threshold_db);
  g->close_level = dap_gate_db(g->threshold_db - g->hysteresis_db);
  g->expanded_for = -1.0f; /* the expansion follows the threshold */
}

DAP_INLINE void dap_gate_reset(dap_gate *g) {
  g->open = g->count = 0;
  g->fresh = 1;
  g->target = g->closed;
  g->error = 0.0f;
  g->peak = 0.0f;
  g->peak_count = 0;
  g->expanded_for = -1.0f;
  dap_smooth2_reset(&g->glide_attack);
  dap_smooth2_reset(&g->glide_release);
  dap_gate_key_clear(g);
}

/* `memory`: dap_gate_bytes(channels) bytes, 4-byte aligned. */
DAP_INLINE void dap_gate_init(dap_gate *g, float sample_rate, uint32_t channels, float *memory) {
  g->sample_rate = sample_rate;
  g->channels = channels;
  g->key_state = memory;
  g->key_hz = 0.0f;
  g->count = 0;
  g->fresh = 1;
  dap_dyn_glide_init(&g->glide_attack, 0.0f, sample_rate);
  dap_dyn_glide_init(&g->glide_release, 0.0f, sample_rate);
  dap_gate_set(g, DAP_GATE_THRESHOLD, -40.0f);
  dap_gate_set(g, DAP_GATE_HYSTERESIS, 6.0f);
  dap_gate_set(g, DAP_GATE_ATTACK, 0.001f);
  dap_gate_set(g, DAP_GATE_HOLD, 0.05f);
  dap_gate_set(g, DAP_GATE_RELEASE, 0.1f);
  dap_gate_set(g, DAP_GATE_RANGE, -80.0f);
  dap_gate_set(g, DAP_GATE_KEY_HIGHPASS, 0.0f);
  dap_gate_set(g, DAP_GATE_MODE, 0.0f);
  dap_gate_set(g, DAP_GATE_RATIO, 2.0f);
  dap_gate_reset(g);
}

/* One sample: `level` is the linked detector input, max over channels of |x|; `attack` and `release` the follower's
   coefficients for this sample. Returns the gain for this sample. */
DAP_INLINE float dap_gate_tick(dap_gate *g, float level, float attack, float release) {
  g->fresh = 0;
  if (level >= g->open_level || (g->open && level >= g->close_level)) {
    g->open = 1;
    g->count = g->hold;
  } else if (g->count) {
    g->count--;
  } else {
    g->open = 0;
  }
  float target = g->open ? 1.0f : g->closed;
  if (g->expander) {
    /* the held peak: a new peak restarts the hold; after it the peak follows |x| down */
    if (level >= g->peak) g->peak = level, g->peak_count = g->hold;
    else if (g->peak_count) g->peak_count--;
    else g->peak = level;
    if (!g->open) {
      if (g->peak != g->expanded_for) {
        g->expanded_for = g->peak;
        /* (peak / threshold)^(ratio - 1), at least the range; a silent peak takes the range */
        double e = g->peak > 0.0f ? exp((double)(g->ratio - 1.0f) * log((double)g->peak / (double)g->open_level)) : 0.0;
        g->expanded = e > (double)g->closed ? (float)e : g->closed;
      }
      target = g->expanded;
    }
  }
  if (target != g->target) {
    g->error = (g->target + g->error) - target;
    g->target = target;
  }
  g->error = dap_flush(g->error * (g->error < 0.0f ? attack : release));
  return g->target + g->error;
}

/* One block. `keyed` (the detector highpass) and `glides` (the coefficient glides, read per sample) are constants at
   each call site; a block that starts with both glides at rest takes a loop without them, the loop of the build
   before. */
DAP_INLINE void dap_gate_run(dap_gate *g, const float *const *in, float *const *out, uint32_t channels,
                             uint32_t frames, int keyed, int glides) {
  dap_gate st = *g;
  const dap_dyn_svf hp = st.key;
  float *ic = st.key_state, attack = st.attack, release = st.release, least = 1.0f;
  for (uint32_t i = 0; i < frames; i++) {
    float level = 0.0f;
    if (keyed) /* the detector hears each channel through the highpass */
      for (uint32_t c = 0; c < channels; c++) {
        float x = dap_dyn_sane(in[c][i]), low, band = dap_dyn_svf_tick(&hp, ic + 2 * c, x, &low);
        level = fmaxf(level, fabsf(x - hp.k * band - low));
      }
    else
      for (uint32_t c = 0; c < channels; c++) level = fmaxf(level, fabsf(in[c][i]));
    if (glides) attack = dap_smooth2_next(&st.glide_attack), release = dap_smooth2_next(&st.glide_release);
    float gain = dap_gate_tick(&st, level, attack, release);
    for (uint32_t c = 0; c < channels; c++) out[c][i] = in[c][i] * gain;
    least = gain < least ? gain : least; /* a compare and a select: fminf cost the gate 24% (its NaN rule) */
  }
  st.min_gain = least;
  if (keyed)
    for (uint32_t k = 0; k < 2 * channels; k++) ic[k] = dap_dyn_flush(ic[k]);
  *g = st;
}

/* in[c] and out[c] for c < channels (at most the channels of init); out may alias in. */
DAP_INLINE void dap_gate_process(dap_gate *g, const float *const *in, float *const *out, uint32_t channels,
                                 uint32_t frames) {
  if (!frames) return;
  int glides = 0, keyed = g->key_hz >= DAP_GATE_KEY_MIN;
  /* Only dap_smooth2_next ends a glide's freshness (a set while fresh jumps); on one at rest it returns the value
     unchanged, so calling it once per block makes every later set glide. */
  if (dap_smooth2_moving(&g->glide_attack)) glides = 1;
  else (void)dap_smooth2_next(&g->glide_attack);
  if (dap_smooth2_moving(&g->glide_release)) glides = 1;
  else (void)dap_smooth2_next(&g->glide_release);
  if (keyed) {
    if (glides) dap_gate_run(g, in, out, channels, frames, 1, 1);
    else dap_gate_run(g, in, out, channels, frames, 1, 0);
  } else {
    if (glides) dap_gate_run(g, in, out, channels, frames, 0, 1);
    else dap_gate_run(g, in, out, channels, frames, 0, 0);
  }
}

#endif
