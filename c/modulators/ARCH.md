# Modulators

The modulators group holds generators of control signals: an envelope, two LFOs and a random value per note, ported from `vendor/vital/src/synthesis/modulators/`. A modulator has no audio input; it turns parameters and trigger events into a signal, which glue code can apply to another module's parameter or multiply into audio. Other Vital generators live where Vital keeps them: portamento_slope and legato_filter in [utilities](../utilities/ARCH.md), sample_source, which makes audio, in [producers](../producers/ARCH.md).

## Modules

The four modules are Vital ports; two headers are private helpers without a Wasm module. Each header is the module's main documentation. Parameter names, ranges and defaults are in each spec, `src/modulators/<module>.ts`.

| Module | Job | Origin | Outputs |
|---|---|---|---|
| [envelope](envelope.h) | DAHDSR envelope with curved stages and a 50 ms kill fade | Vital `envelope.cpp` | generator, 1 out in [0, 1] |
| [synth_lfo](synth_lfo.h) | Plays one of Vital's six default shapes or a drawn one, in six trigger modes, with fade, delay, smoothing and a stereo phase offset | Vital `synth_lfo.cpp` | generator, 2 out (left, right) in [0, 1] |
| [random_lfo](random_lfo.h) | A new random value per cycle, joined by perlin noise, sample and hold, a half sine, or a Lorenz attractor | Vital `random_lfo.cpp` | generator, 2 out (left, right) in [0, 1], the Lorenz style only approximately |
| [trigger_random](trigger_random.h) | A uniform random value per note-on, held until the next | Vital `trigger_random.cpp` | generator, 1 out in [0, 1] |
| [line_generator.h](line_generator.h) | The shape of an LFO: up to 100 points joined by curves, rendered into a 2,048-value table | Vital `src/common/line_generator.cpp` | private helper of synth_lfo |
| [tempo_chooser.h](tempo_chooser.h) | The rate of an LFO: Hz, a tempo-synced note value (straight, dotted, triplet) or the frequency of a MIDI note | Vital `framework/operators.cpp`, `TempoChooser` | private helper of both LFOs |

The diagram shows the helpers each modulator includes:

```mermaid
flowchart LR
  TC["tempo_chooser.h<br/>rate"] --> SL["synth_lfo"]
  LG["line_generator.h<br/>shape table"] --> SL
  TC --> RL["random_lfo"]
  RG["c/vital/random_generator.h<br/>mt19937"] --> RL
  RG --> TR["trigger_random"]
  FU["c/vital/futils.h<br/>exp2, powerScale"] --> EN["envelope"]
  FU --> LG
  FU --> RL
```

## Verification

Each module is compared with Vital's output recorded by the oracle (see [Ports from Vital](../../ARCH.md#ports-from-vital)) and checked against what it should do. The only nonzero tolerances, those of synth_lfo's smooth shapes, come from libm: the shapes ease through `sinf`, where musl in Wasm and Apple's libm in the oracle differ by 1 ULP.

VERIFIED by the test files named in the table:

| Module | Against Vital's recordings | Job check | Test |
|---|---|---|---|
| envelope | 5 cases, bit for bit: every stage with linear and curved powers, retriggers and kills at any sample, parameter changes | a linear 10 ms attack reaches 1 on sample 480; each linear stage within 2e-6 of its line; a curved stage within 5e-6 of (e^(p x) - 1) / (e^p - 1); a kill reaches 0 after 2,400 samples | `tests/modulators/envelope.test.ts` |
| synth_lfo | 8 of 10 cases bit for bit; the smooth shapes within 2.5e-7 (1.19e-7 and 5.96e-8, libm) | a 100 Hz triangle follows its ideal phase within 1.5e-3 for one second; a 1/4 note at 120 bpm is 2 Hz, dotted 4/3 Hz, triplet 3 Hz, keytracked note 69 is 440 Hz; a triangle drawn as three points equals the preset | `tests/modulators/synth_lfo.test.ts` |
| random_lfo | 6 cases, bit for bit: four styles, mono and stereo, note-ons, tempo and keytrack rates, clock sync | perlin, sample and hold and half-sine stay in [0, 1] over 10 s; sample and hold at 100 Hz changes 100 times a second | `tests/modulators/random_lfo.test.ts` |
| trigger_random | seeds 0 and 42 over 1,024 blocks each, bit for bit | 1,000 note-ons give 1,000 distinct values in [0, 1) with mean 0.5 within 0.03 and variance 1/12 within 0.01 | `tests/modulators/trigger_random.test.ts` |

VERIFIED (tempo_chooser.h, line_generator.h): the helpers are covered through their users. The `tempo` case of synth_lfo's recordings runs Vital's own TempoChooser in all five rate modes, and the `shapes` and `custom` cases cover line_generator.h.

