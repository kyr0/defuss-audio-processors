/* What Vital puts in front of its filter models, and the ports of them take from it (c/filters/svf_filter.h,
   ladder_filter.h, sallen_key_filter.h, dirty_filter.h, diode_filter.h, phaser_filter.h): the cutoff's audio-rate
   smoother and the oversampled rate. It describes the behaviour of Vital (vendor/vital, GPL-3.0-or-later, Copyright
   2013-2019 Matt Tytel) and carries no code of it.

   VERIFIED: tests/filters/vital_oversampling.test.ts and the six filter tests check the halfband delay (3.114 and
   4.356 samples), the aliasing bounds, switches on the 64-sample grid in any block split and the click scores at
   1x, 2x and 4x; the paragraphs below give each measurement.

   The cutoff. VERIFIED (vendor/vital/src/synthesis, read 2026-12-06): FilterModule creates the cutoff, in MIDI notes,
   as an audio-rate SmoothValue (modules/filter_module.cpp:66, createModControl with audio_rate and smooth_value set;
   framework/synth_module.cpp:29-31 builds a SmoothValue for that pair), a one-pole toward each new value with decay
   exp(-2 pi 5 Hz / fs) per sample (utilities/smooth_value.cpp:34, kSmoothCutoff 5): time constant 1 / (2 pi 5 Hz),
   31.8 ms. Resonance, drive and blend are created without smoothing (filter_module.cpp:67-69) and glide linearly over
   each process() call inside the models, as the ports already do. The models read the cutoff per sample, relative to
   the call's last sample: frequency = min(base * midiOffsetToRatio(note[i] - base note), limit), then a coefficient
   lookup per sample (filters/digital_svf.cpp:80-85, ladder_filter.cpp:78-84, sallen_key_filter.cpp:102-108,
   dirty_filter.cpp:114-122, diode_filter.cpp:76-84, phaser_filter.h:87-92). Vital's oracle feeds the models a constant
   cutoff per call, which is why the ports' cores took one coefficient per 64-sample block and had no smoother.
   dap_vital_cutoff is that smoother (c/lib/smooth.h with DAP_SMOOTH_VITAL, in MIDI notes). A core takes its target at
   the 64-sample boundary where it takes its other parameters, as Vital sets the SmoothValue between calls, and while
   the value glides the core looks its coefficient up per sample from dap_vital_cutoff_ratio. The base is the target
   (cutoff Hz / rate) instead of Vital's last sample of the call: the same frequency in exact arithmetic, and once the
   glide has landed the ratio is the target's Hz / rate bit for bit, so a settled cutoff gives the coefficient the core
   computed before it had a smoother, and a cutoff that never moves renders bit for bit as before.
   A reset makes the cutoff land on its target at the next boundary, as the ports' other glides do (the library's
   reset clears all state); Vital's SmoothValue is a mono control that a voice's note-on does not reset.
   DAP_TEST_UNSMOOTHED_CUTOFF (test builds only) sets the time constant to 0, so the cutoff steps at the boundary as
   Vital's oracle feeds it, and the cores can be compared with the recordings.
   VERIFIED (2026-12-06, a native probe linking the oracle's Vital objects, tmp/wt-archive/q-filters/probe/vprobe.cpp,
   the q-filters worktree's scratch): Vital's DigitalSvf, LadderFilter, SallenKeyFilter, DirtyFilter, DiodeFilter and PhaserFilter fed through
   a vital::SmoothValue, against the shipped modules at 1x, on noise with the cutoff note 60 -> 84 -> 48 at drive 0 and
   12: every module within 7.2e-6 of Vital's output (peaks 0.05 to 1.3), where Vital's unsmoothed models differ from
   the smoothed ones by 0.06 to 1.13.

   Oversampling. VERIFIED (vendor/vital, read 2026-12-06): the oversampling setting defaults to index 1 of 0 to 3
   (common/synth_parameters.cpp:339) and the engine runs its voices at 1 << oversampling times the rate
   (synthesis/synth_engine/sound_engine.cpp:219-220), so 2x by default at 44.1 and 48 kHz (setOversamplingAmount
   halves it once per doubling of the rate above 44.1 kHz: 1x at 88.2 and 96 kHz). A processor at 2x processes twice
   the samples per call (framework/processor_router.cpp:76-79), so its per-call glides take 1 / (2 n) steps and span
   the same audio time, and getSampleRate() returns the oversampled rate, which the models' coefficients use. The ports
   do the same: dap_vital_filter_up upsamples by 2^stages through the IIR halfbands of c/lib/halfband.h (as
   c/effects/clipper.h does), the core runs at the oversampled rate with a block of 64 << stages samples and glide
   steps of 1 / (64 << stages), and dap_vital_filter_down decimates. The `oversampling` parameter means its factor at
   any rate: the ports do not halve it above 44.1 kHz as Vital's engine does, because a control that silently does
   less at 96 kHz misleads; at 96 kHz, 1x is the setting that matches Vital.
   Why the library's IIR halfbands rather than Vital's own resampler: they are already here (passband to 0.45 fs,
   about 98 dB stopband per stage, no integer latency), and only their alias rejection matters, which the filter
   headers measure. The price is phase: a delay of 3.114 base samples at DC at 2x and 4.356 at 4x
   (tests/filters/vital_oversampling.test.ts measures 3.1142 and 4.3560 on the svf at 0 dB shelving, which passes its
   input unchanged, and a gain within 1e-4 dB to 21.6 kHz). One or two channels pass the halfbands with both paths in
   one vector (dap_oversampler_up2, down2), as the clipper does; per lane they compute what the four-lane path does.
   VERIFIED (2026-12-06, the ports' scalar cores compiled natively against Vital's models at the same oversampling,
   tmp/wt-archive/q-filters/probe/core2x.c and vprobe.cpp, noise at the model's rate, cutoff 60 -> 84, drive
   18 -> 6 and blend 0 -> 1.5 at base frames 1024, 2048 and 3072): at 1x, 2x and 4x every core within 1.3e-5 of
   Vital's output (peaks 0.04 to 1.3): the glides of a call span the same audio time, and the coefficients follow
   the oversampled rate. */
