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

Modules sit in groups by what they do, the same groups in every layer: `c/<group>/`, `wasm/<group>/`, `src/<group>/`, `tests/<group>/` and the export `defuss-audio-processors/<group>/<name>`. The groups are `filters`, `effects` and `analysis` now, and `modulators`, `producers` and `utilities` for the ports from Vital. Each group's `c/<group>/ARCH.md` says what the group means and documents its modules. Nothing lists the modules by hand except the package exports: the Makefile builds every `wasm/*/*.c`, and the runtime contract tests, `make bench`, `make metrics` and the e2e find the modules themselves. A grouped layer per layer beats one folder per module because the Makefile pattern rule, the npm `files` list and the TypeScript bundler each see one tree they already understand.

## Cores

A core is a plain struct and `static inline` functions in one header. It owns no memory: the delay and the plate carve their lines from a block the caller passes in, so glue code can embed cores by value, allocate once and keep every address fixed. The per-sample `tick` is what glue code composes. A block `process` copies the struct into a local, runs the loop and writes the state back, which lets the compiler keep the state in registers instead of reloading it after every output store. Mode switches sit outside the loops.

A shared runtime alternative, chaining compiled modules from JavaScript or describing graphs in a wiring language, would put a block boundary and a copy between every pair of processors and would rule out per-sample feedback across modules. Glue in C has neither cost. VERIFIED: `tests/glue.test.ts` compiles the README's example (saturation fused into an SVF loop) and its output equals the two processors run one after the other, bit for bit.

Parameters are set by id. Every core clamps its inputs and maps NaN to the lower bound, so a bad value can never poison recursive state; the TypeScript boundary rejects unknown names and non-finite values before they reach Wasm. VERIFIED: `tests/runtime.test.ts` checks for every parameter that values beyond the spec's range render the same samples as the range limit, and that the spec's defaults are the module's defaults.

### Quality

- **Filters.** The SVF uses Simper's linear trapezoidal form and the one-pole Zavalishin's topology-preserving transform. Both are bilinear transforms prewarped at the cutoff. VERIFIED: all eight SVF responses match the RBJ Audio EQ Cookbook biquads in magnitude and phase at 20 Hz to 20 kHz within 2e-4 of the complex response (observed about 1.5e-6, where a 0.1 dB gain error measures 1e-2); a 20 Hz lowpass at Q 10 stays within 0.01 dB. The state-variable form keeps that accuracy at low cutoffs and under per-sample modulation, where a direct-form biquad in float32 loses it. The SVF computes its coefficients in double; the one-pole uses float `tanf`, which costs 0.001 cents of accuracy and makes a per-sample modulated cutoff about 40% cheaper (`c/filters/onepole_filter.h`).
- **Saturation.** First-order antiderivative antialiasing (ADAA): the output is the mean of the curve between consecutive inputs, which costs one antiderivative per sample and half a sample of delay. VERIFIED: with a 4988 Hz tone at +18 dB drive, the aliases that fold below 4 kHz are 27 to 29 dB weaker than from the plain curve for all three shapes. The averaging also lowpasses: small signals pass through (1 + z⁻¹)/2, which at 48 kHz is −0.5 dB at 5 kHz, −2.0 dB at 10 kHz and −11.7 dB at 20 kHz (verified at 1 and 10 kHz). Oversampling would avoid that loss; it is not part of this processor.
- **Delay.** 4-point Hermite interpolation; a time change glides with a 50 ms one-pole, so the read position never jumps. VERIFIED: a whole-sample time delays exactly, a fractional time of 10.37 samples measures 10.37 at 1 kHz, and a jump from 0.1 to 0.2 s leaves no step larger than a tone played 3.1 times faster. A large jump does play backwards briefly: the glide's first step moves the read position by up to twice the sample rate.
- **Plate.** Dattorro's 1997 topology with his delay lengths and output taps, scaled to the sample rate. `decay` is the RT60: the tank gain per pass follows from the loop length. Each allpass rings on its own (at the paper's coefficient 0.70 for about 0.44 s), so every allpass coefficient is capped to decay within the requested time. VERIFIED (Schroeder integral, −5 to −35 dB, damping and bandwidth 20 kHz, no modulation, 48 kHz): settings of 0.1, 0.5, 1, 3 and 10 s measure 0.175, 0.56, 1.074, 3.10 and 9.73 s, and 1 s measures 1.086, 1.085, 1.024 and 1.002 s at 22.05, 44.1, 96 and 192 kHz. The residual excess comes from modes near the allpasses' group-delay peaks, which ring longer. Every line length comes from one function in both the memory sizing and the init, so init never carves more memory than it was given.

