# defuss-audio-processors

Single-purpose audio processors written in C and compiled to WebAssembly. Each processor does one job: a filter filters, a reverb makes a tail, a pitch detector measures, and mixing, feedback or dry/wet balance stay in your own glue code. Every processor has an offline export that renders arrays in browsers, Node and Bun, and a live export that runs it in an AudioWorklet whose audio and control move through [ringbuf.js](https://github.com/padenot/ringbuf.js) rings.

| Export | Job | Parameters | Channels |
|---|---|---|---|
| `defuss-audio-processors/filters/onepole_filter` | First-order lowpass or highpass, 6 dB per octave | `mode` (lowpass, highpass), `cutoff` Hz | one per input |
| `defuss-audio-processors/filters/dc_filter` | DC blocker ported from Vital: fixed highpass, one-second time constant | none | one per input |
| `defuss-audio-processors/filters/trapezoidal_svf` | Second-order state-variable filter with the eight RBJ cookbook responses | `mode` (lowpass, highpass, bandpass, notch, allpass, bell, lowshelf, highshelf), `cutoff` Hz, `q`, `gain` dB | one per input |
| `defuss-audio-processors/effects/adaa_saturate` | Antialiased waveshaper | `shape` (tanh, hard, cubic), `drive` dB | one per input |
| `defuss-audio-processors/effects/delay_line` | Fractional delay line | `time` s; capacity `maxTime` s | one per input |
| `defuss-audio-processors/effects/plate` | Dattorro plate reverb, wet signal only | `predelay` s, `decay` (RT60) s, `damping` Hz, `bandwidth` Hz, `modDepth` ms, `modRate` Hz; capacity `maxPredelay` s | 1 in, 2 out |
| `defuss-audio-processors/analysis/yin` | YIN pitch detector | `fmin` Hz, `fmax` Hz, `threshold`, `hop` s; capacity `window` s | 1 in, 2 out (Hz, confidence) |

`defuss-audio-processors/analysis/fft` is not a processor: it exposes the real FFT that the pitch detector uses.

Modules are grouped by what they do: `filters`, `effects` and `analysis`, with `modulators`, `producers` and `utilities` for the Vital ports to come. Each group's `c/<group>/ARCH.md` explains its modules.

Each processor's `spec.params` lists every parameter with its default, range and unit. The Wasm module clamps values to those ranges, and frequencies also to 0.49 × the sample rate. Enumerated parameters take the index of their value name.

## Install

```sh
bun add defuss-audio-processors
```

## Offline rendering

`render` returns one `Float32Array` per output channel. Events change a parameter at an exact frame.

```ts
import { trapezoidalSvf } from 'defuss-audio-processors/filters/trapezoidal_svf';
import { plate } from 'defuss-audio-processors/effects/plate';

const [left, right] = await trapezoidalSvf.render({
  sampleRate: 48000,
  input: [inLeft, inRight],
  params: { mode: 0, cutoff: 800, q: 2 },
  events: [{ frame: 24000, param: 'cutoff', value: 4000 }],
});
const wet = await plate.render({ sampleRate: 48000, input: [left], params: { decay: 2.5 }, tail: 3 });
```

`ramp(param, from, to, startFrame, frames, step)` builds the events of a linear parameter ramp, one step every `step` frames (default 32). For streaming or custom loops, `createEngine(spec, await processor.load(), sampleRate, channels)` returns the `Engine` that `render` uses: fill `engine.inputs`, call `engine.process(frames)` with at most `engine.block` frames, read `engine.outputs`.

### Pitch detection

`yin` writes two output channels: the frequency in Hz and a confidence between 0 and 1. Every `hop` seconds it analyzes the last `window` seconds (rounded up to a power of two of samples), and both outputs hold that result until the next analysis. The sample at which an analysis runs already carries its result. The frequency is 0 Hz for a silent window; otherwise it is the best estimate even when the confidence is low, so gate it on the confidence.

```ts
import { yin } from 'defuss-audio-processors/analysis/yin';

const [hz, confidence] = await yin.render({
  sampleRate: 48000,
  input: [voice],
  params: { fmin: 80, fmax: 1000, hop: 0.01 },
  capacity: 0.04, // window: 1,920 samples, rounded up to 2,048
});
```

The window limits the lowest pitch. A window of n samples searches lags up to n / 2, so the lowest pitch it can find is 2 × sampleRate / n (47 Hz for 2,048 samples at 48 kHz), and an `fmin` below that acts as that bound.

### FFT

`create(size)` returns a real FFT of one size in its own Wasm instance. Fill `time`, call `forward()`, read `spectrum`; `inverse()` goes back. Sizes are multiples of 32 whose other prime factors are 2, 3 and 5. Transforms are unscaled, as in PFFFT: `inverse(forward(x))` is `size × x`.

```ts
import { create } from 'defuss-audio-processors/analysis/fft';

const fft = await create(1024);
fft.time.set(block);
const spectrum = fft.forward(); // [0] DC, [1] Nyquist, then re, im of bins 1 to 511
```

## Live processing

Live use needs a cross-origin-isolated page (`Cross-Origin-Opener-Policy: same-origin`, `Cross-Origin-Embedder-Policy: require-corp`), because the rings are `SharedArrayBuffer`s.

`live` starts a processor on the audio thread. It reads its input rings and writes its output rings; any thread may feed or drain them with ringbuf.js (`RingBuffer` is re-exported). Passing one processor's `output` as the next one's `input` chains them without a trip through the audio graph.

```ts
import { graphInput, graphOutput } from 'defuss-audio-processors';
import { adaaSaturate } from 'defuss-audio-processors/effects/adaa_saturate';
import { trapezoidalSvf } from 'defuss-audio-processors/filters/trapezoidal_svf';

const context = new AudioContext();
const source = await graphInput(context, { channels: 2 });                 // graph → rings
const drive = await adaaSaturate.live(context, { input: source.rings, params: { drive: 12 } });
const tone = await trapezoidalSvf.live(context, { input: drive.output, params: { cutoff: 3000 } });
const sink = await graphOutput(context, { rings: tone.output });           // rings → graph
someSourceNode.connect(source.node);
sink.node.connect(context.destination);

tone.control.ramp('cutoff', 800, context.sampleRate);  // to 800 Hz over one second in 32-frame steps
tone.control.set('q', 4);                              // at the next processed sample
tone.control.reset();                                  // clear the filter memory
```

`control.set(name, value, frame)` takes an absolute frame of the processor's input stream, and `control.position` reports how many frames the processor has consumed. Setters return `false` when the control ring is full. `graphOutput` starts playing once `prefill` frames are queued (default 256) and counts in `lost` the frames of silence it plays for lack of data; `graphInput` counts in `lost` the frames it drops because its rings are full.

## C cores for glue code

The DSP lives in header-only C under `c/` in the published package. Each core is a struct plus `static inline` functions: `init(state, sample_rate)`, `set(state, param, value)`, `reset(state)`, a per-sample `tick` and a block `process`. Cores allocate nothing (the delay and the plate take caller-owned memory), so glue code embeds them by value and the compiler fuses their ticks into one loop:

```c
#include "c/filters/trapezoidal_svf.h"
#include "c/effects/adaa_saturate.h"

typedef struct { dap_trapezoidal_svf tone; dap_adaa_saturate drive; } channel_strip;

static void strip_process(channel_strip *s, const float *in, float *out, uint32_t n) {
  for (uint32_t i = 0; i < n; i++) out[i] = dap_trapezoidal_svf_tick(&s->tone, dap_adaa_saturate_tick_tanh(&s->drive, in[i]));
}
```

`wasm/abi.h` turns such a module into a Wasm processor that this package's `Engine` and worklet can drive; `wasm/effects/plate.c` shows a module with fixed I/O. `c/analysis/fft.h` and `c/analysis/yin.h` use the vendored PFFFT, so a build that includes them also compiles `c/pffft/pffft.c`.

## Build from source

```sh
make setup   # mise tools (bun, node, wasi-sdk 34), locked packages, Chromium for the e2e
make test    # compile the Wasm modules, run the DSP and runtime tests
make e2e     # pack, install in a clean consumer, render input/e2e.wav, compare live with offline in Chromium
make bench   # offline render speed and YIN's FFT vs direct A/B under Node and Bun → output/bench-*.json, output/yin-ab-*.json
make metrics # Wasm size and per-instance memory of each module
make oracle  # rebuild Vital's original modules natively and re-record tests/fixtures/ (not needed for the tests)
```

## Measurements

VERIFIED: `make bench` on an Apple M5 Max (Node 26.13.1, 2026-12-04) rendered 20 s of stereo noise at 48 kHz at these speeds, best of five, including the copies into and out of Wasm memory. Reading and compiling one module took 0.3 to 0.9 ms.

| Processor | Times realtime | ns per sample |
|---|---|---|
| onepole_filter | 3,817 | 2.7 |
| trapezoidal_svf (bell) | 2,883 | 3.6 |
| adaa_saturate, tanh | 1,107 | 9.4 |
| adaa_saturate, cubic | 2,102 | 5.0 |
| delay_line | 3,770 | 2.8 |
| plate (mono in, stereo out, per input sample) | 1,607 | 13.0 |
| yin (window 2,048, hop 10 ms, per input sample) | 1,681 | 12.4 |

VERIFIED: `make metrics`: a stereo instance at 48 kHz holds 64 KiB of Wasm memory for onepole_filter, trapezoidal_svf and adaa_saturate, 1,088 KiB for delay_line with 2 s capacity, 384 KiB for the plate with 0.5 s of predelay capacity and 128 KiB for yin with its default window. The Wasm files are 5 to 34 KB.

VERIFIED: one YIN analysis takes 1.4 to 1.6 µs (p50) for a 512-sample window and 9.2 to 12.4 µs for 4,096 samples, with lags up to half the window (`make bench`, Node 26.13.1, 2026-12-04). [ARCH.md](ARCH.md#pitch-detection) has the full table against a direct SIMD loop.

[ARCH.md](ARCH.md) covers the design, the quality measurements and the toolchain decisions.

## License

GPL-3.0-or-later, because modules are ported from Vital's GPL-3.0-or-later sources (`vendor/vital/`, Copyright 2013-2019 Matt Tytel). The bundled ringbuf.js is MPL-2.0 and the vendored PFFFT (`c/pffft/`, compiled into the analysis modules) is under the FFTPACK v5 license; see [THIRD_PARTY.txt](THIRD_PARTY.txt). This package is not affiliated with Vital Audio.
