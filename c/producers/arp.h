/* Arpeggiator (arp), a generator: one output, the value of the current step, held until the next step starts. It
   plays the values of a range in a pattern at a tempo division (requested 2026-12-07: "passed only the range and the
   type of arpeggiation ... bpm, and it will produce therefore one output value from the range"). It drives a
   parameter, directly or through c/modulators/interpolator.h, which glides between the steps;
   c/producers/parameter_producer.h plays the same core in its arp mode.

   Values. The range runs from `from` toward `to` in steps of `step`: value i is from + i step when to >= from and
   from - i step when to < from, for i = 0 to n - 1, n = floor(|to - from| / step + 0.001) + 1, computed in double from
   the float parameters and rounded to float, and never past `to`. So 1..1 plays only 1, 3..4 plays 3 and 4, 4..3 plays
   4 and 3, and 0..3.5 plays 0, 1, 2 and 3. The thousandth of a step absorbs the float parameters' rounding: 0.7 and
   0.1 are not floats, and floor(0.7f / 0.1f) is 6, so 0..0.7 in steps of 0.1 would lose its last value without it.
   VERIFIED (tests/producers/arp.test.ts): 0..0.7 in steps of 0.1 plays 8 values and the last is 0.7f exactly. Why a
   direction from `from` toward `to` rather than sorting the two: a range automated across itself (to passing from)
   keeps its first value and turns around, where a sorted range would jump to the other end. A pattern is defined on
   the indices, so "up" plays from `from` to `to` either way. The output is float, so a step finer than float's spacing
   at its values rounds to it: near 1,000,000 that spacing is 0.0625.

   Patterns (`type`), as indices for n = 4 (values a b c d); each repeats with its cycle:
     0 up                0 1 2 3                  cycle n
     1 down              3 2 1 0                  cycle n
     2 up down           0 1 2 3 2 1              cycle 2n - 2: the ends once
     3 down up           3 2 1 0 1 2              cycle 2n - 2
     4 up down repeat    0 1 2 3 3 2 1 0          cycle 2n: the ends twice
     5 down up repeat    3 2 1 0 0 1 2 3          cycle 2n
     6 converge          0 3 1 2                  cycle n: the outer values first, alternating low and high, inward
     7 diverge           2 1 3 0                  cycle n: converge backwards, from the middle outward
     8 converge diverge  0 3 1 2 1 3              cycle 2n - 2: converge, then diverge without repeating its ends
     9 pinky up          0 3 1 3 2 3              cycle 2n - 2: the highest index after each of the others, upward
    10 pinky up down     0 3 1 3 2 3 1 3          cycle 4n - 8 (2 for n = 2): the others go up down
    11 thumb up          0 1 0 2 0 3              cycle 2n - 2: the lowest index before each of the others, upward
    12 thumb up down     0 1 0 2 0 3 0 2          cycle 4n - 8 (2 for n = 2): the others go up down
    13 random            uniform draws, repeats allowed
    14 random walk       one index up or down per step, at random, turned back at the ends
   In closed form, with b(m, j) = j for j < m, else 2m - 2 - j (up down over m indices, cycle 2m - 2, 1 for m = 1) and
   cv(j) = j / 2 for even j, n - 1 - (j - 1) / 2 for odd j (integer division): up j; down n - 1 - j; up down b(n, j);
   down up n - 1 - b(n, j); up down repeat j for j < n, else 2n - 1 - j; down up repeat n - 1 minus that; converge
   cv(j); diverge cv(n - 1 - j); converge diverge cv(b(n, j)); pinky up j / 2 for even j, n - 1 for odd; pinky up down
   b(n - 1, j / 2) for even j, n - 1 for odd; thumb up 0 for even j, (j + 1) / 2 for odd; thumb up down 0 for even j,
   1 + b(n - 1, (j - 1) / 2) for odd. A single value (n = 1) plays index 0 in every pattern, and with n = 2 the pinky
   and thumb patterns play 0 1. Ableton Live's manual calls up, down, converge and diverge patterns "common to standard
   arpeggiators" without defining their orders (read 2026-12-07); the orders are not standardized, so the table above
   is this module's definition, and tests/producers/arp.test.ts holds every pattern to it for n = 1 to 6. Left out:
   play order and chord trigger need held notes, and a shuffle that plays each value once per cycle (Live's "random
   other") needs a stored or bijective permutation of up to 2e12 values.

   The position. Step k (counted from 0 at the start, a reset or a restart) plays position j_k of the pattern:
   j_0 = 0 and j_k = (j_(k-1) + 1) mod the current pattern's cycle, so a change of range, step or type continues from
   the position reached instead of jumping to k mod cycle. The random types keep j at 0.
   Random draws: d_k is output k of splitmix64 (Steele, Lea and Flood, OOPSLA 2014) from the state `seed`, its output
   function applied to seed + (k + 1) 0x9e3779b97f4a7c15 mod 2^64, so the draws of a step depend only on the seed and
   k, and a restart replays them. random plays floor(d_k n / 2^64), whose bias, n / 2^64 at most, is below 1.1e-7 for the
   largest n. random walk starts on floor(d_0 n / 2^64), the first value random plays with the same seed; then it
   moves up when d_k's top bit is set, down otherwise, and from index 0 always up, from n - 1 always down, so it never
   repeats a value (n = 1 holds 0). Its index is the one the previous step played (clamped below n), so switching to
   random walk continues from the current value. Why splitmix64 rather than noise.h's PCG32 stream: a draw that is a
   function of (seed, k) needs no state to restart or replay; its output function is noise.h's dap_noise_mix,
   repeated here so the arp does not include the noise core.

   Timing, as c/modulators/step_gate.h. One step lasts T = fs 60 / bpm x the division's beats (a beat is a quarter
   note), divisions sorted from longest to shortest: 0 1/1D (6), 1 1/1 (4), 2 1/2D (3), 3 1/1T (8/3), 4 1/2 (2),
   5 1/4D (3/2), 6 1/2T (4/3), 7 1/4 (1), 8 1/8D (3/4), 9 1/4T (2/3), 10 1/8 (1/2), 11 1/16D (3/8), 12 1/8T (1/3),
   13 1/16 (1/4), 14 1/32D (3/16), 15 1/16T (1/6), 16 1/32 (1/8), 17 1/32T (1/12). Sorted by length, an automated
   division moves monotonically. Step k starts on sample round(p_a + (k - G_a) T), with the anchor (p_a, G_a) = (0, 0)
   at the start, a reset or a restart; rounding is floor(x + 0.5) in double from the step number, so the grid does not
   drift. A change of bpm or division at sample p keeps the grid position: G = G_a + (p - p_a) / T_old becomes the new
   anchor, and a start that falls on an earlier sample happens at once.
   A step's value is computed when it starts, from the parameters set by then: changes of range, step, type and seed
   apply from the next step, so the output changes only on the grid. A fresh instance plays step 0 on its first sample
   with the parameters set before it.

   Restart: a `restart` event of 0.5 or more starts step 0 on its sample, with the grid anchored there and the draws
   replayed, so the rest equals a fresh render. A reset (the engine's) does the same; nothing else is stored.

   Parameters: from and to (-1,000,000 to 1,000,000, defaults 0 and 3), step (0.000001 to 1,000,000, 1), type (0 to
   14, 0 up), bpm (20 to 999, 128), division (0 to 17, 13: 1/16), seed (0 to 16,777,215, its integer part, 0), restart
   (event, 0 to 1). Why these ranges: from and to match c/modulators/interpolator.h's value, so a producer can feed
   it over its whole range, and cover the parameters a producer automates, from gains in 0..1 through MIDI notes to
   frequencies in Hz; step reaches a millionth of a 0..1 range and the whole ±1,000,000 range in two steps; bpm and
   seed are step_gate's and noise.h's. type and division round to the nearest integer. The largest range holds
   2e12 + 1 values, which uint64 indices and the double grid hold exactly (2^53 = 9.0e15).

   VERIFIED: (tests/producers/arp.test.ts, 2026-12-07) every pattern equals the order built from its description in
   words (not from the closed forms above) for n = 1 to 6 over three cycles, and the table's rows for n = 4. 1..1 plays
   only 1 in every pattern, 3..4 plays 3 4, 4..3 plays 4 3, 0..3.5 stops at 3, -1e6..1e6 in steps of 1e6 plays -1e6 0
   1e6, and 0..0.7 in steps of 0.1 plays 8 values ending on 0.7f. random and random walk equal a BigInt model of
   splitmix64 (which reproduces its published outputs from the state 0) for four seeds with 5 and 7 values over 200
   steps, and over 5,000 steps of 16,000,001 values, where the 128-bit product's middle word carries; 20,000 draws over
   5 values fall within 5 sigma of uniform. Each of the 18 divisions starts step 1 on round(fs 60 / bpm x beats), and
   all 10,000 step starts at 140 bpm in 1/16T at 8 kHz fall on round(k T). bpm and division changes keep the grid
   position; range, type and seed changes apply from the next step with the position continuing; a restart equals a
   fresh render. Truncating the grid's rounding, dropping the thousandth, k mod cycle instead of the position, pinky
   up's order reversed, a walk that sticks at 0, a mirrored diverge, no re-anchor on a tempo change, a lost carry in
   the 128-bit product, an off-by-one thumb up down and an ignored direction each fail these tests (mutations run
   2026-12-07).
   VERIFIED (2026-12-07, interleaved A/B with scripts/ab.mjs's method, 16 rounds of 20 s, load average 6 to 8): 0.72
   ns per sample in Node 26.13.1 and 0.79 in Bun 1.4.3 at the defaults, against 0.14 and 0.22 for a build whose
   process only writes a held value; random at 999 bpm in 1/32T, a step every 240 samples at 48 kHz, costs 0.73 and
   0.80. Per sample the core compares the sample with the next start; a step adds a few integer operations and, for
   the random types, one splitmix64 output. */
