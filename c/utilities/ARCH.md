# Utilities

The utilities group holds modules that serve a voice, a mix or a listening comparison rather than make or shape a sound. Three are the small processors that Vital keeps in `vendor/vital/src/synthesis/utilities/`: peak_meter measures levels, legato_filter filters voice triggers, and portamento_slope glides a pitch. Three are this library's own: loudness_match plays a processed signal at the loudness of its dry source, the mixer sums eight mono or stereo slots and downmixes stereo slots to mono without losing an anti-phase low end (requested 2026-12-07), and the resampler converts a recording to another sample rate. Modules of this library's own that only measure are in [analysis](../analysis/ARCH.md); loudness_match measures too, but it outputs audio. Vital's `smooth_value` and `value_switch` belong here but were deferred by the human on 2026-12-04 (`plans/2026-12-04_14-54_vital-port.md`, Status).

## Modules

Each header is the module's main documentation. Parameter names, ranges and defaults are in each spec, `src/utilities/<module>.ts`.

| Module | Job | Origin | Channels |
|---|---|---|---|
| [peak_meter](peak_meter.h) | Level meter: a decaying peak, an RMS over an 8,096-sample window and a remembered peak that holds for 50,000 samples | Vital `peak_meter.cpp` | 2 in; 6 out: peak, RMS and remembered peak, each left then right |
| [legato_filter](legato_filter.h) | Passes voice-event triggers, but drops a note-on that follows a note-on while legato is on | Vital `legato_filter.cpp` | generator, 1 out: the code of each trigger that passes, on its sample, else 0 |
| [portamento_slope](portamento_slope.h) | A pitch in MIDI notes that glides from a source to a target note after a note-on | Vital `portamento_slope.cpp` | generator, 1 out in MIDI notes |
| [mixer](mixer.h) | Sums eight slots (off, mono, stereo) at unity into stereo or mono; the mono downmix flips one channel's low end through a first-order allpass where the channels cancel | this library | 16 in: eight slots of two channels (a mono slot reads the first); 2 out (a mono result on both) |
| [loudness_match](loudness_match.h) | The signal times a gain that makes its K-weighted loudness equal the reference's, for A/B listening at equal loudness | this library, after ITU-R BS.1770-4 | 4 in: reference left, right, signal left, right; 2 out: the matched signal |
| [resampler](resampler.h) | Converts a recording to another sample rate; a tool, not a processor | this library, after Smith and Gossett (ICASSP 1984), with a Kaiser window | an API: `resample(recording, sampleRate)` returns a recording with as many channels |

VERIFIED by the test files named in the table; each port's tolerance against Vital's recordings is 0:

| Module | Against Vital's recordings | Job check | Test |
|---|---|---|---|
| peak_meter | 4 cases (a sine, noise, a burst followed by 1.3 s of silence, an impulse), every reading bit for bit, block for block | readings change only on a block's last sample; a steady 0.5 sine reads RMS 0.354 within 1e-3; the peak decays with a time constant of 8,096 samples; the remembered peak holds for 50,000 samples | `tests/utilities/peak_meter.test.ts` |
| legato_filter | 2 cases, retriggers sample for sample with legato off, on and switched within a run | with legato on, a note-on after a note-on is dropped until another event passes | `tests/utilities/legato_filter.test.ts` |
| portamento_slope | 5 cases, every block's value bit for bit: a linear glide, curved glides, the octave scaling, legato jumps and the bypass | a linear glide moves 64 / (time × rate) of the way per block and lands on the target; a positive slope starts fast, a negative one slow | `tests/utilities/portamento_slope.test.ts` |
| mixer | none, not a port | sums at unity (the defaults bit for bit); L = R = x downmixes to x bit for bit; anti-phase 55 Hz loses 0.33 dB at most, ±135° 0.08, ±90° 1.23; decorrelated noise within 0.05 dB of (L + R) / 2; switches score below 3 | `tests/utilities/mixer.test.ts` |
| loudness_match | none, not a port | a quieter or filtered copy of the reference comes out at the reference's loudness; silence never raises the gain; the gain stays within ±`maxGain`; freeze holds it (see [Loudness match](#loudness-match)) | `tests/utilities/loudness_match.test.ts` |
| resampler | none, not a port | equals a double-precision reference of its kernel; passband ripple and stopband attenuation measured with sines; sines keep frequency, phase and level between 44.1, 48 and 96 kHz (see [Resampler](#resampler)) | `tests/utilities/resampler.test.ts` |

## Loudness match

loudness_match exists for honest A/B listening (`plans/2026-12-04_20-17_effects-loudness-api.md`): a comparison of a dry and a processed signal should judge the processing, not a difference in level. Feed the dry source as the reference and the processed signal as the signal: the output is the processed signal at the dry source's loudness, and switching between the dry source and the output compares the processing, not the level.

The module measures loudness as ITU-R BS.1770-4 does, K-weighted energy, because that is what a listener compares; an RMS or peak match would let a processor that adds highs or lows win by loudness alone (loudness_match.h). The gain multiplies the unweighted signal:

```mermaid
flowchart LR
  REF["reference L, R<br/>(dry source)"] --> KR["K-weighting"]
  SIG["signal L, R<br/>(processed)"] --> KS["K-weighting"]
  KR --> SB["energies per 10 ms sub-block"]
  KS --> SB
  SB --> GATE{"both pairs above<br/>-70 LUFS?"}
  GATE -->|yes| WIN["window sums:<br/>last window seconds"]
  GATE -->|no| HOLD["target holds"]
  WIN --> T["target = sqrt(reference sum / signal sum)<br/>within ±maxGain, held while freeze"]
  T --> SM["one-pole smoothing"]
  HOLD --> SM
  SIG --> MUL["signal × gain"]
  SM --> MUL
```

Both pairs are K-weighted with `c/lib/k_weighting.h`, and their energies are summed per sub-block of round(sample rate / 100) samples. At the end of each sub-block in which both pairs are above −70 LUFS, the target gain becomes the square root of the reference's energy over the signal's, each summed over the counted sub-blocks of the last `window` seconds. That is the ratio of their BS.1770 loudness over the same stretches of time, clamped to ±`maxGain`. The gain follows the target through a one-pole smoother with the time constant `smoothing`, per sample. There is no latency: the gain reflects the window that ends at the latest sub-block.

### Silence

At the end of a sub-block in which either pair is at or below −70 LUFS, BS.1770's absolute gate, the target holds its value and the sub-block counts as zero energy for both. A silent signal therefore never drives the gain up, a signal that a processor gates is not boosted for its gaps, and a reference that stops, such as a dry source ending under a processed reverb tail, leaves the tail at the gain it had. The gain starts at 0 dB after init and after a reset, and never leaves ±`maxGain`. Gating both pairs on the same sub-blocks keeps the ratio a like-for-like comparison: gating each window on its own would let a stopped reference drag the gain down for a whole window before any gate saw silence (loudness_match.h).

### Inputs and parameters

The four inputs are reference left, reference right, signal left and signal right, in that order; the two outputs are the matched signal's left and right. The parameters are `window` (s, 0.01 to 30, default 3, the short-term window, rounded to whole 10 ms sub-blocks), `maxGain` (dB, 0 to 60, default 24), `smoothing` (s, 0 to 10, default 0.5; at 0 the gain steps every 10 ms) and `freeze` (off or on; the target holds while on). A rectangular window of a known length gives a gain that settles within that length, which an exponential average only approaches (loudness_match.h). `window`, `maxGain` and `freeze` take effect at the end of the next sub-block, where the target is computed, and `smoothing` on the next sample. A window change recomputes the sums over the new length from the 30 s of sub-blocks the module keeps.

### Verification

VERIFIED (`tests/utilities/loudness_match.test.ts` at 48 kHz with stereo noise; the measured values are the ones loudness_match.h records):

| Case | Measured | Test bound |
|---|---|---|
| a copy of the reference at −6 dB, after 5 s | equals the reference within 7e-6 of full scale | 1e-5 |
| a copy lowpassed at 2 kHz, 12.6 LU quieter | the reference's loudness within 0.01 LU | 0.05 LU |
| a signal at about −116 LUFS | the gain stays at 0 dB | exact |
| the reference stops, the signal goes on | the gain moves 0.014 dB while the K-weighting filters ring out, then holds | 0.02 dB, then 1e-6 relative |
| a −6.02 dB copy gated 1 s on, 1 s off | +6.05 to +6.08 dB | 6.02 dB ±0.1 |
| 40 dB too quiet or too loud, `maxGain` 12 dB | +12 and −12 dB | 1e-5 relative |
| `freeze` from the 5th second while the signal's level drops 6 dB | the gain holds | 1e-4 relative |
| `smoothing` 0, one window of 0.5 s after a level step | the new gain within 2e-6 | 1e-5 |

Without the shared gate, the gated case would ask for +7.8 to +10.8 dB: in a 3 s window that holds 1 or 2 s of the signal at −6 dB, the signal has a twelfth or a sixth of the reference's energy.

## Mixer

The mixer sums its slots at unity, as requested: stereo L is every stereo slot's left plus every mono slot, R likewise, so a mono slot is doubled onto both sides. Mode auto gives mono only when no slot is stereo; mono and stereo force it. The hard part is mono from stereo: (L + R) / 2 loses a low end whose channels cancel, and stereo bass often does (a polarity-flipped channel, a wide synth, an M/S-processed kick).

The downmix is D = (L + R) / 2 + (cL LP(L) + cR LP(R)) / 2, with LP a first-order lowpass at 200 Hz and each c either 0 or -2, so a flipped channel's low end passes a first-order allpass, a polarity flip at DC. The flip (none, L or R) is whichever gives D the most energy over 50 ms, with a 0.3 margin, and the coefficients glide over 10 ms. Unflipped, D is exactly (L + R) / 2, so L = R = x gives x bit for bit and in-phase content keeps its phase against mono slots. The header has the derivation and the cited literature.

Five candidates compared by the unit that built it (2026-12-07, 48 kHz test signals in double; dB against the ideal: the shared source itself, or (L + R) / 2 for decorrelated content):

| Signal | (L+R)/2 | LR4 polarity | STFT align | STFT align + energy | Chosen |
|---|---|---|---|---|---|
| L = R = x | exact | exact | 2.3e-14 | 2.3e-14 | exact |
| anti-phase bass | -inf | -0.13 | 0.00 | 0.00 | -0.44 |
| 55 Hz at ±90° | -3.01 | -3.01 | 0.00 | 0.00 | -1.22 |
| 55 Hz at ±135° | -8.34 | -3.68 | 0.00 | 0.00 | -0.07 |
| wide decorrelated noise | 0.00 | +0.01 | +0.89 | +2.37 | 0.00 |
| latency | 0 | 0 | 42.7 ms | 42.7 ms | 0 |

Why not the STFT phase alignment, the only candidate that fixes 90°: every mode would have to carry its 42.7 ms so that a mode switch does not jump in time, and it lifts decorrelated noise by 0.9 dB, for the last 1.2 dB at 90°. Why not a Linkwitz-Riley band split: its flipped band lags 46° at 55 Hz and makes the 90° case worse (-8.7 dB on bass noise), and its allpass on every mono output cancels against the same signal in a mono slot at the crossover.

Limits, VERIFIED on test signals (the header's measurements): one choice serves the whole low band, so a centered kick and an anti-phase bass in one slot let the louder one win; an anti-phase kick right after in-phase bass loses its first 30 ms; spaced-microphone delays keep their comb. The margin and the average were tuned on these measurements, not by listening. On the docs card (Chromium, 2026-12-07), the groove with its right channel inverted, mixed to mono, keeps -16.9 dB below 200 Hz where a plain (L + R) / 2 of it falls to -41.5 dB; the groove itself reads -16.4 dB both ways.

## Resampler

The resampler converts a whole recording to another sample rate. It is a tool, not a processor, because the engine's contract is one output frame per input frame (`plans/2026-12-04_20-17_effects-loudness-api.md`, decision 2), and a conversion changes the number of frames. Like the [FFT](../analysis/ARCH.md), it has its own Wasm module and API instead of `render` and `live`:

- `resample(recording, sampleRate, { quality })` resolves to `{ sampleRate, channels }` with as many channels as the recording, each round(frames × new rate / old rate) frames long, halves rounded up. Equal rates return copies.
- `create(quality)` resolves to a `Resampler` whose kernel table is built once; its `resample(recording, sampleRate)` converts recording after recording.
- Both rates lie between 1 kHz and 768 kHz, and the ratio need not be rational. Rates outside that range, a recording without channels, channels of unequal length and an unknown quality are rejected with a `RangeError`.

Output sample k is the input at time k / new rate, so the first output sample sits on the first input sample and both recordings cover the same time. Samples outside the recording count as 0.

The method is Smith and Gossett's bandlimited interpolation (ICASSP 1984): each output sample is a sum of input samples weighted by a lowpass kernel, a sinc under a Kaiser window, on the scale of the lower of the two rates, so one kernel rejects images when converting up and aliases when converting down. The kernel is stored once per quality as a table of points per sample of the lower rate and read with linear interpolation between neighboring points, so the table does not depend on the ratio and an irrational ratio costs what a rational one does.

An exact polyphase bank, one filter per output phase, needs a rational ratio with a small denominator (147 phases for 48 to 44.1 kHz, none for an irrational ratio) and a table per ratio; the interpolated table costs about four times the operations per tap of a plain dot product. Linear or cubic interpolation of the samples would alias far above −80 dB (resampler.h).

| Quality | Passband | Stopband | Kernel | Table |
|---|---|---|---|---|
| `fast` | to 0.80 of the lower Nyquist frequency | from that Nyquist frequency, at least 80 dB down | 52 taps of the lower rate | 512 points per sample |
| `high` (default) | to 0.90 | from that Nyquist frequency, at least 120 dB down | 158 taps | 2,048 points per sample |

The stopband starts at the lower rate's Nyquist frequency: converting down, content above it folds back attenuated by at least the stopband attenuation, and converting up, the images above the input's Nyquist frequency are attenuated as much.

VERIFIED (`tests/utilities/resampler.test.ts`; measured values from resampler.h and the test's comments):

- On noise peaking at 0.5, from 48 to 44.1, 44.1 to 48, 48 to 96 and 96 to 44.1 kHz and from 44.1 kHz by the irrational factor √2, the output equals a double-precision reference of this kernel within 1.4e-5 (fast) and 1.2e-7 (high); at the extremes, 768 kHz to 1 kHz and back up, within 3e-5.
- Sines measure a passband ripple of 4.7e-4 dB (fast) and 2.2e-6 dB (high) up to the passband edge; the aliases of tones converted down and the images of tones converted up are at −80.4 dB (fast) and −125.7 dB (high) at most.
- A 997 Hz and a 15 kHz sine of 0.5 converted between 44.1, 48 and 96 kHz differ from the ideal sine at the new rate, frequency and phase included, by at most 3.4e-5 (fast) and 1.8e-7 (high).
- From 48 to 44.1 kHz and back, a sum of sines up to 17 kHz returns with an error of −83 dB (fast) and −130 dB (high).
- The lengths follow round(frames × new rate / old rate); one converter gives the same samples conversion after conversion.

VERIFIED (`make e2e`, `output/e2e-offline.json` of 2026-12-04): in the installed package, a 997 Hz and 15 kHz pair of tones converted from 48 to 44.1 kHz and back returned with an error of −135.7 dB.

The C core, `c/utilities/resampler.h`, also streams: glue code writes the input in blocks and reads the outputs that the written input completes. A stream's latency is the kernel's reach in input samples, but its outputs stay aligned to the input's time, so the last outputs need zeros written past the end; the TypeScript function does that. The table and a history sized for the widest kernel, a 768:1 conversion down, live in caller-owned memory.

## Shared decisions of the Vital ports

### Control-rate outputs on the 64-sample grid

Vital computes a meter reading or a portamento value once per `process()` call. The ports do that every 64 samples counted from the stream start and hold the result:

- peak_meter's readings change on the last sample of each block, so they include every sample up to it, and hold until the next block ends.
- portamento_slope computes Vital's `process(64)` at a block's start and holds that value for the block.

A parameter change, including the legato switch, takes effect at the next 64-sample boundary. loudness_match, which is not a port, works on its own 10 ms sub-blocks instead.

### Triggers as parameter events

legato_filter and portamento_slope are generators: their inputs, the voice trigger included, are parameters. legato_filter's `trigger` takes a code of Vital's `VoiceEvent` (2 is a note-on, 5 a note-off, 1 to 6 in all; c/lib/utils.h) and acts on the event's own sample, like Vital's trigger offset; two triggers on one sample keep the last. portamento_slope's `noteOn` acts at the next 64-sample boundary, where its value is computed. VERIFIED (`tests/utilities/legato_filter.test.ts`): triggers land on their own sample while a legato change waits for the next boundary.

### Constants in samples

peak_meter keeps Vital's constants in samples, because Vital's meter runs at the host rate: the window and decay of 8,096 samples are 0.169 s at 48 kHz, and the hold of 50,000 samples, rounded up to whole blocks, is 1.04 s. At 96 kHz the same constants last half as long.

## Vital's behavior kept, and deviations

VERIFIED (the headers named in the table, with the tests they cite):

| Module | Kept from Vital | Deviation |
|---|---|---|
| [peak_meter](peak_meter.h) | a block's peak is its largest magnitude, compared after the decay | a reset clears the readings on its sample; the 64-sample grid stays |
| [legato_filter](legato_filter.h) | the initial last event is a note-off | Vital carries one trigger per call; the port filters triggers on different samples of a block one after the other |
| [portamento_slope](portamento_slope.h) | a time of 1 ms or less bypasses the glide; without `force`, a note-on with one key held jumps to the target | none |