#ifndef DAP_LIB_VITAL_FILTER_H
#define DAP_LIB_VITAL_FILTER_H

#include "futils.h"
#include "halfband.h"
#include "smooth.h"

#ifdef DAP_TEST_UNSMOOTHED_CUTOFF
#define DAP_VITAL_CUTOFF_SECONDS 0.0f
#else
#define DAP_VITAL_CUTOFF_SECONDS DAP_SMOOTH_VITAL
#endif
/* The glide lands on its target within a thousandth of a note (0.1 cent); a float step stalls at about 0.006 notes
   above note 64 anyway (c/lib/smooth.h), where it lands too. */
#define DAP_VITAL_CUTOFF_SNAP 1e-3f
#define DAP_VITAL_FILTER_BLOCK 64u      /* Vital's oracle call, the ports' control block at the base rate */
#define DAP_VITAL_FILTER_MAX_STAGES 2u  /* oversampling 1x, 2x, 4x */

typedef struct {
  dap_smooth note;  /* MIDI notes */
  float hz, target; /* the last cutoff converted, in Hz, and the target note of the current block */
} dap_vital_cutoff;

/* note: the default cutoff; sample_rate: the core's (oversampled) rate. */
DAP_INLINE void dap_vital_cutoff_init(dap_vital_cutoff *c, float note, float sample_rate) {
  dap_smooth_init(&c->note, note, dap_smooth_coefficient(DAP_VITAL_CUTOFF_SECONDS, sample_rate), DAP_VITAL_CUTOFF_SNAP);
  c->hz = -1.0f;
  c->target = note;
}

