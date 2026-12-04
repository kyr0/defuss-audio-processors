# Producers

The producers group holds generators of audio, ported from `vendor/vital/src/synthesis/producers/`: modules with no audio input whose output is the sound itself. It holds one module, sample_source, which plays a recording. Generators of control signals are [modulators](../modulators/ARCH.md). Vital's oscillator, `synth_oscillator`, with its `spectral_morph`, belongs here but was deferred by the human on 2026-12-04 (`plans/2026-12-04_14-54_vital-port.md`, Status).

## Module

| Module | Job | Origin | Outputs |
|---|---|---|---|
| [sample_source](sample_source.h) | Plays a mono or stereo recording at its own sample rate, transposed, once, looped or bouncing, from its start or a random position, panned and scaled | Vital `sample_source.cpp` (`Sample`, `SampleSource`) | generator, 2 out (left, right) |

Parameter names, ranges and defaults are in the spec, `src/producers/sample_source.ts`.

VERIFIED (`tests/producers/sample_source.test.ts`): the port equals Vital's output bit for bit on twelve recorded cases (unity, transposed up and down, recordings at 44.1 and 96 kHz, loops in the 2x copy and in the copy halved twice, bounce with and without loop, random starts, pan and level changes, transpose changes with a note-on). The same file checks the pitch (440 Hz × 2^(semitones / 12), and a recording at another sample rate at its own pitch within 0.01 Hz), the loop period, the bounce order, a reset, and that any split into process calls gives the same samples.

## The recording

A recording arrives as a Web Audio microphone recording does: planar float32, one array per channel, at the recording's own rate, `{ sampleRate, channels }`. That is the human's choice of 2026-12-04 (`plans/2026-12-04_14-54_vital-port.md`, question 6), and an `AudioBuffer` gives it through `getChannelData`. The module takes 1 or 2 channels of equal length at 1 kHz to 768 kHz; the spec rejects anything else before the Wasm module sees it.

`render({ sample })` and `live(context, { sample })` copy the recording into the instance before the first sample. The capacity, `maxLength` in seconds at the processing rate, is sized to the recording when it is omitted. VERIFIED (`tests/producers/sample_source.test.ts`): an omitted capacity fits the recording, and a capacity too small for it is rejected. Without a recording the module outputs silence.

Loading builds Vital's band-limited copies, about 6 floats per frame of capacity and channel. VERIFIED (sample_source.h, interleaved A/B on 2026-12-04, 10 s of stereo at 48 kHz, median of 8 loads): building the copies takes 10.9 ms in Node 26 and 12.9 ms in Bun 1.4.3 with two `f32x4` vectors of independent sums, against 38.1 and 45.5 ms in scalar code, with every recorded case unchanged. Live, that work runs in the worklet's constructor on the audio thread. The timings above come from Node and Bun; `src/live.ts` notes that the load has not been timed in a browser.

## How it resamples

Playback runs in a domain of twice the recording's rate. The read step is 2^(semitones / 12) × recording rate / processing rate × 2 samples of that domain per output sample, and each 64-sample block reads the copy number floor(log2(step)), where the step is 1 to 2 of that copy's samples:

```mermaid
flowchart LR
  R["recording<br/>(copy 1)"] --> UP["52-tap halfband<br/>interpolator"]
  UP --> C0["2x copy<br/>(copy 0)"]
  R --> DN["55-tap lowpass,<br/>halving again and again"]
  DN --> CK["halved copies<br/>(copy 2, 3, ...)"]
  C0 --> SEL["per block: copy floor(log2 step)"]
  R --> SEL
  CK --> SEL
  SEL --> CR["Catmull-Rom read"]
  CR --> OUT["pan, level^2<br/>left, right"]
```

Looping reads a second set of copies, filtered circularly. The lowpass that builds each copy removes what lies above that copy's Nyquist frequency, so content that a transpose moves more than an octave past the output's Nyquist frequency is filtered out, while content in the top octave of the copy read folds back. VERIFIED (`tests/producers/sample_source.test.ts`, 48 kHz): a 9 kHz tone at +24 semitones (36 kHz) comes out at -61.3 dB and a 13 kHz tone at +12 (26 kHz) at -68.0 dB, while 5 kHz at +24 (20 kHz) passes at -0.9 dB. VERIFIED (probe of 2026-12-04 cited in sample_source.h): 9 kHz at +23 semitones (34 kHz, step 1.89 in its copy) folds back at -2 dB.

The rejected alternative resamples the recording to the processing rate once and interpolates that single copy. It takes a sixth of the memory, but at a step of s it folds back everything above 1/s of the Nyquist frequency, where the copies limit the foldover to the top octave of one copy.

## Triggers and control rate

`noteOn` is the trigger: an event of 0.5 or more restarts playback at 0, or at a random position with `randomStart`. Like the other Vital ports, the module applies parameters and note-ons at the next 64-sample boundary counted from the stream start; within a block the read step and the pan gains glide from the previous block's values, as in Vital. A fresh or reset instance has a note-on pending, because a Vital voice starts with one. The random start draws from the mt19937 of [c/vital/](../vital/ARCH.md), returned to seed 0 by a reset. VERIFIED (`tests/producers/sample_source.test.ts`): a note-on restarts playback at the next 64-sample boundary, and the random start positions equal the ones Vital draws.

## Vital's behavior kept, and deviations

VERIFIED (sample_source.h; the twelve recordings contain these quirks): reading starts 3 samples of the chosen copy late; a recording that ends without a loop holds its third-to-last value; the 2x copy loops through zero padding; and the loop copies below the recording's rate take their leading padding from the middle of the next larger copy, which shows only at the loop points of pitched-up loops.

Keytracking, transpose quantize and the phase output are left out: a single generator has `transpose` for what keytracking does.
