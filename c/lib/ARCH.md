# Shared library

`c/lib/` holds the general-purpose helpers that several modules call: arithmetic with defined NaN and rounding behavior, fast approximations, a lookup table, filter settings with their coefficient table, a one-pole stage, a delay memory, a random generator, four-lane SIMD versions of them, the K-weighting and true-peak detection of ITU-R BS.1770-4, a dynamics toolkit, matched filter designs and IIR halfband oversampling. Eight of the thirteen helpers come from Vital's framework and compute exactly what Vital computes. k_weighting.h and true_peak.h are this library's own, after the Recommendation, and serve the loudness modules and the limiter; dynamics.h, matched_biquad.h and halfband.h are this library's own too and serve the modules of the EDM plan (`plans/2026-12-05_20-50_edm-modules.md`, decision 2). The source column names each helper's origin. They are C headers like the cores, but not processors: no Wasm module, no spec, no parameters. Each helper has one owner here, so one definition fixes the arithmetic that every module calling it computes (`plans/2026-12-04_14-54_vital-port.md`, decision 2; `plans/2026-12-04_20-17_effects-loudness-api.md`, decision 3). A helper that only one group needs stays in that group: line_generator.h and tempo_chooser.h in [modulators](../modulators/ARCH.md), the `dap_digital_svf` voice in [svf_filter.h](../filters/svf_filter.h). The smallest helpers of this library's own, such as `dap_flush` and `dap_clamp`, are in `c/dap.h`.

## Helpers

