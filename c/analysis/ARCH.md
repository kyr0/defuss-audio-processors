# Analysis

The analysis group holds modules that measure a signal instead of changing it: a module here turns audio into numbers, such as a pitch and a confidence, or exposes a transform for glue code to use. Both modules are this library's own. VERIFIED (`vendor/vital/src/synthesis/`, `plans/2026-12-04_14-54_vital-port.md`): Vital's synthesis code has no analysis folder, and its `FourierTransform` wraps IPP, JUCE or vDSP. Vital's level meter, peak_meter, also measures, but it lives in [utilities](../utilities/ARCH.md) because Vital keeps it in `utilities/`, and every Vital port stays in the group of its Vital folder.

## Modules

| Module | Job | Origin | Channels |
|---|---|---|---|
| [fft](fft.h) | Real FFT of one fixed size, forward and inverse, unscaled; not a processor | this library, over the vendored PFFFT 1.3.2 (`c/pffft/`) | an API: `create(size)` returns a transform with `time` and `spectrum` arrays in its own Wasm instance |
| [yin](yin.h) | YIN pitch detector whose difference function comes from the FFT | this library, after de Cheveigné and Kawahara (JASA 2002) | 1 in; 2 out: frequency in Hz and confidence, held until the next analysis |

yin includes fft.h, and fft.h calls PFFFT. A build that includes either header also compiles `c/pffft/pffft.c`. Parameter names, ranges and defaults of yin are in its spec, `src/analysis/yin.ts`; the FFT's sizes are multiples of 32 whose other prime factors are 2, 3 and 5.

VERIFIED by the named tests:

| Module | Check | Test |
|---|---|---|
| fft | for sizes 32 to 4096, forward equals a double-precision DFT and inverse(forward(x)) equals size × x; sizes PFFFT cannot transform are rejected | `tests/analysis/fft.test.ts` |
| yin | at windows of 512 to 4,096 samples, frequency and confidence agree with a double-precision YIN within 1e-5 at every analysis, for both the FFT and the direct difference function; tones and harmonic tones from 82 Hz to 1.76 kHz land within 2 cents; a silent window gives 0 Hz; outputs change only on every `hop`-th sample | `tests/analysis/yin.test.ts` |

## Shared decisions

- **One vendored FFT, tuned with the rest of the code.** PFFFT is under the FFTPACK v5 license, has a WebAssembly SIMD backend and transforms real signals at every power of two from 32. `c/pffft/UPSTREAM.txt` lists the files taken and the three local changes; the one that matters lets a setup live in caller-owned memory, because a module's bump allocator owns the heap and there is no `malloc`.
- **Caller-owned memory and scratch.** Like every core, fft.h and yin.h allocate nothing: the setup and a scratch buffer are carved from one caller block, and every transform passes the scratch. Without it PFFFT puts n floats on the stack, which for n = 4096 is the whole 16 KiB stack of a module.
- **No imports.** The modules compile with `-DNDEBUG`, because a PFFFT assert pulls in WASI's `fd_write`. VERIFIED: `tests/runtime.test.ts` checks that every Wasm module imports nothing.
- **The FFT path only.** yin ships the FFT difference function; the direct one builds with `DAP_YIN_DIRECT=1` for the tests and the A/B. VERIFIED (`make bench`, Node 26.13.1, 2026-12-04): the direct loop wins only on voiced frames of the 512-sample whistle preset, by about 0.25 µs at the median, and costs more on every other case measured; the real-time budget is set by the worst frame.

Root [ARCH.md](../../ARCH.md#pitch-detection) has the difference function's derivation, its signal flow and the full A/B table.
