# Modulators

The modulators group holds sources of control signals: an envelope, two LFOs and a random value per note, ported from `vendor/vital/src/synthesis/modulators/`, this library's trance gate (step_gate), envelope follower and interpolator, which glides to each new value for automation. A modulator turns parameters and trigger events into a signal, which glue code can apply to another module's parameter or multiply into audio; the envelope follower alone reads audio, a stereo input whose level becomes its signal. Other Vital generators live where Vital keeps them: portamento_slope and legato_filter in [utilities](../utilities/ARCH.md), sample_source, which makes audio, in [producers](../producers/ARCH.md).

## Modules

Four of the seven modules are Vital ports and three are this library's own: step_gate and envelope_follower (`plans/2026-12-05_20-50_edm-modules.md`) and interpolator (requested 2026-12-07); two more headers are private helpers without a Wasm module. Each header is the module's main documentation. Parameter names, ranges and defaults are in each spec, `src/modulators/<module>.ts`.

| Module | Job | Origin | Outputs |
|---|---|---|---|
| [envelope](envelope.h) | DAHDSR envelope with curved stages and a 50 ms kill fade | Vital `envelope.cpp` | generator, 1 out in [0, 1] |
| [synth_lfo](synth_lfo.h) | Plays one of Vital's six default shapes or a drawn one, in six trigger modes, with fade, delay, smoothing and a stereo phase offset | Vital `synth_lfo.cpp` | generator, 2 out (left, right) in [0, 1] |
| [random_lfo](random_lfo.h) | A new random value per cycle, joined by perlin noise, sample and hold, a half sine, or a Lorenz attractor | Vital `random_lfo.cpp` | generator, 2 out (left, right) in [0, 1], the Lorenz style only approximately |
| [trigger_random](trigger_random.h) | A uniform random value per note-on, held until the next; the output glides to it over `smooth` (5 ms by default) | Vital `trigger_random.cpp` | generator, 1 out in [0, 1] |
| [interpolator](interpolator.h) | Glides from where it is to each new value over a time, along the site chart's curve (1 - e^(-8 curve u)) / (1 - e^(-8 curve)); the value comes from its parameter or its input | this library | 1 in (read with source input), 1 out (the value) |
| [step_gate](step_gate.h) | Trance gate pattern of up to 32 steps with swing, length, attack/release, depth, stereo offset | this library | generator, 2 out in [0, 1] |
| [envelope_follower](envelope_follower.h) | The linked peak or RMS level of a stereo input, followed with attack and release and mapped in dB to [0, 1], optionally inverted | this library, follower after Giannoulis, Massberg and Reiss (JAES 2012) | 2 in, 1 out in [0, 1] |
| [line_generator.h](line_generator.h) | The shape of an LFO: up to 100 points joined by curves, rendered into a 2,048-value table | Vital `src/common/line_generator.cpp` | private helper of synth_lfo |
| [tempo_chooser.h](tempo_chooser.h) | The rate of an LFO: Hz, a tempo-synced note value (straight, dotted, triplet) or the frequency of a MIDI note | Vital `framework/operators.cpp`, `TempoChooser` | private helper of both LFOs |

The diagram shows the helpers each modulator includes:

```mermaid
flowchart LR
  TC["tempo_chooser.h<br/>rate"] --> SL["synth_lfo"]
  LG["line_generator.h<br/>shape table"] --> SL
  TC --> RL["random_lfo"]
  RG["c/lib/random_generator.h<br/>mt19937"] --> RL
  RG --> TR["trigger_random"]
  FU["c/lib/futils.h<br/>exp2, powerScale"] --> EN["envelope"]
  FU --> LG
  FU --> RL
  DY["c/lib/dynamics.h<br/>dB, branching follower"] --> EF["envelope_follower"]
```

step_gate needs only `c/dap.h`.

## Verification