DAP_INLINE void dap_vital_cutoff_rate(dap_vital_cutoff *c, float sample_rate) {
  c->note.a = dap_smooth_coefficient(DAP_VITAL_CUTOFF_SECONDS, sample_rate);
}

/* A block boundary: the block's target note; `reset` (a reset since the last boundary) lands the value on it. Returns
   whether the cutoff glides. A settled smoother still takes one sample, which only ends its freshness: the next change
   glides. */
DAP_INLINE int dap_vital_cutoff_begin(dap_vital_cutoff *c, float note, int reset) {
  if (reset) dap_smooth_reset(&c->note);
  c->target = note;
  dap_smooth_set(&c->note, note);
  if (dap_smooth_moving(&c->note)) return 1;
  (void)dap_smooth_next(&c->note);
  return 0;
}

/* dap_vital_cutoff_begin for a cutoff in Hz; the note is converted only when the Hz change. */
DAP_INLINE int dap_vital_cutoff_begin_hz(dap_vital_cutoff *c, float hz, int reset) {
  float note = c->hz == hz ? c->target : dap_lib_frequency_to_midi_note(hz);
  c->hz = hz;
  return dap_vital_cutoff_begin(c, note, reset);
}

DAP_INLINE int dap_vital_cutoff_moving(const dap_vital_cutoff *c) { return dap_smooth_moving(&c->note); }

/* One sample of the glide: the frequency ratio relative to the target's base_ratio (Hz / rate), as Vital's models
   compute it from the smoothed note. */
DAP_INLINE float dap_vital_cutoff_ratio(dap_vital_cutoff *c, float base_ratio) {
  return base_ratio * dap_lib_f_midi_offset_to_ratio(dap_smooth_next(&c->note) - c->target);
}

/* ---- oversampling: up to four channels between halfbands ---- */

/* Up by 2^S (S, L constant): frames base samples of in[c], c < L, into up[c][0 .. frames << S); four lanes. */
#define DAP_VITAL_FILTER_UP(S, L)                                                                               \
  for (uint32_t i = 0; i < frames; i++) {                                                                       \
    dap_v4 x = { in[0][i], (L) > 1 ? in[1][i] : 0.0f, (L) > 2 ? in[2][i] : 0.0f, (L) > 3 ? in[3][i] : 0.0f };     \
    dap_v4 y[1u << (S)];                                                                                        \
    dap_oversampler_up_n(o, x, y, (S));                                                                         \
    for (uint32_t k = 0; k < (1u << (S)); k++)                                                                  \
      for (uint32_t c = 0; c < (L); c++) up[c][(i << (S)) + k] = y[k][c];                                      \
  }

/* Down by 2^S: up[c][0 .. frames << S) into frames samples of out[c]; four lanes. */
#define DAP_VITAL_FILTER_DOWN(S, L)                                                                              \
  for (uint32_t i = 0; i < frames; i++) {                                                                       \
    dap_v4 y[1u << (S)];                                                                                        \
    for (uint32_t k = 0, j = i << (S); k < (1u << (S)); k++, j++)                                               \
      y[k] = (dap_v4){ up[0][j], (L) > 1 ? up[1][j] : 0.0f, (L) > 2 ? up[2][j] : 0.0f, (L) > 3 ? up[3][j] : 0.0f }; \
    dap_v4 r = dap_oversampler_down_n(o, y, (S));                                                               \
    for (uint32_t c = 0; c < (L); c++) out[c][i] = r[c];                                                        \
  }

/* One or two channels (L): both paths of each halfband in one vector (dap_oversampler_up2 and down2), the pairs of
   oversampled samples {earlier, later} in lanes 0-1 and 2-3. Every lane computes what the four-lane path computes for
   its channel (c/lib/halfband.h), at half the vector operations. */
