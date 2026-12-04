# Effects

The effects group holds modules that turn a signal into a processed sound through nonlinearity, time or dynamics: saturation and distortion, delays, reverbs, a phaser and a compressor. Vital's effects come from `vendor/vital/src/synthesis/effects/`. A module that only shapes a spectrum is a [filter](../filters/ARCH.md), even when an effect is built from it, and a module that measures a level is a [utility](../utilities/ARCH.md) (peak_meter).

## Modules

Eight modules are ports of Vital's effects, three of them (chorus, flanger, equalizer) from Vital's composite modules; adaa_saturate, delay_line and plate are this library's own. Each header is the module's main documentation. Parameter names, ranges and defaults are in each spec, `src/effects/<module>.ts`.

| Module | Job | Origin | Channels | Capacity |
|---|---|---|---|---|
| [adaa_saturate](adaa_saturate.h) | Waveshaper (tanh, hard clip, cubic) with first-order antiderivative antialiasing | this library, after Parker, Zavalishin and Le Bivic (DAFx 2016) | one out per input channel | none |
| [distortion](distortion.h) | Vital's six waveshapers and degraders behind one drive control | Vital `distortion.cpp` | one out per input channel | none |
| [compressor](compressor.h) | Three-band compressor with upward compression or expansion below a lower threshold | Vital `compressor.cpp` | one out per input channel | none |
| [phaser](phaser.h) | phaser_filter swept by a triangle LFO, crossfaded with the dry signal | Vital `phaser.cpp` | 2 in, 2 out | none |
| [delay_line](delay_line.h) | Fractional delay line with Hermite interpolation and a gliding time | this library | one out per input channel | `maxTime` |
| [delay](delay.h) | Vital's stereo feedback delay in seven styles, ping-pong included | Vital `delay.cpp` | 2 in, 2 out | `maxTime` |
| [plate](plate.h) | Dattorro plate reverb, wet signal only | this library, after Dattorro (JAES 1997) | 1 in, 2 out | `maxPredelay` |
| [reverb](reverb.h) | Vital's 16-line feedback-delay-network reverb with chorus and predelay | Vital `reverb.cpp` | 2 in, 2 out | `maxDelay` |
| [chorus](chorus.h) | Up to four voice pairs of delays swept by a sine LFO, equal-power mix | Vital `modules/chorus_module.cpp` | 2 in, 2 out | fixed (4 x 4 lanes of 16,384 samples) |
| [flanger](flanger.h) | A short feedback delay swept by a triangle LFO | Vital `modules/flanger_module.cpp` | 2 in, 2 out | fixed |
| [equalizer](equalizer.h) | Three bands of two SVF voices each: low shelf or high pass, peak or notch, high shelf or low pass | Vital `modules/equalizer_module.cpp` | one per input | none |

The compressor and the phaser build on two filters, and the delay and the reverb on the delay memory and one-pole stage of [c/lib/](../lib/ARCH.md). Every Vital effect core but the phaser's also calls the fast approximations of `c/lib/futils.h`, which the diagram leaves out:

```mermaid
flowchart LR
  LR["filters/linkwitz_riley_filter"] --> CMP["compressor"]
  PF["filters/phaser_filter"] --> PH["phaser"]
  MEM["c/lib/memory.h<br/>interpolating delay memory"] --> DLY["delay"]
  MEM --> REV["reverb"]
  OP["c/lib/one_pole.h<br/>one-pole stage"] --> DLY
  OP --> REV
  MEM --> MD["delay.h: dap_multi_delay<br/>one frequency per lane"]
  OP --> MD
  MD --> CH["chorus"]
  MD --> FL["flanger"]
  SVF["filters/svf_filter<br/>dap_digital_svf"] --> EQ["equalizer"]
```

## Verification

Each port is compared with Vital's output recorded by the oracle (see [Ports from Vital](../../ARCH.md#ports-from-vital)) and checked against an analytic model of its job. A nonzero tolerance has one of two measured causes, which the test names: **libm**, where musl's `cosf`, `sinf`, `powf` or `tanf` in Wasm rounds 1 ULP away from Apple's libm in the oracle, and **flush**, where the port zeroes state below 1e-20 while Vital keeps computing subnormal values. VERIFIED (phaser.h, reverb.h): in the libm cases the same C core compiled natively with Apple's libm equals the recordings bit for bit. Measured worst cases are in parentheses.

VERIFIED by the test files named in the table:

| Module | Against Vital's recordings | Analytic check | Test |
|---|---|---|---|
| adaa_saturate | none, not a port | a held input settles on the static curve; aliases below the fundamental at least 20 dB weaker than from the plain curve at +18 dB drive (observed 27 to 29 dB); small signals pass through (1 + z^-1) / 2 | `tests/effects/adaa_saturate.test.ts` |
| distortion | 7 cases, bit for bit | each curve against its exact form: soft clip within 4.4e-4 of tanh while the scaled input stays within 6, hard clip within 2.8e-7, sine fold within 9.3e-4; the down sampler's hold period | `tests/effects/distortion.test.ts` |
| compressor | 7 of 8 cases bit for bit; impulse within 1e-16 (8.0e-18, flush lifted by the lower thresholds) | a steady level on the static curve within 0.002 dB (0.0013 dB); attack and release follow the envelope model within 3e-4 (1.8e-4) | `tests/effects/compressor.test.ts` |
| phaser | sweep bit for bit; noise under a 12 Hz LFO within 2e-6 (6.0e-7, libm) | with the LFO stopped, four notches below -100 dB and three peaks within 0.01 dB of 0 dB where the swept cutoff predicts | `tests/effects/phaser.test.ts` |
| delay_line | none, not a port | whole-sample times delay exactly; a fractional time delays a 1 kHz tone by that fraction; a time change leaves no step in a tone | `tests/effects/delay_line.test.ts` |
| delay | 3 of 4 cases bit for bit; impulse within 1e-20 (6.7e-22, flush) | an echo arrives sample rate / frequency + 1 samples after its input; feedback scales each repeat; ping-pong alternates right, left, right | `tests/effects/delay.test.ts` |
| plate | none, not a port | the Schroeder RT60 within max(0.08 s, 4%) of `decay` from 0.1 to 10 s at 48 kHz, and 1 s within 0.1 s from 22.05 to 192 kHz; the tail ends in exact zeros | `tests/effects/plate.test.ts` |
| reverb | 3 cases within 1e-6 (3.0e-7 on the sweep, 6.0e-8 on noise and a burst, libm) | the RT60 is decay × (1 + t_allpass / t_feedback) within 8% (5.8%) for decays of 3 and 10 s at sizes 0.5 and 1, at 44.1, 48 and 96 kHz | `tests/effects/reverb.test.ts` |
| chorus | 5 cases bit for bit, voice-pair changes and a reset included | a sine fit of each lane's delay over a 0.25 Hz LFO cycle: centers 409.19 and 841.26 samples (expected 409 and 841), amplitude 179.8 (expected 180), right lane a quarter cycle ahead | `tests/effects/chorus.test.ts` |
| flanger | noise, a sweep with feedback up to 1 and a burst with a reset, bit for bit | with depth 0 the notches sit at the odd multiples of rate / (2(P + 1)) (163.69, 491.07, 818.45 Hz at note 64); with feedback 0.5 the peaks of 2.124 at multiples of rate / (P + 1) | `tests/effects/flanger.test.ts` |
| equalizer | noise within 1e-6 (7.2e-7, libm), sweep (2.4e-7, libm), impulse within 1e-19 (1.7e-20, flush), a burst with a reset bit for bit | all six modes against the SVF prototype through the prewarped bilinear transform within 2e-5 of the complex response (2.3e-7 to 3.6e-6) | `tests/effects/equalizer.test.ts` |

## Shared decisions

### Capacity in seconds