#ifndef DAP_ARP_H
#define DAP_ARP_H

#include "../dap.h"

enum {
  DAP_ARP_FROM = 0,
  DAP_ARP_TO,
  DAP_ARP_STEP,
  DAP_ARP_TYPE,
  DAP_ARP_BPM,
  DAP_ARP_DIVISION,
  DAP_ARP_SEED,
  DAP_ARP_RESTART,
  DAP_ARP_PARAMS
};

enum {
  DAP_ARP_UP = 0,
  DAP_ARP_DOWN,
  DAP_ARP_UP_DOWN,
  DAP_ARP_DOWN_UP,
  DAP_ARP_UP_DOWN_REPEAT,
  DAP_ARP_DOWN_UP_REPEAT,
  DAP_ARP_CONVERGE,
  DAP_ARP_DIVERGE,
  DAP_ARP_CONVERGE_DIVERGE,
  DAP_ARP_PINKY_UP,
  DAP_ARP_PINKY_UP_DOWN,
  DAP_ARP_THUMB_UP,
  DAP_ARP_THUMB_UP_DOWN,
  DAP_ARP_RANDOM,
  DAP_ARP_RANDOM_WALK,
  DAP_ARP_TYPES
};

#define DAP_ARP_DIVISIONS 18u

typedef struct {
  float sample_rate;
  float from, to, step, bpm;
  uint32_t type, division, seed;
  double samples;            /* T: samples per step */
  double anchor_p, anchor_g; /* a sample and its grid position */
  double p;                  /* the next sample, counted from the start, a reset or a restart */
  double next;               /* where the next step starts */
  int64_t k;                 /* current step, -1 before the first */
  uint64_t position, index;  /* the pattern position and the index the current step plays */
  float value;               /* the current step's value, the output */
} dap_arp;

