# Architecture

Each processor is three layers: a header-only C core that does the DSP, a Wasm module that wraps one core instance with fixed buffers, and a TypeScript engine that drives that module, either from an offline loop or from an AudioWorklet between ringbuf.js rings.

```mermaid
flowchart LR
  C["c/&lt;group&gt;/*.h: header-only cores<br/>struct + init, set, reset, tick, process"] --> W["wasm/&lt;group&gt;/*.c + abi.h<br/>one instance, fixed I/O buffers"]
  C --> G["your glue code<br/>cores fused in one C loop"]
  W --> E["src/engine.ts<br/>sample-accurate events"]
  E --> O["render: arrays in, arrays out"]
  E --> L["AudioWorklet processor<br/>rings in, rings out"]
```

Modules sit in groups by what they do, the same groups in every layer: `c/<group>/`, `wasm/<group>/`, `src/<group>/`, `tests/<group>/` and the export `defuss-audio-processors/<group>/<name>`. The groups are `filters`, `effects`, `analysis`, `modulators`, `producers` and `utilities`; `c/lib/` holds the helpers that several modules share: Vital's framework, which the ports from Vital share, and the ITU-R BS.1770-4 K-weighting and true-peak detection, which the loudness modules and the limiter share. Each group's `c/<group>/ARCH.md` says what the group means and documents its modules. Nothing lists the modules by hand except the package exports: the Makefile builds every `wasm/*/*.c`, and the runtime contract tests, `make bench`, `make metrics` and the e2e find the modules themselves. A grouped layer per layer beats one folder per module because the Makefile pattern rule, the npm `files` list and the TypeScript bundler each see one tree they already understand.

## Cores

A core is a plain struct and `static inline` functions in one header. It owns no memory: cores with delay lines, coefficient tables, histograms or a recording (such as delay_line, plate, delay, reverb, comb_filter, the table-driven filters, sample_source, the limiter and loudness_meter) carve them from a block the caller passes in, so glue code can embed cores by value, allocate once and keep every address fixed. The per-sample `tick` is what glue code composes. A block `process` copies the struct into a local, runs the loop and writes the state back, which lets the compiler keep the state in registers instead of reloading it after every output store. Mode switches sit outside the loops.

A shared runtime alternative, chaining compiled modules from JavaScript or describing graphs in a wiring language, would put a block boundary and a copy between every pair of processors and would rule out per-sample feedback across modules. Glue in C has neither cost. VERIFIED: `tests/glue.test.ts` compiles the README's example (saturation fused into an SVF loop) and its output equals the two processors run one after the other, bit for bit.

Parameters are set by id. Every core clamps its inputs and maps NaN to the lower bound, so a bad value can never poison recursive state; the TypeScript boundary rejects unknown names and non-finite values before they reach Wasm. VERIFIED: `tests/runtime.test.ts` checks for every parameter that values beyond the spec's range render the same samples as the range limit, and that the spec's defaults are the module's defaults.

### Quality

