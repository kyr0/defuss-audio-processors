# Producers

The producers group holds generators of audio: modules with no audio input whose output is the sound itself. It holds two modules: sample_source, ported from `vendor/vital/src/synthesis/producers/`, plays a recording, and noise, this library's own, makes white, pink, brown, blue, violet or velvet noise. Generators of control signals are [modulators](../modulators/ARCH.md). Vital's oscillator, `synth_oscillator`, with its `spectral_morph`, belongs here but was deferred by the human on 2026-12-04 (`plans/2026-12-04_14-54_vital-port.md`, Status).

## Modules

| Module | Job | Origin | Outputs |
|---|---|---|---|
| [sample_source](sample_source.h) | Plays a mono or stereo recording at its own sample rate, transposed, once, looped or bouncing, from its start or a random position, panned and scaled | Vital `sample_source.cpp` (`Sample`, `SampleSource`) | generator, 2 out (left, right) |
| [noise](noise.h) | White, pink, brown, blue, violet or velvet noise at a set RMS level, one independent, seeded stream per channel | this library: PCG32 (O'Neill 2014), Paul Kellet's pink filter, a leaky integrator, a differentiator, velvet noise (Karjalainen and Järveläinen 2007) | generator, 2 out (left, right) |

Parameter names, ranges and defaults are in each spec, `src/producers/<module>.ts`.

VERIFIED (`tests/producers/sample_source.test.ts`): the port equals Vital's output bit for bit on twelve recorded cases (unity, transposed up and down, recordings at 44.1 and 96 kHz, loops in the 2x copy and in the copy halved twice, bounce with and without loop, random starts, pan and level changes, transpose changes with a note-on). The same file checks the pitch (440 Hz × 2^(semitones / 12), and a recording at another sample rate at its own pitch within 0.01 Hz), the loop period, the bounce order, a reset, and that any split into process calls gives the same samples. [noise](#noise) lists its own checks.

## sample_source

### The recording

A recording arrives as a Web Audio microphone recording does: planar float32, one array per channel, at the recording's own rate, `{ sampleRate, channels }`. That is the human's choice of 2026-12-04 (`plans/2026-12-04_14-54_vital-port.md`, question 6), and an `AudioBuffer` gives it through `getChannelData`. The module takes 1 or 2 channels of equal length at 1 kHz to 768 kHz; the spec rejects anything else before the Wasm module sees it.

`render({ sample })` and `live(context, { sample })` copy the recording into the instance before the first sample. The capacity, `maxLength` in seconds at the processing rate, is sized to the recording when it is omitted. VERIFIED (`tests/producers/sample_source.test.ts`): an omitted capacity fits the recording, and a capacity too small for it is rejected. Without a recording the module outputs silence.

Loading builds Vital's band-limited copies, about 6 floats per frame of capacity and channel. VERIFIED (sample_source.h, interleaved A/B on 2026-12-04, 10 s of stereo at 48 kHz, median of 8 loads): building the copies takes 10.9 ms in Node 26 and 12.9 ms in Bun 1.4.3 with two `f32x4` vectors of independent sums, against 38.1 and 45.5 ms in scalar code, with every recorded case unchanged. Live, that work runs in the worklet's constructor on the audio thread. The timings above come from Node and Bun; `src/live.ts` notes that the load has not been timed in a browser.

### How sample_source resamples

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

The rejected alternative resamples the recording to the processing rate once and interpolates that single copy. It takes a sixth of the memory, but at a step of s it folds back everything above 1/s of the Nyquist frequency, where the copies limit the foldover to the top octave of one copy. A whole recording converted to another rate ahead of time is the job of the [resampler](../utilities/ARCH.md#resampler), a separate tool.

### Triggers and control rate

`noteOn` is the trigger: an event of 0.5 or more restarts playback at 0, or at a random position with `randomStart`. Like the other Vital ports, the module applies parameters and note-ons at the next 64-sample boundary counted from the stream start; within a block the read step and the pan gains glide from the previous block's values, as in Vital. A fresh or reset instance has a note-on pending, because a Vital voice starts with one. The random start draws from the mt19937 of [c/lib/](../lib/ARCH.md), returned to seed 0 by a reset. VERIFIED (`tests/producers/sample_source.test.ts`): a note-on restarts playback at the next 64-sample boundary, and the random start positions equal the ones Vital draws.

### Vital's behavior kept, and deviations

VERIFIED (sample_source.h; the twelve recordings contain these quirks): reading starts 3 samples of the chosen copy late; a recording that ends without a loop holds its third-to-last value; the 2x copy loops through zero padding; and the loop copies below the recording's rate take their leading padding from the middle of the next larger copy, which shows only at the loop points of pitched-up loops.

Keytracking, transpose quantize and the phase output are left out: a single generator has `transpose` for what keytracking does.

## noise

noise makes a signal of known spectrum and level: white, pink, brown, blue, violet or velvet noise, each channel at the RMS `level` in dBFS, from a sequence that a seed fixes. Its parameters act on the sample of the event, and it has no latency.

### Generators

| Color | How | Spectrum |
|---|---|---|
| white | PCG32 (M. E. O'Neill, HMC-CS-2014-0905): a 64-bit LCG with the XSH-RR output permutation; the top 24 bits of each output, as a signed integer times 2^−23, give a sample on a uniform grid in [−1, 1) without rounding | flat |
| pink | Paul Kellet's refined pink filter on the white samples: six one-pole sections and a one-sample delay of the input, summed | −3.01 dB per octave; Kellet states it lies within 0.05 dB of that line above 9.2 Hz at 44.1 kHz |
| brown | a leaky integrator of the white samples, y[n] = a y[n − 1] + x[n] + 0.152 x[n − 1], with a = exp(−2π × 5 Hz / sample rate) | −6.02 dB per octave above about 20 Hz |
| blue | the pink samples through the differentiator y[n] = x[n] − x[n − 1] − 0.152 y[n − 1] | +3.01 dB per octave |
| violet | the white samples through the same differentiator | +6.02 dB per octave |
| velvet | one impulse of +1 or −1 per period of T = round(sample rate / `density`) samples, at a position drawn uniformly in the period | flat; sparse |

Kellet's coefficients act per sample, so the band of the pink filter scales with the sample rate: it starts at 10 Hz at 48 kHz, 20 Hz at 96 kHz and 40 Hz at 192 kHz (noise.h). Voss-McCartney, the other common method, sums random generators updated at octave-spaced rates, and its spectrum depends on that update pattern; Kellet's filter is one fixed linear filter, seven multiply-adds per sample, which the test can hold the module to sample for sample. The brown integrator leaks at 5 Hz, so its output stays bounded. Its zero at −0.152 corrects the integrator near the Nyquist frequency: a plain random walk lies 1.7 dB above the 1/f² line in the 16 kHz octave at 48 kHz, and with the zero the gain stays within 0.23 dB of that line up to 0.417 of the sample rate (noise.h, computed from the transfer functions on 2026-12-04). The differentiator of blue and violet is the exact reciprocal of that shaping, a pole at −0.152 over 1 − z⁻¹, so its gain stays within 0.23 dB of the +6.02 dB per octave line over the same band; its zero at DC is exact, so it needs no leak.

Velvet noise has a flat spectrum, because signs of different periods are independent and a period holds one impulse, but most of its samples are 0, so it is cheap to convolve, the property Karjalainen and Järveläinen build their reverb model on. Its RMS is 1 / √T, so the gain is √T and peaks lie that factor above the RMS: 13.8 dB at 2,000 impulses per second at 48 kHz. `density` (1 to 96,000 per second, default 2,000) is realized as sample rate / T with T a whole number of samples; a change takes effect at the next period.

`level` is the stationary RMS of each channel (−120 to 0 dB, default −20); the gain that sets it is computed once from the filter coefficients. Peaks lie higher: 4.8 dB above the RMS for white noise, more for pink and brown. Half of a one-pole spectrum's power lies below its corner, so brown noise at a given RMS level is quieter in the audio band than white noise. The pink and brown filters start at rest, so their level builds up over the first tens of milliseconds; at 48 kHz the slowest pole's time constant is 32 ms for brown and 18 ms for pink.

### Seeds

`seed` (0 to 16,777,215, its integer part) picks the sequence, and each channel is its own stream: channel c (0 left, 1 right) starts at the splitmix64 mix of seed × 2^32 + c, a pseudorandom point of PCG32's one cycle of 2^64 samples. The same seed renders the same samples, and two streams overlap within an hour at 768 kHz with a chance of about 3e-10 (noise.h). PCG's own stream selection, one increment per channel, was the alternative; S. Vigna's critique of PCG shows that streams differing only in their increment can be strongly correlated, so all channels share one increment (noise.h).

A seed change restarts the sequence on its sample and keeps the filter state; a color change starts the new color's filter from rest; a reset restarts the sequence and clears the filters.

### Verification

VERIFIED (`tests/producers/noise.test.ts`; the measured values are the ones noise.h records):

- A BigInt PCG32 and splitmix64 reproduce the published outputs of pcg-c-basic's pcg32-demo (seed 42, stream 54) and of splitmix64 from 0, and the module's white noise equals that reference's top 24 bits, scaled, bit for bit, for three seeds on both channels.
- Pink and brown equal Kellet's filter and the integrator with its zero, run in double precision on the same draws, within 1e-5 of the level at 44.1, 48 and 96 kHz; blue and violet equal the pink filter and the differentiator the same way at 44.1 and 48 kHz.
- Blue, violet and velvet fit slopes of +3.007, +6.008 and +0.007 dB per octave at 48 kHz and +3.002, +6.006 and +0.007 at 96 kHz, no band farther than 0.18 dB from its line, and measure −12.001, −12.001 and −12.000 dB at −12 dB (seed 3 and 4, 2026-12-05). Every velvet period holds exactly one impulse of ± level × √T, and the signs are balanced within 5 sigma.
- Welch spectra of 40 s (seed 3, both channels, the library's FFT) in the ten octave bands from 31.25 Hz to 16 kHz fit slopes of −0.0004, −3.006 and −6.013 dB per octave at 48 kHz and −0.012, −3.018 and −6.024 at 96 kHz for white, pink and brown, with no band farther than 0.1 dB from its line. Over 20 other seeds the worst were 0.021 dB per octave and 0.24 dB; the test bounds are 0.04 dB per octave and 0.35 dB.
- The RMS of 60 s at −12 dB measures −11.999, −12.001 and −12.025 dB for white, pink and brown; the test bounds are 0.01, 0.1 and 0.4 dB. The same draws at −120 and 0 dB differ by the factor 1e-6.
- The two channels, and two seeds, are uncorrelated: |r| < 5 / √n at every lag from 0 to 1,000 samples over one second.
- The same seed repeats its samples, a reset repeats them from the start, and a seed event restarts the sequence on its sample.