/* Beats per step of each division, longest first. */
DAP_INLINE double dap_arp_beats(uint32_t division) {
  static const double beats[DAP_ARP_DIVISIONS] = { 6.0, 4.0, 3.0, 8.0 / 3.0, 2.0, 1.5, 4.0 / 3.0, 1.0, 0.75,
    2.0 / 3.0, 0.5, 0.375, 1.0 / 3.0, 0.25, 0.1875, 1.0 / 6.0, 0.125, 1.0 / 12.0 };
  return beats[division];
}

/* n, the number of values in the range. */
DAP_INLINE uint64_t dap_arp_count(const dap_arp *a) {
  return (uint64_t)floor(fabs((double)a->to - (double)a->from) / (double)a->step + 0.001) + 1u;
}

/* Value i of the range, never past `to`. */
DAP_INLINE float dap_arp_value(const dap_arp *a, uint64_t i) {
  const double from = a->from, to = a->to, d = (double)i * (double)a->step;
  return (float)(to >= from ? fmin(from + d, to) : fmax(from - d, to));
}

/* splitmix64's output for the state z: noise.h's dap_noise_mix. */
DAP_INLINE uint64_t dap_arp_mix(uint64_t z) {
  z += 0x9e3779b97f4a7c15ull;
  z = (z ^ (z >> 30)) * 0xbf58476d1ce4e5b9ull;
  z = (z ^ (z >> 27)) * 0x94d049bb133111ebull;
  return z ^ (z >> 31);
}

