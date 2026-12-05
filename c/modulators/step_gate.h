/* Step gate (trance gate), a generator: two outputs, left and right, in [0, 1], meant as the gain of a signal. A
   pattern of up to 32 steps runs at a tempo division; each step opens the gate to its level for `length` of the step,
   then the gate falls to the floor 1 - depth until the next step starts. The output follows its target through a
   one-pole with separate attack and release times, which rounds the edges.

   Timing. One step lasts T = fs 60 / bpm x the division's beats: 1/4 = 1, 1/8 = 1/2, 1/16 = 1/4, 1/32 = 1/8, and the
   triplets 1/8T = 1/3, 1/16T = 1/6, 1/32T = 1/12 (a beat is a quarter note). Steps are counted from 0 at the start, a
   reset or a restart; step k plays the pattern's step (k mod steps) + 1, on the right channel
   ((k + stereo) mod steps) + 1. Positions on the step grid map to samples by rounding: step k starts on sample round(u_k T), with
   u_k = k for even k and u_k = k + swing for odd k (swing delays every second step), and its gate closes on sample
   round((u_k + length d_k) T), where d_k = u_(k+1) - u_k is the step's own length on the grid, 1 + swing or
   1 - swing. Rounding is floor(x + 0.5) in double, and every position is computed from the step number, not
   accumulated, so the grid does not drift.
   A gate shorter than half a sample does not open. Swing lengthens the first step of each pair and shortens the
   second by the same amount, so a pair still lasts 2T and the grid stays on the beat; length is a fraction of each
   step's own duration, so a swung pair keeps its proportions.

   A change of bpm or division keeps the position: at the sample p of the change, the grid position
   G = G_a + (p - p_a) / T_old becomes the new anchor (p_a, G_a), and later positions map to
   round(p_a + (u - G_a) T_new). Changes of swing and length apply to the current step on the next sample: its close
   and the next start are recomputed, and a close or start that falls on an earlier sample happens at once. Steps,
   levels, depth and stereo apply on the next sample.

   Level follower. Per channel, target = 1 - depth + depth level while the gate is open, 1 - depth while closed. The
   output follows as gate.h's gain does (Giannoulis, Massberg and Reiss's smooth branching detector applied to the
   target): it keeps the distance to the target and multiplies it by a = exp(-1 / (time fs)) each sample, with the
   attack time while below the target and the release time while above it, 0 for a time of 0. So after a target step
   at sample n the output is target - (target - from) a^(k+1) on sample n + k, and a settled output equals its
   target bit for bit. On the first sample after init or a reset the output starts at its target.

   Restart: a `restart` event of 0.5 or more starts step 1 (k = 0) on its sample, with the grid anchored there; the
   follower carries on from its current value, so the output does not jump. A reset (the engine's) also returns the
   follower to a fresh start.

   The default pattern, this library's choice, is 1 0 1 1  0 1 1 0  1 0 1 1  0 1 0 1; steps 17 to 32 repeat it, so
   32 steps play it twice.

   Parameters: bpm (20 to 999, 128), division (0 to 6: 1/4, 1/8, 1/16, 1/32, 1/8T, 1/16T, 1/32T; 2), steps (1 to 32,
   16), length (0.05 to 1, 0.5), swing (0 to 0.75, 0), attack (s, 0 to 0.05, 0.002), release (s, 0 to 0.2, 0.01),
   depth (0 to 1, 1), stereo (0 to 31, 0), step1 to step32 (0 to 1), restart (event, 0 to 1). Enumerated and
   integer parameters round to the nearest integer.

   The two channels share the grid and differ only in their pattern position, so they run as two scalar followers;
   the per-sample work is two compares against precomputed sample numbers and the followers.

   VERIFIED: per tests/modulators/step_gate.test.ts, with attack and release 0 the output equals, bit for bit and on
   every sample of 3 s, the target this header's timing gives, for the default settings and for 5 steps at 140 bpm in
   1/16T with swing 0.3, length 0.7, depth 0.8 and a stereo offset of 2. At 128 bpm in 1/16 every step's level is on
   sample 5625 k and its gate closes on 5625 k + 2813; with swing 0.3 at 140 bpm in 1/16T the second step starts on
   round(1.3 T) = 4457 and the fourth on round(3.3 T) = 11314. At 140 bpm in 1/16T at 8 kHz all 10,000 step starts
   of a 2-step pattern fall on round(k T). After a step edge the output follows target - (target - from) a^(k+1)
   within 1e-6 with the float coefficient, for attack and release 2 ms and 10 ms, and 20 ms and 150 ms, and a settled
   output equals its target. A restart event makes the output from its sample on equal a fresh render bit for bit. A
   change from 128 to 192 bpm 3624 samples before a step starts that step 2416 samples later and the next ones 3750
   apart. Rounding by truncation, swapping attack and release, swinging the even steps, closing the gate one sample
   late, or not re-anchoring on a tempo change each fail these tests. */
