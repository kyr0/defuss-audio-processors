# Shared library

`c/lib/` holds the general-purpose helpers that several modules call: arithmetic with defined NaN and rounding behavior, fast approximations, a lookup table, filter settings with their coefficient table, a one-pole stage, a delay memory, a random generator, four-lane SIMD versions of them, and the K-weighting and true-peak detection of ITU-R BS.1770-4. Eight of the ten helpers come from Vital's framework and compute exactly what Vital computes; k_weighting.h and true_peak.h are this library's own, after the Recommendation, and serve the loudness modules and the limiter. The source column names each helper's origin. They are C headers like the cores, but not processors: no Wasm module, no spec, no parameters. Each helper has one owner here, so one definition fixes the arithmetic that every module calling it computes (`plans/2026-12-04_14-54_vital-port.md`, decision 2; `plans/2026-12-04_20-17_effects-loudness-api.md`, decision 3). A helper that only one group needs stays in that group: line_generator.h and tempo_chooser.h in [modulators](../modulators/ARCH.md), the `dap_digital_svf` voice in [svf_filter.h](../filters/svf_filter.h). The smallest helpers of this library's own, such as `dap_flush` and `dap_clamp`, are in `c/dap.h`.

## Helpers

| Helper | Job | Source; Vital's paths under `vendor/vital/src/synthesis/` | Used by |
|---|---|---|---|
| [utils.h](utils.h) | Vital's exact utilities on one float lane: clamp, interpolate, floor, mod, power of two, Catmull-Rom and Lagrange weights, libm per lane, voice-event codes | `framework/utils.h`, `poly_utils.h`, `poly_values.h`, `matrix.h` | every Vital port, directly or through the other helpers |
| [futils.h](futils.h) | Vital's fast approximations: exp2 and log2 polynomials, rational tanh, hard tanh, parabolic sine, power scale, equal-power fade and pan | `framework/futils.h` | filter_state.h, line_generator.h; svf_filter, sallen_key_filter, ladder_filter, diode_filter, dirty_filter, formant_filter, phaser_filter, comb_filter; compressor, delay, distortion, reverb; envelope, synth_lfo, random_lfo; portamento_slope; sample_source; chorus, equalizer |
| [lookup_table.h](lookup_table.h) | Vital's one-dimensional table with Catmull-Rom interpolation | `lookups/lookup_table.h` | filter_state.h; svf_filter, sallen_key_filter, ladder_filter, diode_filter, dirty_filter, formant_filter, phaser_filter; phaser; equalizer |
| [filter_state.h](filter_state.h) | The settings every Vital filter model reads (drive, pass blend, style) and the shared one-pole coefficient table | `filters/synth_filter.h`, `synth_filter.cpp` | svf_filter, sallen_key_filter, ladder_filter, diode_filter, dirty_filter, formant_filter, phaser_filter, equalizer |
| [one_pole.h](one_pole.h) | Vital's trapezoidal one-pole stage, with or without a saturating state | `filters/one_pole_filter.h` | onepole_filter, comb_filter, sallen_key_filter, ladder_filter, diode_filter, dirty_filter, phaser_filter, delay, reverb |
| [memory.h](memory.h) | Vital's interpolating delay memory, one channel per struct | `lookups/memory.h` | comb_filter, delay, reverb |
| [random_generator.h](random_generator.h) | mt19937 with libc++'s uniform float distribution | `framework/utils.h`, `RandomGenerator` | random_lfo, trigger_random, sample_source |
| [simd.h](simd.h) | Wasm SIMD128 versions of the utils, futils and one-pole helpers, four lanes at a time, each lane equal to the scalar helper bit for bit | `framework/poly_values.h` (`poly_float`), with the sources above | ladder_filter, diode_filter, dirty_filter, sallen_key_filter, svf_filter, formant_filter, phaser_filter, linkwitz_riley_filter, comb_filter, compressor, phaser, reverb, delay (with chorus and flanger), plate, synth_lfo |
| [k_weighting.h](k_weighting.h) | The K-weighting filter, a shelf and a highpass in double precision, at any sample rate | ITU-R BS.1770-4 (10/2015), Annex 1, Tables 1 and 2 | loudness_meter, loudness_match |
| [true_peak.h](true_peak.h) | True-peak detection with the Annex's 48-tap, 4-phase interpolator, 4x, 2x or no oversampling by sample rate; a scalar tick and `dap_true_peak4_tick`, which computes the four phases in four lanes, equal bit for bit | ITU-R BS.1770-4 (10/2015), Annex 2 | loudness_meter, limiter |

The "Used by" column lists the headers that call each helper's functions (`grep` of `c/*/*.h` for the helper's prefix, 2026-12-04: `dap_kw_` and `dap_k_weighting` for k_weighting.h, `dap_true_peak` for true_peak.h). The helpers build on each other:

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

### Names

`utils::fooBar` becomes `dap_lib_foo_bar` and `futils::fooBar` becomes `dap_lib_f_foo_bar`, so a reader can find the Vital function each call ports. The BS.1770 helpers port no Vital function and use their own prefixes, `dap_kw_` (`dap_k_weighting_` for the coefficients) and `dap_true_peak_`.