### Subnormal numbers

Wasm has no flush-to-zero mode, and subnormal arithmetic is far slower on x86. Every recursive state and every value written into a feedback line goes through `dap_flush`, which zeroes magnitudes below 1e-20 (−400 dBFS). VERIFIED: a plate tail with `decay` 0.2 s reaches exact zeros and never holds a subnormal value.

## Wasm modules

One module per processor, plus the FFT, compiled from `wasm/<group>/<name>.c` by the wasi-sdk clang that `mise.toml` pins, with musl's libm linked in. A module imports nothing: it cannot call out of its sandbox, and instantiating it needs no JavaScript glue. One instance is one processor. Its input and output buffers (256 frames per channel) and its state sit at addresses fixed at init, and memory grows only inside `dap_init`, so the engine's typed-array views stay valid for the instance's life.

VERIFIED: the modules are 5 to 34 KB, and `tests/runtime.test.ts` checks that each imports nothing; reading and compiling one took about 0.3 ms in V8 and JavaScriptCore, and up to 1.6 ms for the first module of a process (`make bench`). Their size keeps instantiation in a worklet constructor cheap; per-channel filters hold 64 KiB of memory per instance.

Delay lines use power-of-two lengths, so indexing is a mask instead of a compare and wrap. That trades memory for speed: a 2 s stereo delay at 48 kHz allocates 1,088 KiB where exact lengths would need about 750 KiB.

### Compiler decisions

| Decision | Evidence |
|---|---|
| `-O3 -msimd128 -fno-slp-vectorize` | VERIFIED: interleaved A/B in Node 26: the SLP vectorizer packed the SVF's scalar recurrence into 19 `f32x4` operations and rendered 4.9 ms against 3.4 to 3.7 ms without it (10 s of stereo). For the other modules the three builds differed by at most 8%, inside this host's run-to-run spread; SIMD stays enabled for loops that vectorize. |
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

Because the DSP processor computes the same samples in the same order as `render`, live and offline output agree exactly. VERIFIED (`make e2e`, Chromium 151): every processor the package exports (seven on 2026-12-04), fed 20,000 frames in 3,001-frame pieces with a parameter event at frame 7,777, produced output identical to its offline render, sample for sample, and so did the svf under a ramp of 2,501 control records. A graph source through `graphInput`, saturate, svf and `graphOutput` ran 1.5 s with no dropped frames and no underrun.

Chromium rejects an AudioWorkletNode with neither inputs nor outputs. VERIFIED: a DSP node with one unconnected input and no output runs every quantum, which the e2e relies on.

A ring hop between two processors adds at most one render quantum of latency, because the browser may run them in either order within a quantum; the prefill of `graphOutput` (256 frames by default) absorbs that.

The worklet copies each block from the input rings into Wasm memory and back out to the output rings. ringbuf.js owns the layout of its `SharedArrayBuffer`, so a module cannot process the ring storage in place, and ringbuf.js 0.4.0 copies element by element unless a block starts at index 0 of the ring. VERIFIED (Node 26, 256-frame blocks, stereo): one round of ring traffic, the producer's push, the worklet's pop and push and the consumer's pop, costs 2.4 ns per sample, against 1.8 ns for the onepole's processing and 3.1 ns for the svf's. At 48 kHz stereo that traffic takes about 0.2 ms of CPU per second of audio.

### Control

A control ring carries float64 records `[frame, code, value]`: frame −1 means the next processed sample, code is a parameter id or −1 for reset. A record is written whole or not at all, so the consumer only ever reads complete records. `Control.ramp` expands a ramp into stepped events on the producer side, starting from the value last set or passed at start, so the DSP cores only see sample-accurate steps; the filters are built to take such steps without instability. The default ring holds 4,096 records, a 2.7 s ramp at 48 kHz in 32-frame steps.

The worklet moves records into preallocated arrays (1,024 pending), so a quantum allocates nothing. Records beyond that room wait in the ring, and while any wait, the processor runs only up to the latest queued frame. A waiting record written in frame order therefore still lands on its sample; none is dropped.

## Pitch detection