| Helper | Job | Source; Vital's paths under `vendor/vital/src/synthesis/` | Used by |
|---|---|---|---|
| [utils.h](utils.h) | Vital's exact utilities on one float lane: clamp, interpolate, floor, mod, power of two, Catmull-Rom and Lagrange weights, libm per lane, voice-event codes | `framework/utils.h`, `poly_utils.h`, `poly_values.h`, `matrix.h` | every Vital port, directly or through the other helpers |
| [futils.h](futils.h) | Vital's fast approximations: exp2 and log2 polynomials, rational tanh, hard tanh, parabolic sine, power scale, equal-power fade and pan | `framework/futils.h` | filter_state.h, line_generator.h, dynamics.h; svf_filter, sallen_key_filter, ladder_filter, diode_filter, dirty_filter, formant_filter, phaser_filter, comb_filter; compressor, delay, distortion, reverb; envelope, synth_lfo, random_lfo; portamento_slope; sample_source; chorus, equalizer |
| [lookup_table.h](lookup_table.h) | Vital's one-dimensional table with Catmull-Rom interpolation | `lookups/lookup_table.h` | filter_state.h; svf_filter, sallen_key_filter, ladder_filter, diode_filter, dirty_filter, formant_filter, phaser_filter; phaser; equalizer |
| [filter_state.h](filter_state.h) | The settings every Vital filter model reads (drive, pass blend, style) and the shared one-pole coefficient table | `filters/synth_filter.h`, `synth_filter.cpp` | svf_filter, sallen_key_filter, ladder_filter, diode_filter, dirty_filter, formant_filter, phaser_filter, equalizer |
| [one_pole.h](one_pole.h) | Vital's trapezoidal one-pole stage, with or without a saturating state | `filters/one_pole_filter.h` | onepole_filter, comb_filter, sallen_key_filter, ladder_filter, diode_filter, dirty_filter, phaser_filter, delay, reverb |
| [memory.h](memory.h) | Vital's interpolating delay memory, one channel per struct | `lookups/memory.h` | comb_filter, delay, reverb |
| [random_generator.h](random_generator.h) | mt19937 with libc++'s uniform float distribution | `framework/utils.h`, `RandomGenerator` | random_lfo, trigger_random, sample_source |
| [simd.h](simd.h) | Wasm SIMD128 versions of the utils, futils and one-pole helpers, four lanes at a time, each lane equal to the scalar helper bit for bit | `framework/poly_values.h` (`poly_float`), with the sources above | ladder_filter, diode_filter, dirty_filter, sallen_key_filter, svf_filter, formant_filter, phaser_filter, linkwitz_riley_filter, comb_filter, compressor, phaser, reverb, delay (with chorus and flanger), plate, frequency_shifter, synth_lfo |
| [k_weighting.h](k_weighting.h) | The K-weighting filter, a shelf and a highpass in double precision, at any sample rate | ITU-R BS.1770-4 (10/2015), Annex 1, Tables 1 and 2 | loudness_meter, loudness_match |
| [true_peak.h](true_peak.h) | True-peak detection with the Annex's 48-tap, 4-phase interpolator, 4x, 2x or no oversampling by sample rate; a scalar tick and `dap_true_peak4_tick`, which computes the four phases in four lanes, equal bit for bit | ITU-R BS.1770-4 (10/2015), Annex 2 | loudness_meter, limiter |
| [dynamics.h](dynamics.h) | The feed-forward dynamics toolkit: level in dB with a -120 dB floor, dB to gain, the soft-knee gain computer, the smooth branching follower and a glide of its coefficient (`dap_dyn_glide_init`, two stages over 10 ms on a, so attack or release changed to 0 no longer snaps), a TPT SVF for detector filters | Giannoulis, Massberg and Reiss, JAES 60(6) 2012; Simper, Cytomic 2013 | gate, sidechain_compressor, transient_shaper, dynamic_eq (sidechain_eq), envelope_follower |
| [matched_biquad.h](matched_biquad.h) | M. Vicanek's matched bell and two-pole shelves, the exact mapping of a stable biquad onto a TPT SVF, and an f32x4 SVF section | Vicanek, "Matched Second Order Digital Filters" (2016) and "Matched Two-Pole Digital Shelving Filters" (2025) | parametric_eq, exciter |
| [halfband.h](halfband.h) | L. de Soras' HIIR design procedure and polyphase IIR halfband up- and downsamplers on f32x4 lanes (for one or two channels with both paths in one vector), cascaded to oversample by 2, 4 or 8 | HIIR (WTFPL), `PolyphaseIir2Designer` and the 2x up- and downsamplers | clipper |
| [smooth.h](smooth.h) | Parameter smoothers, a one-pole (`dap_smooth`) and a two-stage glide that starts without a corner (`dap_smooth2`): glides a parameter toward each new value, jumps while fresh (initial parameters and those set right after a reset), takes its target once within a snap distance or once a float step stalls, and returns a constant value bit for bit | Vital's `utilities/smooth_value.cpp` (the same one-pole; DAP_SMOOTH_VITAL is its 5 Hz audio-rate time constant) | vital_filter.h, onepole_filter, trapezoidal_svf, linkwitz_riley_filter and the effects of plans/2026-12-06_17-57_sound-controls-speed.md (clipper, exciter, adaa_saturate, frequency_shifter, vocoder, pitch_shifter, sidechain_compressor, transient_shaper, dynamic_eq, sidechain_eq, stereo_imager, volume_shaper), and through `dap_smooth2` those of plans/2026-12-06_22-30_clicks-everywhere.md (with dynamics.h, vital_filter.h, compressor.h, limiter, reverb, plate, chorus, flanger, comb_filter and linkwitz_riley_filter) |
| [vital_filter.h](vital_filter.h) | What Vital's FilterModule and engine put in front of a filter model: the cutoff's 5 Hz audio-rate smoother in MIDI notes, and 1x/2x/4x oversampling through halfband.h on the 64-sample grid; and the ports' two-stage glide in front of Vital's per-call glides of resonance, drive, blend and gain | Vital `modules/filter_module.cpp`, `utilities/smooth_value.cpp`, `synth_engine/sound_engine.cpp` (behaviour only, no code) | svf_filter, sallen_key_filter, ladder_filter, diode_filter, dirty_filter, phaser_filter, formant_filter, phaser |

The "Used by" column lists the headers that call each helper's functions (`grep` of `c/*/*.h` for the helper's prefix, 2026-12-04, and 2026-12-05 for the EDM helpers: `dap_kw_` and `dap_k_weighting` for k_weighting.h, `dap_true_peak` for true_peak.h, `dap_dyn_` for dynamics.h, `dap_matched`, `dap_svf_coefs` and `dap_svf4` for matched_biquad.h, `dap_halfband` and `dap_oversampler` for halfband.h). The helpers build on each other:

```mermaid
flowchart LR
  DAP["c/dap.h"] --> U["utils.h"]
  DAP --> KW["k_weighting.h"]
  DAP --> TP["true_peak.h"]
  U --> F["futils.h"]
  U --> LT["lookup_table.h"]
  U --> M["memory.h"]
  U --> OP["one_pole.h"]
  U --> RG["random_generator.h"]
  F --> FS["filter_state.h"]
  F --> DY["dynamics.h"]
  DAP --> MB["matched_biquad.h"]
  DAP --> HB["halfband.h"]
  DAP --> SM["smooth.h"]
  HB --> VF["vital_filter.h"]
  SM --> VF
  SM --> DY
  LT --> FS
  F --> S["simd.h"]
  OP --> S
  LT --> S
```

