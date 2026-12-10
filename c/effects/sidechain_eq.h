/* Sidechain EQ: the dynamic EQ of c/effects/dynamic_eq.h with a key input. Inputs audio left, audio right, key left,
   key right; outputs left and right, both with one band gain. The EDM use: a kick on the key carves a bass's low band
   on the audio only while the kick sounds, where a sidechain compressor would duck the whole bass.

   What it computes is dynamic_eq.h's band, detector, gain computer, follower and glides, with the detector's lanes
   reading the key's two channels (source external) or the audio's (source internal), linked by the larger level, so
   both outputs get one band gain. `listen` outputs the detector band of what the detector hears. No latency.

   Why a module of its own rather than a key on dynamic_eq: dynamic_eq takes any number of channels, one output per
   input, and a spec states its inputs either as a fixed count or as one per channel. A key beside N channels needs 2N
   inputs, which neither form expresses: render() and live() give a module without fixed inputs exactly as many inputs
   as channels, so the change would reach src/spec.ts, src/offline.ts, src/live.ts and every host. A fixed layout of
   four inputs on dynamic_eq would break its mono and N-channel users. A `source` parameter that made the second half
   of the channels the key would let a parameter change what the outputs mean (half of them the key, passed through),
   and a live change of it would swap channels. This module keeps dynamic_eq as it was, bit for bit, shares its core
   (one lane loop, compiled with the detector on the key), and has the layout of sidechain_compressor and the vocoder,
   audio first and key second, which the docs site's keyed cards already play.

   Parameters: dynamic_eq's twelve, with its ranges and defaults except frequency (default 100 Hz, where a kick's and
   a bass's fundamentals meet; the detector follows it at detectorFrequency 0), then source (0 external key, 1
   internal: the audio itself; default 0), the parameter, values and default of sidechain_compressor. At source
   internal the module is dynamic_eq on the stereo audio. A source change lets the detector's filter continue on the
   other signal, a click only the detector hears. Every other continuous parameter glides as in dynamic_eq.h, the
   range through the band gain's offset.

   VERIFIED: tests/effects/sidechain_eq.test.ts at 48 kHz (2026-12-06): with 60 Hz kicks on the key (peak 0.9,
   decaying with 60 ms, every 0.5 s) and a steady 100 Hz bass at 0.25 on the audio (release 0.05 s), the band's gain
   in 10 ms windows is -11.979, -12.002 and -12.000 dB 15, 20 and 30 ms into each kick (the test: the range, -12 dB,
   within 0.03 dB) and -0.007 dB 450 ms after it (the test: within 0.02 dB of 0 dB); with source internal the output
   equals dynamic_eq's on the audio bit for bit, whatever the key, for a bass that the internal detector cuts, a quiet
   one it leaves alone (which passes bit for bit) and noise under a high shelf; kick and noise keys under four
   settings, listen among them, follow dynamic_eq's double-precision model with the detector on the key within 3e-5
   of the peak (1.0e-5 measured); a key in either channel gives both outputs the same gain; every continuous parameter
   scores below 3 on tests/click.ts's probe (at most 1.99, q at 75%; at most 2.69 at the probe's worst phase, gain at
   25%); a reset at frame n gives a fresh instance's output from n on. A detector on the audio where the key belongs,
   or a swapped source, fails two of these tests each (checked by mutation, 2026-12-06).
   VERIFIED (interleaved rounds as scripts/ab.mjs runs them, 30 rounds of 1 s after 20 s of warm-up, noise inputs,
   2026-12-06, Apple M5 Max, load average 11 to 15, two runs each in Node 26.13.1 / Bun 1.4.3; a scratch script, since
   ab.mjs times builds of one module): per stereo frame against dynamic_eq on the stereo audio at frequency 100,
   source internal x0.98 and x0.96 / x0.90 and x0.93, source external x1.02 and x0.95 / x0.94 and x0.92: the same
   cost.
   VERIFIED (2026-12-06, tests/click.ts' jumpScores; measurements in dynamic_eq.h): q, gain, attack, release,
   detectorQ and range, which scored 6.31, 3.90, 93.59 (turn), 47.15, 8.32 and 2.66 before, score at most 2.33 for
   jump and turn, and every continuous parameter below 3; tests/effects/sidechain_eq.test.ts asserts it for those six.
   Without events this build renders bit for bit what 3d87fea renders (540 output channels; see dynamic_eq.h), at the
   same speed (scripts/ab.mjs, four inputs: x1.02 and x1.05 in Node, x0.95 and x0.94 in Bun). */
#ifndef DAP_SIDECHAIN_EQ_H
#define DAP_SIDECHAIN_EQ_H

#include "dynamic_eq.h"

/* source keeps index 12 from before dynamic_eq had `mode`; this module's mode comes after it. */
enum { DAP_SIDECHAIN_EQ_SOURCE = DAP_DYNAMIC_EQ_SHARED, DAP_SIDECHAIN_EQ_MODE, DAP_SIDECHAIN_EQ_PARAMS };

#define DAP_SIDECHAIN_EQ_FREQUENCY 100.0f /* Hz: the default band, a kick's and a bass's fundamentals */

typedef struct {
  dap_dynamic_eq eq;
  uint32_t source; /* 0 external key, 1 internal: the audio itself */
} dap_sidechain_eq;

DAP_INLINE void dap_sidechain_eq_set(dap_sidechain_eq *s, uint32_t param, float value) {
  if (param == DAP_SIDECHAIN_EQ_SOURCE) s->source = (uint32_t)dap_clamp(value + 0.5f, 0.0f, 1.0f);
  else if (param == DAP_SIDECHAIN_EQ_MODE) dap_dynamic_eq_set(&s->eq, DAP_DYNAMIC_EQ_MODE, value);
  else dap_dynamic_eq_set(&s->eq, param, value);
}

DAP_INLINE void dap_sidechain_eq_reset(dap_sidechain_eq *s) { dap_dynamic_eq_reset(&s->eq); }

DAP_INLINE void dap_sidechain_eq_init(dap_sidechain_eq *s, float sample_rate) {
  dap_dynamic_eq_init(&s->eq, sample_rate);
  dap_dynamic_eq_set(&s->eq, DAP_DYNAMIC_EQ_FREQUENCY, DAP_SIDECHAIN_EQ_FREQUENCY);
  s->source = 0;
}

/* in_l, in_r: audio; key_l, key_r: key; out may alias the audio. */
DAP_INLINE void dap_sidechain_eq_process(dap_sidechain_eq *s, const float *in_l, const float *in_r, const float *key_l,
                                         const float *key_r, float *out_l, float *out_r, uint32_t frames) {
  const float *in[2] = {in_l, in_r}, *key[2] = {key_l, key_r};
  float *out[2] = {out_l, out_r};
  if (s->source) dap_dynamic_eq_process(&s->eq, in, out, 2, frames);
  else dap_dynamic_eq_process_keyed(&s->eq, in, key, out, 2, frames);
}

#endif