#ifndef DAP_STEP_GATE_H
#define DAP_STEP_GATE_H

#include "../dap.h"

#define DAP_STEP_GATE_STEPS 32u
enum {
  DAP_STEP_GATE_BPM = 0,
  DAP_STEP_GATE_DIVISION = 1,
  DAP_STEP_GATE_STEP_COUNT = 2,
  DAP_STEP_GATE_LENGTH = 3,
  DAP_STEP_GATE_SWING = 4,
  DAP_STEP_GATE_ATTACK = 5,
  DAP_STEP_GATE_RELEASE = 6,
  DAP_STEP_GATE_DEPTH = 7,
  DAP_STEP_GATE_STEREO = 8,
  DAP_STEP_GATE_STEP1 = 9, /* step1 to step32: 9 to 40 */
  DAP_STEP_GATE_RESTART = DAP_STEP_GATE_STEP1 + DAP_STEP_GATE_STEPS,
  DAP_STEP_GATE_PARAMS
};

typedef struct {
  float sample_rate;
  float bpm, length, swing, depth;
  float attack, release; /* follower coefficients */
  uint32_t division, steps, stereo;
  float level[DAP_STEP_GATE_STEPS];
  double step;               /* T: samples per step */
  double anchor_p, anchor_g; /* a sample and its grid position */
  double p;                  /* the next sample, counted from the start or the last restart */
  double off, next;          /* where the current step's gate closes, where the next step starts */
  int64_t k;                 /* current step, -1 before the first */
  uint32_t at[2];            /* pattern positions of step k, left and right */
  uint32_t open, fresh;
  float target[2], error[2]; /* per channel the output is target + error */
} dap_step_gate;

DAP_INLINE float dap_step_gate_coefficient(float seconds, float sample_rate) {
  return seconds > 0.0f ? (float)exp(-1.0 / ((double)seconds * (double)sample_rate)) : 0.0f;
}

DAP_INLINE double dap_step_gate_samples(float sample_rate, float bpm, uint32_t division) {
  static const double beats[7] = { 1.0, 0.5, 0.25, 0.125, 1.0 / 3.0, 1.0 / 6.0, 1.0 / 12.0 };
  return (double)sample_rate * 60.0 / (double)bpm * beats[division];
}

/* The sample of grid position u. */
DAP_INLINE double dap_step_gate_at(const dap_step_gate *g, double u) {
  return floor(g->anchor_p + (u - g->anchor_g) * g->step + 0.5);
}

/* The current step's close and the next step's start from the grid. */
DAP_INLINE void dap_step_gate_schedule(dap_step_gate *g) {
  if (g->k < 0) {
    g->next = dap_step_gate_at(g, 0.0);
    return;
  }
  double s = (double)g->swing, k = (double)g->k;
  int odd = (int)(g->k & 1);
  double start = odd ? k + s : k, end = odd ? k + 1.0 : k + 1.0 + s;
  g->off = dap_step_gate_at(g, start + (double)g->length * (end - start));
  g->next = dap_step_gate_at(g, end);
}

/* New anchor at the next sample, then the new step length. */
DAP_INLINE void dap_step_gate_retime(dap_step_gate *g) {
  double step = dap_step_gate_samples(g->sample_rate, g->bpm, g->division);
  g->anchor_g += (g->p - g->anchor_p) / g->step;
  g->anchor_p = g->p;
  g->step = step;
  dap_step_gate_schedule(g);
}

DAP_INLINE void dap_step_gate_restart(dap_step_gate *g) {
  g->p = g->anchor_p = g->anchor_g = 0.0;
  g->k = -1;
  g->open = 0;
  dap_step_gate_schedule(g);
}

/* Pattern positions of the current step: k mod steps, and k + stereo mod steps on the right. */
DAP_INLINE void dap_step_gate_positions(dap_step_gate *g) {
  uint64_t k = g->k < 0 ? 0u : (uint64_t)g->k;
  g->at[0] = (uint32_t)(k % g->steps);
  g->at[1] = (uint32_t)((k + g->stereo) % g->steps);
}

DAP_INLINE uint32_t dap_step_gate_round(float value, float lo, float hi) { return (uint32_t)dap_clamp(value + 0.5f, lo, hi); }