This section covers this library's own filters, saturation, delay and reverb; the ports from Vital are measured against Vital's output (see [Ports from Vital](#ports-from-vital)). The other modules of this library's own have their measurements on their group pages: yin, loudness_meter, correlation_meter and the key and tempo detectors in [analysis](c/analysis/ARCH.md), the limiter, the gate and the twelve EDM effects in [effects](c/effects/ARCH.md), step_gate and envelope_follower in [modulators](c/modulators/ARCH.md), noise in [producers](c/producers/ARCH.md), loudness_match and the resampler in [utilities](c/utilities/ARCH.md), and the shared EDM helpers in [c/lib/](c/lib/ARCH.md).

- **Filters.** trapezoidal_svf uses Simper's linear trapezoidal form and onepole_filter Zavalishin's topology-preserving transform, which is also Vital's one-pole stage. Both are bilinear transforms prewarped at the cutoff. VERIFIED: all eight SVF responses match the RBJ Audio EQ Cookbook biquads in magnitude and phase at 20 Hz to 20 kHz within 2e-4 of the complex response (observed about 1.5e-6, where a 0.1 dB gain error measures 1e-2); a 20 Hz lowpass at Q 10 stays within 0.01 dB. The state-variable form keeps that accuracy at low cutoffs and under per-sample modulation, where a direct-form biquad in float32 loses it. trapezoidal_svf computes its coefficients in double; onepole_filter uses float `tanf`, which costs 0.001 cents of accuracy and makes a per-sample modulated cutoff about 40% cheaper (`c/filters/onepole_filter.h`).
- **Saturation.** adaa_saturate uses first-order antiderivative antialiasing (ADAA): the output is the mean of the curve between consecutive inputs, which costs one antiderivative per sample and half a sample of delay. VERIFIED: with a 4988 Hz tone at +18 dB drive, the aliases that fold below 4 kHz are 27 to 29 dB weaker than from the plain curve for all three shapes. The averaging also lowpasses: small signals pass through (1 + z⁻¹)/2, which at 48 kHz is −0.5 dB at 5 kHz, −2.0 dB at 10 kHz and −11.7 dB at 20 kHz (verified at 1 and 10 kHz). Oversampling would avoid that loss; it is not part of this processor. `output` trims the saturated signal and `mix` blends it with the plain input; the half-sample lag of the curve is at most 90 degrees, at Nyquist, so the two paths cannot cancel (the header's measured responses).
- **Delay.** delay_line reads with 4-point Hermite interpolation; a time change glides with a 50 ms one-pole, so the read position never jumps. VERIFIED: a whole-sample time delays exactly, a fractional time of 10.37 samples measures 10.37 at 1 kHz, and a jump from 0.1 to 0.2 s leaves no step larger than a tone played 3.1 times faster. A large jump does play backwards briefly: the glide's first step moves the read position by up to twice the sample rate.
- **Plate.** plate follows Dattorro's 1997 topology with his delay lengths and output taps, scaled to the sample rate. `decay` is the RT60: the tank gain per pass follows from the loop length. Each allpass rings on its own (at the paper's coefficient 0.70 for about 0.44 s), so every allpass coefficient is capped to decay within the requested time. VERIFIED (Schroeder integral, −5 to −35 dB, damping and bandwidth 20 kHz, no modulation, 48 kHz): settings of 0.1, 0.5, 1, 3 and 10 s measure 0.175, 0.56, 1.074, 3.10 and 9.73 s, and 1 s measures 1.086, 1.085, 1.024 and 1.002 s at 22.05, 44.1, 96 and 192 kHz. The residual excess comes from modes near the allpasses' group-delay peaks, which ring longer. Every line length comes from one function in both the memory sizing and the init, so init never carves more memory than it was given. `mix` blends the wet signal with the undelayed mono input; the plate has no latency, its first reflection comes about 8.9 ms after the input, plus the predelay.

### Subnormal numbers

Wasm has no flush-to-zero mode, and subnormal arithmetic is far slower on x86. Every recursive state and every value written into a feedback line goes through `dap_flush`, which zeroes magnitudes below 1e-20 (−400 dBFS). VERIFIED: a plate tail with `decay` 0.2 s reaches exact zeros and never holds a subnormal value.

## Wasm modules

One module per processor, plus one per tool (the FFT, the resampler, the tap detector, Basic Pitch, the chord ranker, the sung-note accumulator and the key and tempo detectors), compiled from `wasm/<group>/<name>.c` by the wasi-sdk clang that `mise.toml` pins, with musl's libm linked in. A module imports nothing: it cannot call out of its sandbox, and instantiating it needs no JavaScript glue. One instance is one processor. Its input and output buffers (256 frames per channel) and its state sit at addresses fixed at init, and memory grows only inside `dap_init`, so the engine's typed-array views stay valid for the instance's life.

VERIFIED: the processor modules are 1 to 58 KB (`make metrics`, 2026-12-05: legato_filter 1,045 bytes, pitch_shifter 57,066), and `tests/runtime.test.ts` checks that each module imports nothing; reading and compiling one took about 0.3 ms in V8 and JavaScriptCore, and up to 1.6 ms for the first module of a process (`make bench`). Their size keeps instantiation in a worklet constructor cheap. A stereo instance of a per-channel filter holds 64 KiB of memory, except comb_filter with its delay memory, which holds 576 KiB (`make metrics`, 48 kHz).

Delay lines use power-of-two lengths, so indexing is a mask instead of a compare and wrap. That trades memory for speed: a 2 s stereo delay_line at 48 kHz allocates 1,088 KiB where exact lengths would need about 750 KiB.

### Compiler decisions

| Decision | Evidence |
|---|---|
| `-O3 -msimd128 -fno-slp-vectorize` | VERIFIED: interleaved A/B in Node 26: the SLP vectorizer packed the SVF's scalar recurrence into 19 `f32x4` operations and rendered 4.9 ms against 3.4 to 3.7 ms without it (10 s of stereo). For the other modules the three builds differed by at most 8%, inside this host's run-to-run spread; SIMD stays enabled for loops that vectorize. VERIFIED: on the hand-vectorized ladder_filter and reverb (`c/lib/simd.h`), turning the SLP vectorizer back on changed nothing measurable (x1.007 to x1.063 over 30 interleaved rounds, `scripts/ab.mjs`, 2026-12-04). |
| 256-frame blocks | VERIFIED: 1,024-frame blocks rendered within 6% of 256 in the same A/B, inside the run-to-run spread; smaller blocks keep each instance's buffers small. |
| `-DNDEBUG` | The vendored PFFFT asserts, and an assert pulls in WASI's `fd_write` for its message. VERIFIED: the five modules that predate PFFFT compile to the same bytes with and without it. |
| No `-ffast-math` | Strict IEEE order keeps offline, live and glue builds bit-identical, which the tests and the e2e compare. |
| wasm32, no memory64 | VERIFIED: wasi-sdk 34 ships C libraries only for wasm32 targets, and the cores need its libm. A processor instance needs well under 4 GiB, and in the sibling defuss-va-synth project a Wasm64 build of its interpreter ran 15 to 20% slower. |
| No tail calls | The cores are straight loops without dispatch, so there is nothing to tail-call. |

## Offline rendering

`render` compiles the module once per URL (from disk for `file:` URLs, fetched otherwise), creates an instance, applies the initial parameters, then runs blocks of up to 256 frames. Before each block it queues only that block's events. The engine splits a block at each event's frame, so a change lands on its exact sample whatever the block size. VERIFIED: `tests/runtime.test.ts` renders every processor with two events in random block splits from 1 to 256 frames and gets the same samples as one `render`.

## Live processing

The worklet module registers three processors. The DSP processor is data-driven: each render quantum it processes as many frames as every input ring holds and every output ring has room for, in blocks of up to 256 and at most 8,192 frames per quantum, so a burst cannot stall the audio thread. It never invents or drops a sample. Only the two graph bridges follow the audio clock: `graphInput` drops a whole quantum its rings cannot take (counted), and `graphOutput` starts once `prefill` frames are queued, plays silence for missing frames (counted) and rebuffers to the prefill level after an underrun.

```mermaid
flowchart LR
  S["graph source"] --> GI["graphInput<br/>clock-driven"]
  GI -->|rings| P1["processor<br/>data-driven"]
  P1 -->|rings| P2["processor<br/>data-driven"]
  P2 -->|rings| GO["graphOutput<br/>clock-driven, prefill"]
  GO --> D["destination"]
  T["any thread"] -->|control ring| P1
  T -->|control ring| P2
```

Because the DSP processor computes the same samples in the same order as `render`, live and offline output agree exactly. VERIFIED (`make e2e`, Chromium 151, `output/e2e-browser.json` of 2026-12-05): every processor the package exports, 56, produced 20,000 frames identical to its offline render, sample for sample, with a parameter event at frame 7,777. Processors with inputs were fed in 3,001-frame pieces, four channels for the four-input sidechain_compressor, vocoder and loudness_match, and the nine generators ran on the audio clock. trapezoidal_svf under a ramp of 2,501 control records matched too. A graph source through `graphInput`, saturate, svf and `graphOutput` ran 1.5 s with no dropped frames and no underrun.

`live.loadSample(recording)` replaces the recording of a running sample player. The worklet loads it between two render quanta and replies with the frame from which the new recording plays, so the output up to that frame came from the old recording and the rest equals an offline engine that loads at the same frame. VERIFIED (`make e2e`, 2026-12-04): a swap landed at frame 4,352 and 0 of 2 × 20,000 samples differed from that offline render; a recording longer than the node's capacity was refused with a RangeError and the old one kept playing.

Chromium rejects an AudioWorkletNode with neither inputs nor outputs. VERIFIED: a DSP node with one unconnected input and no output runs every quantum, which the e2e relies on.

A ring hop between two processors adds at most one render quantum of latency, because the browser may run them in either order within a quantum; the prefill of `graphOutput` (256 frames by default) absorbs that.

The worklet copies each block from the input rings into Wasm memory and back out to the output rings. ringbuf.js owns the layout of its `SharedArrayBuffer`, so a module cannot process the ring storage in place, and ringbuf.js 0.4.0 copies element by element unless a block starts at index 0 of the ring. VERIFIED (Node 26, 256-frame blocks, stereo): one round of ring traffic, the producer's push, the worklet's pop and push and the consumer's pop, costs 2.4 ns per sample, against 1.8 ns for the onepole's processing and 3.1 ns for the svf's. At 48 kHz stereo that traffic takes about 0.2 ms of CPU per second of audio.

### Control

A control ring carries float64 records `[frame, code, value]`: frame −1 means the next processed sample, code is a parameter id or −1 for reset. A record is written whole or not at all, so the consumer only ever reads complete records. `Control.ramp` expands a ramp into stepped events on the producer side, starting from the value last set or passed at start, so the DSP cores only see sample-accurate steps; the filters are built to take such steps without instability. The default ring holds 4,096 records, a 2.7 s ramp at 48 kHz in 32-frame steps.

The worklet moves records into preallocated arrays (1,024 pending), so a quantum allocates nothing. Records beyond that room wait in the ring, and while any wait, the processor runs only up to the latest queued frame. A waiting record written in frame order therefore still lands on its sample; none is dropped.

## Pitch detection

`yin` is YIN (de Cheveigné and Kawahara, 2002) with its difference function computed by FFT. The FFT is PFFFT 1.3.2, vendored in `c/pffft/` so that it can be changed and tuned like the rest of the code. PFFFT is under the permissive FFTPACK v5 license, has a WebAssembly SIMD backend and does real transforms at every power of two from 32. FFTW would also handle arbitrary sizes; it was ruled out while this package was MIT-licensed, before 2026-12-04, because FFTW is GPL-2.0 or a paid license. `c/pffft/UPSTREAM.txt` lists the files taken and the three local changes; the one that matters is that a setup can live in caller-owned memory, because the module's bump allocator owns the heap and there is no `malloc`.

```mermaid
flowchart LR
  R["ring: last n samples"] --> X["x: window, oldest first"]
  X --> E["prefix sums of x² (double)"]
  X --> H["h: first W samples reversed, zero padded"]
  X --> C["circular convolution x * h<br/>2 forward FFTs, 1 inverse"]
  H --> C
  C --> D["d(τ) = e0 + e(τ) − 2 r(τ)"]
  E --> D
  D --> M["d'(τ), first dip below threshold,<br/>parabolic refinement"]
  M --> O["Hz, confidence"]
```

With the largest lag T (from `fmin`, at most n/2) and the comparison window W = n − T, YIN needs r(τ) = Σ x[j] x[j+τ] over j < W for τ up to T. Convolving x with its first W samples reversed puts r(τ) at index W − 1 + τ, and none of those indices wraps around, so a circular convolution of length n replaces the T × W multiply-adds of the direct sum. The convolution runs in PFFFT's internal spectrum order, which skips both reorderings. The energies come from prefix sums in double precision. Lag choice, the 0 Hz answer for silence and the parabolic refinement are in `c/analysis/yin.h`.

VERIFIED (`tests/analysis/yin.test.ts`): at windows of 512, 1,024, 2,048 and 4,096 samples, the module's frequency agrees with a double-precision YIN within 1e-5 relative and its confidence within 1e-5 at every analysis, on a harmonic tone in noise, a glide and noise; tones and harmonic tones from 82 Hz to 1.76 kHz land within 2 cents. The float32 FFT leaves rounding noise of about 1e-7 of the window energy in d(τ), so values below 1e-6 of the pair's energy count as 0; that makes a silent or constant window report 0 Hz.

### FFT against a direct loop

The direct alternative sums (x[j] − x[j+τ])² lag by lag in four f32x4 accumulators and stops at the first accepted dip, which favors short windows and high, clean pitches. `make bench` times both builds per analysis (hop 256, 2,000 timed analyses per case after 4,000 untimed ones, variants alternating in one process). The long warm-up matters: with 200 calls, tier-up compilation fell into the first case and tripled its p95 (observed 2026-12-04).

VERIFIED (Node 26.13.1, µs per analysis, p50 / p95, 2026-12-04):

| Window, lag range | Signal | FFT | Direct |
|---|---|---|---|
| 512, whistle preset (600 to 6,000 Hz) | whistle glide | 1.25 / 1.46 | 1.00 / 1.33 |
| 512, whistle preset | noise | 1.29 / 1.58 | 2.08 / 2.29 |
| 512, lags to 256 | voiced | 1.37 / 1.50 | 3.25 / 3.38 |
| 1,024, lags to 512 | noise | 2.96 / 3.04 | 14.04 / 14.71 |
| 2,048, lags to 1,024 | noise | 6.12 / 6.71 | 56.71 / 65.92 |
| 4,096, lags to 2,048 | voiced | 9.17 / 12.42 | 23.37 / 32.38 |
| 4,096, lags to 2,048 | noise | 12.42 / 14.12 | 224 / 252 |

Bun 1.4.3 (JavaScriptCore) ranks them the same. The direct loop wins only on voiced whistle frames, by about 0.25 µs at the median; on unvoiced frames of the same preset it costs more, and the real-time budget is set by the worst frame. So the module ships the FFT path alone; `DAP_YIN_DIRECT=1` builds the direct one for the tests and the A/B (`tmp/yin-direct.wasm`).

Relaxed SIMD stays off. PFFFT's README reports 6 to 11% more FFT throughput with it at sizes from 1,024, but its multiply-add may round differently from one engine to the next, and offline renders in Node are meant to equal live output in the browser bit for bit.

## Ports from Vital

Modules ported from Vital (`vendor/vital/`, commit `636ca0e`, GPL-3.0-or-later) are rewritten as cores in this repository's style, not wrapped: Vital's processor graph, its 4-lane `poly_float` and JUCE stay out of the package. Compiling Vital's C++ framework to Wasm instead would need a Wasm backend for `poly_float`, libc++ in every module and the processor graph at run time (`plans/2026-12-04_14-54_vital-port.md`, decision 1). Each port names the Vital file it comes from and is tested against what the original computes.

VERIFIED (the headers that name a Vital source file, 2026-12-04): 31 modules are ports, in the five groups that match the folders of Vital's `src/synthesis`: 15 filters (onepole_filter included), 8 effects, 4 modulators, 3 utilities and 1 producer. Two more modulator headers, line_generator.h and tempo_chooser.h, are private helpers of the LFOs, and the thirteen headers of `c/lib/` hold what several modules share, eight of them ported from Vital's framework. The analysis group holds no port from Vital. Twenty-five processors are this library's own: trapezoidal_svf, adaa_saturate, delay_line, plate, limiter, gate, yin, loudness_meter, noise and loudness_match, and the 15 processors of the EDM plan (`plans/2026-12-05_20-50_edm-modules.md`): twelve effects, step_gate, envelope_follower and correlation_meter. So are five of the eight tools: fft, the resampler, the sung-note accumulator `analysis/sung_notes` ([c/analysis/ARCH.md](c/analysis/ARCH.md#sung-notes)) and the key and tempo detectors `analysis/key_detect` and `analysis/tempo_detect`. The tap detector `analysis/tapping` is ported from defuss-drum-machine, its author's tap-to-kick project, and the chord ranker `analysis/chords` from the defuss chord-ranking lab; both are tested against their original's recorded output ([c/analysis/ARCH.md](c/analysis/ARCH.md#tap-detection), [chord ranking](c/analysis/ARCH.md#chord-ranking)). `analysis/basic_pitch` runs Spotify's Basic Pitch note model (Apache-2.0) from its ONNX graph, checked against onnxruntime ([Basic Pitch](c/analysis/ARCH.md#basic-pitch)). Each group's `c/<group>/ARCH.md` lists its modules with their Vital source and their verification, and `c/lib/ARCH.md` the shared helpers.

### The oracle

The reference for a port is what Vital's own code computes, recorded once and committed:

```mermaid
flowchart LR
  V["vendor/vital<br/>original C++"] --> O["tools/vital-oracle<br/>native build, JUCE stand-in"]
  I["shared inputs<br/>impulse, noise, sweep, sine, burst, step, silence"] --> O
  O --> F["tests/fixtures/&lt;group&gt;/&lt;module&gt;<br/>.f32 output + JSON provenance"]
  F --> S["scripts/fixture-stats.ts<br/>SHA-256, RMS, peak, DC, histogram, octave bands"]
  S --> T["tests/&lt;group&gt;/&lt;module&gt;.test.ts<br/>port vs recording"]
  P["c/&lt;group&gt;/&lt;module&gt;.h port"] --> T
```

`make oracle` compiles the original modules natively with an empty stand-in for JUCE, drives each one through named cases at 48 kHz and writes the output with its provenance: Vital commit and source files, compiler, architecture and flags, a hash of the recorder, parameters, events and the input used. `scripts/fixture-stats.ts` adds a SHA-256 and the statistics of every recorded input and output. The gate does not run the oracle; it reads the committed fixtures, so the tests need no C++ toolchain.

Vital's composite modules (chorus, flanger, equalizer) do not compile here, because their framework headers `synth_types.h` and `synth_parameters.h` are not vendored; their cases drive Vital's own MultiDelay, StereoDelay, DigitalSvf and SmoothValue line for line as each module's `processWithInput` does (`tools/vital-oracle/cases/effects_composites.cpp`).

VERIFIED: rerunning `make oracle` on 2026-12-04 (arm64, Apple clang 21.0.0, macOS 26.5 SDK) reproduced every file under `tests/fixtures/` byte for byte: the 7 inputs, 190 recordings (142 of the 31 ports, 48 of the shared helpers) and all JSON files. A new or changed case file changes the harness hash, so a rerun then rewrites the `oracle.harness` field of every JSON file and nothing else (2026-12-04, adding `resets.cpp`: 189 JSON files, no `.f32`). The oracle compiles with `-ffp-contract=off`, because a fused multiply-add rounds once where the Wasm port rounds twice. VERIFIED: with it, the `dc_filter` port equals Vital's output bit for bit on all three cases.

VERIFIED (the `oracle.arch` field of every fixture, 2026-12-04): all recordings come from arm64, so they record Vital's NEON build, and `c/lib/utils.h` follows its lane semantics: truncating float-to-int conversion, NaN-propagating `min` and `max`, two roundings per multiply-add. Vital's SSE2 build rounds in that conversion instead; utils.h names what that changes, and no x86 recording has been compared.

### Resets

A reset clears all audio state, the state through which past input stays audible: filter and delay memory, tails, held samples. Control state follows Vital: the 64-sample grid, glides, LFO phases, wet and dry fading in. Three ports deviate from Vital's reset for this, each documented in its header: comb_filter clears its whole line at the reset's sample, diode_filter also clears its feedback highpass, upsampler zeroes its held sample. VERIFIED: `tests/runtime.test.ts` renders every processor with input through noise, a reset and silence, in three settings, and requires a fresh instance's output bit for bit; the cores before the fix failed it for exactly these three modules. VERIFIED: `tools/vital-oracle/cases/resets.cpp` records Vital's hardReset in the middle of noise; the delay port matches it bit for bit, phaser within 4.5e-7 and reverb within 3.7e-8 (libm).

### The 64-sample control rate

Vital spreads a parameter change across each `process()` call, so its output depends on the block size. VERIFIED: `ladder_filter.cpp` steps its coefficients by `1 / num_samples` per sample. Ports therefore update control parameters every 64 samples, counted from the start of the stream rather than per `process()` call, and the oracle drives the originals in 64-sample blocks with changes on those boundaries. The ports keep the split invariance that `tests/runtime.test.ts` checks, and their recordings stay comparable. A parameter event on a port takes effect at the next 64-sample boundary, with three kinds of exception, each explained in its header:

- onepole_filter applies its cutoff on the next sample, as this library's own modules do, because nothing in it comes from Vital's block-wise handling.
- envelope and legato_filter act on a trigger's own sample, because Vital's code for them reads the trigger's sample offset within the call.
- formant_filter applies a change one block late, because Vital's router runs its filters before the operators that compute their settings.

`render()` replays a recorded reset with a `{ frame, reset: true }` event. `tests/vital.ts` `runCase` still drives the exports directly, because the test-table builds write Vital's coefficient table between init and the first sample, which `render()` has no step for.

### Tolerances

A port's test compares its output with the recording sample by sample within an absolute tolerance, and compares its RMS and its octave bands within 40 dB of the strongest one with the recorded statistics (`tests/vital.ts`, `expectFixture`). The tolerance is 0 unless the test names a measured cause; then it sits above the measured worst case. VERIFIED (the group pages list every case): two causes account for every nonzero tolerance.

- **libm.** The Wasm modules link musl's libm and the oracle Apple's; `tanf`, `sinf`, `cosf` and `powf` round some arguments 1 ULP apart. Coefficient tables filled with `tanf` carry that into every lookup: 258 of the 2,052 entries of Vital's one-pole table differ. Measured effects on the output run from 3.3e-8 (diode_filter) to 1.7e-6 (dirty_filter, whose saturating loop amplifies it). Two checks isolate the cause: a test build that loads Vital's recorded table matches bit for bit (svf_filter, sallen_key_filter, ladder_filter, diode_filter, dirty_filter, formant_filter), and the phaser and reverb cores compiled natively with Apple's libm equal their recordings bit for bit (phaser.h, reverb.h).
- **Flushing.** The ports zero recursive state below 1e-20 (see [Subnormal numbers](#subnormal-numbers)); Vital keeps computing subnormal values. The outputs differ only in decayed tails, by 6.7e-22 to 2.4e-19, and by 8.0e-18 in the compressor, whose lower thresholds lift the tail.

### Generators

A module without audio input (`inputs: 0`), such as an envelope, a sample player or the noise generator, renders offline with `render({ frames })`. Live, the worklet makes one render quantum (128 frames) per callback for it instead of filling its output rings as far as they have room, so a generator follows the audio clock. Vital's trigger inputs become parameters: each event on `gate`, `noteOn`, `kill` or `trigger` is one trigger. VERIFIED: `tests/runtime.test.ts` renders a test-only generator with events and checks it rejects input. VERIFIED (specs, `make e2e` of 2026-12-05): nine exported modules are generators, envelope, synth_lfo, random_lfo, trigger_random, step_gate, sample_source, noise, legato_filter and portamento_slope, and each produced live output identical to its offline render. step_gate's `restart` acts on its own sample.

### Not ported

The human deferred `smooth_value`, `value_switch`, `line_map`, `synth_oscillator`, `spectral_morph` and `synth_filter` on 2026-12-04 (`plans/2026-12-04_14-54_vital-port.md`, Status). Parts of two of them exist as private helpers: line_map's line generator as `c/modulators/line_generator.h`, synth_filter's filter state as `c/lib/filter_state.h`. `vocal_tract` is skipped: VERIFIED (the plan's grounding), Vital's `VocalTract::processWithInput` is empty.

## Docs site

`docs/` is the package demonstrated on itself: one card per export, built from the same specs and doc comments the package ships, so a new module or parameter appears on the page without an edit to the page. `scripts/build-docs.ts` renders the cards to static HTML (`site/catalog.ts`): the sections as links, each section's module list and each card in a `<template>`, which `site/app.ts` clones into the page when its route opens. The page then holds one card's knobs, views and listeners at a time, where it held all 68 before 2026-12-06; the defuss-shadcn components set up markup inserted later through their MutationObserver. The build also bundles the page's script (`site/*.ts`) and copies the package build, the defuss-shadcn files the page uses, self-hosted fonts and the four recordings of `scripts/docs-audio.ts` into `docs/`, which GitHub Pages serves as it is.

```mermaid
flowchart LR
  S["site/: catalog, cards, index.html, site.css"] --> B["scripts/build-docs.ts"]
  P["dist/ + wasm/ from bun run build"] --> B
  A["scripts/docs-audio.ts: keys, groove, voice, plucks, song"] --> B
  B --> D["docs/: index.html, app.js, lib/, vendor/, audio/"]
  D --> H["any static host, e.g. GitHub Pages"]
```

A card's live run uses the package as an app would: the recording or the microphone feeds `graphInput` rings, the processor runs in its AudioWorklet between rings, `graphOutput` plays its output rings, and the knobs write the control ring. Offline, `render` takes the whole recording and the result plays from an AudioBuffer. A modulator's output in [0, 1] becomes the gain of the input, so an LFO or envelope is heard, and live it plays the event pattern Render uses (gate or note-on), so it sounds without a button press; a meter's readings move tachos while the input plays; the tools read the input on the main thread from `graphInput` rings through their streaming APIs.

Five cards build a chain around their module, because the module alone does not show what it is for (`site/demos.ts`, and `site/processor-card.ts` for the envelope follower):

- `loudness_match` follows a compressor, saturator or distortion, with the dry input as its reference, and an A/B switches between dry, processed and processed at the dry loudness. VERIFIED: the e2e run measured dry -16.0, compressed -9.5 and matched -15.2 LUFS on the keys recording.
- `legato_filter` drives a small synth whose envelope restarts on each note-on the filter lets through. VERIFIED: the e2e run counted 16 of 16 note-ons through with legato off and 4 of 16 with it on.
- `distortion` sits in Vital's distortion section: an optional `svf_filter` before or after it (its Filter group draws the filter's measured response under a cutoff and resonance handle, dimmed while the filter is off), `dc_filter`, a dry/wet mix and an output level. Each type has its own knob in its own unit (dB, gain, bits, Hz), converted to the module's one `drive` (`site/distortion-modes.ts`; VERIFIED by `tests/site/distortion-modes.test.ts`). Live, the dry path waits as many frames as the ring chain holds, read from the bridges' counters, so the mix does not comb.
- `envelope_follower` reads the card's key recording, the groove by default, and its output, inverted by the preset, is the gain of the card's input, the keys: the keys duck on the groove's hits, sidechain pumping built from a modulator.
- `upsampler` shows oversampling, its job in Vital: a hard clip or sine fold at 48 kHz against the same between the upsampler and the decimator at the card's oversampling factor F (2, 4 or 8). Alone at one rate the module keeps every F-th sample and holds it, which aliases; Vital's effects engine runs it only at the start of an oversampled chain that a decimator ends.

The delays, reverbs and the gate start on the plucks recording, whose silences let a repeat, a tail or a closing gate be heard; the drum effects (transient shaper, clipper, dynamic EQ, tape stop, stutter) and the tempo detector start on the groove, the pitch shifter on the voice, the stereo imager on the song (the dry voice in the center over the keys in stereo, so its mid and side outputs differ: VERIFIED by e2e/docs.ts, 2026-12-06, mid -20.9 and side -32.5 dB with the match on, where the keys gave 1.4 dB apart); the analyzers take the microphone, live or as a 5 s take for Render.

The sidechain compressor and the vocoder take four inputs, so their cards have a second picker for the key: the keys under the groove's kicks for the sidechain, the keys as the vocoder's carrier under the voice as its modulator. Live, the input and the key loop side by side into one four-channel ring bridge, so the module hears them aligned to the frame; offline, the key is looped or cut to the input's length. The on/off switch and the match compare against the input, never the key. tape_stop and stutter act on a switch live; their renders schedule it (a stop at 1 s and a start 1.5 s later, every 4 s; a stutter from the groove's second beat for 1.8 s, every two bars). The pitch shifter's render drops its first 2,047 frames, its latency at 48 kHz, so the switch and the match compare the same moment.

A card's body below its header is a module view (`src/ui/`, since 2026-12-08, `plans/2026-12-08_21-49_hero-rig-workflow.md`): defuss TSX components for the routing row, the screens, the knobs and the other controls, the XY pad and the step grid. `scripts/build-docs.ts` renders them to static HTML with `defuss/server` (`site/ssr.ts`); the page binds their behaviour with separate binders (`bindModuleView` for the controls and event buttons, `bindXYPad`, `bindSteps`), because a morph does not run defuss's mount hooks. A binder reports to a host (`set`, `send`): the card's host plays the module in the card's session, and a rig window's host will play it in the rig. The screens' drawing (`src/ui/draw.ts`) is shared the same way. Why components rather than the string builders they replaced: the hero's rig opens a module's view in a window, which must look as its card does; one component gives both. VERIFIED: before the string builders were removed, all 74 cards rendered both ways were equal as parsed DOM. The site bundle compiles the views from source, and a view's import of its module (`../../filters/formant_filter.ts`) stays the published module, so the page holds one copy of it. The XY pad sets any two parameters over their ranges, and its corner labels may follow other parameters (`tests/ui/pads.test.ts`).

A card shows its controls in groups by meaning, each a titled fieldset whose labels drop the title's prefix ("gain" in the Low group of the compressor), as `src/ui/layouts.ts` declares them; a module without an entry shows one group, and a parameter an entry lacks lands in a last group, so a new module or parameter still renders. VERIFIED: `tests/site/catalog.test.ts` checks that every control of a module with an entry sits once in a named group and that every grouped name is one of its parameters.

Where a curve says more than knobs, it is the control: the compressor's, the limiter's and the sidechain compressor's transfer curves, and the dynamic EQ's, parametric EQ's, equalizer's and reverb's filter curves are defuss-shadcn envelope views whose handles move the knobs and whose knobs move the handles (`site/processor-card.ts`, `syncEnvelope` and `fromEnvelope`). The view draws the browser's biquad responses, so where a module is not those biquads, the view draws the module's own response under the handles instead: an impulse rendered through the module and transformed at the view's 256 frequencies (`site/response.ts`). VERIFIED: a 12 kHz bell of the parametric EQ measured 1.9 dB above the browser's curve at 16 kHz and 2.7 dB at 20 kHz (2026-12-06), so the parametric EQ and the equalizer draw their measured response; the dynamic EQ's band equals its cookbook biquad within 0.05 dB (`tests/site/response.test.ts`) and keeps the browser's curve. `e2e/docs.ts` moves a parametric EQ band and the sidechain compressor's threshold with the keyboard and reads the knobs.

The Vital filters draw their measured response the same way, under one handle that moves the cutoff and the resonance; the measurement waits 0.5 s before its impulse, because Vital's ports drop their first 64 samples and glide from their defaults (VERIFIED: measured at the first sample, the comb filter read 73 dB low and the equalizer's peak 14 semitones off, `tests/site/response.test.ts`). Waveshapers (clipper, adaa_saturate, distortion) show their transfer curve, read from a staircase of held levels rendered through the module (`site/transfer.ts`), so every setting shows as the module applies it. The compressor's band views draw the band's whole static curve from `site/curves.ts`, the model `tests/effects/multiband_compressor.test.ts` checks against the module within 0.002 dB, because the view's own curve has one threshold and cannot show the lower one. The step gate's grid and the formant filter's vowel pad (`src/ui/pads.tsx`) move the knobs, which remain the only state of the parameters, and the LFOs draw their first two seconds after a note. `e2e/docs.ts` drives one control of each.

The equalizer, the parametric EQ and the dynamic EQ show one group of controls at a time behind tabs (the equalizer's bands, the parametric EQ's eight bands, the dynamic EQ's Band, Dynamics and Detector); a handle moved on the view selects its group's tab. The dynamic EQ draws its band twice, at its static gain and with its whole range applied, each with a handle: the static one sets frequency, gain and Q, the dynamic one the range, as the static gain plus range. The multiband compressor stacks its bands High, Mid and Low, with Global and Crossovers side by side under them. VERIFIED: `e2e/docs.ts` clicks the equalizer's High tab, moves the dynamic EQ's dynamic handle (its range knob follows) and reads the compressor's group positions.

tape_stop and transient_shaper draw what they do over time, rendered through the module at the card's settings (`site/previews.ts`): tape_stop a stop and a start of a constant input, whose output is the tape speed because the level follows it, transient_shaper a synthetic drum hit before and after. The stereo imager draws the stereo field of its input and its output as violins (`site/stereo-field.ts`): each sample pair at its direction on a polar vectorscope, weighted by its power, so mono is a line in the centre and out-of-phase sound lies beyond hard left and right. The angle beats a level balance per frequency here because widening raises the side signal, which shows in phase, not in level. VERIFIED: on keys.wav through stereo_imager (2026-12-06) the level balance looked the same at widths 1 and 1.8 while the angle spread visibly; `tests/site/previews.test.ts` checks the tape speed against the rate model of `c/effects/tape_stop.h` within 0.002, and `tests/site/stereo-field.test.ts` places mono, one-sided and out-of-phase signals.

A card with an input shows two screens, before and after: the input's spectrum (live) or waveform with the output's playhead (Render) on the left, drawn by `site/routing.ts` from the dry path it already holds, and the card's own screen on the right. The row under them reads on/off, then the input (and key) picker with its label beside it, then match loudness. The import lines are highlighted by Shiki at build time (`site/highlight.ts`, a dev dependency), so the page carries coloured spans for a light and a dark theme and loads no highlighter. VERIFIED: `e2e/docs.ts` finds pixels on every before screen and on the stereo field after each card starts, live and offline; `tests/site/catalog.test.ts` checks the row's order and the highlighted import lines.

Every card that plays a module has an on/off switch, and every such card with an input has a "match loudness" switch, on by default (`site/routing.ts`). Off plays the input without the module; both paths run all the time and the switch moves their gains in opposite directions along one exponential (15 ms time constant), so they always sum to one. The module keeps running while off, so on resumes its state. Live, the dry path is delayed by the frames the ring chain holds, from the bridges' counters, so the two paths line up during the fade; the delay changes only while the dry path is silent, because a jump in a DelayNode is a step in its output. The match is `loudness_match` after the module with the dry input as reference: live, off sets its `maxGain` to 0 dB, which holds its gain at exactly 1, so the stage stays in the chain and the gain glides along its own smoothing; Render renders the match too and crossfades to it. The bar's SHARE shows how long the playing modules took to process the last BUFFER of audio (8 ms to 8192 ms, 32 ms by default) and that time's share of it (`site/share.ts`): live from each processor's `control.busy`, whole milliseconds counted on the audio thread, so short buffers read noisy and long ones steady; for a render, the render's time against the audio it made. Its tooltip keeps the live chain's processing delay, the median of the same counter readings: ring buffers, the module's worklet and the match stage, without a module's own lookahead. Every card that plays audio labels its screens "in" and "out", and its out screen shows what is heard as an effect's does: live, the spectrum with the waveform over it and cyan columns where the module acts (`site/bands.ts`; the crossover marks the side it mutes or turns), offline the waveform; producers of values (arp, parameter_producer, the interpolator, portamento_slope offline) plot their values instead. VERIFIED by Playwright screenshots (2026-12-07). While a card plays nothing, its Live and Render buttons sit at the centre of its in screen and, level with them in its out screen, one line each on what they do; while it plays, the buttons return to its header. The level-change tacho of the compressor, limiter and gate reads the module's output before the match, which would otherwise cancel the change it shows. The match pauses while a solo or listen mode plays (`SOLO` in `site/catalog.ts`: the stereo imager's mid and side outputs, the dynamic EQ's listen): such a mode plays one part of the signal at its own level on purpose, and the switch shows the pause. One tempo serves the page (`site/tempo.ts`): the bottom bar's Tempo knob, 100 BPM like the groove, sets the `bpm` of every card that has one, a card's own bpm knob moves it, and tape_stop's times offer note lengths at that tempo; VERIFIED by e2e/docs.ts (2026-12-06).

VERIFIED (`make e2e`, 2026-12-05): the sidechain compressor's render, without the match, changes the keys' level by -20.4, -14.5 and -0.4 dB at the 5th, 50th and 95th percentile of 10 ms blocks; the key card reads `keys.wav` as C major (8B), the tempo card the groove at 100.04 BPM. Switching the live noise card (brown) off and on five times, the largest second difference of the output within 0.11 s of a switch stays at 0.87 to 0.98 of the largest in the 0.2 s around it; a probe that set the fade to 10 µs reached 12.75 with the same switch schedule. The rendered compressor switched off offers the keys recording exactly, over the 0.1 s the check compares; matched, it measures -15.2 LUFS against the input's -16.0 (the compressor alone -9.5); the bar read 13.3 ms on the live compressor.

```mermaid
flowchart LR
  R["recording or microphone"] --> GI["graphInput rings"]
  GI --> W["processor.live: AudioWorklet"]
  K["knobs"] --> C["control ring"] --> W
  W --> LM["loudness_match: reference = the input"]
  R -. "reference, own rings" .-> LM
  LM --> GO["graphOutput"] --> X["on/off crossfade"]
  R -- "delayed by the ring chain's frames" --> X
  X --> M["master gain, guard, analyser, speakers"]
```

Why this design:

- The page loads the package through an import map onto a copy of `dist/` and `wasm/` (`docs/lib/`) instead of bundling it into the page's script. The package finds its worklet and Wasm files relative to `import.meta.url`, which a bundle would move; the copy is the published artifact itself.
- Each session (a live run or a played render) gets its own AudioContext, closed when it ends. VERIFIED: the package's AudioWorklet processors (`src/worklet.ts`) return true from every `process()` call, so a live node runs until its context closes; closing the context frees the Wasm instances and rings a session started, where a shared context would keep every node a visitor ever started.
- Every session ends in an overload guard, a WaveShaperNode that passes levels up to -0.9 dBFS unchanged and bends louder ones toward full scale. The volume reaches +6 dB and a demo can add a signal to itself, so the master can pass full scale, where the output would clip hard. VERIFIED: the delay line card's dry plus delayed groove peaks at 1.04, and `tests/site/guard.test.ts` checks the curve. A limiter was the alternative; it would add latency and change levels below full scale, which the guard leaves alone.
- Every sound plays at the page's rate. The resampler card converts its result back to 48 kHz with the module itself and plays that, instead of a buffer at the target rate: the browser would convert such a buffer up with its own interpolation, which lets the conversion's images through. Live, its overlapping chunks go into one ring that a `graphOutput` plays, so no chunk edge reaches the output. VERIFIED (`make e2e`, 2026-12-05): of 2 s of the card's output at 11.025 kHz, the power above 6.5 kHz fell from -51.5 dB of the total to -120.6 dB offline, and from -37.7 dB to -113.6 dB live.
- The on/off switch crossfades two running paths instead of reconnecting nodes: a reconnection swaps two signals between one sample and the next, which is the click the switch must avoid. The match stays in the live chain at 0 dB when off for the same reason: inserting it would mean rebuilding the chain while it plays.
- GitHub Pages sets no headers, and `SharedArrayBuffer` needs a cross-origin-isolated page. `docs/coi.js` registers itself as a service worker that adds COOP and COEP to the page's own responses and reloads the page once, or twice after a hard reload, which bypasses the worker. The page's own resources are same-origin; the search's downloads from Hugging Face and jsDelivr pass `require-corp` because both answer with CORS.
- The search (header field and ⌘K palette, `site/search.ts`) runs defuss-search in a Web Worker (`site/search-worker.ts`) over `docs/search.json`, one document per card and section that the build writes from the catalog (`site/search-docs.ts`). It answers with BM25 at once and with defuss-search's lexical-semantic-tiny strategy, BM25 fused with MoEdernColBERT 1.5M token vectors, once that model has loaded. Why tiny rather than the Winzling embedder: 2.28 MB against 28.81 MB of model, and a corpus this small keeps the token scan short. Why the documents are encoded in the browser rather than at build time: they take about a second there, and the build stays offline. VERIFIED (Playwright, Chromium, 2026-12-07): the model was ready 1.7 s after the palette opened with the model cached; "remove low rumble" ranked the equalizer first and "slow down like a tape" tape_stop, while "make my voice brighter" ranked chorus above the exciter, in line with defuss-search's own 40% R@1 for this model on natural-language queries over the defuss-shadcn docs.
- DOM work uses `df$`, the defuss-query on defuss-morph build that defuss-shadcn's `core.js` already holds; defuss-dom-router's README advises reusing it over loading a second engine. Routes are hash URLs (`#/`, `#/effects`, `#/effects/reverb`: the sections, a section, a card), which a static host serves without a rewrite rule.
- The cards are static HTML rather than rendered in the browser, so the shadcn knobs, envelopes and tachos enhance them on load like any page, and `tests/site/catalog.test.ts` checks that every export has a card with Live and Render and that every parameter a card shows has a control.

`make docs` rebuilds `docs/`. `make e2e` builds it again into `tmp/docs-build/` and fails when the committed `docs/` differs, so a commit cannot change a module without its page.

## Operations

`make setup` installs bun, node and wasi-sdk 34 through mise, the locked packages and Playwright's Chromium. `make test` compiles the modules and runs the tests, `make e2e` packs the tarball, installs it in a clean consumer, renders `input/e2e.wav` through every processor with Node into `output/*.wav`, compares live with offline in Chromium (`output/e2e-browser.json`) and detects the taps of `input/tap-example.wav`, the chord and key of `input/c-major.wav` and the tempo of a synthesized click track in both; then it serves `docs/` without isolation headers and runs every card offline and live in Chromium (`output/e2e-docs.json`). `make bench` and `make metrics` print speed, size and memory; `make bench` also writes the YIN A/B to `output/yin-ab-*.json` and the tap detector's evaluation to `output/tapping-eval-*.json`, timed against defuss-drum-machine's original when its built copy sits in `plans/defuss-drum-machine` (gitignored). `node scripts/tapping-reference.mjs <dir>` re-records the original's reference output under `tests/fixtures/analysis/tapping/`; the gate does not run it. `make oracle` re-records the Vital reference fixtures; it needs a native C++ compiler (`ORACLE_CXX`, `ORACLE_FLAGS` in `.env`). The one service is the docs site: `make start` runs `scripts/serve-docs.ts` detached, which serves `docs/` on 127.0.0.1 at `DOCS_PORT` (default 8484) as GitHub Pages does, without isolation headers, and logs one line per request to `var/log/`; `make stop` sends SIGTERM and it exits cleanly. It refuses a port in use with one error line. `e2e/docs.ts` serves through the same function.

Hosting live processing needs a secure, cross-origin-isolated page and serves `dist/worklet.js`, its chunk and `wasm/<group>/*.wasm` at their package-relative URLs. The modules are compiled from bytes, so the server's MIME type for `.wasm` does not matter.

## Security and privacy

The Wasm modules import nothing and each instance has its own memory, so a processor can read and write only its own buffers. Parameter values are validated at the TypeScript boundary and clamped again in C. The package fetches only its own worklet and Wasm files, sends no telemetry and keeps audio in the page or process that renders it. A tap profile holds band statistics and spectral templates of a room and of a person's taps, no audio; the caller decides where it is stored. Live mode requires `SharedArrayBuffer`, which browsers grant only to cross-origin-isolated pages. The docs site requests only its own files until a visitor opens the search, which then downloads the pinned MoEdernColBERT model from Hugging Face (checked against its SHA-256 hashes) and ONNX Runtime Web's WASM from jsDelivr; the queries never leave the browser, and `?models=off` turns the downloads off (VERIFIED: `make e2e` fails on any request to another origin, and runs the search with `?models=off`). It stores the light or dark choice and the BUFFER in `localStorage`, the service worker's reload count in `sessionStorage` and the search model in the browser's Cache API and IndexedDB, opens the microphone only when a visitor picks it and presses Live, and keeps all audio in the page. `vendor/vital/` and `tools/vital-oracle/` are not in the npm package; the oracle is a native program that runs only when a developer calls `make oracle` and writes only under `tests/fixtures/` and `tmp/`.