Each port is compared with Vital's output recorded by the oracle (see [Ports from Vital](../../ARCH.md#ports-from-vital)) and checked against what it should do; this library's own modulators are checked against their equations. The only nonzero tolerances, those of synth_lfo's smooth shapes, come from libm: the shapes ease through `sinf`, where musl in Wasm and Apple's libm in the oracle differ by 1 ULP.

VERIFIED by the test files named in the table:

| Module | Against Vital's recordings | Job check | Test |
|---|---|---|---|
| envelope | 4 cases bit for bit at constant settings (every stage with linear and curved powers, retriggers and kills at any sample), the fifth up to its first power change | a sustain change follows the two-stage glide stepped per block within 1.7e-6; a power changed mid-attack gives the new curve plus a two-stage fade of the jump within 3.1e-6; a linear 10 ms attack reaches 1 on sample 480; each linear stage within 2e-6 of its line; a curved stage within 5e-6 of (e^(p x) - 1) / (e^p - 1); a kill reaches 0 after 2,400 samples | `tests/modulators/envelope.test.ts` |
| synth_lfo | 7 of 10 cases bit for bit, the smoothing case except while its smoothTime change glides (2048 to 3740); the smooth shapes within 2.5e-7 (1.19e-7 and 5.96e-8, libm) | a 100 Hz triangle follows its ideal phase within 1.5e-3 for one second; a 1/4 note at 120 bpm is 2 Hz, dotted 4/3 Hz, triplet 3 Hz, keytracked note 69 is 440 Hz; a triangle drawn as three points equals the preset | `tests/modulators/synth_lfo.test.ts` |
| random_lfo | 6 cases, bit for bit: four styles, mono and stereo, note-ons, tempo and keytrack rates, clock sync | perlin, sample and hold and half-sine stay in [0, 1] over 10 s; sample and hold at 100 Hz changes 100 times a second | `tests/modulators/random_lfo.test.ts` |
| trigger_random | seeds 0 and 42 over 1,024 blocks each, bit for bit, at `smooth` 0 | 1,000 note-ons give 1,000 distinct values in [0, 1) with mean 0.5 within 0.03 and variance 1/12 within 0.01 | `tests/modulators/trigger_random.test.ts` |
| interpolator | none, not a port | the first value is where it starts; a glide follows a double model of the header's shape within 1e-4 at curves 0, 0.5, -1 and 1 and then holds its target exactly; a change mid-glide never steps; time 0 jumps; time and curve apply to the next glide; a reset ends a glide at its target; with source input the input's changes glide exactly as values would, NaN is ignored, a parameter_producer's steps glide without a step and source value glides back to the value | `tests/modulators/interpolator.test.ts` |
| step_gate | none, not a port | with attack and release 0 the output equals the documented target bit for bit for 3 s under two settings (one with swing, triplets, depth and a stereo offset); all 10,000 step starts at 140 bpm in 1/16T at 8 kHz fall on round(k T); the follower within 1e-6 of its closed form; a restart equals a fresh render; a tempo change keeps the position | `tests/modulators/step_gate.test.ts` |
| envelope_follower | none, not a port | the step response, the rise and the release match the follower's closed form through the map within 1e-6; steady levels from -110 to +6 dB map within 1e-6; a 1 kHz sine at 0.5 reads -9.03 dB through rms and -6.02 dB through peak within 0.05 dB | `tests/modulators/envelope_follower.test.ts` |

VERIFIED (tempo_chooser.h, line_generator.h): the helpers are covered through their users. The `tempo` case of synth_lfo's recordings runs Vital's own TempoChooser in all five rate modes, and the `shapes` and `custom` cases cover line_generator.h.

## Shared decisions

### Generators

