# Architecture

Each processor is three layers: a header-only C core that does the DSP, a Wasm module that wraps one core instance with fixed buffers, and a TypeScript engine that drives that module, either from an offline loop or from an AudioWorklet between ringbuf.js rings.

```mermaid
flowchart LR
  C["c/*.h: header-only cores<br/>struct + init, set, reset, tick, process"] --> W["wasm/*.c + abi.h<br/>one instance, fixed I/O buffers"]
  C --> G["your glue code<br/>cores fused in one C loop"]
  W --> E["src/engine.ts<br/>sample-accurate events"]
  E --> O["render: arrays in, arrays out"]
  E --> L["AudioWorklet processor<br/>rings in, rings out"]
```

## Cores

A core is a plain struct and `static inline` functions in one header. It owns no memory: the delay and the plate carve their lines from a block the caller passes in, so glue code can embed cores by value, allocate once and keep every address fixed. The per-sample `tick` is what glue code composes. A block `process` copies the struct into a local, runs the loop and writes the state back, which lets the compiler keep the state in registers instead of reloading it after every output store. Mode switches sit outside the loops.

A shared runtime alternative, chaining compiled modules from JavaScript or describing graphs in a wiring language, would put a block boundary and a copy between every pair of processors and would rule out per-sample feedback across modules. Glue in C has neither cost. VERIFIED: `tests/glue.test.ts` compiles the README's example (saturation fused into an SVF loop) and its output equals the two processors run one after the other, bit for bit.

Parameters are set by id. Every core clamps its inputs and maps NaN to the lower bound, so a bad value can never poison recursive state; the TypeScript boundary rejects unknown names and non-finite values before they reach Wasm. VERIFIED: `tests/runtime.test.ts` checks for every parameter that values beyond the spec's range render the same samples as the range limit, and that the spec's defaults are the module's defaults.

### Quality

- **Filters.** The SVF uses Simper's linear trapezoidal form and the one-pole Zavalishin's topology-preserving transform. Both are bilinear transforms prewarped at the cutoff. VERIFIED: all eight SVF responses match the RBJ Audio EQ Cookbook biquads in magnitude and phase at 20 Hz to 20 kHz within 2e-4 of the complex response (observed about 1.5e-6, where a 0.1 dB gain error measures 1e-2); a 20 Hz lowpass at Q 10 stays within 0.01 dB. The state-variable form keeps that accuracy at low cutoffs and under per-sample modulation, where a direct-form biquad in float32 loses it. Coefficients are computed in double.
- **Saturation.** First-order antiderivative antialiasing (ADAA): the output is the mean of the curve between consecutive inputs, which costs one antiderivative per sample and half a sample of delay. VERIFIED: with a 4988 Hz tone at +18 dB drive, the aliases that fold below 4 kHz are 27 to 29 dB weaker than from the plain curve for all three shapes. The averaging also lowpasses: small signals pass through (1 + z⁻¹)/2, which at 48 kHz is −0.5 dB at 5 kHz, −2.0 dB at 10 kHz and −11.7 dB at 20 kHz (verified at 1 and 10 kHz). Oversampling would avoid that loss; it is not part of this processor.
- **Delay.** 4-point Hermite interpolation; a time change glides with a 50 ms one-pole, so the read position never jumps. VERIFIED: a whole-sample time delays exactly, a fractional time of 10.37 samples measures 10.37 at 1 kHz, and a jump from 0.1 to 0.2 s leaves no step larger than a tone played 3.1 times faster. A large jump does play backwards briefly: the glide's first step moves the read position by up to twice the sample rate.
- **Plate.** Dattorro's 1997 topology with his delay lengths and output taps, scaled to the sample rate. `decay` is the RT60: the tank gain per pass follows from the loop length. Each allpass rings on its own (at the paper's coefficient 0.70 for about 0.44 s), so every allpass coefficient is capped to decay within the requested time. VERIFIED (Schroeder integral, −5 to −35 dB, damping and bandwidth 20 kHz, no modulation, 48 kHz): settings of 0.1, 0.5, 1, 3 and 10 s measure 0.175, 0.56, 1.074, 3.10 and 9.73 s, and 1 s measures 1.086, 1.085, 1.024 and 1.002 s at 22.05, 44.1, 96 and 192 kHz. The residual excess comes from modes near the allpasses' group-delay peaks, which ring longer. Every line length comes from one function in both the memory sizing and the init, so init never carves more memory than it was given.

### Subnormal numbers

Wasm has no flush-to-zero mode, and subnormal arithmetic is far slower on x86. Every recursive state and every value written into a feedback line goes through `dap_flush`, which zeroes magnitudes below 1e-20 (−400 dBFS). VERIFIED: a plate tail with `decay` 0.2 s reaches exact zeros and never holds a subnormal value.

## Wasm modules