`yin` is YIN (de Cheveigné and Kawahara, 2002) with its difference function computed by FFT. The FFT is PFFFT 1.3.2, vendored in `c/pffft/` so that it can be changed and tuned like the rest of the code. PFFFT is under the permissive FFTPACK v5 license, has a WebAssembly SIMD backend and does real transforms at every power of two from 32. FFTW would also handle arbitrary sizes, but it is GPL-2.0 or a paid license, which this MIT package cannot ship. `c/pffft/UPSTREAM.txt` lists the files taken and the three local changes; the one that matters is that a setup can live in caller-owned memory, because the module's bump allocator owns the heap and there is no `malloc`.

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

Modules ported from Vital (`vendor/vital/`, commit `636ca0e`, GPL-3.0-or-later) are rewritten as cores in this repository's style, not wrapped: Vital's processor graph, its 4-lane `poly_float` and JUCE stay out of the package. Each port names the Vital file it comes from and is tested against what the original computes.

```mermaid
flowchart LR
  V["vendor/vital<br/>original C++"] --> O["tools/vital-oracle<br/>native build, JUCE stand-in"]
  I["shared inputs<br/>impulse, noise, sweep, sine, burst, step"] --> O
  O --> F["tests/fixtures/&lt;group&gt;/&lt;module&gt;<br/>.f32 output + JSON provenance"]
  F --> S["scripts/fixture-stats.ts<br/>SHA-256, RMS, peak, DC, histogram, octave bands"]
  S --> T["tests/&lt;group&gt;/&lt;module&gt;.test.ts<br/>port vs recording"]
  P["c/&lt;group&gt;/&lt;module&gt;.h port"] --> T
```

`make oracle` compiles the original modules natively with an empty stand-in for JUCE, drives each one through named cases at 48 kHz and writes the output with its provenance: Vital commit and source files, compiler, architecture and flags, a hash of the recorder, parameters, events and the input used. `scripts/fixture-stats.ts` adds a SHA-256 and the statistics of every recorded input and output. The gate does not run the oracle; it reads the committed fixtures, so the tests need no C++ toolchain. VERIFIED: rerunning `make oracle` reproduced all 20 fixture files byte for byte on 2026-12-04. The oracle compiles with `-ffp-contract=off`, because a fused multiply-add rounds once where the Wasm port rounds twice. VERIFIED: with it, the `dc_filter` port equals Vital's output bit for bit on all three cases.

Vital spreads a parameter change across each `process()` call, so its output depends on the block size. VERIFIED: `ladder_filter.cpp` steps its coefficients by `1 / num_samples` per sample. Ports therefore update control parameters every 64 samples, counted from the start of the stream rather than per `process()` call, and the oracle drives the originals in 64-sample blocks with changes on those boundaries. The ports keep the split invariance that `tests/runtime.test.ts` checks, and their recordings stay comparable. A parameter event on a port takes effect at the next 64-sample boundary.

### Generators

A module without audio input (`inputs: 0`), such as an envelope or an oscillator, renders offline with `render({ frames })`. Live, the worklet makes one render quantum (128 frames) per callback for it instead of filling its output rings as far as they have room, so a generator follows the audio clock. VERIFIED: `tests/runtime.test.ts` renders a test-only generator with events and checks it rejects input.

## Operations

`make setup` installs bun, node and wasi-sdk 34 through mise, the locked packages and Playwright's Chromium. `make test` compiles the modules and runs the tests, `make e2e` packs the tarball, installs it in a clean consumer, renders `input/e2e.wav` through every processor with Node into `output/*.wav` and compares live with offline in Chromium (`output/e2e-browser.json`). `make bench` and `make metrics` print speed, size and memory; `make bench` also writes the YIN A/B to `output/yin-ab-*.json`. `make oracle` re-records the Vital reference fixtures; it needs a native C++ compiler (`ORACLE_CXX`, `ORACLE_FLAGS` in `.env`). There is no service to run.

Hosting live processing needs a secure, cross-origin-isolated page and serves `dist/worklet.js`, its chunk and `wasm/<group>/*.wasm` at their package-relative URLs. The modules are compiled from bytes, so the server's MIME type for `.wasm` does not matter.

## Security and privacy

The Wasm modules import nothing and each instance has its own memory, so a processor can read and write only its own buffers. Parameter values are validated at the TypeScript boundary and clamped again in C. The package fetches only its own worklet and Wasm files, sends no telemetry and keeps audio in the page or process that renders it. Live mode requires `SharedArrayBuffer`, which browsers grant only to cross-origin-isolated pages. `vendor/vital/` and `tools/vital-oracle/` are not in the npm package; the oracle is a native program that runs only when a developer calls `make oracle` and writes only under `tests/fixtures/` and `tmp/`.
