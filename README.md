# defuss-audio-processors

Single-purpose audio processors written in C and compiled to WebAssembly. Each processor does one job: a filter filters, a reverb makes a tail, and mixing, feedback or dry/wet balance stay in your own glue code. Every processor has an offline export that renders arrays in browsers, Node and Bun, and a live export that runs it in an AudioWorklet whose audio and control move through [ringbuf.js](https://github.com/padenot/ringbuf.js) rings.

| Export | Job | Parameters | Channels |
|---|---|---|---|
| `defuss-audio-processors/onepole` | First-order lowpass or highpass, 6 dB per octave | `mode` (lowpass, highpass), `cutoff` Hz | one per input |
| `defuss-audio-processors/svf` | Second-order state-variable filter with the eight RBJ cookbook responses | `mode` (lowpass, highpass, bandpass, notch, allpass, bell, lowshelf, highshelf), `cutoff` Hz, `q`, `gain` dB | one per input |
| `defuss-audio-processors/saturate` | Antialiased waveshaper | `shape` (tanh, hard, cubic), `drive` dB | one per input |
| `defuss-audio-processors/delay` | Fractional delay line | `time` s; capacity `maxTime` s | one per input |
| `defuss-audio-processors/plate` | Dattorro plate reverb, wet signal only | `predelay` s, `decay` (RT60) s, `damping` Hz, `bandwidth` Hz, `modDepth` ms, `modRate` Hz; capacity `maxPredelay` s | 1 in, 2 out |

Each processor's `spec.params` lists every parameter with its default, range and unit. The Wasm module clamps values to those ranges, and frequencies also to 0.49 × the sample rate. Enumerated parameters take the index of their value name.

## Install

```sh
bun add defuss-audio-processors
```

## Offline rendering

`render` returns one `Float32Array` per output channel. Events change a parameter at an exact frame.

```ts
import { svf } from 'defuss-audio-processors/svf';
import { plate } from 'defuss-audio-processors/plate';

const [left, right] = await svf.render({
  sampleRate: 48000,
  input: [inLeft, inRight],
  params: { mode: 0, cutoff: 800, q: 2 },
  events: [{ frame: 24000, param: 'cutoff', value: 4000 }],
});
const wet = await plate.render({ sampleRate: 48000, input: [left], params: { decay: 2.5 }, tail: 3 });
```

`ramp(param, from, to, startFrame, frames, step)` builds the events of a linear parameter ramp, one step every `step` frames (default 32). For streaming or custom loops, `createEngine(spec, await processor.load(), sampleRate, channels)` returns the `Engine` that `render` uses: fill `engine.inputs`, call `engine.process(frames)` with at most `engine.block` frames, read `engine.outputs`.

## Live processing

Live use needs a cross-origin-isolated page (`Cross-Origin-Opener-Policy: same-origin`, `Cross-Origin-Embedder-Policy: require-corp`), because the rings are `SharedArrayBuffer`s.

`live` starts a processor on the audio thread. It reads its input rings and writes its output rings; any thread may feed or drain them with ringbuf.js (`RingBuffer` is re-exported). Passing one processor's `output` as the next one's `input` chains them without a trip through the audio graph.

```ts
import { graphInput, graphOutput } from 'defuss-audio-processors';
import { saturate } from 'defuss-audio-processors/saturate';
import { svf } from 'defuss-audio-processors/svf';

const context = new AudioContext();
const source = await graphInput(context, { channels: 2 });                 // graph → rings
const drive = await saturate.live(context, { input: source.rings, params: { drive: 12 } });
const tone = await svf.live(context, { input: drive.output, params: { cutoff: 3000 } });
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
#include "c/svf.h"
#include "c/saturate.h"

typedef struct { dap_svf tone; dap_saturate drive; } channel_strip;

static void strip_process(channel_strip *s, const float *in, float *out, uint32_t n) {
  for (uint32_t i = 0; i < n; i++) out[i] = dap_svf_tick(&s->tone, dap_saturate_tick_tanh(&s->drive, in[i]));
}
```

`wasm/abi.h` turns such a module into a Wasm processor that this package's `Engine` and worklet can drive; `wasm/plate.c` shows a module with fixed I/O.

## Build from source

```sh
make setup   # mise tools (bun, node, wasi-sdk 34), locked packages, Chromium for the e2e
make test    # compile the Wasm modules, run the DSP and runtime tests
make e2e     # pack, install in a clean consumer, render input/e2e.wav, compare live with offline in Chromium
make bench   # offline render speed under Node and Bun → output/bench-*.json
make metrics # Wasm size and per-instance memory of each module
```

## Measurements

VERIFIED: `make bench` on an Apple M5 Max (Node 26.13.1, 2026-12-04) rendered 20 s of stereo noise at 48 kHz at these speeds, best of five, including the copies into and out of Wasm memory. Reading and compiling one module took 0.3 to 0.9 ms.

| Processor | Times realtime | ns per sample |
|---|---|---|
| onepole | 3,817 | 2.7 |
| svf (bell) | 2,883 | 3.6 |
| saturate, tanh | 1,107 | 9.4 |
| saturate, cubic | 2,102 | 5.0 |
| delay | 3,770 | 2.8 |
| plate (mono in, stereo out, per input sample) | 1,607 | 13.0 |

VERIFIED: `make metrics`: a stereo instance at 48 kHz holds 64 KiB of Wasm memory for onepole, svf and saturate, 1,088 KiB for the delay with 2 s capacity and 384 KiB for the plate with 0.5 s of predelay capacity. The Wasm files are 5 to 24 KB.

[ARCH.md](ARCH.md) covers the design, the quality measurements and the toolchain decisions.

## License

MIT. The bundled ringbuf.js is MPL-2.0; see [THIRD_PARTY.txt](THIRD_PARTY.txt).