#define DAP_VITAL_FILTER_UP2(S, L)                                                                              \
  for (uint32_t i = 0; i < frames; i++) {                                                                       \
    dap_v4 x = { in[0][i], (L) > 1 ? in[1][i] : 0.0f, 0.0f, 0.0f };                                             \
    dap_v4 pairs[1u << ((S) - 1)];                                                                              \
    dap_oversampler_up2(o, x, pairs, (S));                                                                      \
    for (uint32_t k = 0; k < (1u << ((S) - 1)); k++)                                                            \
      for (uint32_t c = 0; c < (L); c++) {                                                                      \
        up[c][(i << (S)) + 2 * k] = pairs[k][c];                                                                \
        up[c][(i << (S)) + 2 * k + 1] = pairs[k][2 + c];                                                        \
      }                                                                                                         \
  }
#define DAP_VITAL_FILTER_DOWN2(S, L)                                                                             \
  for (uint32_t i = 0; i < frames; i++) {                                                                       \
    dap_v4 pairs[1u << ((S) - 1)];                                                                              \
    for (uint32_t k = 0, j = i << (S); k < (1u << ((S) - 1)); k++, j += 2)                                      \
      pairs[k] = (dap_v4){ up[0][j], (L) > 1 ? up[1][j] : 0.0f, up[0][j + 1], (L) > 1 ? up[1][j + 1] : 0.0f };  \
    dap_v4 r = dap_oversampler_down2(o, pairs, (S));                                                            \
    for (uint32_t c = 0; c < (L); c++) out[c][i] = r[c];                                                        \
  }

#define DAP_VITAL_FILTER_LANES(M, S) \
  switch (lanes) {                   \
    case 1: M##2(S, 1) break;        \
    case 2: M##2(S, 2) break;        \
    case 3: M(S, 3) break;           \
    default: M(S, 4) break;          \
  }

/* stages 1 or 2. Channel c < lanes in lane c of the halfbands. */
DAP_INLINE void dap_vital_filter_up(dap_oversampler *o, const float *const *in, float *const *up, uint32_t lanes,
                                    uint32_t frames, uint32_t stages) {
  if (stages == 1) DAP_VITAL_FILTER_LANES(DAP_VITAL_FILTER_UP, 1)
  else DAP_VITAL_FILTER_LANES(DAP_VITAL_FILTER_UP, 2)
}

DAP_INLINE void dap_vital_filter_down(dap_oversampler *o, float *const *up, float *const *out, uint32_t lanes,
                                      uint32_t frames, uint32_t stages) {
  if (stages == 1) DAP_VITAL_FILTER_LANES(DAP_VITAL_FILTER_DOWN, 1)
  else DAP_VITAL_FILTER_LANES(DAP_VITAL_FILTER_DOWN, 2)
  dap_oversampler_flush(o);
}
#undef DAP_VITAL_FILTER_UP
#undef DAP_VITAL_FILTER_DOWN
#undef DAP_VITAL_FILTER_UP2
#undef DAP_VITAL_FILTER_DOWN2
#undef DAP_VITAL_FILTER_LANES

/* The base-rate frames from a core's position in its block (phase, in samples at 2^stages times the rate) to the next
   64-sample boundary; DAP_VITAL_FILTER_BLOCK at a boundary. */
DAP_INLINE uint32_t dap_vital_filter_to_boundary(uint32_t phase, uint32_t stages) {
  return DAP_VITAL_FILTER_BLOCK - (phase >> stages);
}

/* The oversampling parameter's value (0 1x, 1 2x, 2 4x; rounded) as halfband stages. */
DAP_INLINE uint32_t dap_vital_filter_stages(float value) {
  return (uint32_t)dap_clamp(value + 0.5f, 0.0f, (float)DAP_VITAL_FILTER_MAX_STAGES);
}