/* d_k: splitmix64's output k from the state seed. */
DAP_INLINE uint64_t dap_arp_draw(const dap_arp *a, uint64_t k) { return dap_arp_mix((uint64_t)a->seed + k * 0x9e3779b97f4a7c15ull); }

/* floor(x n / 2^64): the high word of the 128-bit product, from 32-bit halves (Wasm has no 64x64 -> 128 multiply). */
DAP_INLINE uint64_t dap_arp_below(uint64_t x, uint64_t n) {
  const uint64_t x0 = (uint32_t)x, x1 = x >> 32, n0 = (uint32_t)n, n1 = n >> 32;
  const uint64_t p00 = x0 * n0, p01 = x0 * n1, p10 = x1 * n0, p11 = x1 * n1;
  const uint64_t mid = (p00 >> 32) + (uint32_t)p01 + (uint32_t)p10;
  return p11 + (p01 >> 32) + (p10 >> 32) + (mid >> 32);
}

/* b(m, j): up down over m indices without repeating the ends, and its cycle. */
DAP_INLINE uint64_t dap_arp_bounce_cycle(uint64_t m) { return m > 1u ? 2u * m - 2u : 1u; }
DAP_INLINE uint64_t dap_arp_bounce(uint64_t m, uint64_t j) { return j < m ? j : 2u * m - 2u - j; }
/* cv(j): the outer indices first, alternating low and high, inward. */
DAP_INLINE uint64_t dap_arp_converge(uint64_t n, uint64_t j) { return j & 1u ? n - 1u - j / 2u : j / 2u; }

DAP_INLINE uint64_t dap_arp_cycle(uint32_t type, uint64_t n) {
  switch (type) {
    case DAP_ARP_UP: case DAP_ARP_DOWN: case DAP_ARP_CONVERGE: case DAP_ARP_DIVERGE: return n;
    case DAP_ARP_UP_DOWN: case DAP_ARP_DOWN_UP: case DAP_ARP_CONVERGE_DIVERGE: return dap_arp_bounce_cycle(n);
    case DAP_ARP_UP_DOWN_REPEAT: case DAP_ARP_DOWN_UP_REPEAT: return 2u * n;
    case DAP_ARP_PINKY_UP: case DAP_ARP_THUMB_UP: return n > 1u ? 2u * n - 2u : 1u;
    case DAP_ARP_PINKY_UP_DOWN: case DAP_ARP_THUMB_UP_DOWN: return n > 1u ? 2u * dap_arp_bounce_cycle(n - 1u) : 1u;
    default: return 1u; /* the random types */
  }
}

/* The index a deterministic pattern plays at position j < its cycle. */
DAP_INLINE uint64_t dap_arp_pattern(uint32_t type, uint64_t n, uint64_t j) {
  if (n == 1u) return 0u;
  switch (type) {
    case DAP_ARP_UP: return j;
    case DAP_ARP_DOWN: return n - 1u - j;
    case DAP_ARP_UP_DOWN: return dap_arp_bounce(n, j);
    case DAP_ARP_DOWN_UP: return n - 1u - dap_arp_bounce(n, j);
    case DAP_ARP_UP_DOWN_REPEAT: return j < n ? j : 2u * n - 1u - j;
    case DAP_ARP_DOWN_UP_REPEAT: return n - 1u - (j < n ? j : 2u * n - 1u - j);
    case DAP_ARP_CONVERGE: return dap_arp_converge(n, j);
    case DAP_ARP_DIVERGE: return dap_arp_converge(n, n - 1u - j);
    case DAP_ARP_CONVERGE_DIVERGE: return dap_arp_converge(n, dap_arp_bounce(n, j));
    case DAP_ARP_PINKY_UP: return j & 1u ? n - 1u : j / 2u;
    case DAP_ARP_PINKY_UP_DOWN: return j & 1u ? n - 1u : dap_arp_bounce(n - 1u, j / 2u);
    case DAP_ARP_THUMB_UP: return j & 1u ? (j + 1u) / 2u : 0u;
    case DAP_ARP_THUMB_UP_DOWN: return j & 1u ? 1u + dap_arp_bounce(n - 1u, j / 2u) : 0u;
    default: return 0u;
  }
}