DAP_INLINE void dap_step_gate_set(dap_step_gate *g, uint32_t param, float value) {
  if (param >= DAP_STEP_GATE_STEP1 && param < DAP_STEP_GATE_RESTART) {
    g->level[param - DAP_STEP_GATE_STEP1] = dap_clamp(value, 0.0f, 1.0f);
    return;
  }
  switch (param) {
    case DAP_STEP_GATE_BPM: g->bpm = dap_clamp(value, 20.0f, 999.0f); dap_step_gate_retime(g); return;
    case DAP_STEP_GATE_DIVISION: g->division = dap_step_gate_round(value, 0.0f, 6.0f); dap_step_gate_retime(g); return;
    case DAP_STEP_GATE_STEP_COUNT:
      g->steps = dap_step_gate_round(value, 1.0f, (float)DAP_STEP_GATE_STEPS);
      dap_step_gate_positions(g);
      return;
    case DAP_STEP_GATE_LENGTH: g->length = dap_clamp(value, 0.05f, 1.0f); dap_step_gate_schedule(g); return;
    case DAP_STEP_GATE_SWING: g->swing = dap_clamp(value, 0.0f, 0.75f); dap_step_gate_schedule(g); return;
    case DAP_STEP_GATE_ATTACK: g->attack = dap_step_gate_coefficient(dap_clamp(value, 0.0f, 0.05f), g->sample_rate); return;
    case DAP_STEP_GATE_RELEASE: g->release = dap_step_gate_coefficient(dap_clamp(value, 0.0f, 0.2f), g->sample_rate); return;
    case DAP_STEP_GATE_DEPTH: g->depth = dap_clamp(value, 0.0f, 1.0f); return;
    case DAP_STEP_GATE_STEREO:
      g->stereo = dap_step_gate_round(value, 0.0f, 31.0f);
      dap_step_gate_positions(g);
      return;
    case DAP_STEP_GATE_RESTART:
      if (dap_clamp(value, 0.0f, 1.0f) >= 0.5f) dap_step_gate_restart(g);
      return;
    default: return;
  }
}

DAP_INLINE void dap_step_gate_reset(dap_step_gate *g) {
  g->fresh = 1;
  g->target[0] = g->target[1] = g->error[0] = g->error[1] = 0.0f;
  dap_step_gate_restart(g);
}

DAP_INLINE void dap_step_gate_init(dap_step_gate *g, float sample_rate) {
  static const float pattern[16] = { 1, 0, 1, 1, 0, 1, 1, 0, 1, 0, 1, 1, 0, 1, 0, 1 };
  g->sample_rate = sample_rate;
  g->k = -1;
  g->steps = 16;
  g->stereo = 0;
  g->bpm = 128.0f;
  g->division = 2;
  g->length = 0.5f;
  g->swing = 0.0f;
  g->step = dap_step_gate_samples(sample_rate, g->bpm, g->division);
  for (uint32_t i = 0; i < DAP_STEP_GATE_STEPS; i++) g->level[i] = pattern[i % 16];
  dap_step_gate_set(g, DAP_STEP_GATE_STEP_COUNT, 16.0f);
  dap_step_gate_set(g, DAP_STEP_GATE_ATTACK, 0.002f);
  dap_step_gate_set(g, DAP_STEP_GATE_RELEASE, 0.01f);
  dap_step_gate_set(g, DAP_STEP_GATE_DEPTH, 1.0f);
  dap_step_gate_set(g, DAP_STEP_GATE_STEREO, 0.0f);
  dap_step_gate_reset(g);
}

DAP_INLINE float dap_step_gate_follow(dap_step_gate *g, uint32_t c, float target) {
  if (target != g->target[c]) {
    g->error[c] = (g->target[c] + g->error[c]) - target;
    g->target[c] = target;
  }
  g->error[c] = dap_flush(g->error[c] * (g->error[c] < 0.0f ? g->attack : g->release));
  return g->target[c] + g->error[c];
}

DAP_INLINE void dap_step_gate_process(dap_step_gate *g, float *left, float *right, uint32_t frames) {
  for (uint32_t i = 0; i < frames; i++) {
    while (g->p >= g->next) {
      g->k++;
      g->open = 1;
      dap_step_gate_schedule(g);
      dap_step_gate_positions(g);
    }
    if (g->open && g->p >= g->off) g->open = 0;
    float floor_level = 1.0f - g->depth, tl = floor_level, tr = floor_level;
    if (g->open) {
      tl = floor_level + g->depth * g->level[g->at[0]];
      tr = floor_level + g->depth * g->level[g->at[1]];
    }
    if (g->fresh) {
      g->fresh = 0;
      g->target[0] = tl;
      g->target[1] = tr;
    }
    left[i] = dap_step_gate_follow(g, 0, tl);
    right[i] = dap_step_gate_follow(g, 1, tr);
    g->p += 1.0;
  }
}

#endif