/* ---- the module side: a module's channels in groups of four, their halfbands and the stage switch ----
   The module supplies `run` (its cores on frames of group g's channels, in place allowed) and `rate` (group g's cores
   to 2^stages times the rate). An oversampling change waits for the next 64-sample boundary of the cores' grid, read
   from group 0's core (`phase`, samples into its block at the current stages), so the output does not depend on how
   the host splits its calls; there the cores take the new rate and the halfbands start from silence. */
typedef void (*dap_vital_filter_run_fn)(uint32_t group, const float *const *in, float *const *out, uint32_t lanes,
                                        uint32_t frames);
typedef void (*dap_vital_filter_rate_fn)(uint32_t group, uint32_t stages);

typedef struct {
  uint32_t channels, groups, stages, next_stages;
  dap_oversampler *os; /* one per group */
  float *up[4];        /* one buffer per lane, frames << DAP_VITAL_FILTER_MAX_STAGES floats */
} dap_vital_filter_os;

DAP_INLINE uint32_t dap_vital_filter_os_lanes(const dap_vital_filter_os *m, uint32_t g) {
  return m->channels - 4u * g < 4u ? m->channels - 4u * g : 4u;
}

DAP_INLINE void dap_vital_filter_os_switch(dap_vital_filter_os *m, uint32_t stages, dap_vital_filter_rate_fn rate) {
  m->stages = stages;
  for (uint32_t g = 0; g < m->groups; g++) {
    rate(g, stages);
    dap_oversampler_reset(&m->os[g]);
    m->os[g].stages = stages;
  }
}

/* os: m->groups oversamplers; up: four buffers; stages: the initial (and default) stages. */
DAP_INLINE void dap_vital_filter_os_init(dap_vital_filter_os *m, uint32_t channels, dap_oversampler *os,
                                         float *const *up, uint32_t stages, dap_vital_filter_rate_fn rate) {
  m->channels = channels;
  m->groups = (channels + 3u) / 4u;
  m->os = os;
  for (uint32_t l = 0; l < 4u; l++) m->up[l] = up[l];
  for (uint32_t g = 0; g < m->groups; g++) dap_oversampler_init(&os[g], 0);
  m->next_stages = stages;
  dap_vital_filter_os_switch(m, stages, rate);
}

DAP_INLINE void dap_vital_filter_os_reset(dap_vital_filter_os *m) {
  for (uint32_t g = 0; g < m->groups; g++) dap_oversampler_reset(&m->os[g]);
}

/* Frames [offset, offset + frames) of the module's buffers. */
DAP_INLINE void dap_vital_filter_os_process(dap_vital_filter_os *m, float *const *in_all, float *const *out_all,
                                            uint32_t offset, uint32_t frames, const uint32_t *phase,
                                            dap_vital_filter_rate_fn rate, dap_vital_filter_run_fn run) {
  for (uint32_t i = 0; i < frames;) {
    uint32_t n = frames - i;
    if (m->next_stages != m->stages) {
      uint32_t to = dap_vital_filter_to_boundary(*phase, m->stages);
      if (to == DAP_VITAL_FILTER_BLOCK) dap_vital_filter_os_switch(m, m->next_stages, rate);
      else if (to < n) n = to;
    }
    for (uint32_t g = 0; g < m->groups; g++) {
      const float *in[4];
      float *out[4];
      uint32_t lanes = dap_vital_filter_os_lanes(m, g);
      for (uint32_t c = 0; c < lanes; c++) {
        in[c] = in_all[4u * g + c] + offset + i;
        out[c] = out_all[4u * g + c] + offset + i;
      }
      if (m->stages == 0) {
        run(g, in, out, lanes, n);
        continue;
      }
      dap_vital_filter_up(&m->os[g], in, m->up, lanes, n, m->stages);
      run(g, (const float *const *)m->up, m->up, lanes, n << m->stages);
      dap_vital_filter_down(&m->os[g], m->up, out, lanes, n, m->stages);
    }
    i += n;
  }
}

#endif
