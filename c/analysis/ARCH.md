# Analysis

The analysis group holds modules that measure a signal instead of changing it: a module here turns audio into numbers, such as a pitch and a confidence or a loudness in LUFS, or exposes a transform for glue code to use. All three modules are this library's own. VERIFIED (`vendor/vital/src/synthesis/`, `plans/2026-12-04_14-54_vital-port.md`): Vital's synthesis code has no analysis folder, and its `FourierTransform` wraps IPP, JUCE or vDSP. Vital's level meter, peak_meter, also measures, but it lives in [utilities](../utilities/ARCH.md) because Vital keeps it in `utilities/`, and every Vital port stays in the group of its Vital folder.

## Modules

| Module | Job | Origin | Channels |
|---|---|---|---|
| [fft](fft.h) | Real FFT of one fixed size, forward and inverse, unscaled; not a processor | this library, over the vendored PFFFT 1.3.2 (`c/pffft/`) | an API: `create(size)` returns a transform with `time` and `spectrum` arrays in its own Wasm instance |
| [yin](yin.h) | YIN pitch detector whose difference function comes from the FFT | this library, after de Cheveigné and Kawahara (JASA 2002) | 1 in; 2 out: frequency in Hz and confidence, held until the next analysis |
| [loudness_meter](loudness_meter.h) | Loudness meter in EBU Mode: momentary, short-term and integrated loudness, loudness range, maximum true peak | this library, after ITU-R BS.1770-4, EBU R 128 and EBU Tech 3341 and 3342 | 2 in; 7 out: the readings listed under [Loudness meter](#loudness-meter), each held for 100 ms |

yin includes fft.h, and fft.h calls PFFFT. A build that includes either header also compiles `c/pffft/pffft.c`. loudness_meter calls no FFT; it includes the K-weighting and true-peak helpers of [c/lib/](../lib/ARCH.md). Parameter names, ranges and defaults are in each spec, `src/analysis/<module>.ts`; the FFT's sizes are multiples of 32 whose other prime factors are 2, 3 and 5.

VERIFIED by the named tests:

| Module | Check | Test |
|---|---|---|
| fft | for sizes 32 to 4096, forward equals a double-precision DFT and inverse(forward(x)) equals size × x; sizes PFFFT cannot transform are rejected | `tests/analysis/fft.test.ts` |
| yin | at windows of 512 to 4,096 samples, frequency and confidence agree with a double-precision YIN within 1e-5 at every analysis, for both the FFT and the direct difference function; tones and harmonic tones from 82 Hz to 1.76 kHz land within 2 cents; a silent window gives 0 Hz; outputs change only on every `hop`-th sample | `tests/analysis/yin.test.ts` |
| loudness_meter | the EBU Tech 3341 and 3342 test signals that can be synthesized, within their tolerances; a double-precision BS.1770-4 reference that keeps every gating block; readings change on the last sample of each 100 ms step; a reset equals a fresh meter; stand-by freezes the integrated loudness | `tests/analysis/loudness_meter.test.ts` |

## Loudness meter

loudness_meter measures a stereo signal the way EBU R 128 asks a loudness meter to: every 100 ms it updates seven readings, which hold until the next update. Loudness is −0.691 + 10 log10(z_L + z_R), where z is the mean square of a channel after the K-weighting of ITU-R BS.1770-4, both channel weights 1.

| Output | Reading | Window and gating |
|---|---|---|
| 0 | momentary loudness M (LUFS) | the last 400 ms, ungated |
| 1 | short-term loudness S (LUFS) | the last 3 s, ungated |
| 2 | integrated loudness I (LUFS) | every 400 ms gating block since the reset, overlapping by 75%, gated at −70 LUFS and 10 LU below the absolute-gated loudness (BS.1770-4 equations 4 to 7) |
| 3 | loudness range LRA (LU) | EBU Tech 3342: the 95th minus the 10th percentile of the short-term values, one per 100 ms from complete 3 s windows, gated at −70 LUFS and 20 LU below their absolute-gated mean |
| 4 | maximum true peak (dBTP) | both channels since the reset, BS.1770-4 Annex 2 |
| 5 | maximum momentary loudness (LUFS) | since the reset, from 400 ms windows that end every 5 ms |
| 6 | maximum short-term loudness (LUFS) | since the reset, from 3 s windows that end every 5 ms |

A reading below −120, silence included, reads −120. The integrated loudness reads −120 until a gating block passes both gates, and the loudness range reads 0 until a short-term value does. Tech 3341 section 2.1 asks an EBU Mode meter to display the two maxima.

The readings change on the last sample of each step of round(sample rate / 10) samples, counted from the stream start or the last reset. VERIFIED (`tests/analysis/loudness_meter.test.ts`): at 48 kHz the momentary reading of a tone is still −120 at sample 4,798, changes at sample 4,799, holds through sample 9,598 and changes again at 9,599.

The parameter `running` implements the start, pause and continue of Tech 3341 section 2.2. With `running` at 0 (stand-by), no gating block or short-term value enters I and LRA, while M, S, the maxima and the true peak go on. A reset clears every reading and all history and restarts the 100 ms grid on its sample. VERIFIED (`tests/analysis/loudness_meter.test.ts`): after a reset the readings equal a fresh meter's on the rest of the signal; with stand-by from the 10th second, a tone that steps from −23 to −13 dBFS there keeps I at −23 LUFS within 0.01 LU, while M and the maximum short-term loudness read −13 LUFS.

```mermaid
flowchart LR
  IN["left, right"] --> KW["K-weighting<br/>c/lib/k_weighting.h"]
  IN --> TP["true peak per channel<br/>c/lib/true_peak.h"]
  KW --> SUB["energy per 5 ms sub-block<br/>ring of 3 s"]
  SUB --> MS["M: last 80 sub-blocks<br/>S: last 600"]
  MS --> MAX["max M, max S<br/>every 5 ms"]
  MS --> H["histograms of 0.01 LU<br/>gating blocks, short-term values"]
  H --> I["I: gated mean"]
  H --> LRA["LRA: gated percentiles"]
  TP --> PK["max true peak"]
```

### Verification against EBU Tech 3341 and 3342

The test synthesizes the test signals of EBU Tech 3341 V4 and Tech 3342 V4 (November 2023, Table 1 of each) from their descriptions. Three of Tech 3341's cases and two of Tech 3342's cannot be made that way: Tech 3341 case 6 is a 5.0 signal, which this stereo meter cannot take, and Tech 3341 cases 7 and 8 and Tech 3342 cases 5 and 6 are recordings of authentic programme, which the repository does not hold, so no test runs those five cases.

VERIFIED (`tests/analysis/loudness_meter.test.ts`; the measured values at 48 kHz are the ones `c/analysis/loudness_meter.h` and `c/lib/true_peak.h` record):

| Cases | Signal | Expected | Measured |
|---|---|---|---|
| 3341: 1, 2 | 20 s stereo sines at −23 and −33 dBFS | M, S, I at −23 and −33 LUFS ±0.1 | −22.99 and −32.99 LUFS |
| 3341: 3, 4, 5 | tone sequences | I at −23.0 LUFS ±0.1 | −23.01, −23.01, −22.98 LUFS |
| 3341: 9 | (1.34 s at −20, 1.66 s at −30 dBFS) × 5 | S at −23.0 ±0.1, constant after 3 s | −22.99 LUFS |
| 3341: 12 | (0.18 s at −20, 0.22 s at −30 dBFS) × 25 | M at −23.0 ±0.1, constant after 1 s | −22.96 LUFS |
| 3341: 10, 11, 13, 14 | tones after growing stretches of silence | max S and max M at the tone's level ±0.1 | within 0.007 LU |
| 3341: 15 to 19 | sines at fs/4, fs/6 and fs/8 | −6, −6, −6, −6, +3 dBTP, tolerance +0.2/−0.4 | −6.02, −5.98, −6.32, −6.03, +3.03 dBTP |
| 3341: 20 to 23 | one fs/4 period inside an fs/6 sine, at four sub-sample offsets | 0 dBTP, tolerance +0.2/−0.4 | −0.13, −0.08, −0.20, −0.08 dBTP |
| 3342: 1 to 4 | two or five tone segments of 20 s | LRA 10, 5, 20, 15 LU ±1 | 10.00, 5.00, 20.00, 15.00 LU |

The same test reads case 1 within ±0.1 LU of −23 LUFS at 44.1, 88.2, 96, 176.4 and 192 kHz; loudness_meter.h records −22.99 LUFS at each rate. The test tone is 1 kHz, which reads 0.007 LU above a 997 Hz tone (loudness_meter.h). Cases 20 to 23 need a signal made at 4 fs and decimated, and the document leaves the anti-aliasing filter open; the test uses a Kaiser-windowed sinc. Tech 3341 asks for a 10 ms taper on the true-peak sines without naming its shape, and the test uses a Hann fade.

VERIFIED (`tests/analysis/loudness_meter.test.ts`, measured values from loudness_meter.h): on noise in eight level steps, one of them silent, M and S agree with a double-precision BS.1770-4 reference that keeps every gating block within 3e-6 LU, I within 3e-7 LU and the loudness range of 25.0 LU within 0.0015 LU. The test bounds are 0.001, 0.01 and 0.02 LU.

### Gating without a list of blocks

Tech 3341 section 2.3 asks a live meter to regate every stored block at each update, and a list of blocks grows without bound. The meter keeps two histograms instead, one for gating blocks and one for short-term values, each of 10,000 bins of 0.01 LU from −70 to +30 LUFS; louder values share the top bin. Each bin holds its count and the exact sum of its blocks' powers. A gated mean is then exact except for the bin in which the relative gate falls: its blocks lie within 0.01 LU of the gate and are kept or dropped together by their mean. A percentile reads the mean loudness of its bin. Tech 3342 tolerates ±1 LU and Tech 3341 ±0.1 LU, ten times the bin width. The two histograms take 240,000 bytes of caller-owned memory (`dap_loudness_meter_bytes`).

### Maxima on a 5 ms grid

Each 100 ms step is split into 20 sub-blocks of 5 ms, whose K-weighted energies sit in a ring of 3 s; M and S are sums over the last 80 and 600 sub-blocks, so the maxima see windows that end every 5 ms. A 400 ms burst then misses its best-aligned window by at most 2.5 ms, which under-reads it by 10 log10(400 / 397.5) = 0.027 LU. Windows that end only every 100 ms could miss by 50 ms, an under-read of 10 log10(400 / 350) = 0.58 LU, beyond the ±0.1 LU of Tech 3341 cases 13 and 14. VERIFIED (`tests/analysis/loudness_meter.test.ts`): case 13 delayed by a further 2.5 ms, the worst offset for the 5 ms grid, still passes; loudness_meter.h records −23.02 LUFS. The window sums run incrementally and are recomputed from the ring at every step, so rounding cannot accumulate.

The true-peak reading lags the input by the 6 samples of the Annex 2 interpolator ([c/lib/](../lib/ARCH.md#bs1770-helpers)): a step's reading covers the waveform up to 6 samples before the step's end.

## Shared decisions

- **One vendored FFT, tuned with the rest of the code.** PFFFT is under the FFTPACK v5 license, has a WebAssembly SIMD backend and transforms real signals at every power of two from 32. `c/pffft/UPSTREAM.txt` lists the files taken and the three local changes; the one that matters lets a setup live in caller-owned memory, because a module's bump allocator owns the heap and there is no `malloc`.
- **Caller-owned memory and scratch.** Like every core, fft.h, yin.h and loudness_meter.h allocate nothing: the FFT setup, yin's scratch buffer and the meter's histograms are carved from a caller block, and every transform passes the scratch. Without it PFFFT puts n floats on the stack, which for n = 4096 is the whole 16 KiB stack of a module.
- **No imports.** The modules compile with `-DNDEBUG`, because a PFFFT assert pulls in WASI's `fd_write`. VERIFIED: `tests/runtime.test.ts` checks that every Wasm module imports nothing.
- **The FFT path only.** yin ships the FFT difference function; the direct one builds with `DAP_YIN_DIRECT=1` for the tests and the A/B. VERIFIED (`make bench`, Node 26.13.1, 2026-12-04): the direct loop wins only on voiced frames of the 512-sample whistle preset, by about 0.25 µs at the median, and costs more on every other case measured; the real-time budget is set by the worst frame.

Root [ARCH.md](../../ARCH.md#pitch-detection) has the difference function's derivation, its signal flow and the full A/B table.
