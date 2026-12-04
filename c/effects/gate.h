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
   gain of the closed gate; 0 passes everything unchanged). A change applies on the next sample; a shorter hold also
   shortens a hold in progress, and a new range is approached with the release or attack time constant, except
   before the first sample after init or a reset, where the gate starts at it. A reset closes the gate with its gain
   at range.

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
   gate at range. Swapping the attack and release coefficients, or closing one sample early, fails these tests. */
#ifndef DAP_GATE_H
#define DAP_GATE_H

#include "../dap.h"

enum {
  DAP_GATE_THRESHOLD = 0,
  DAP_GATE_HYSTERESIS = 1,
  DAP_GATE_ATTACK = 2,
  DAP_GATE_HOLD = 3,
  DAP_GATE_RELEASE = 4,
  DAP_GATE_RANGE = 5,
  DAP_GATE_PARAMS = 6
};

typedef struct {
  float sample_rate;
  float threshold_db, hysteresis_db;
  float open_level, close_level; /* linear thresholds */
  float attack, release;         /* one-pole coefficients */
  float closed;                  /* range as a gain */
  uint32_t hold;                 /* samples */
  uint32_t open, count, fresh;   /* state: open flag, hold samples left, no sample since init or reset */
  float target, error;           /* the gain is target + error */
} dap_gate;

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
}

DAP_INLINE void dap_gate_init(dap_gate *g, float sample_rate) {
  g->sample_rate = sample_rate;
  g->count = 0;
  g->fresh = 1;
  dap_gate_set(g, DAP_GATE_THRESHOLD, -40.0f);
  dap_gate_set(g, DAP_GATE_HYSTERESIS, 6.0f);
  dap_gate_set(g, DAP_GATE_ATTACK, 0.001f);
  dap_gate_set(g, DAP_GATE_HOLD, 0.05f);
  dap_gate_set(g, DAP_GATE_RELEASE, 0.1f);
  dap_gate_set(g, DAP_GATE_RANGE, -80.0f);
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

/* in[c] and out[c] for c < channels; out may alias in. */
DAP_INLINE void dap_gate_process(dap_gate *g, const float *const *in, float *const *out, uint32_t channels,
                                 uint32_t frames) {
  dap_gate st = *g;
  for (uint32_t i = 0; i < frames; i++) {
    float level = 0.0f;
    for (uint32_t c = 0; c < channels; c++) level = fmaxf(level, fabsf(in[c][i]));
    float gain = dap_gate_tick(&st, level);
    for (uint32_t c = 0; c < channels; c++) out[c][i] = in[c][i] * gain;
  }
  *g = st;
}

#endif
