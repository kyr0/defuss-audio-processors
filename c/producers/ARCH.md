# Producers

The producers group holds generators: modules with no input. Six make audio: sample_source, ported from `vendor/vital/src/synthesis/producers/`, plays a recording; noise, this library's own, makes white, pink, brown, blue, violet or velvet noise; and four oscillators of its own, sine, saw, triangle and square, single voices for test signals and as carriers or modulation sources, which share [oscillator.h](oscillator.h). Two make the values that animate a parameter (requested 2026-12-07): arp plays a range's values in a pattern on a tempo grid, and parameter_producer plays arp's core or a looping breakpoint curve. Other generators of control signals are [modulators](../modulators/ARCH.md). Vital's oscillator, `synth_oscillator`, with its `spectral_morph`, belongs here but was deferred by the human on 2026-12-04 (`plans/2026-12-04_14-54_vital-port.md`, Status).

## Modules

| Module | Job | Origin | Outputs |
|---|---|---|---|
| [sample_source](sample_source.h) | Plays a mono or stereo recording at its own sample rate, transposed, once, looped or bouncing, from its start or a random position, panned and scaled | Vital `sample_source.cpp` (`Sample`, `SampleSource`) | generator, 2 out (left, right) |
| [noise](noise.h) | White, pink, brown, blue, violet or velvet noise at a set RMS level, one independent, seeded stream per channel | this library: PCG32 (O'Neill 2014), Paul Kellet's pink filter, a leaky integrator, a differentiator, velvet noise (Karjalainen and Järveläinen 2007) | generator, 2 out (left, right) |
| [sine](oscillator.h) | A sine at a MIDI note and cents, from a double phase and a polynomial | this library | generator, 1 out |
| [saw](oscillator.h) | A rising or falling sawtooth, band-limited | this library: windowed-sinc BLEP | generator, 1 out |
| [triangle](oscillator.h) | A triangle with symmetry, band-limited | this library: windowed-sinc BLAMP | generator, 1 out |
| [square](oscillator.h) | A square or pulse with width, band-limited | this library: windowed-sinc BLEP | generator, 1 out |
| [arp](arp.h) | One value of a range (from, to, step) per step of a tempo division, in 15 patterns, seeded random and random walk included | this library: step_gate's grid, splitmix64 (Steele, Lea and Flood 2014) | generator, 1 out (the value) |
| [parameter_producer](parameter_producer.h) | arp's core, or a looping curve of up to 16 points in beats on the interpolator's shape, quantized to the range by default | this library | generator, 1 out (the value) |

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

### Correlation

`correlation` (-1 to 1, default 0) sets how alike the two channels are at the same level: the right channel becomes `rho L + sqrt(1 - rho^2) R` of the two independent streams, whose variances add to the level's, and both streams pass the same color filter, which commutes with the sum, so the correlation is rho for every color. Why mix into the right channel rather than mix a shared stream into both: correlation 0 then leaves both streams as they were, and 1 plays the left channel on both. Velvet's right channel then holds the impulses of both streams, at the same RMS. VERIFIED (`tests/producers/noise.test.ts`): for every color the right channel equals that sum in float; white noise measures within 0.01 of the setting with its right channel within 0.05 dB of the level; 1 and -1 give the left channel and its inverse; an event applies from its sample. VERIFIED (2026-12-10, against the build before the parameter, Object.is): the default renders the same samples for every color at 44.1, 48 and 96 kHz with a seed and a level event, at the same speed (`scripts/ab.mjs`, 12 rounds: 1.09 and 1.11 ns per sample).

### Verification

VERIFIED (`tests/producers/noise.test.ts`; the measured values are the ones noise.h records):

- A BigInt PCG32 and splitmix64 reproduce the published outputs of pcg-c-basic's pcg32-demo (seed 42, stream 54) and of splitmix64 from 0, and the module's white noise equals that reference's top 24 bits, scaled, bit for bit, for three seeds on both channels.
- Pink and brown equal Kellet's filter and the integrator with its zero, run in double precision on the same draws, within 1e-5 of the level at 44.1, 48 and 96 kHz; blue and violet equal the pink filter and the differentiator the same way at 44.1 and 48 kHz.
- Blue, violet and velvet fit slopes of +3.007, +6.008 and +0.007 dB per octave at 48 kHz and +3.002, +6.006 and +0.007 at 96 kHz, no band farther than 0.18 dB from its line, and measure −12.001, −12.001 and −12.000 dB at −12 dB (seed 3 and 4, 2026-12-05). Every velvet period holds exactly one impulse of ± level × √T, and the signs are balanced within 5 sigma.
- Welch spectra of 40 s (seed 3, both channels, the library's FFT) in the ten octave bands from 31.25 Hz to 16 kHz fit slopes of −0.0004, −3.006 and −6.013 dB per octave at 48 kHz and −0.012, −3.018 and −6.024 at 96 kHz for white, pink and brown, with no band farther than 0.1 dB from its line. Over 20 other seeds the worst were 0.021 dB per octave and 0.24 dB; the test bounds are 0.04 dB per octave and 0.35 dB.
- The RMS of 60 s at −12 dB measures −11.999, −12.001 and −12.025 dB for white, pink and brown; the test bounds are 0.01, 0.1 and 0.4 dB. The same draws at −120 and 0 dB differ by the factor 1e-6.
- The two channels, and two seeds, are uncorrelated: |r| < 5 / √n at every lag from 0 to 1,000 samples over one second.
- The same seed repeats its samples, a reset repeats them from the start, and a seed event restarts the sequence on its sample.

## arp and parameter_producer

Both output a value, not audio: held per step in arp mode, following a curve in the envelope mode. They drive a parameter directly or through the [interpolator](../modulators/interpolator.h) with `source` input, which glides between the values. arp.h defines the range, the 15 patterns (a table of index sequences and their closed forms), the seeded draws and step_gate's tempo grid. parameter_producer.h embeds that core by value, so there is one arpeggiator, and adds the envelope: points in beats, a curve per segment with the interpolator's and the site chart's shape, a loop in beats, and quantize, on by default, which keeps the output on the range's values in both modes, so the interpolator sees held values to glide between.

Circuit breaker. The request warned of a recursion: an interpolator fed by a producer that itself uses an interpolator. The guarantee is structural:

- parameter_producer.h includes only arp.h, and arp.h only c/dap.h; neither embeds or calls an interpolator, and `tests/producers/parameter_producer.test.ts` checks the includes. Two cores that embed each other by value do not compile.
- A Wasm module imports nothing, so it cannot call another; the interpolator reads its input and writes its output.

Only glue code can close a loop, by routing an output back into an upstream module's parameter or into itself. Routing must stay a directed acyclic graph; nothing in this package routes an output into a parameter.

VERIFIED (`tests/producers/arp.test.ts`, `tests/producers/parameter_producer.test.ts`, `tests/modulators/interpolator.test.ts`, 2026-12-07):

- Every pattern equals the order built from its description for 1 to 6 values, and the random types equal a BigInt splitmix64 model that matches the published outputs.
- All 10,000 step starts fall on round(k T), and tempo changes keep the position.
- arp mode equals the arp module bit for bit; the envelope equals a double model within 2e-6 for seven shapes; quantized output takes only the range's values.
- A restart equals a fresh render, and a mode switch finds the other mode where it would be.
- A parameter_producer's steps fed to the interpolator glide without a step.

Speed: under 1 ns per sample for the arp and under 8 ns for the envelope (interleaved A/B, Node 26.13.1 and Bun 1.4.3; the headers give the cases).

## Oscillators

sine, saw, triangle and square are one core, [oscillator.h](oscillator.h), behind four modules that differ in their wave and in whether their spec lists the shape (direction, symmetry or width). Each plays one voice, mono, at a MIDI note from -48 (0.51 Hz) to 135 (19.9 kHz) plus or minus 100 cents, at most 0.45 times the sample rate, with a level in dBFS, a phase offset and a bipolar or unipolar output, so the same module is a test tone, a carrier or a slow modulation source.

They are clean by measurement, not by ear. The output is the exact wave filtered by a linear-phase lowpass, a Kaiser-windowed sinc of 96 samples whose band is flat to 0.4537 fs and stops 136 dB down from 0.5463 fs, so anything that folds back below 20 kHz at 44.1 kHz comes from the stop band. For waves of straight segments and jumps that filter is exact through corrections: each jump adds a band-limited step's residual (BLEP) and each corner a band-limited ramp's (BLAMP), both read from tables built when the module loads. Why this beats the plausible alternatives (`tmp/vae/research/2026-12-06_oscillators/report.md`): polyBLEPs are alias-free only by a masking model, and measured at 48 kHz they left a saw's aliases 26 to 60 dB down and lost 4 to 10 dB of the top harmonics; additive synthesis is exact but costs one partial per harmonic, 48,000 per sample at 0.5 Hz; per-octave wavetables lose treble or need many tables, and two per width and symmetry.

```mermaid
flowchart LR
  P["phase (double), 48 samples ahead"] --> W["exact wave at each sample"]
  P --> E["jumps and corners between samples,<br/>parameter changes and resets"]
  E --> C["BLEP and BLAMP residuals<br/>(96-sample tables)"]
  W --> R["ring of the coming 96 samples"]
  C --> R
  R --> O["output, 48 samples behind the phase"]
```

A residual begins 48 samples before its jump, so the core runs 48 samples ahead of its output. The wave starts at frame 0 at its phase, as if it had always run, and a parameter change or a reset takes effect 48 samples after its frame (1 ms at 48 kHz), a delay the human accepted on 2026-12-06. Every other change becomes an event at that sample: the output's value and slope just before and after it are compared, and the differences are corrected like a jump and a corner, so a note sweep, a width or symmetry change and a hard sync (`reset`: the phase restarts at the offset) stay band-limited too. A level or phase change glides instead, from that sample, two stages over 10 ms (`c/lib/smooth.h`), the level in dB as a gain on the output (a VCA after the band-limited oscillator) and the phase the shorter way round, because a band-limited step is still a click: 15.4 and 77.5 in the click survey's jump score at the test sine's peak, where 3 is smooth. A minimum-phase kernel (minBLEP) needs no lookahead, but its one-sided step leaves a DC error that changes with the frequency. With `antialias` off, every sample is the exact wave at its phase, for tests against a formula and for modulation.

VERIFIED (`tests/producers/oscillator.test.ts`, 2026-12-06), against the same oscillator at four times the sample rate decimated by a 150 dB lowpass, over 20 Hz to 20 kHz at 44.1 and 48 kHz:

| Check | Criterion | Measured |
|---|---|---|
| aliasing of saw, square (width 0.5, 0.1), triangle (symmetry 0.5, 0.1) at 100 Hz, 1, 3 and 5 kHz | below -100 dB re the fundamental | -124.7 to -153.2 dB |
| a note, width or symmetry change every 64 samples, and a hard sync every 300 | below -90 dB | -142.0 to -148.8 dB |
| level glides (-12 <-> -40 dB, 8 in 0.34 s) against the static wave times the glide's gain, below 20 kHz | the band-limited wave times a gain | -151.6 to -154.0 dB |
| phase glides, forward at 1234.5 Hz and backward at 10 Hz: on minus off against band-limited step residuals at the edges passed | within the positions' float precision | 0.21 of it at most |
| harmonics below 20 kHz against the Fourier series (100 Hz and 1 kHz) | within 0.1 dB | within 0.0001 dB |
| sine spurs at 100 Hz, 997 Hz and 5 kHz, full scale | below -140 dBc | -153.5 dBc |
| antialias off: note 69 is 440 Hz; cents, level, phase, polarity, shape | the formula within 1e-6 | passes |
| a note change and a reset | take effect 48 samples after their frame | passes |
| mean over whole cycles (unipolar, width 0.1 and 0.3, symmetry 0.1) | the wave's mean within 1e-6 | passes |

The sine is a polynomial evaluated in double; its spurs measured the same -153.5 dBc at all three frequencies. The tables take 295 KB of the module's memory and are built once per module instance from the kernel (Simpson's rule for the step, the exact integral of its cubic interpolant for the ramp); a residual is read by cubic Hermite interpolation with the stored derivatives.