A modulator other than envelope_follower and the interpolator declares no inputs and a fixed output count in its spec. Offline it renders with `render({ frames })`; live, the worklet makes one render quantum per callback for it, so it follows the audio clock (root [ARCH.md](../../ARCH.md#generators)). envelope_follower is a processor with two inputs and one output, so it renders its input like an effect; the interpolator has one input, which it reads only with `source` input, so a render passes it an input (silence when the value parameter drives it). VERIFIED (`make e2e`, Chromium 151, 2026-12-05, and with the interpolator 2026-12-07): all seven render live exactly as offline.

Vital runs an LFO at control rate, one value per `process()` call, unless it modulates an audio-rate destination, and runs an envelope either way. The ports are Vital's audio-rate paths, one value per sample, because per-sample output is what this library's modules produce; a control-rate signal is that value held per block. random_lfo's perlin and half-sine styles are computed once per block and ramp linearly across it, as Vital's are; trigger_random draws a value only at block boundaries and glides to it over `smooth`, 5 ms by default, two-stage, so a jump that drives a gain does not click; at 0 the value steps at the boundary, as Vital's does. VERIFIED (`tests/clicks.test.ts`, 2026-12-07): its note-on jumps, scored as a gain, fell from 1,867 to 1.59, where 3 is smooth.

### Triggers are parameter events

Vital's modulators take a voice trigger, an input carrying a voice-event code at a sample offset. Here the trigger is a parameter, and each event on it is one trigger: an event of 0.5 or more on `gate` or `noteOn` is a note-on, an event below 0.5 on `gate` a note-off, and an event of 0.5 or more on envelope's `kill` a voice steal. The engine applies events on their exact sample; what a module does with that sample differs:

| Module | A trigger acts | Why |
|---|---|---|
| envelope | on the event's own sample | Vital's audio-rate envelope splits its block at the trigger's sample offset, so the port keeps Vital's sections open sample by sample and closes one when a trigger lands. VERIFIED (`tests/modulators/envelope.test.ts`): after a gate at frame 1000 with a 10 ms attack, frame 1000 is 0 and frame 1001 is 1/480. |
| synth_lfo, random_lfo, trigger_random | at the next 64-sample boundary counted from the stream start | Vital resets an LFO at the start of the `process()` call that carries the trigger; acting on the event's sample would mean recomputing that call from its start after its first samples were already out. At the boundary every sample is Vital's for a trigger at offset 0. VERIFIED (`tests/modulators/synth_lfo.test.ts`): a gate event at frame 1000 restarts the cycle at 1024. |
| step_gate | `restart` on the event's own sample: step 1 starts there | This library's own module has no block grid. A restart keeps the output's follower running and restarts only the step grid, unlike a reset (`{ frame, reset: true }`), which also returns the follower to a fresh start. VERIFIED (`tests/modulators/step_gate.test.ts`): a restart equals a fresh render. |

Several triggers before one boundary act once: the last gate event wins in synth_lfo, and trigger_random draws once.

### Seeds

Vital seeds each random generator from a process-wide counter in construction order, so a module's sequence depends on how many generators Vital built before it. random_lfo and trigger_random take an integer `seed` instead, up to 2^24 - 1 so that every seed is exact as a float; seed 0 is the first generator Vital builds. A seed event restarts the sequence at the next boundary, and a reset restarts it from the current seed. The generator is a hand-written mt19937 with libc++'s float distribution, described in [c/lib/](../lib/ARCH.md). VERIFIED (`tests/modulators/random_lfo.test.ts`): after a seed event and a note-on, random_lfo plays what a fresh instance with that seed plays.

random_lfo keeps Vital's lane layout in its draws: Vital fills two voices of two channels per draw, and the port draws the second voice's values too and discards them, so its sequence stays Vital's. Drawing only the first voice would be cheaper but would change every value.

### Rate and shape

Both LFOs get their rate from tempo_chooser.h once per 64-sample block: Hz, a tempo-synced note value at `bpm`, where Vital's beats are quarter notes, or the frequency of a MIDI note (keytrack). synth_lfo reads its shape from the 2,048-value table of line_generator.h with Catmull-Rom interpolation. A drawn shape arrives as parameter events: each event sets one coordinate of the point that `customIndex` selects, and `customShape()` in `src/modulators/synth_lfo.ts` builds those events. One indexed point beats a parameter per coordinate, which would need 300 parameters for Vital's 100 points.

## Step gate

step_gate maps a step grid to samples by rounding positions computed from the step number, never accumulated: step k starts on round(u_k T), with T = fs × 60 / bpm × the division's beats and u_k = k, or k + swing for odd k, so the grid does not drift and a step boundary is sample exact. Swing lengthens the first step of each pair and shortens the second, keeping the pair at 2T; `length` is a fraction of each step's own duration. A tempo change re-anchors the grid at its sample, so the position is kept. The output, 1 − depth + depth × level while a step is open and 1 − depth while it is closed, follows gate.h's error-based one-pole with separate attack and release, so a settled output equals its target bit for bit. `stereo` offsets the right channel's pattern by that many steps. The default pattern, 1 0 1 1 0 1 1 0 1 0 1 1 0 1 0 1, is this library's choice, and `stepPattern(levels)` in `src/modulators/step_gate.ts` returns the events that set another. VERIFIED (`tests/modulators/step_gate.test.ts`): the checks in the table above; truncating instead of rounding, swapped attack and release, swing on the even steps, closing one sample late and no re-anchoring each fail them.

## Envelope follower

envelope_follower is the group's first modulator with inputs. It follows the louder channel's |x| (`detector` peak) or x² (rms) in the linear domain with the smooth branching follower of `c/lib/dynamics.h`, so its release falls at a constant rate in dB, and maps the level in dB linearly from `low` (0) to `high` (1); with `high` at or below `low` the map is a step at `low`, the limit of the linear map. `invert` outputs 1 minus the map, which ducks what the output multiplies. VERIFIED (`tests/modulators/envelope_follower.test.ts`): the checks in the table above, the rms reading with equal 50 ms times and the peak reading with attack 0 and a 0.5 s release. The float follower accumulates rounding with long releases: against a double model it differs by 1.1e-5 with rms and a 1 s release and by 2e-6 with the defaults, which the tests allow. Attack and release glide their follower coefficient (c/lib/dynamics.h), and a change of low or high maps the level the
new way at once while the output glides onto the new map: the old map's value minus the new one's falls to 0 through
c/lib/smooth.h's two-stage 10 ms glide. VERIFIED (`tests/modulators/envelope_follower.test.ts`, 2026-12-06): jumps and
slow turns of all four score below 3 in tests/click.ts' jumpScores (low scored 151.89 on a turn before), and the
output after a low or high jump equals that model within 1e-6.

## Vital's behavior kept, and deviations

VERIFIED (the headers named in the table, with the tests they cite):

| Module | Kept from Vital | Deviation |
|---|---|---|
| [envelope](envelope.h) | the attack ends on its sample, but delay and hold end only at a block's end (up to 63 samples late, 1.3 ms at 48 kHz), and the release turns into the kill stage at a block's end | times, sustain, powers and triggers are parameters; a sustain change glides over 10 ms (two stages) from its block and a power change fades the jump it makes over 10 ms, where Vital's glide across one 64-sample block clicks |
| [synth_lfo](synth_lfo.h) | one gate per block, the last one before the boundary | the sync mode follows the module's own sample clock where Vital follows the host's song position; Vital's amplitude and note-count inputs, which do not change its output value, and its phase and frequency outputs are not ported; a smoothTime change glides over 10 ms (two stages, per block), toward none below 1 ms, without Vital's switch at a 0.2 ms half-life |
| [random_lfo](random_lfo.h) | sample and hold steps on sample 1 or 2 of the block whose phase wraps, not at the wrap; with clock sync the first block stays 0; the Lorenz style is not bounded (it reached 1.002) | the seed is a parameter |
| [trigger_random](trigger_random.h) | one draw per block, however many note-ons arrived | one voice, one draw per note-on; the output glides to each draw over `smooth` (0 keeps Vital's step) |
| [line_generator.h](line_generator.h) | the mono `powerScale`, with its 0.01 threshold | Vital's JSON state, point editing and looping branch are left out; Vital's LFOs turn looping off |