## Shared decisions

### Generators

A modulator declares no inputs and a fixed output count in its spec. Offline it renders with `render({ frames })`; live, the worklet makes one render quantum per callback for it, so it follows the audio clock (root [ARCH.md](../../ARCH.md#generators)). VERIFIED (`make e2e`, Chromium 151, 2026-12-04): all four render live exactly as offline.

Vital runs an LFO at control rate, one value per `process()` call, unless it modulates an audio-rate destination, and runs an envelope either way. The ports are Vital's audio-rate paths, one value per sample, because per-sample output is what this library's modules produce; a control-rate signal is that value held per block. random_lfo's perlin and half-sine styles are computed once per block and ramp linearly across it, as Vital's are; trigger_random's value changes only at block boundaries.

### Triggers are parameter events

Vital's modulators take a voice trigger, an input carrying a voice-event code at a sample offset. Here the trigger is a parameter, and each event on it is one trigger: an event of 0.5 or more on `gate` or `noteOn` is a note-on, an event below 0.5 on `gate` a note-off, and an event of 0.5 or more on envelope's `kill` a voice steal. The engine applies events on their exact sample; what a module does with that sample differs:

| Module | A trigger acts | Why |
|---|---|---|
| envelope | on the event's own sample | Vital's audio-rate envelope splits its block at the trigger's sample offset, so the port keeps Vital's sections open sample by sample and closes one when a trigger lands. VERIFIED (`tests/modulators/envelope.test.ts`): after a gate at frame 1000 with a 10 ms attack, frame 1000 is 0 and frame 1001 is 1/480. |
| synth_lfo, random_lfo, trigger_random | at the next 64-sample boundary counted from the stream start | Vital resets an LFO at the start of the `process()` call that carries the trigger; acting on the event's sample would mean recomputing that call from its start after its first samples were already out. At the boundary every sample is Vital's for a trigger at offset 0. VERIFIED (`tests/modulators/synth_lfo.test.ts`): a gate event at frame 1000 restarts the cycle at 1024. |

Several triggers before one boundary act once: the last gate event wins in synth_lfo, and trigger_random draws once.

### Seeds

Vital seeds each random generator from a process-wide counter in construction order, so a module's sequence depends on how many generators Vital built before it. random_lfo and trigger_random take an integer `seed` instead, up to 2^24 - 1 so that every seed is exact as a float; seed 0 is the first generator Vital builds. A seed event restarts the sequence at the next boundary, and a reset restarts it from the current seed. The generator is a hand-written mt19937 with libc++'s float distribution, described in [c/vital/](../vital/ARCH.md). VERIFIED (`tests/modulators/random_lfo.test.ts`): after a seed event and a note-on, random_lfo plays what a fresh instance with that seed plays.

random_lfo keeps Vital's lane layout in its draws: Vital fills two voices of two channels per draw, and the port draws the second voice's values too and discards them, so its sequence stays Vital's. Drawing only the first voice would be cheaper but would change every value.

### Rate and shape

Both LFOs get their rate from tempo_chooser.h once per 64-sample block: Hz, a tempo-synced note value at `bpm`, where Vital's beats are quarter notes, or the frequency of a MIDI note (keytrack). synth_lfo reads its shape from the 2,048-value table of line_generator.h with Catmull-Rom interpolation. A drawn shape arrives as parameter events: each event sets one coordinate of the point that `customIndex` selects, and `customShape()` in `src/modulators/synth_lfo.ts` builds those events. One indexed point beats a parameter per coordinate, which would need 300 parameters for Vital's 100 points.

## Vital's behavior kept, and deviations

VERIFIED (the headers named in the table, with the tests they cite):

| Module | Kept from Vital | Deviation |
|---|---|---|
| [envelope](envelope.h) | the attack ends on its sample, but delay and hold end only at a block's end (up to 63 samples late, 1.3 ms at 48 kHz), and the release turns into the kill stage at a block's end | times, sustain, powers and triggers are parameters |
| [synth_lfo](synth_lfo.h) | one gate per block, the last one before the boundary | the sync mode follows the module's own sample clock where Vital follows the host's song position; Vital's amplitude and note-count inputs, which do not change its output value, and its phase and frequency outputs are not ported |
| [random_lfo](random_lfo.h) | sample and hold steps on sample 1 or 2 of the block whose phase wraps, not at the wrap; with clock sync the first block stays 0; the Lorenz style is not bounded (it reached 1.002) | the seed is a parameter |
| [trigger_random](trigger_random.h) | one draw per block, however many note-ons arrived | one voice, one draw per note-on |
| [line_generator.h](line_generator.h) | the mono `powerScale`, with its 0.01 threshold | Vital's JSON state, point editing and looping branch are left out; Vital's LFOs turn looping off |