/* Step k + 1 starts: its position, index and value from the current parameters. */
DAP_INLINE void dap_arp_advance(dap_arp *a) {
  const uint64_t n = dap_arp_count(a), k = (uint64_t)++a->k;
  a->position = k == 0u ? 0u : (a->position + 1u) % dap_arp_cycle(a->type, n);
  if (a->type == DAP_ARP_RANDOM || (a->type == DAP_ARP_RANDOM_WALK && k == 0u)) {
    a->index = dap_arp_below(dap_arp_draw(a, k), n);
  } else if (a->type == DAP_ARP_RANDOM_WALK) {
    uint64_t i = a->index < n ? a->index : n - 1u;
    if (n == 1u) i = 0u;
    else if (i == 0u) i = 1u;
    else if (i == n - 1u) i = n - 2u;
    else i = dap_arp_draw(a, k) >> 63 ? i + 1u : i - 1u;
    a->index = i;
  } else {
    a->index = dap_arp_pattern(a->type, n, a->position);
  }
  a->value = dap_arp_value(a, a->index);
}

/* The sample of grid position u. */
DAP_INLINE double dap_arp_at(const dap_arp *a, double u) { return floor(a->anchor_p + (u - a->anchor_g) * a->samples + 0.5); }

/* New anchor at the next sample, then the new step length. */
DAP_INLINE void dap_arp_retime(dap_arp *a) {
  const double samples = (double)a->sample_rate * 60.0 / (double)a->bpm * dap_arp_beats(a->division);
  a->anchor_g += (a->p - a->anchor_p) / a->samples;
  a->anchor_p = a->p;
  a->samples = samples;
  a->next = dap_arp_at(a, (double)(a->k + 1));
}

DAP_INLINE void dap_arp_restart(dap_arp *a) {
  a->p = a->anchor_p = a->anchor_g = 0.0;
  a->k = -1;
  a->next = 0.0;
}

DAP_INLINE uint32_t dap_arp_round(float value, float lo, float hi) { return (uint32_t)dap_clamp(value + 0.5f, lo, hi); }

DAP_INLINE void dap_arp_set(dap_arp *a, uint32_t param, float value) {
  switch (param) {
    case DAP_ARP_FROM: a->from = dap_clamp(value, -1000000.0f, 1000000.0f); return;
    case DAP_ARP_TO: a->to = dap_clamp(value, -1000000.0f, 1000000.0f); return;
    case DAP_ARP_STEP: a->step = dap_clamp(value, 0.000001f, 1000000.0f); return;
    case DAP_ARP_TYPE: a->type = dap_arp_round(value, 0.0f, (float)(DAP_ARP_TYPES - 1)); return;
    case DAP_ARP_BPM: a->bpm = dap_clamp(value, 20.0f, 999.0f); dap_arp_retime(a); return;
    case DAP_ARP_DIVISION: a->division = dap_arp_round(value, 0.0f, (float)(DAP_ARP_DIVISIONS - 1)); dap_arp_retime(a); return;
    case DAP_ARP_SEED: a->seed = (uint32_t)dap_clamp(value, 0.0f, 16777215.0f); return;
    case DAP_ARP_RESTART:
      if (dap_clamp(value, 0.0f, 1.0f) >= 0.5f) dap_arp_restart(a);
      return;
    default: return;
  }
}

DAP_INLINE void dap_arp_reset(dap_arp *a) { dap_arp_restart(a); }

DAP_INLINE void dap_arp_init(dap_arp *a, float sample_rate) {
  a->sample_rate = sample_rate;
  a->from = 0.0f;
  a->to = 3.0f;
  a->step = 1.0f;
  a->type = DAP_ARP_UP;
  a->seed = 0u;
  a->bpm = 128.0f;
  a->division = 13u;
  a->samples = (double)sample_rate * 60.0 / (double)a->bpm * dap_arp_beats(a->division);
  a->position = a->index = 0u;
  a->value = 0.0f;
  dap_arp_restart(a);
}

/* One sample: starts every step due by now, then advances the clock; the caller reads a->value. */
DAP_INLINE void dap_arp_tick(dap_arp *a) {
  while (a->p >= a->next) {
    dap_arp_advance(a);
    a->next = dap_arp_at(a, (double)(a->k + 1));
  }
  a->p += 1.0;
}

DAP_INLINE void dap_arp_process(dap_arp *a, float *out, uint32_t frames) {
  for (uint32_t i = 0; i < frames; i++) {
    dap_arp_tick(a);
    out[i] = a->value;
  }
}

