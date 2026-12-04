# Effects

The effects group holds modules that turn a signal into a processed sound through nonlinearity, time or dynamics: saturation and distortion, delays, reverbs, chorus, flanger and phaser, a three-band equalizer, a compressor, a limiter and a gate. Vital's effects come from `vendor/vital/src/synthesis/effects/`, and its chorus, flanger and equalizer from the composite modules in `vendor/vital/src/synthesis/modules/`. A module that only shapes a spectrum is a [filter](../filters/ARCH.md), even when an effect is built from it; the equalizer is the exception, which the plan places here with Vital's other composite modules (`plans/2026-12-04_20-17_effects-loudness-api.md`, Contracts). A module that measures is in [analysis](../analysis/ARCH.md), or, for Vital's peak_meter, in [utilities](../utilities/ARCH.md).

## Modules

The group holds thirteen modules. Eight are ports of Vital's effects, three of them (chorus, flanger, equalizer) from Vital's composite modules; adaa_saturate, delay_line, plate, limiter and gate are this library's own. Each header is the module's main documentation. Parameter names, ranges and defaults are in each spec, `src/effects/<module>.ts`.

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
| [limiter](limiter.h) | True-peak lookahead limiter: one gain for both channels keeps the output's true peak at or below a ceiling | this library, detection after ITU-R BS.1770-4 Annex 2 | 2 in, 2 out | `lookahead`, which is also its latency |
| [gate](gate.h) | Noise gate with hysteresis, hold and a closed gain (`range`), detection linked across channels | this library, gain follower after Giannoulis, Massberg and Reiss (JAES 2012) | one out per input channel | none |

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

Of this library's own effects, the limiter calls the true-peak detector of `c/lib/true_peak.h`; adaa_saturate, delay_line, plate and gate need only `c/dap.h`.

## Verification

Each port is compared with Vital's output recorded by the oracle (see [Ports from Vital](../../ARCH.md#ports-from-vital)) and checked against an analytic model of its job; this library's own effects are checked against the analytic model or the standard alone. A nonzero tolerance has one of two measured causes, which the test names: **libm**, where musl's `cosf`, `sinf`, `powf` or `tanf` in Wasm rounds 1 ULP away from Apple's libm in the oracle, and **flush**, where the port zeroes state below 1e-20 while Vital keeps computing subnormal values. VERIFIED (phaser.h, reverb.h): in the libm cases the same C core compiled natively with Apple's libm equals the recordings bit for bit. Measured worst cases are in parentheses.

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
| limiter | none, not a port | on five signals at ceilings of −0.1, −1 and −6 dBTP, the output's true peak by the BS.1770-4 Annex 2 meter stays within 0.001 dB of the ceiling at 5 ms lookahead, 0.003 dB at 1 ms and 0.05 dB at 11 samples, and within 0.001 dB at 96 and 192 kHz; below the ceiling the output is the delayed input bit for bit; the latency; one gain for both channels; 1 − gain falls by e per `release` within 1% | `tests/effects/limiter.test.ts` |
| gate | none, not a port | a burst opens the gate on its first sample and closes it `hold` + 1 samples after its last; the gain follows its time constants within 1e-6; sine and noise bursts under three settings follow a double-precision model of gate.h within 1e-5 of their peak; range 0 dB passes the input bit for bit | `tests/effects/gate.test.ts` |

## Shared decisions

### Capacity in seconds