One module per processor, compiled from `wasm/<name>.c` by the wasi-sdk clang that `mise.toml` pins, with musl's libm linked in. A module imports nothing: it cannot call out of its sandbox, and instantiating it needs no JavaScript glue. One instance is one processor. Its input and output buffers (256 frames per channel) and its state sit at addresses fixed at init, and memory grows only inside `dap_init`, so the engine's typed-array views stay valid for the instance's life.

VERIFIED: the modules are 5 to 24 KB; reading and compiling one took about 0.3 ms in V8 and JavaScriptCore, and up to 1.6 ms for the first module of a process (`make bench`). Their size keeps instantiation in a worklet constructor cheap; per-channel filters hold 64 KiB of memory per instance.

Delay lines use power-of-two lengths, so indexing is a mask instead of a compare and wrap. That trades memory for speed: a 2 s stereo delay at 48 kHz allocates 1,088 KiB where exact lengths would need about 750 KiB.

### Compiler decisions

| Decision | Evidence |
|---|---|
| `-O3 -msimd128 -fno-slp-vectorize` | VERIFIED: interleaved A/B in Node 26: the SLP vectorizer packed the SVF's scalar recurrence into 19 `f32x4` operations and rendered 4.9 ms against 3.4 to 3.7 ms without it (10 s of stereo). For the other modules the three builds differed by at most 8%, inside this host's run-to-run spread; SIMD stays enabled for loops that vectorize. |
| 256-frame blocks | VERIFIED: 1,024-frame blocks rendered within 6% of 256 in the same A/B, inside the run-to-run spread; smaller blocks keep each instance's buffers small. |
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

Because the DSP processor computes the same samples in the same order as `render`, live and offline output agree exactly. VERIFIED (`make e2e`, Chromium 151): each of the five processors, fed 20,000 frames in 3,001-frame pieces with a parameter event at frame 7,777, produced output identical to its offline render, sample for sample, and so did the svf under a ramp of 2,501 control records. A graph source through `graphInput`, saturate, svf and `graphOutput` ran 1.5 s with no dropped frames and no underrun.

Chromium rejects an AudioWorkletNode with neither inputs nor outputs. VERIFIED: a DSP node with one unconnected input and no output runs every quantum, which the e2e relies on.

A ring hop between two processors adds at most one render quantum of latency, because the browser may run them in either order within a quantum; the prefill of `graphOutput` (256 frames by default) absorbs that.

The worklet copies each block from the input rings into Wasm memory and back out to the output rings. ringbuf.js owns the layout of its `SharedArrayBuffer`, so a module cannot process the ring storage in place, and ringbuf.js 0.4.0 copies element by element unless a block starts at index 0 of the ring. VERIFIED (Node 26, 256-frame blocks, stereo): one round of ring traffic, the producer's push, the worklet's pop and push and the consumer's pop, costs 2.4 ns per sample, against 1.8 ns for the onepole's processing and 3.1 ns for the svf's. At 48 kHz stereo that traffic takes about 0.2 ms of CPU per second of audio.

### Control

A control ring carries float64 records `[frame, code, value]`: frame −1 means the next processed sample, code is a parameter id or −1 for reset. A record is written whole or not at all, so the consumer only ever reads complete records. `Control.ramp` expands a ramp into stepped events on the producer side, starting from the value last set or passed at start, so the DSP cores only see sample-accurate steps; the filters are built to take such steps without instability. The default ring holds 4,096 records, a 2.7 s ramp at 48 kHz in 32-frame steps.

The worklet moves records into preallocated arrays (1,024 pending), so a quantum allocates nothing. Records beyond that room wait in the ring, and while any wait, the processor runs only up to the latest queued frame. A waiting record written in frame order therefore still lands on its sample; none is dropped.

## Operations

`make setup` installs bun, node and wasi-sdk 34 through mise, the locked packages and Playwright's Chromium. `make test` compiles the modules and runs the tests, `make e2e` packs the tarball, installs it in a clean consumer, renders `input/e2e.wav` through every processor with Node into `output/*.wav` and compares live with offline in Chromium (`output/e2e-browser.json`). `make bench` and `make metrics` print speed, size and memory. There is no service to run.

Hosting live processing needs a secure, cross-origin-isolated page and serves `dist/worklet.js`, its chunk and `wasm/*.wasm` at their package-relative URLs. The modules are compiled from bytes, so the server's MIME type for `.wasm` does not matter.

## Security and privacy

The Wasm modules import nothing and each instance has its own memory, so a processor can read and write only its own buffers. Parameter values are validated at the TypeScript boundary and clamped again in C. The package fetches only its own worklet and Wasm files, sends no telemetry and keeps audio in the page or process that renders it. Live mode requires `SharedArrayBuffer`, which browsers grant only to cross-origin-isolated pages.