/* The arp module (wasm/producers/arp.c) around the core: a musical key and an octave, and a second output that marks
   each step (requested 2026-12-13: "the octave and music key and tempo should be choosable in the ARP module", and its
   steps as MIDI notes, which src/midi/arp-notes.ts makes from the two outputs). c/producers/parameter_producer.h
   embeds the core alone, so its arp mode is unchanged.

   Key. `scale` 0 (off, the default) passes the core's values as they are. A scale (1 to 20: the MIDI transformer's
   scales in its order, src/midi/transform.ts SCALES, from 1 major to 20 diminished half-whole) on the root `key` (0 C
   to 11 B) makes the values MIDI notes of that key: `from` and `to` are notes, moved into the range to the nearest note of the scale
   (1..1 still plays one note: when no note of the scale lies between them, `from`'s is played), and `step` counts
   notes of the scale, rounded to a whole number of at least 1. So 60..72 step 1 in C major plays C4 D4 E4 F4 G4 A4 B4
   C5 and step 2 C4 E4 G4 B4, the chord of the key's first degree. The core runs on the degrees (note i of the scale,
   counted from the root of octave -1 at MIDI note `key`), so every pattern works as before; a degree d is the note
   key + 12 floor(d / L) + s[d mod L] for the scale's L steps s. Why degrees rather than rounding each value to the
   scale: rounding a chromatic range to a scale plays some notes twice and skips none, where degrees step through the
   scale. `octave` (-4 to 4, 0) then adds 12 per octave, in either mode.
   Changes of key, scale and octave apply from the next step, as the core's do: the module maps a step's value when the
   step starts, from the parameters set by then.

   Steps. Output 1 is 1 on the first sample of each step and 0 elsewhere, so a step that repeats its value (a range of
   one value, a pattern's turn, a random draw) is still marked; a restart and a reset mark their step 0.
   VERIFIED (tests/producers/arp.test.ts): every scale's octave equals the transformer's table; C major and A minor
   ranges, a range moved into the scale, step 2, octaves, a key change from the next step, and the step output on
   repeated values and restarts. */
enum { DAP_ARP_KEY = DAP_ARP_PARAMS, DAP_ARP_SCALE, DAP_ARP_OCTAVE, DAP_ARP_MODULE_PARAMS };

#define DAP_ARP_SCALES 21u

typedef struct {
  dap_arp core;
  float from, to, step; /* as set: notes when a scale is on */
  uint32_t key, scale;
  int32_t octave;
  int64_t k;            /* the core's step the output holds */
  uint32_t fresh;       /* a restart or reset: mark the next step even when k repeats */
  float value;
} dap_arp_module;

/* The scales' steps in semitones above the root, and their lengths: off, then src/midi/transform.ts SCALES. */
static const uint8_t dap_arp_scale_steps[DAP_ARP_SCALES][8] = {
  { 0 },
  { 0, 2, 4, 5, 7, 9, 11 }, { 0, 2, 3, 5, 7, 8, 10 }, { 0, 2, 3, 5, 7, 9, 10 }, { 0, 1, 3, 5, 7, 8, 10 },
  { 0, 2, 4, 6, 7, 9, 11 }, { 0, 2, 4, 5, 7, 9, 10 }, { 0, 1, 3, 5, 6, 8, 10 }, { 0, 2, 3, 5, 7, 8, 11 },
  { 0, 2, 3, 5, 7, 9, 11 }, { 0, 1, 4, 5, 7, 8, 10 }, { 0, 2, 4, 6, 7, 9, 10 }, { 0, 1, 3, 4, 6, 8, 10 },
  { 0, 2, 3, 6, 7, 8, 11 }, { 0, 1, 4, 5, 7, 8, 11 }, { 0, 2, 4, 7, 9 }, { 0, 3, 5, 7, 10 }, { 0, 3, 5, 6, 7, 10 },
  { 0, 2, 4, 6, 8, 10 }, { 0, 2, 3, 5, 6, 8, 9, 11 }, { 0, 1, 3, 4, 6, 7, 9, 10 },
};
static const uint8_t dap_arp_scale_length[DAP_ARP_SCALES] = { 0, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 5, 5, 6, 6, 8, 8 };