An effect with a delay memory takes its size as a capacity in seconds when the instance is created (`capacity` in `render` and `live`), and keeps it for the instance's life: the Wasm memory grows only during init, so the engine's views into it stay valid (root [ARCH.md](../../ARCH.md#wasm-modules)). The time parameters are clamped to what the capacity holds. Every memory is a power of two of samples, so indexing is a mask: delay and reverb round as Vital's memory does, delay_line and plate for the mask alone. VERIFIED (`tests/effects/delay.test.ts`): a delay capacity of 0.1 s at 48 kHz gets 8,192 samples and a longest delay of 8,190.

Vital allocates its reverb's predelay memory at a fixed 192,000 samples; the port sizes it from `maxDelay` like the other capacities.

The limiter's capacity, `lookahead`, sizes its delay memory too, but it bounds no time parameter: the limiter always delays by the whole lookahead, which is its latency, fixed for the instance's life (see [Limiter](#limiter)).

### Channels and the dry/wet mix

delay, phaser and reverb are stereo in and stereo out, as in Vital, and their channels interact: ping-pong styles cross the channels, the phaser offsets the two LFO phases, and the reverb mixes all 16 lines. In distortion and the compressor Vital's channels are independent, so the module runs one core per input channel. The plate takes one channel and gives two. The limiter is stereo and the gate takes any number of channels; each computes one gain from all its channels and applies it to every channel, so the stereo image does not shift.

The Vital ports keep the mix control of their Vital processor: `wet` in delay and reverb (an equal-power crossfade), `mix` in the phaser (linear) and in the compressor. Vital's distortion module adds a filter and a dry/wet mix around `distortion.cpp`; neither is part of the port. This library's own effects leave mixing to glue code: plate gives the wet signal only, and delay_line, adaa_saturate, the limiter and the gate have no mix.

### Control rate

The ports apply parameter changes every 64 samples counted from the stream start, as the other Vital ports do, and ramp what Vital ramps across a `process()` call over those 64 samples, such as wet and dry in delay and reverb, the output gain and mix in the compressor, and the mix, depth and stereo offset in the phaser. Each header lists its ramps. The state after init is Vital's after construction. VERIFIED (compressor.h, `tests/effects/reverb.test.ts`): at the start of a stream the compressor is dry and ramps in over the first block, and the reverb's first 64 input samples never reach its network. This library's own effects act on the sample of a change (adaa_saturate, delay_line, plate, limiter, gate); delay_line glides a time change with a 50 ms one-pole.

### Flushing

Values written into a delay memory and every recursive filter or envelope state pass through `dap_flush` (root [ARCH.md](../../ARCH.md#subnormal-numbers)). Vital flushes none of them, so a port leaves Vital's output only in tails below 1e-20. In the compressor the lower thresholds lift such a tail, which is why its impulse case needs 1e-16. The limiter is the exception: its delay memory holds the raw input, which feeds nothing back, and its release sets 1 − gain to 0 once it falls below 1e-6 (limiter.h). The gate flushes the distance of its gain from the target.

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

## Limiter

The limiter keeps the output's true peak at or below `ceiling` (dBTP), so a later converter plays no inter-sample overs; EBU R 128 states its maximum level as a true peak for that reason (limiter.h). It delays the stereo input by the lookahead L and multiplies both channels by one gain, computed from the samples that have entered but not yet left the delay:

```mermaid
flowchart LR
  X["left, right"] --> TP["true peak per channel<br/>BS.1770-4 Annex 2"]
  TP --> R["required gain r:<br/>ceiling / peak above the ceiling, else 1"]
  R --> MIN["sliding minimum<br/>over L + 1 ticks"]
  MIN --> REL["release toward 1<br/>time constant release"]
  REL --> BOX["moving average over A ticks<br/>the attack ramp"]
  X --> D["delay of L samples"]
  D --> Y["output = delayed input × gain"]
  BOX --> Y
```

The detector of [c/lib/](../lib/ARCH.md#bs1770-helpers) reads the waveform between x[n − 6] and x[n − 5] from the S = 12 samples x[n − 11] to x[n]; from 176.4 kHz it reads the sample itself, S = 1. The moving average spans A = L − S + 2 ticks and turns each dip of the gain into linear ramps of A samples. limiter.h derives from these lengths that every output sample that one detector reading covered gets at most that reading's required gain. Where the gain is flat across those S samples, the output's interpolated peak is at most the ceiling exactly; where it still ramps, the interpolator mixes slightly different gains, which is the residual overshoot measured below.

The design reaches every required gain in time with linear ramps instead of steps, which would spread the spectrum. A sliding minimum, unlike a peak hold with a timer, cannot release past a lower peak still inside its window (limiter.h).

### Lookahead: capacity and latency

The lookahead is the instance's capacity (`capacity` in `render` and `live`, in seconds, 0 to 0.5, default 0.005), not a parameter, because it is the latency: a host compensates a fixed latency once, and a change of the lookahead would shift the audio. The latency is round(lookahead × sample rate) samples, at least S − 1 = 11; from 176.4 kHz the minimum is 0. VERIFIED (`tests/effects/limiter.test.ts`): an impulse comes out 11 samples late at lookaheads of 0 and 0.1 ms at 48 kHz, 48 samples late at 1 ms, 590 at 12.3 ms and 24,000 at 0.5 s; at 96 kHz 1 ms gives 96 samples, and at 192 kHz a lookahead of 0 gives none.

`render` returns as many frames as the input plus `tail` seconds, so a `tail` of at least the lookahead brings out the whole delayed input; the limiter's tests render with a tail of the lookahead plus 10 ms.

Below the ceiling the gain is exactly 1 and the output is the input delayed by L samples, bit for bit: the release runs on 1 − gain, which shrinks without stalling and is set to 0 below 1e-6, and the moving average is 1 exactly when every gain in its window is 1. VERIFIED (`tests/effects/limiter.test.ts`): noise with a true peak of about −4 dBTP comes out after 240 zeros (5 ms at 48 kHz) as the input bit for bit, and the output after a limited burst is the delayed input again once the release has ended.

### Overshoot, measured two ways

How far the output's true peak exceeds the ceiling depends on the meter. VERIFIED (limiter.h): by the BS.1770-4 Annex 2 meter at 48 kHz, on white and lowpassed noise, a sweep from 20 Hz to 20 kHz, an fs/4 tone at +3 dBTP and a square wave, at ceilings of −0.1, −1 and −6 dBTP, the excess measures as below. `tests/effects/limiter.test.ts` bounds the 5 ms, 1 ms and 11-sample rows; the 2 ms and 0.5 ms rows come from the wider probe that limiter.h cites.

| Lookahead | Attack A | Worst excess over the ceiling | Test bound |
|---|---|---|---|
| 5 ms (default, 240 samples) | 230 samples | 0.00001 dB | 0.001 dB |
| 2 ms | 86 samples | 0.0005 dB | none |
| 1 ms | 38 samples | 0.0021 dB | 0.003 dB |
| 0.5 ms | 14 samples | 0.009 dB | none |
| 11 samples, the minimum | 1 sample | 0.047 dB | 0.05 dB |

limiter.h attributes the growth to the mixed gains under the interpolator, which shorter ramps make steeper.

A band-limited reconstruction sees more. VERIFIED (`tests/effects/limiter.test.ts`, a 16x windowed-sinc reconstruction from `tests/lib/loudness_reference.ts`, 5 ms lookahead, −1 dBTP): the output exceeds the ceiling by 0.43 dB on the sweep and 0.50 dB on lowpassed noise, against test bounds of 0.6 and 0.8 dB. VERIFIED (limiter.h, the wider probe): on white noise the excess is 1.7 dB. That residual is the detector's under-read, not the gain curve. The Annex's interpolator samples the waveform at quarter samples, which Annex 2, Appendix 1 bounds at an under-read of 0.55 dB at 0.45 fs, and its phases fall off near fs/2 (−0.4 to −2.1 dB at 0.45 fs, −0.8 to −8.9 dB at 0.5 fs). A limiter cannot hold down what its detector does not see. A longer interpolator would, at the price of reading differently from BS.1770 meters (limiter.h).

## Gate

The gate attenuates a signal while its level stays low. Its detector is the instantaneous sample peak, the largest |x| across all channels on each sample, compared with two thresholds, `threshold` and `threshold` − `hysteresis`. A level between the two keeps the gate as it is:

```mermaid
stateDiagram-v2
  [*] --> Closed
  Closed --> Open: peak reaches threshold
  Open --> Hold: peak below threshold minus hysteresis
  Hold --> Open: peak reaches threshold minus hysteresis
  Hold --> Closed: hold seconds passed
```

The gate opens on the first sample at or above `threshold` and closes on the sample after `hold` seconds, rounded to whole samples, have passed since the last sample that reached the lower threshold; with `hold` at 0 it closes on the first sample below. The gain follows a one-pole toward 1 while the gate is open or holding and toward the `range` gain while it is closed, rising with the time constant `attack` and falling with `release`. After opening, the gain on the k-th sample is 1 − (1 − range) a^k with a = exp(−1 / (attack × sample rate)), so it covers 63% of the way in one time constant and 99.9% in 6.9. The gain changes on the sample of the event. There is no lookahead and no latency, so a transient's first samples pass attenuated.

Hold also bridges the zero crossings of a waveform, whose instantaneous |x| dips below any threshold twice per period: a hold of at least half the period of the lowest frequency to pass keeps a tone near the lower threshold from chattering (25 ms for 20 Hz; the default, 50 ms, covers 10 Hz).

The gain follower is the smooth branching detector of Giannoulis, Massberg and Reiss (JAES 60(6), 2012), applied to the gate's target instead of the level, as Faust's `gate_mono` does. Faust also smooths the detector, |x| through a one-pole of min(attack, release), which delays the opening by up to one time constant and makes the opening sample depend on the burst's waveform. The instantaneous peak opens on the first sample at the threshold, which a test can state exactly, and the hold takes over the smoothing (gate.h). The follower keeps the distance of the gain from its target as its state, so a settled open gate passes its input bit for bit instead of stopping one float step short of 1.

The defaults are a threshold of −40 dB, a hysteresis of 6 dB, an attack of 1 ms, a hold of 50 ms, a release of 100 ms and a range of −80 dB (`src/effects/gate.ts`). A range of 0 dB passes everything. A reset closes the gate with its gain at the range.

VERIFIED (`tests/effects/gate.test.ts`, as gate.h summarizes it):

- With an attack of 2 ms, a hold of 10 ms and a release of 20 ms, a −20 dB step opens the gate on its first sample; the gain then follows 1 − (1 − range) a^k within 1e-6, stays 1 through the hold, starts falling `hold` + 1 samples after the last sample at the level and follows range + (1 − range) a^k within 1e-6.
- At thresholds of −60, −40 and −12 dB, a step at the threshold opens the gate and a step 0.1 dB below it leaves the gate closed at the range.
- With a threshold of −40 dB and a hysteresis of 6 dB, a level of −43 dB keeps a closed gate closed and an open gate open for 0.5 s, ten times the hold, and −47 dB closes it.
- A burst in one channel opens the gate for both.
- Sine bursts (50 Hz, 3 kHz) and noise bursts under three settings, one of them with every time at 0, follow a double-precision model of gate.h within 1e-5 of their peak.
- A 50 Hz tone near the lower threshold stays open with a hold of 10 ms (gain above 0.999); without a hold its gain falls below 0.95 in the zero crossings.
- A range of 0 dB, and a fully open gate, pass the input bit for bit; a reset closes the gate at the range.

gate.h reports that swapping the attack and release coefficients, or closing one sample early, fails these tests.

## Modules that relate

- **adaa_saturate and distortion.** distortion keeps Vital's six memoryless curves, which alias as Vital's do: there is no oversampling and no antiderivative smoothing. adaa_saturate averages its curve between consecutive inputs, which costs half a sample of delay and some treble (at 48 kHz, -2.0 dB at 10 kHz for small signals, root [ARCH.md](../../ARCH.md#quality)) and cuts the aliases by 27 to 29 dB. The human chose on 2026-12-04 to keep this library's saturation next to Vital's distortion under a distinct name (`plans/2026-12-04_14-54_vital-port.md`).
- **delay_line and delay.** delay_line is a plain fractional delay per channel: a time in seconds, gliding along a one-pole, with feedback and mixing left to glue code. delay is Vital's stereo effect: its time is a frequency, the number of repeats per second, because Vital's tempo sync hands it a rate; it saturates and filters its feedback and mixes the dry signal.
- **plate and reverb.** plate is Dattorro's figure-of-eight tank, mono in and wet out, whose `decay` is the RT60 it measures, within max(0.08 s, 4%). reverb is Vital's 16-line feedback delay network, stereo in and out with a wet mix. Its `decay` sets the loss of the long delays only; the allpass in front of each line adds time without loss. VERIFIED (`tests/effects/reverb.test.ts`): at size 0.5 and decay 3 s the RT60 measures 1.25, 1.53 and 1.57 times the decay at 44.1, 48 and 96 kHz.
- **compressor and linkwitz_riley_filter.** The compressor embeds three crossover cores and calls their per-sample split directly, without the filter module's 64-sample parameter step.
- **phaser and phaser_filter.** The phaser runs phaser_filter in its clean mode per channel and feeds it a cutoff for every sample from its LFO.
- **limiter and loudness_meter.** Both detect the true peak with `c/lib/true_peak.h`, so [loudness_meter](../analysis/ARCH.md#loudness-meter) reads a limited signal's maximum true peak at the ceiling, within the excess in the Annex 2 table above. The limiter's tests measure their output with that meter.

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
