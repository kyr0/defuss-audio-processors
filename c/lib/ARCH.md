# Shared library

`c/lib/` holds the general-purpose helpers that several modules call: arithmetic with defined NaN and rounding behavior, fast approximations, a lookup table, filter settings with their coefficient table, a one-pole stage, a delay memory, a random generator and four-lane SIMD versions of them. Most come from Vital's framework, as the source column says, and compute exactly what Vital computes. They are C headers like the cores, but not processors: no Wasm module, no spec, no parameters. Each helper has one owner here, so one definition fixes the arithmetic that every port computes (`plans/2026-12-04_14-54_vital-port.md`, decision 2). A helper that only one group needs stays in that group: line_generator.h and tempo_chooser.h in [modulators](../modulators/ARCH.md), the `dap_digital_svf` voice in [svf_filter.h](../filters/svf_filter.h). This library's own shared helpers, such as `dap_flush` and `dap_clamp`, are in `c/dap.h`.

## Helpers

| Helper | Job | Vital source, under `vendor/vital/src/synthesis/` | Used by |
|---|---|---|---|
| [utils.h](utils.h) | Vital's exact utilities on one float lane: clamp, interpolate, floor, mod, power of two, Catmull-Rom and Lagrange weights, libm per lane, voice-event codes | `framework/utils.h`, `poly_utils.h`, `poly_values.h`, `matrix.h` | every Vital port, directly or through the other helpers |
| [futils.h](futils.h) | Vital's fast approximations: exp2 and log2 polynomials, rational tanh, hard tanh, parabolic sine, power scale, equal-power fade and pan | `framework/futils.h` | filter_state.h, line_generator.h; svf_filter, sallen_key_filter, ladder_filter, diode_filter, dirty_filter, formant_filter, phaser_filter, comb_filter; compressor, delay, distortion, reverb; envelope, synth_lfo, random_lfo; portamento_slope; sample_source; chorus, equalizer |
| [lookup_table.h](lookup_table.h) | Vital's one-dimensional table with Catmull-Rom interpolation | `lookups/lookup_table.h` | filter_state.h; svf_filter, sallen_key_filter, ladder_filter, diode_filter, dirty_filter, formant_filter, phaser_filter; phaser; equalizer |
| [filter_state.h](filter_state.h) | The settings every Vital filter model reads (drive, pass blend, style) and the shared one-pole coefficient table | `filters/synth_filter.h`, `synth_filter.cpp` | svf_filter, sallen_key_filter, ladder_filter, diode_filter, dirty_filter, formant_filter, phaser_filter, equalizer |
| [one_pole.h](one_pole.h) | Vital's trapezoidal one-pole stage, with or without a saturating state | `filters/one_pole_filter.h` | onepole_filter, comb_filter, sallen_key_filter, ladder_filter, diode_filter, dirty_filter, phaser_filter, delay, reverb |
| [memory.h](memory.h) | Vital's interpolating delay memory, one channel per struct | `lookups/memory.h` | comb_filter, delay, reverb |
| [random_generator.h](random_generator.h) | mt19937 with libc++'s uniform float distribution | `framework/utils.h`, `RandomGenerator` | random_lfo, trigger_random, sample_source |
| [simd.h](simd.h) | Wasm SIMD128 versions of the utils, futils and one-pole helpers, four lanes at a time, each lane equal to the scalar helper bit for bit | `framework/poly_values.h` (`poly_float`), with the sources above | ladder_filter, diode_filter, dirty_filter, sallen_key_filter, svf_filter, formant_filter, phaser_filter, linkwitz_riley_filter, compressor, phaser, reverb |

The "Used by" column lists the headers that call each helper's functions (`grep` of `c/*/*.h` for the helper's prefix, 2026-12-04). The helpers build on each other:

```mermaid
flowchart LR
  DAP["c/dap.h"] --> U["utils.h"]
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

### Names

`utils::fooBar` becomes `dap_lib_foo_bar` and `futils::fooBar` becomes `dap_lib_f_foo_bar`, so a reader can find the Vital function each call ports.