/* The degree of the scale's lowest note at or above note m (up), or its highest at or below m. */
DAP_INLINE double dap_arp_degree(const dap_arp_module *a, double m, int up) {
  const uint8_t *s = dap_arp_scale_steps[a->scale];
  const uint32_t length = dap_arp_scale_length[a->scale];
  const double x = m - (double)a->key, octave = floor(x / 12.0), r = x - 12.0 * octave;
  if (up) {
    for (uint32_t j = 0; j < length; j++)
      if ((double)s[j] >= r - 1e-9) return octave * length + j;
    return (octave + 1.0) * length;
  }
  for (uint32_t j = length; j-- > 0;)
    if ((double)s[j] <= r + 1e-9) return octave * length + j;
  return octave * length; /* s[0] = 0 <= r: not reached */
}

/* The note of degree d. */
DAP_INLINE double dap_arp_note(const dap_arp_module *a, double d) {
  const double length = dap_arp_scale_length[a->scale], octave = floor(d / length);
  return (double)a->key + 12.0 * octave + dap_arp_scale_steps[a->scale][(uint32_t)(d - octave * length)];
}

/* Hands the range to the core: as set, or as degrees of the scale. */
DAP_INLINE void dap_arp_module_range(dap_arp_module *a) {
  if (!a->scale) {
    dap_arp_set(&a->core, DAP_ARP_FROM, a->from);
    dap_arp_set(&a->core, DAP_ARP_TO, a->to);
    dap_arp_set(&a->core, DAP_ARP_STEP, a->step);
    return;
  }
  const int up = a->to >= a->from;
  const double from = dap_arp_degree(a, a->from, up), to = dap_arp_degree(a, a->to, !up);
  dap_arp_set(&a->core, DAP_ARP_FROM, (float)from);
  dap_arp_set(&a->core, DAP_ARP_TO, (float)(up ? fmax(from, to) : fmin(from, to)));
  dap_arp_set(&a->core, DAP_ARP_STEP, fmaxf(1.0f, floorf(a->step + 0.5f)));
}

DAP_INLINE void dap_arp_module_init(dap_arp_module *a, float sample_rate) {
  dap_arp_init(&a->core, sample_rate);
  a->from = a->core.from;
  a->to = a->core.to;
  a->step = a->core.step;
  a->key = a->scale = 0u;
  a->octave = 0;
  a->k = -1;
  a->fresh = 1u;
  a->value = 0.0f;
}

DAP_INLINE void dap_arp_module_set(dap_arp_module *a, uint32_t param, float value) {
  switch (param) {
    case DAP_ARP_FROM: a->from = dap_clamp(value, -1000000.0f, 1000000.0f); break;
    case DAP_ARP_TO: a->to = dap_clamp(value, -1000000.0f, 1000000.0f); break;
    case DAP_ARP_STEP: a->step = dap_clamp(value, 0.000001f, 1000000.0f); break;
    case DAP_ARP_KEY: a->key = dap_arp_round(value, 0.0f, 11.0f); break;
    case DAP_ARP_SCALE: a->scale = dap_arp_round(value, 0.0f, (float)(DAP_ARP_SCALES - 1u)); break;
    case DAP_ARP_OCTAVE: a->octave = (int32_t)floorf(dap_clamp(value, -4.0f, 4.0f) + 0.5f); return;
    case DAP_ARP_RESTART:
      if (dap_clamp(value, 0.0f, 1.0f) >= 0.5f) a->fresh = 1u;
      dap_arp_set(&a->core, param, value);
      return;
    default: dap_arp_set(&a->core, param, value); return;
  }
  dap_arp_module_range(a);
}

DAP_INLINE void dap_arp_module_reset(dap_arp_module *a) {
  dap_arp_reset(&a->core);
  a->fresh = 1u;
}

/* One block: the step's value (a note of the key when a scale is on) and the step marks. */
DAP_INLINE void dap_arp_module_process(dap_arp_module *a, float *value, float *step, uint32_t frames) {
  for (uint32_t i = 0; i < frames; i++) {
    dap_arp_tick(&a->core);
    const uint32_t starts = a->core.k != a->k || a->fresh;
    if (starts) {
      a->k = a->core.k;
      a->fresh = 0u;
      const double v = a->scale ? dap_arp_note(a, floor((double)a->core.value + 0.5)) : (double)a->core.value;
      a->value = (float)(v + 12.0 * a->octave);
    }
    value[i] = a->value;
    step[i] = starts ? 1.0f : 0.0f;
  }
}

#endif