## Verification

`tools/vital-oracle/cases/lib.cpp` drives Vital's own functions over grids of arguments and records the results in `tests/fixtures/lib/`, 48 recordings in 46 directories. `tests/lib/helpers.c` exports the ports, and `tests/lib/helpers.test.ts` compares them. VERIFIED (`tests/lib/helpers.test.ts`, `tests/modulators/random_generator.test.ts`):

- Pure float arithmetic matches bit for bit: every function of futils.h, the arithmetic of utils.h, `mul_add` with its two roundings, the Catmull-Rom and Lagrange weights, and `FilterState::loadSettings`.
- The libm functions per lane stay within the measured bounds of musl in Wasm against Apple's libm in the oracle: 0 ULP for `sqrt`; 1 ULP for `sin`, `cos`, `tan`, `pow`, `db_to_magnitude`, `cents_to_ratio` and `midi_note_to_frequency`; 2 ULP for `frequency_to_midi_note`. These are the worst cases on the recorded grids, not a property of the libraries.
- The coefficient table filled with musl's `tanf` differs from the oracle's in 258 of 2,052 entries by 1 ULP, and its lookups at ratios from 0 to 1 by up to 2 ULP; read through Vital's recorded table, the lookups match bit for bit, ratios below 0 included.
- one_pole.h's ticks with and without saturation match on recorded noise, and memory.h's `get` over the whole range of `past`, its reads and its clears match bit for bit.
- The mt19937 meets the C++ standard's check (the 10,000th draw after the default seed is 4123659995), and `next()` equals libc++'s `uniform_real_distribution<float>` on 1,000 draws. Through it, random_lfo, trigger_random and sample_source match Vital's draws bit for bit in their own tests.

The two BS.1770-4 helpers have no Vital original; `tests/lib/loudness.c` exports them, and their tests compare them with the Recommendation's tables and with double-precision references. VERIFIED (`tests/lib/k_weighting.test.ts`, `tests/lib/true_peak.test.ts`, measured values from the headers):

- At 48 kHz the derived K-weighting coefficients equal Tables 1 and 2 within 4.5e-16, and the gain at 997 Hz is +0.69101 dB, which BS.1770's constant −0.691 cancels. From 20 Hz to 10 kHz the response at 44.1, 88.2, 96, 176.4 and 192 kHz stays within 0.0054 dB of 48 kHz's. Both stages equal libebur128's design within 1e-12 except stage 2's numerator gain, and the filter in C equals a double-precision direct-form reference within 1e-12 on noise.
- The true-peak coefficients equal the Annex's table exactly. Steady tones up to 0.4 of the sample rate read 0 to +0.22 dB above their amplitude at 44.1, 48 and 96 kHz; a 15 kHz burst at 40 sub-sample offsets reads 0.03 to 0.17 dB below its band-limited peak; a reading is never below the sample it covers.

