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
   Reiss ("Digital Dynamic Range Compressor Design - A Tutorial and Analysis", JAES 60(6), 2012), applied to the gate's
   target instead of the level, as Faust's gate_mono does (misceffects.lib, Julius O. Smith III). `attack` and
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
   value below 20 Hz). A change applies on the next sample; a shorter hold also shortens a hold in progress, and a new
   range is approached with the release or attack time constant, except before the first sample after init or a
   reset, where the gate starts at it. A reset closes the gate with its gain at range.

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
   2026-12-06). */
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
  DAP_GATE_PARAMS = 7
};

#define DAP_GATE_KEY_MIN 20.0f /* Hz: a keyHighpass below this is off */

typedef struct {
  float sample_rate;
  float threshold_db, hysteresis_db;
  float open_level, close_level; /* linear thresholds */
  float attack, release;         /* one-pole coefficients */
  float closed;                  /* range as a gain */
  uint32_t hold;                 /* samples */
  uint32_t open, count, fresh;   /* state: open flag, hold samples left, no sample since init or reset */
  float target, error;           /* the gain is target + error */
  float key_hz;                  /* keyHighpass, below DAP_GATE_KEY_MIN off */
  dap_dyn_svf key;               /* the detector highpass */
  float *key_state;              /* its state, 2 floats per channel (caller memory) */
  uint32_t channels;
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
    case DAP_GATE_ATTACK: g->attack = dap_gate_coefficient(dap_clamp(value, 0.0f, 1.0f), g->sample_rate); return;
    case DAP_GATE_HOLD:
      g->hold = (uint32_t)((double)dap_clamp(value, 0.0f, 4.0f) * (double)g->sample_rate + 0.5);
      if (g->count > g->hold) g->count = g->hold;
      return;
    case DAP_GATE_RELEASE: g->release = dap_gate_coefficient(dap_clamp(value, 0.0f, 10.0f), g->sample_rate); return;
    case DAP_GATE_RANGE:
      g->closed = dap_gate_db(dap_clamp(value, -100.0f, 0.0f));
      if (g->fresh) g->target = g->closed; /* before the first sample the gate starts at the new range */
      return;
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
}

DAP_INLINE void dap_gate_reset(dap_gate *g) {
  g->open = g->count = 0;
  g->fresh = 1;
  g->target = g->closed;
  g->error = 0.0f;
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
  dap_gate_set(g, DAP_GATE_THRESHOLD, -40.0f);
  dap_gate_set(g, DAP_GATE_HYSTERESIS, 6.0f);
  dap_gate_set(g, DAP_GATE_ATTACK, 0.001f);
  dap_gate_set(g, DAP_GATE_HOLD, 0.05f);
  dap_gate_set(g, DAP_GATE_RELEASE, 0.1f);
  dap_gate_set(g, DAP_GATE_RANGE, -80.0f);
  dap_gate_set(g, DAP_GATE_KEY_HIGHPASS, 0.0f);
  dap_gate_reset(g);
}

/* One sample: `level` is the linked detector input, max over channels of |x|. Returns the gain for this sample. */
DAP_INLINE float dap_gate_tick(dap_gate *g, float level) {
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
  if (target != g->target) {
    g->error = (g->target + g->error) - target;
    g->target = target;
  }
  g->error = dap_flush(g->error * (g->error < 0.0f ? g->attack : g->release));
  return g->target + g->error;
}

/* in[c] and out[c] for c < channels (at most the channels of init); out may alias in. */
DAP_INLINE void dap_gate_process(dap_gate *g, const float *const *in, float *const *out, uint32_t channels,
                                 uint32_t frames) {
  dap_gate st = *g;
  if (st.key_hz >= DAP_GATE_KEY_MIN) { /* the detector hears each channel through the highpass */
    const dap_dyn_svf hp = st.key;
    float *ic = st.key_state;
    for (uint32_t i = 0; i < frames; i++) {
      float level = 0.0f;
      for (uint32_t c = 0; c < channels; c++) {
        float x = dap_dyn_sane(in[c][i]), low, band = dap_dyn_svf_tick(&hp, ic + 2 * c, x, &low);
        level = fmaxf(level, fabsf(x - hp.k * band - low));
      }
      float gain = dap_gate_tick(&st, level);
      for (uint32_t c = 0; c < channels; c++) out[c][i] = in[c][i] * gain;
    }
    for (uint32_t k = 0; k < 2 * channels; k++) ic[k] = dap_dyn_flush(ic[k]);
  } else {
    for (uint32_t i = 0; i < frames; i++) {
      float level = 0.0f;
      for (uint32_t c = 0; c < channels; c++) level = fmaxf(level, fabsf(in[c][i]));
      float gain = dap_gate_tick(&st, level);
      for (uint32_t c = 0; c < channels; c++) out[c][i] = in[c][i] * gain;
    }
  }
  *g = st;
}

#endif