An effect with a delay memory takes its size as a capacity in seconds when the instance is created (`capacity` in `render` and `live`), and keeps it for the instance's life: the Wasm memory grows only during init, so the engine's views into it stay valid (root [ARCH.md](../../ARCH.md#wasm-modules)). The time parameters are clamped to what the capacity holds. Every memory is a power of two of samples, so indexing is a mask: delay and reverb round as Vital's memory does, delay_line and plate for the mask alone. VERIFIED (`tests/effects/delay.test.ts`): a delay capacity of 0.1 s at 48 kHz gets 8,192 samples and a longest delay of 8,190.

Vital allocates its reverb's predelay memory at a fixed 192,000 samples; the port sizes it from `maxDelay` like the other capacities.

### Channels and the dry/wet mix

delay, phaser and reverb are stereo in and stereo out, as in Vital, and their channels interact: ping-pong styles cross the channels, the phaser offsets the two LFO phases, and the reverb mixes all 16 lines. In distortion and the compressor Vital's channels are independent, so the module runs one core per input channel. The plate takes one channel and gives two.

The Vital ports keep the mix control of their Vital processor: `wet` in delay and reverb (an equal-power crossfade), `mix` in the phaser (linear) and in the compressor. Vital's distortion module adds a filter and a dry/wet mix around `distortion.cpp`; neither is part of the port. This library's own effects leave mixing to glue code: plate gives the wet signal only, and delay_line and adaa_saturate have no mix.

### Control rate

The ports apply parameter changes every 64 samples counted from the stream start, as the other Vital ports do, and ramp what Vital ramps across a `process()` call over those 64 samples, such as wet and dry in delay and reverb, the output gain and mix in the compressor, and the mix, depth and stereo offset in the phaser. Each header lists its ramps. The state after init is Vital's after construction. VERIFIED (compressor.h, `tests/effects/reverb.test.ts`): at the start of a stream the compressor is dry and ramps in over the first block, and the reverb's first 64 input samples never reach its network. adaa_saturate, delay_line and plate act on the sample of a change; delay_line glides a time change with a 50 ms one-pole.

### Flushing

Values written into a delay memory and every recursive filter or envelope state pass through `dap_flush` (root [ARCH.md](../../ARCH.md#subnormal-numbers)). Vital flushes none of them, so a port leaves Vital's output only in tails below 1e-20. In the compressor the lower thresholds lift such a tail, which is why its impulse case needs 1e-16.

### Compressor band split

In the default multiband layout, a 120 Hz crossover splits the input. Its high band passes a 2500 Hz crossover, which gives the band and high bands; its low band passes a second 2500 Hz crossover whose two outputs are summed again. Summing a crossover's outputs gives its allpass, so the low band gets the same 2500 Hz phase shift as the other two. Each band has its own compressor, and the compressed bands are summed:

```mermaid
flowchart LR
  X["input"] --> S1["crossover 120 Hz"]
  S1 -->|low| S2["crossover 2500 Hz<br/>outputs summed"]
  S1 -->|high| S3["crossover 2500 Hz"]
  S2 --> CL["low compressor"]
  S3 -->|low| CB["band compressor"]
  S3 -->|high| CH["high compressor"]
  CL --> SUM["sum"]
  CB --> SUM
  CH --> SUM
```

The other layouts (`enabledBands`) use one crossover or none.

## Modules that relate

- **adaa_saturate and distortion.** distortion keeps Vital's six memoryless curves, which alias as Vital's do: there is no oversampling and no antiderivative smoothing. adaa_saturate averages its curve between consecutive inputs, which costs half a sample of delay and some treble (at 48 kHz, -2.0 dB at 10 kHz for small signals, root [ARCH.md](../../ARCH.md#quality)) and cuts the aliases by 27 to 29 dB. The human chose on 2026-12-04 to keep this library's saturation next to Vital's distortion under a distinct name (`plans/2026-12-04_14-54_vital-port.md`).
- **delay_line and delay.** delay_line is a plain fractional delay per channel: a time in seconds, gliding along a one-pole, with feedback and mixing left to glue code. delay is Vital's stereo effect: its time is a frequency, the number of repeats per second, because Vital's tempo sync hands it a rate; it saturates and filters its feedback and mixes the dry signal.
- **plate and reverb.** plate is Dattorro's figure-of-eight tank, mono in and wet out, whose `decay` is the RT60 it measures, within max(0.08 s, 4%). reverb is Vital's 16-line feedback delay network, stereo in and out with a wet mix. Its `decay` sets the loss of the long delays only; the allpass in front of each line adds time without loss. VERIFIED (`tests/effects/reverb.test.ts`): at size 0.5 and decay 3 s the RT60 measures 1.25, 1.53 and 1.57 times the decay at 44.1, 48 and 96 kHz.
- **compressor and linkwitz_riley_filter.** The compressor embeds three crossover cores and calls their per-sample split directly, without the filter module's 64-sample parameter step.
- **phaser and phaser_filter.** The phaser runs phaser_filter in its clean mode per channel and feeds it a cutoff for every sample from its LFO.

## Vital's behavior kept, and deviations

VERIFIED (the headers named in the table, with the tests and probes they cite):

| Module | Kept from Vital | Deviation |
|---|---|---|
| [distortion](distortion.h) | the down sampler counts in pairs of samples; near +30 dB its float32 counter stops counting, so the hold never refreshes; a type change clears the hold | a reset, which Vital's Distortion lacks, also clears the hold |
| [compressor](compressor.h) | a change of `enabledBands` resets the filters and envelopes; with more than one band, mix 0 gives the input through the crossovers' allpass | Vital's meter outputs are not ported |
| [phaser](phaser.h) | the LFO phase steps once per block; a phase of exactly 2^31 folds to modulation -3 instead of 1 | the filter runs at the true sample rate: Vital's phaser leaves its filter at 44,100 Hz whatever the host rate (probe, 2026-12-04); no display output and no host-time sync |
| [delay](delay.h) | the frequency glides with a 20 ms half-life and the period follows half the remaining way per block; the state after init (2 Hz, 100 samples) | styles are numbered 0 to 6, skipping Vital's code 4 (`kNumStyles`, which Vital runs like clampedUnfiltered) |
| [reverb](reverb.h) | the pre-filters and the low shelf take a new value one block late; the first 64 input samples never reach the network | the predelay memory is sized by `maxDelay`, and a reset also clears it; Vital's unread stereo width input has no parameter |
| [chorus](chorus.h), [flanger](flanger.h) | the delays sweep in from Vital's construction state over the first 0.15 s; the first 64 samples fade in | Vital never gives the modules' delays the host rate (idle processors are skipped by `ProcessorRouter::setSampleRate`; a probe read 44,100 at 48 kHz), so its delay times at 48 kHz are 0.919 of the set value; the ports use the true rate and the oracle records at it |
| [equalizer](equalizer.h) | cutoffs glide through Vital's 5 Hz smoother, also from the defaults to values set before the first sample | Vital's `EqualizerModule::setSampleRate` skips the cutoff smoothers; the ports set their rate too |