Through them, loudness_meter passes the EBU Tech 3341 and 3342 cases it can synthesize ([analysis](../analysis/ARCH.md#loudness-meter)).

The three EDM helpers have no Vital original either. VERIFIED:

- dynamics.h (`tests/lib/dynamics.test.ts`, through `tests/lib/dynamics.c`): the gain computer within 1e-4 dB of the paper's curve for six (threshold, ratio, knee) cases, the dB conversions within 1e-4 dB, the follower's step and release, and exact settling on a constant input; a coefficient glide set while fresh jumps, and from 1 to 0 leaves a^n (1 + n (1 - a)) within 1e-6, its first step (1 - a)^2, and ends at 0 within 4,600 samples.
- halfband.h (`tests/lib/halfband.test.ts`, through `tests/lib/halfband.c`): the design within 1e-14 of an independent port of HIIR, the passband within 1e-6 dB, the stopband within 0.5 dB of the formula, the cascades within 2e-6 of a double polyphase model, and the DC group delays, 3.114, 4.356 and 4.881 base samples at 2x, 4x and 8x for up plus down.
- matched_biquad.h through `tests/effects/parametric_eq.test.ts`: the module's impulse responses within 2e-6 of the matched biquads computed in double from the papers.
- smooth.h (`tests/lib/smooth.test.ts`, through `tests/lib/smooth.c`): the glide within 1e-5 of the jump of t + (v0 - t) a^n in double, its end within the snap or the float stall distance ulp(t) / (2 (1 - a)), a jump while fresh, a constant value bit for bit for a million samples, the coefficient within 1e-7 of exp(-1 / (seconds fs)), and the end of glides that a snap of 0 never reached before the stall fix.
- vital_filter.h (`tests/filters/vital_oversampling.test.ts` and the six filter tests): the halfband delay of 3.114 and 4.356 samples, aliasing bounds, oversampling switches on the 64-sample grid in any block split, click scores at 1x, 2x and 4x, and Vital's models through its SmoothValue within 7.2e-6 of the ports; the two-stage control glides: jumpScores below 3 at 1x, 2x and 4x, and a gain jump within 1.4e-5 of the glide's law (`tests/filters/svf_filter.test.ts`).

## Shared decisions

### Vital's NEON lanes

Vital computes on 4-lane `poly_float` over SSE2 or NEON. A helper computes one lane as a float, with the operations in Vital's order and rounded the same way, and follows the NEON build, because the oracle runs on arm64:

- `min` and `max` propagate NaN and order -0 below +0, as NEON's `vminq` and `vmaxq` do; Wasm's `f32.min` and `f32.max` behave the same.
- `to_int` truncates toward zero and saturates, as NEON's conversion and Wasm's `i32.trunc_sat_f32_s` do. Vital's SSE2 build rounds there instead, which changes `trunc` and the interpolation offsets of memory.h and lookup_table.h.
- `mul_add` is a + b × c with two roundings. The oracle builds with `-ffp-contract=off`, and no helper may write it as a fused multiply-add.
- `mask_load` is Vital's (zero & ~mask) + (one & mask), whose sum turns -0 into +0; the ports keep it where a later product can carry the sign.

VERIFIED (the `oracle.arch` field of every fixture, 2026-12-04): all recordings come from arm64. No recording of Vital's SSE2 build has been compared.

### libm and the tables

A helper that calls libm calls it where Vital does, and the result depends on the library: the Wasm modules link musl's libm and the oracle Apple's. Vital fills its coefficient tables once with `tanf`, so the tables carry that difference into every lookup. A port that needs Vital's numbers exactly can pass a recorded table to `dap_lib_lookup_init`; the filter tests do that in a test build (`-DDAP_TEST_TABLE`) to show that libm is the only cause of their tolerances. Tables live in caller-owned memory and are filled once per module, so every filter of a module shares one.

### Overloads

Where futils has a `mono_float` and a `poly_float` overload that compute differently (`tanh`, `dbToMagnitude`, `powerScale`), futils.h ports the `poly_float` one, because the modules call that one. Vital's LineGenerator calls the `mono_float` `powerScale`, so line_generator.h carries its own copy of that overload.

### Flushing at block ends

one_pole.h's ticks reproduce Vital's arithmetic and do not flush. A port calls `dap_lib_one_pole_flush` where its 64-sample control block ends, so the flushing below 1e-20 does not depend on how the host splits `process()` calls.

### Memory sizes

memory.h allocates as Vital does: a power of two computed in float through `logf` and `powf`, with every sample written twice, `size` apart, so the four values an interpolated read needs are always contiguous. VERIFIED (`tests/lib/helpers.test.ts`): that size is at least the request, except for 2^k + 1 samples with k from 21 to 23, which get only 2^k, as in Vital.

### Seeds

Vital seeds each generator from a process-wide counter in construction order. A port takes the seed as a parameter instead, where seed 0 is the first generator Vital builds. The C++ standard fixes mt19937's sequence but not the float distribution; random_generator.h computes it as libc++ does, because the oracle links libc++. Vital builds that link libstdc++ or MSVC's library have not been compared.

### BS.1770 helpers

ITU-R BS.1770-4 gives the K-weighting coefficients for 48 kHz only and asks other rates for "the same frequency response". k_weighting.h recovers the two analog prototypes from the 48 kHz tables in closed form and transforms them again at the module's rate: stage 1 is a shelf at 1681.974 Hz, Q 0.70718, +3.9998 dB, and stage 2 a highpass at 38.1355 Hz, Q 0.50033, passband gain 1.004995, the values that libebur128 fitted. Matching the prototypes keeps DC, f0 and the shelf gain exact at every rate, where fitting new coefficients would need a target response and an optimizer. Keeping stage 2's passband gain, instead of its numerator [1, −2, 1] as libebur128 does, keeps the passband gain of 48 kHz: at 8 kHz the 100 Hz gain stays within 0.001 dB of 48 kHz's, where the fixed numerator adds 0.2 dB (k_weighting.h). The filters run in double precision. HYPOTHESIS (k_weighting.h): float32 state would cost accuracy on quiet signals, since stage 2's poles sit at radius 0.995 next to DC; falsifier: `tests/analysis/loudness_meter.test.ts` with float state.

true_peak.h uses the Annex's own interpolator, because most meters reproduce it and readings then compare across meters; a longer interpolator would under-read less but read differently from them (true_peak.h). The coefficients are multiples of 2^−16 and therefore exact in float32. It oversamples by the input rate as the Annex states it: 4x below 88.2 kHz, 2x from 88.2 kHz with the even phases of the same filter, and not at all from 176.4 kHz, where it reads the sample itself. Each reading also takes the sample itself, so it is never below the sample peak; the Annex allows "a method that gives similar or superior results". A reading covers the interval from x[n − 6] to x[n − 5] and depends on the 12 samples up to x[n], so it lags the input by 6 samples; the limiter sizes its lookahead from those numbers. The interpolator's own limits stay: each phase's passband gain ripples by +0.22/−0.24 dB below 0.4 of the sample rate, and sampling at 4x under-reads by up to 0.55 dB at 0.45 of the sample rate and 0.69 dB at 0.5 (Annex 2, Appendix 1; true_peak.h).

### Dynamics toolkit

dynamics.h computes levels with libm's `log2f` and gains with futils' fast exp2, because the two errors land differently. The fast log2 errs by up to 0.0029 dB, which a static-curve test at 0.01 dB would feel, while `log2f` stays within 6e-6 dB; the fast exp2 errs by at most 5.5e-5 dB and keeps libm's `expf` out of the per-sample path (measured in Wasm on 2026-12-05). Its follower stores the distance to the last input rather than the value. The value form stops short of a constant input once (1 − a) times the distance drops under half a float step, 29 ppm of the level for a 20 ms time constant; the distance form reaches the input exactly, which lets a settled compressor, shaper or EQ pass its input bit for bit. The follower flushes the distance through `dap_flush`. effects/gate has its own coefficient and dB helpers from before; it could adopt these.

### Matched filters and halfbands

matched_biquad.h holds Vicanek's matched bell (2016, section 4.4, with a cancellation-free reduction of equation 45) and two-pole Butterworth shelves (2025, appendix A). Appendix A.1 normalizes the high shelf's b2 by 1/a0², where equation 5 and A.2 give 1/a0; only 1/a0 matches the prototype (100 dB against 0.0002 dB of error at 20 Hz in a probe), so the code uses 1/a0. The exact mapping of any stable biquad onto a TPT SVF takes g² = S0/S1 and k = 2(1 − a2)/(g S1), and the output mix from the numerator at z = −1, at z = 1 and its odd part, so a filter designed as a biquad runs in the form that tolerates coefficient changes.

halfband.h ports L. de Soras' HIIR design procedure (PolyphaseIir2Designer, WTFPL) to C, with polyphase IIR halfband up- and downsamplers on f32x4 lanes and cascades by 2, 4 and 8 whose stages keep the passband to 0.45 fs at about 98 dB stopband (9, 5 and 4 coefficients per stage). Both headers use clang's generic vector type instead of `simd.h`, so they compile without `-msimd128` too. A probe of 2026-12-05 found equal bits with and without `-msimd128` for the halfband cascades by 2, 4 and 8 on noise; no test reruns it, and the modules built on these headers were not compared that way.

### Names

`utils::fooBar` becomes `dap_lib_foo_bar` and `futils::fooBar` becomes `dap_lib_f_foo_bar`, so a reader can find the Vital function each call ports. The helpers of this library's own port no Vital function and use their own prefixes: `dap_kw_` (`dap_k_weighting_` for the coefficients), `dap_true_peak_`, `dap_dyn_`, `dap_matched_` with `dap_svf_`, and `dap_halfband_` with `dap_oversampler_`.
