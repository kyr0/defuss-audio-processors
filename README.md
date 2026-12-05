# defuss-audio-processors

Single-purpose audio processors written in C and compiled to WebAssembly. Each processor does one job: a filter filters, a reverb makes a tail, a pitch detector measures. Of the 41 processors, 31 are ported from the synthesizer Vital and keep the controls their Vital processor has, such as the delay's feedback and wet mix; the other ten are this library's own and leave mixing, feedback and dry/wet balance to your own glue code. The package also holds three tools that are not processors: an FFT, a sample-rate converter and a tap detector that turns taps on a table into kick events. Every processor has an offline export that renders arrays in browsers, Node and Bun, and a live export that runs it in an AudioWorklet whose audio and control move through [ringbuf.js](https://github.com/padenot/ringbuf.js) rings.

## Try every module in the browser

`docs/` is a static page with one card per export: the 41 processors and the 6 tools. Each card runs its module live, in an AudioWorklet between rings while its knobs send control events, or offline, rendering the selected recording and playing the result; its status line reports how fast the render ran. The input is one of four recordings in `docs/audio/`, synthesized by `scripts/docs-audio.ts`: an electric piano playing C, Am, F and G, drums and bass at 100 BPM and a sung melody, mixed through this package's chorus, plate and limiter and set to -16 LUFS by its loudness meter, and dry plucks with silence between them. The delays, reverbs and the gate start on the plucks and the analyzers on the page's input, each with its own input picker; the analyzers also take the microphone, live or as a 5 s take that Render analyses. Live, a microphone feeds the analyzers without being played back, so speakers cannot feed it back. Every card that plays a module has an on/off switch that crossfades to the input without clicking, and the cards with an input a "match loudness" switch, on by default, that plays the module at the input's loudness through `utilities/loudness_match`; the bottom bar shows the live chain's processing delay in ms.

`make docs` rebuilds the site and `make start` serves it at http://127.0.0.1:8484/ (`DOCS_PORT` in `.env` picks another port; `make stop` ends it, `make log` shows its requests). Any static file server works as well, and GitHub Pages publishes it from the `docs/` folder of the branch. The host needs to send no COOP or COEP header: `docs/coi.js` is a service worker that adds both, because live mode needs `SharedArrayBuffer`. VERIFIED: `make e2e` serves `docs/` without those headers to Chromium 151, which runs every card offline and live with sound at the output and requests nothing from another origin; the chord card names C, Am, F and G on the keys recording, the sung-notes card finds the melody's nine notes, and the tap card finds at least 16 taps in the groove.

## Processors

Modules are grouped by what they do. Each processor's import path exports it under the name in the table, plus `spec`, `load`, `render` and `live`; the FFT's path exports `create` and `fft`, the resampler's `resample`, `create` and `resampler`, and the tap detector's `detectTaps`, `TapDetector` and the calibration and rhythm functions of [Tap detection](#tap-detection). "One per input" means one output channel per input channel, as many as you pass; a generator takes no input and makes the stated outputs. Each group's `c/<group>/ARCH.md` explains its modules, and each header `c/<group>/<module>.h` documents one module, its Vital source and its measurements.

### Filters ([c/filters/ARCH.md](c/filters/ARCH.md))

| Import path | Export | Job | Channels | Origin |
|---|---|---|---|---|
| `defuss-audio-processors/filters/dc_filter` | `dcFilter` | DC blocker: a fixed highpass with a one-second time constant | one per input | Vital |
| `defuss-audio-processors/filters/onepole_filter` | `onepoleFilter` | Lowpass or highpass, 6 dB per octave, with an exact cutoff | one per input | Vital's stage, exact coefficient |
| `defuss-audio-processors/filters/trapezoidal_svf` | `trapezoidalSvf` | State-variable filter with the eight RBJ cookbook responses | one per input | this library |
| `defuss-audio-processors/filters/svf_filter` | `svfFilter` | Vital's digital state-variable filter: pass blend, six styles, drive | one per input | Vital |
| `defuss-audio-processors/filters/sallen_key_filter` | `sallenKeyFilter` | Vital's "analog" Sallen-Key filter with saturating resonance | one per input | Vital |
| `defuss-audio-processors/filters/ladder_filter` | `ladderFilter` | Vital's Moog-style ladder filter | one per input | Vital |
| `defuss-audio-processors/filters/diode_filter` | `diodeFilter` | Vital's 24 dB diode ladder filter | one per input | Vital |
| `defuss-audio-processors/filters/dirty_filter` | `dirtyFilter` | Vital's "dirty" filter, which saturates harder as it resonates | one per input | Vital |
| `defuss-audio-processors/filters/formant_filter` | `formantFilter` | Four bandpasses on vowel formants, moved between vowels | one per input | Vital |
| `defuss-audio-processors/filters/comb_filter` | `combFilter` | Comb and flanger with filtered feedback | one per input | Vital |
| `defuss-audio-processors/filters/phaser_filter` | `phaserFilter` | 4, 8 or 12 allpass stages summed with the dry signal | one per input | Vital |
| `defuss-audio-processors/filters/linkwitz_riley_filter` | `linkwitzRileyFilter` | Crossover into a low and a high band that sum to an allpass | 2 in; 4 out: low left, low right, high left, high right | Vital |
| `defuss-audio-processors/filters/iir_halfband_decimator` | `iirHalfbandDecimator` | Decimation by 2 through allpass chains, each output held for 2 frames | one per input | Vital |
| `defuss-audio-processors/filters/fir_halfband_decimator` | `firHalfbandDecimator` | Decimation by 2 through a linear-phase FIR, each output held for 2 frames | one per input | Vital |
| `defuss-audio-processors/filters/decimator` | `decimator` | Decimation by 1, 2, 4 or 8, each output held for as many frames | one per input | Vital |
| `defuss-audio-processors/filters/upsampler` | `upsampler` | Upsampling by 1, 2, 4 or 8 through sample repetition | one per input | Vital |

### Effects ([c/effects/ARCH.md](c/effects/ARCH.md))

| Import path | Export | Job | Channels | Origin |
|---|---|---|---|---|
| `defuss-audio-processors/effects/adaa_saturate` | `adaaSaturate` | Antialiased waveshaper (tanh, hard clip, cubic) | one per input | this library |
| `defuss-audio-processors/effects/distortion` | `distortion` | Vital's six waveshapers and degraders behind one drive control | one per input | Vital |
| `defuss-audio-processors/effects/compressor` | `compressor` | Three-band compressor with upward compression or expansion | one per input | Vital |
| `defuss-audio-processors/effects/phaser` | `phaser` | Phaser filter swept by a triangle LFO, mixed with the dry signal | 2 in, 2 out | Vital |
| `defuss-audio-processors/effects/delay_line` | `delayLine` | Fractional delay line with a gliding time | one per input | this library |
| `defuss-audio-processors/effects/delay` | `delay` | Vital's stereo feedback delay, ping-pong styles included | 2 in, 2 out | Vital |
| `defuss-audio-processors/effects/plate` | `plate` | Dattorro plate reverb, wet signal only | 1 in, 2 out | this library |
| `defuss-audio-processors/effects/gate` | `gate` | Noise gate with hysteresis, hold and a closed-gain range, detection linked across channels | one per input | this library |
| `defuss-audio-processors/effects/limiter` | `limiter` | True-peak lookahead limiter with one gain for both channels; its lookahead is its latency | 2 in, 2 out | this library |
| `defuss-audio-processors/effects/reverb` | `reverb` | Vital's 16-line feedback-delay-network reverb with chorus and predelay | 2 in, 2 out | Vital |
| `defuss-audio-processors/effects/chorus` | `chorus` | Vital's chorus: up to four voice pairs of modulated delays | 2 in, 2 out | Vital |
| `defuss-audio-processors/effects/flanger` | `flanger` | Vital's flanger: a short feedback delay swept by a triangle LFO | 2 in, 2 out | Vital |
| `defuss-audio-processors/effects/equalizer` | `equalizer` | Vital's 3-band EQ: low shelf or high pass, peak or notch, high shelf or low pass | one per input | Vital |

### Analysis ([c/analysis/ARCH.md](c/analysis/ARCH.md))

| Import path | Export | Job | Channels | Origin |
|---|---|---|---|---|
| `defuss-audio-processors/analysis/yin` | `yin` | YIN pitch detector | 1 in; 2 out: Hz and confidence | this library |
| `defuss-audio-processors/analysis/fft` | `create`, `fft` | Real FFT of one size; not a processor | an API, see [FFT](#fft) | this library |
| `defuss-audio-processors/analysis/tapping` | `detectTaps`, `TapDetector`, `measureRoom`, `learnTaps`, ... | Finds taps on a table in a microphone signal, with a tempo, a clock and kick events from them; not a processor | an API, see [Tap detection](#tap-detection) | defuss-drum-machine |
| `defuss-audio-processors/analysis/basic_pitch` | `noteActivations`, `sliceActivation`, `BasicPitch` | Spotify's Basic Pitch note model: activations of the 88 piano notes per 11.6 ms frame of a 2 s window; not a processor | an API, see [Note activations](#note-activations-basic-pitch) | Spotify Basic Pitch (Apache-2.0) |
| `defuss-audio-processors/analysis/chords` | `rankAudio`, `ChordGesture`, `rankNotes`, `learnProfile`, ... | Ranks up to five chord names for one strum, held chord or set of notes; not a processor | an API, see [Chord ranking](#chord-ranking) | defuss chord-ranking lab |
| `defuss-audio-processors/analysis/sung_notes` | `SungNotes`, `sungNotes`, `combine` | Collects the stable notes one singer sings while a chord slot is held, for chord spelling; not a processor | an API, see [Sung notes](#sung-notes) | this library |
| `defuss-audio-processors/analysis/loudness_meter` | `loudnessMeter` | EBU R 128 loudness meter: momentary, short-term and integrated loudness, loudness range, maximum true peak | 2 in; 7 out: the readings, each held for 100 ms | this library |

### Modulators ([c/modulators/ARCH.md](c/modulators/ARCH.md))

| Import path | Export | Job | Channels | Origin |
|---|---|---|---|---|
| `defuss-audio-processors/modulators/envelope` | `envelope` | DAHDSR envelope with curved stages | generator, 1 out | Vital |
| `defuss-audio-processors/modulators/synth_lfo` | `synthLfo`, `customShape` | LFO with Vital's shapes or a drawn one, free, tempo-synced or keytracked | generator, 2 out | Vital |
| `defuss-audio-processors/modulators/random_lfo` | `randomLfo` | Random LFO: perlin noise, sample and hold, half sine or Lorenz attractor | generator, 2 out | Vital |
| `defuss-audio-processors/modulators/trigger_random` | `triggerRandom` | A random value per note-on | generator, 1 out | Vital |

### Producers ([c/producers/ARCH.md](c/producers/ARCH.md))

| Import path | Export | Job | Channels | Origin |
|---|---|---|---|---|
| `defuss-audio-processors/producers/sample_source` | `sampleSource` | Plays a recording, transposed, once, looped or bouncing | generator, 2 out | Vital |
| `defuss-audio-processors/producers/noise` | `noise` | White, pink, brown, blue, violet or velvet noise at a set RMS level, seeded | generator, 2 out | this library |

### Utilities ([c/utilities/ARCH.md](c/utilities/ARCH.md))

| Import path | Export | Job | Channels | Origin |
|---|---|---|---|---|
| `defuss-audio-processors/utilities/peak_meter` | `peakMeter` | Peak, RMS and remembered peak per channel | 2 in; 6 out: peak, RMS, remembered peak, each left then right | Vital |
| `defuss-audio-processors/utilities/legato_filter` | `legatoFilter` | Passes voice triggers, dropping a note-on after a note-on while legato is on | generator, 1 out | Vital |
| `defuss-audio-processors/utilities/portamento_slope` | `portamentoSlope` | A pitch in MIDI notes that glides to its target after a note-on | generator, 1 out | Vital |
| `defuss-audio-processors/utilities/loudness_match` | `loudnessMatch` | Plays a processed signal at the loudness of its dry source, for A/B listening | 4 in: dry left, right, processed left, right; 2 out | this library |
| `defuss-audio-processors/utilities/resampler` | `resample`, `create` | Converts a recording to another sample rate; not a processor | an API, see [Resampling a recording](#resampling-a-recording) | this library |

### Parameters

Each processor's `spec.params` lists every parameter with its default, range and unit; the source is `src/<group>/<module>.ts`. The Wasm module clamps values to those ranges. trapezoidal_svf, onepole_filter, linkwitz_riley_filter and the plate also clamp their frequencies to 0.49 × the sample rate. Enumerated parameters take the index of their value name.

A parameter event reaches the processor on its exact frame. This library's own processors and onepole_filter act on that sample; loudness_meter and loudness_match take it there, and their output shows it where their 100 ms step or 10 ms sub-block ends. The other ports from Vital apply it at the next 64-sample boundary counted from the stream start, because Vital applies a change once per `process()` call; envelope and legato_filter act on a trigger's own sample. [ARCH.md](ARCH.md#ports-from-vital) explains the rule and its exceptions.

## Install

```sh
bun add defuss-audio-processors
```

## Offline rendering

`render` returns one `Float32Array` per output channel. An event sets a parameter at an exact frame, and `{ frame, reset: true }` clears the processor's state there (filter memory, delay lines, reverb tail), as `control.reset` does live. [Parameters](#parameters) says when a port from Vital acts on a parameter event.

```ts
import { trapezoidalSvf } from 'defuss-audio-processors/filters/trapezoidal_svf';
import { plate } from 'defuss-audio-processors/effects/plate';

const [left, right] = await trapezoidalSvf.render({
  sampleRate: 48000,
  input: [inLeft, inRight],
  params: { mode: 0, cutoff: 800, q: 2 },
  events: [
    { frame: 24000, param: 'cutoff', value: 4000 },
    { frame: 36000, reset: true }, // clear the filter memory
  ],
});
const wet = await plate.render({ sampleRate: 48000, input: [left], params: { decay: 2.5 }, tail: 3 });
```

Events on one frame apply in the order you list them, so a reset listed after a note-on of its frame cancels that note-on. A reset keeps the parameters. A reset clears all audio state, so silence after a reset gives exactly a fresh instance's output (`tests/runtime.test.ts` checks every processor). A port from Vital keeps the control state Vital's reset keeps: its 64-sample grid, parameter glides and LFO phases. `render` rejects an event whose frame is not a finite number and a reset event that also carries `param` or `value`.

`ramp(param, from, to, startFrame, frames, step)` builds the events of a linear parameter ramp, one step every `step` frames (default 32). For streaming or custom loops, `createEngine(spec, await processor.load(), sampleRate, channels)` returns the `Engine` that `render` uses: fill `engine.inputs`, call `engine.process(frames)` with at most `engine.block` frames, read `engine.outputs`.

### Generators

The modulators, sample_source, noise, legato_filter and portamento_slope are generators: they take no input, so `render` takes a number of `frames` instead. A trigger is a parameter event, such as a `gate` of 1 for a note-on and 0 for a note-off:

```ts
import { envelope } from 'defuss-audio-processors/modulators/envelope';

const [env] = await envelope.render({
  sampleRate: 48000,
  frames: 48000,
  params: { attack: 0.01, decay: 0.2, sustain: 0.5, release: 0.3 },
  events: [
    { frame: 0, param: 'gate', value: 1 },     // note-on
    { frame: 24000, param: 'gate', value: 0 }, // note-off
  ],
});
```

envelope and legato_filter act on a trigger's own sample; synth_lfo, random_lfo, trigger_random, sample_source and portamento_slope act on a note-on at the next 64-sample boundary. noise has no trigger: a `seed` event restarts its sequence on that sample. `customShape(points)` from the synth_lfo entry point returns the events that draw a custom LFO shape. Live, a generator has no input rings and makes one render quantum per audio callback.

### Playing a recording

`sampleSource` plays a recording in the layout Web Audio uses: planar float32 channels at the recording's own sample rate. It takes 1 or 2 channels at 1 kHz to 768 kHz, and sizes its capacity to the recording unless you pass `capacity`.

```ts
import { sampleSource } from 'defuss-audio-processors/producers/sample_source';

// buffer: any AudioBuffer, for example from AudioContext.decodeAudioData
const sample = { sampleRate: buffer.sampleRate, channels: [buffer.getChannelData(0)] };
const [left, right] = await sampleSource.render({
  sampleRate: 48000,
  frames: 96000,
  sample,
  params: { transpose: 7 },                              // a fifth up
  events: [{ frame: 48000, param: 'noteOn', value: 1 }], // play again from the start
});
```

Playback starts on the first sample and starts again at the next 64-sample boundary after each `noteOn` event. `sampleSource.live(context, { sample })` copies the recording into the worklet before its first quantum, and `loadSample` swaps it while the node runs (see [Live processing](#live-processing)).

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

### Tap detection

The tap detector finds the contacts of fingers or sticks on a table in a mono microphone recording and dates each one to about 1 ms; its rhythm functions turn contact times into a tempo, a clock and MIDI kick events. It is ported from the tapping module of defuss-drum-machine, by the same author, with the same function names and profile JSON, so a profile saved there loads here. It is calibrated for one microphone, desk and room: about 2.4 s of room tone (`measureRoom`), then 3 to 32 short windows holding one tap each (`learnTaps`), and optionally 3 to 32 windows of sounds to ignore, such as keystrokes (`learnDistractors`). The input is mono `Float32Array` PCM at 16 to 96 kHz.

```ts
import { detectTaps, kickEvents, learnTaps, measureRoom, quantizeKicks, refineCountIn } from 'defuss-audio-processors/analysis/tapping';

export async function transcribeKickTake(roomPCM: Float32Array, isolatedTapClips: Float32Array[], performancePCM: Float32Array, sampleRate: number) {
  const room = await measureRoom(roomPCM, sampleRate);
  const profile = await learnTaps(room, isolatedTapClips); // JSON-serializable: store it per microphone and desk
  const raw = await detectTaps(performancePCM, profile);
  const lead = raw.slice(0, 4).map((t) => t.time); // four count-in taps on the quarters
  const clock = refineCountIn(lead, raw.slice(4)); // the next quarter after the count-in is beat one
  if (!clock) return { raw, clock, profile };
  const kicks = quantizeKicks(raw.slice(4), clock, { division: 4 }); // snapped to sixteenths, raw times kept
  return { raw, clock, profile, kicks, midi: kickEvents(kicks, sampleRate, clock.downbeat) };
}
```

Each tap has its `frame` and `time` (the attack), `reportedFrame` (where the detector decided), a MIDI `velocity`, `snrDb`, `similarity` to the learned taps and `lowHighDb`. For a stream, `TapDetector.open(profile)` returns a detector whose `push(block)` takes blocks of any size and returns the taps they complete, and `finish()` flushes the last one. A tap is reported once the audio to half an analysis window plus 8 ms past its onset has arrived; VERIFIED (`reference.json`, 24 kHz): 46 ms after the attack at the 95th percentile. `estimatePulse(times)` proposes tempos for free playing, `anchoredClock(bpm, downbeat)` takes a known transport, and `groupTaps(taps, profile.roll)` or a `TapGestureGrouper` keeps one kick per multi-finger roll when the calibration learned one. `TapSpectrum.open(rate)` exposes the detector's per-hop features: seven band powers, four 1 ms energies, the clip count and the peak.

VERIFIED (`tests/analysis/tapping.test.ts`, against the original's output recorded in `tests/fixtures/analysis/tapping/reference.json`): on the original's evaluation, 16 takes with 400 contacts built from CC0 recordings of real taps plus natural takes, finger rolls and background noise, the port reports the original's taps frame for frame and reproduces its results: 397 of 400 contacts with 3 extras, and 334 of 336 kicks on their sixteenth after a count-in. VERIFIED (`make e2e`): Node and Chromium find the ten taps of `input/tap-example.wav` with the original's saved profile at the same frames. [c/analysis/ARCH.md](c/analysis/ARCH.md#tap-detection) has the method, the evaluation and the measurements.

### Chord ranking

The chord ranker names the chord of one audio gesture, such as a strum, a held chord or voices singing together, or of a set of notes. It returns up to five names out of 240 (12 roots times 20 qualities, from triads to ninths) or out of the 24 major and minor triads. It is ported from the defuss chord-ranking lab (`plans/defuss-chord-ranking`, MIT) with the lab's option names and JSON output. The audio input is a `Recording` at 8 to 192 kHz; the ranker converts it to 22,050 Hz, trims the room tone at both ends and pools five slices of 550 ms across the gesture.

```ts
import { ChordGesture, rankAudio, rankNotes } from 'defuss-audio-processors/analysis/chords';

export async function nameChord(take: { sampleRate: number; channels: Float32Array[] }, liveBlocks: Float32Array[]) {
  const ranked = await rankAudio(take, { palette: 240 }); // { palette, bass_hint, choices: [{ chord: 'C:maj', score }] }
  const gesture = await ChordGesture.open({ sampleRate: take.sampleRate }); // while the chord slot is held
  for (const block of liveBlocks) gesture.push(block);
  const held = gesture.finish(); // the same ranking as rankAudio on the whole gesture
  const named = rankNotes(['C3', 'E', 'G', 'A'], { bass: 'C', complete: true }); // C:maj6 and A:min7/C tie
  return { ranked, held, named };
}
```

A ranking's `score` is a relative template similarity, not a probability; a gesture without signal returns `status: 'silence'`, one without pitch evidence `status: 'no_pitch_evidence'`. The `engine` option picks the evidence: `basic-pitch` (the default, as in the lab: the note activations of [Basic Pitch](#note-activations-basic-pitch), whose module loads on first use), `fusion`, `nnls` (harmonic note templates fitted by nonnegative least squares) or `chroma` (spectral peaks). In the lab's study, Basic Pitch put the labelled chord first on 120 of 144 guitar takes and the exact sung pitch classes first on 58 of 58 quartet windows; fusion did on 96 and 27, in about a sixth of the time. `first: true` ranks only the first 550 ms. `rankNotes` takes note names or MIDI numbers, so the notes of [Sung notes](#sung-notes) rank directly, with `bass`, `root` and `complete` (unplayed chord tones count against a chord) and `equally_scored_at_cutoff` for ties the five hide. `learnProfile({ templates, validation })` fits an instrument profile from labelled takes, and `rankWithProfile(profile, take)` then returns probabilities conditional on the 24 major and minor triads.

VERIFIED (`scripts/chords-eval.mjs`, 2026-12-05, Node 26.13.1): on the lab's four corpora the port returns the lab's recorded top five and rank for every gesture: 147 isolated guitar takes, 58 vocal-quartet windows and 2,160 GuitarSet accompaniment events, in every engine, timing, palette and label type the lab recorded (29,042 rows), and all 144 profile rankings; every total of the lab's study is reproduced, in Node 26.13.1 and Bun 1.4.3. VERIFIED (`make e2e`): Node and Chromium rank the lab's C-major guitar take `input/c-major.wav` (severyn-k, CC BY 4.0) C:maj, C:maj7, C:maj6, C:add9, C:7 with Basic Pitch, whole and pushed in 128-frame blocks, and C:maj, C:maj7, C:5, C:add9, C:7 with fusion. [c/analysis/ARCH.md](c/analysis/ARCH.md#chord-ranking) has the method, the lab's accuracy figures and the measurements.

### Note activations (Basic Pitch)

Basic Pitch is Spotify's lightweight polyphonic note model (Bittner et al., ICASSP 2022). This module runs its ONNX export in Wasm, without an ONNX runtime: for a window of up to 43,844 samples (2 s) at 22,050 Hz it returns the activation of each of the 88 piano notes (MIDI 21 to 108) in each of 172 frames, 256 samples apart. The chord ranker's default engine uses it; it also serves any polyphonic note evidence, such as a piano roll for transcription.

```ts
import { noteActivations, sliceActivation } from 'defuss-audio-processors/analysis/basic_pitch';

export async function loudestNote(slice: Float32Array /* 22,050 Hz, at most 43,844 samples */) {
  const roll = await noteActivations(slice); // Float32Array(172 * 88): [frame * 88 + note], note 0 = MIDI 21
  const mean = await sliceActivation(slice); // per note, the mean of max(activation - 0.1, 0) over the slice's frames
  return { roll, midi: 21 + mean.indexOf(Math.max(...mean)) };
}
```

Audio at other rates needs converting first; the chord ranker does that itself. `basicPitch.create()` gives a model in its own Wasm instance, for a worker. VERIFIED (`tests/analysis/basic_pitch.test.ts`, `scripts/basic-pitch-eval.mjs`, 2026-12-05): the activations equal onnxruntime 1.32.0's within 5.1e-4 on the test signals and within 7.5e-5 on all 793 slices of the chord lab's guitar and quartet corpora, where onnxruntime itself is no closer to a float64 evaluation of the graph; sines at 110, 220, 440 and 880 Hz peak on MIDI 45, 57, 69 and 81.

### Sung notes

The sung-note accumulator lets one singer spell a chord note by note: while the user holds a chord slot, it tracks the voice with YIN and collects the notes that stay stable, and on release it returns them with the lowest one. Vibrato, breaths, brief octave slips of the pitch tracker and glides faster than about 6.7 semitones per second do not add or split notes. The input is mono `Float32Array` PCM at 16 to 96 kHz.

```ts
import { combine, SungNotes, sungNotes } from 'defuss-audio-processors/analysis/sung_notes';

export async function spellChord(sampleRate: number, blocks: Float32Array[], overdub: Float32Array) {
  const singer = await SungNotes.open({ sampleRate }); // one gesture at a time; finish() starts the next
  for (const block of blocks) singer.push(block); // singer.current() shows the notes so far
  const { notes, lowest } = singer.finish(); // notes: [{ midi, start, end, cents, confidence, voiced }]
  const parts = combine([{ notes, lowest }, await sungNotes(overdub, { sampleRate })]); // overdubbed parts
  return { notes, lowest, parts };
}
```

A note counts once its pitch has stayed within 40 cents of one semitone for 120 ms of voiced frames, judged on a 170 ms trimmed mean that cancels vibrato; a repeated note merges into the last one. The rules and their parameters (`fmin`, `fmax`, `threshold`, `voicing`, `floor`, `hop`, `smoothing`, `band`, `minDuration`, `tuning`) are in [c/analysis/ARCH.md](c/analysis/ARCH.md#sung-notes). `pushPitch(frequency, confidence)` takes frames from another pitch tracker instead of audio.

VERIFIED (`tests/analysis/sung_notes.test.ts`): synthetic bass, tenor and soprano phrases with vibrato, glides, scoops and breath noise at 22.05, 44.1 and 48 kHz give exactly their notes. VERIFIED (`scripts/sung-eval.mjs`, 2026-12-05): on the 58 stable 300 ms windows of the Cantoria vocal quartet's separately recorded parts, each part gives exactly the reference note (232 of 232), and the four parts combined give exactly the reference pitch-class set and bass in 58 of 58. VERIFIED (`make e2e`): Node and Chromium return the notes C4, E4 and G4 for a synthesized phrase, whole and in 128-frame blocks.

### Comparing processed and dry signals

An A/B comparison of a dry and a processed signal should judge the processing, not a difference in level. `loudnessMatch` takes the dry signal as its reference and the processed one as its signal, and outputs the processed signal at the dry one's loudness (ITU-R BS.1770-4, over the last `window` seconds), so switching between the two compares the processing, not the level:

```ts
import { adaaSaturate } from 'defuss-audio-processors/effects/adaa_saturate';
import { loudnessMatch } from 'defuss-audio-processors/utilities/loudness_match';

const dry = [left, right];
const driven = await adaaSaturate.render({ sampleRate: 48000, input: dry, params: { drive: 18 } });
const matched = await loudnessMatch.render({
  sampleRate: 48000,
  input: [...dry, ...driven], // reference left, right, then signal left, right
  params: { window: 3, maxGain: 24 },
});
// Play `dry` and `matched` in turn: they have the same K-weighted loudness.
```

The gain starts at 0 dB and settles over the first `window` seconds, smoothed with the time constant `smoothing` (0.5 s by default). VERIFIED (`tests/utilities/loudness_match.test.ts`, 48 kHz, default settings): a copy of the reference at −6 dB comes out equal to the reference within 1e-5 of full scale after 5 s. Wherever either input is at or below −70 LUFS, the gain holds: a gap in the processed signal is never boosted, and a reverb tail after the dry signal ends keeps the gain it had. `maxGain` bounds the gain either way. [c/utilities/ARCH.md](c/utilities/ARCH.md#loudness-match) has the signal flow and the measurements.

### Resampling a recording

`resample(recording, sampleRate)` converts a whole recording, in the layout `sampleSource` takes, to another rate. It is a tool, not a processor, because a processor keeps one output frame per input frame. Both rates lie between 1 kHz and 768 kHz, at any ratio, and each channel gets round(frames × new rate / old rate) frames.

```ts
import { create, resample } from 'defuss-audio-processors/utilities/resampler';

// buffer: any AudioBuffer
const recording = { sampleRate: buffer.sampleRate, channels: [buffer.getChannelData(0), buffer.getChannelData(1)] };
const at48k = await resample(recording, 48000); // quality 'high'

const converter = await create('fast'); // builds its kernel table once
const clips = recordings.map((r) => converter.resample(r, 44100)); // recordings: { sampleRate, channels }[]
```

`high`, the default, passes frequencies up to 0.90 of the lower rate's Nyquist frequency and attenuates aliases and images by at least 120 dB; `fast` passes up to 0.80 and attenuates by at least 80 dB with a third of the taps. VERIFIED (`tests/utilities/resampler.test.ts`): sines converted between 44.1, 48 and 96 kHz keep frequency, phase and level within 1.8e-7 (high) and 3.4e-5 (fast) of a 0.5 sine. [c/utilities/ARCH.md](c/utilities/ARCH.md#resampler) has the method and the measurements.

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

`loadSample(recording)` swaps the recording of a running sample_source. Playback goes on at the same position in the new recording. The worklet loads it between two render quanta, and the promise resolves with the frame from which the new recording plays. You cannot choose that frame, because it depends on when the message reaches the audio thread. The guarantee is exactness: every frame before it came from the previous recording, every frame from it on from the new one, as with an `Engine` that loads the recording after that many frames. The capacity stays what the node was created with, sized to the first `sample` unless you pass `capacity`. A longer recording is rejected with a `RangeError`, and the previous one keeps playing.

```ts
const player = await sampleSource.live(context, { sample, capacity: 10 }); // room for recordings up to 10 s
const from = await player.loadSample(other); // the frame the new recording plays from
player.control.set('noteOn', 1);             // then restart it from its beginning
```

The channels are copied on the main thread and their buffers transferred, so the audio thread receives them without a copy. It still copies them into the module and builds the band-limited copies there, which is the same work as loading `sample` at creation.

## C cores for glue code

The DSP lives in header-only C under `c/` in the published package. Each core is a struct plus `static inline` functions: `init(state, sample_rate)`, `set(state, param, value)`, `reset(state)`, a per-sample `tick` and a block `process`. Cores allocate nothing (cores with delay lines, coefficient tables, histograms or a recording take caller-owned memory), so glue code embeds them by value and the compiler fuses their ticks into one loop:

```c
#include "c/filters/trapezoidal_svf.h"
#include "c/effects/adaa_saturate.h"

typedef struct { dap_trapezoidal_svf tone; dap_adaa_saturate drive; } channel_strip;

static void strip_process(channel_strip *s, const float *in, float *out, uint32_t n) {
  for (uint32_t i = 0; i < n; i++) out[i] = dap_trapezoidal_svf_tick(&s->tone, dap_adaa_saturate_tick_tanh(&s->drive, in[i]));
}
```

`wasm/abi.h` turns such a module into a Wasm processor that this package's `Engine` and worklet can drive; `wasm/effects/plate.c` shows a module with fixed I/O. `c/analysis/fft.h`, `c/analysis/yin.h` and the tap detector's `c/analysis/tap_spectrum.h` use the vendored PFFFT, so a build that includes them also compiles `c/pffft/pffft.c`.

## Build from source

```sh
make setup   # mise tools (bun, node, wasi-sdk 34), locked packages, Chromium for the e2e
make test    # compile the Wasm modules, run the DSP and runtime tests
make e2e     # pack, install in a clean consumer, render input/e2e.wav, compare live with offline in Chromium, run every docs card
make docs    # rebuild the docs site in docs/ (make e2e fails while it is stale)
make start   # serve docs/ at http://127.0.0.1:8484/ in the background (DOCS_PORT); make stop ends it
make bench   # offline render speed, YIN's FFT vs direct A/B and the tap detector's evaluation under Node and Bun → output/
make metrics # Wasm size and per-instance memory of each module
make oracle  # rebuild Vital's original modules natively and re-record tests/fixtures/ (not needed for the tests)
```

## Measurements

VERIFIED: `make bench` on an Apple M5 Max (Node 26.13.1 and Bun 1.4.3, 2026-12-04, while other jobs held the load average near 7, so absolute figures may read up to 20% high) rendered 20 s of stereo noise at 48 kHz through each processor in the table (mono for single-input ones, 20 s of output for generators), best of five, including the copies into and out of Wasm memory. Modules with SIMD paths run their channels, voices, internal lines, consecutive samples or true-peak phases in four lanes; each header records its interleaved A/B against the scalar build, which load does not skew, because the builds alternate round by round.

| Processor | ns per sample, Node | ns per sample, Bun | Times realtime, Node |
|---|---|---|---|
| analysis/loudness_meter (stereo in, 7 readings out) | 6.9 | 8.4 | 1,518 |
| analysis/yin (window 2,048, hop 10 ms, per input sample) | 12.5 | 13.3 | 1,669 |
| effects/adaa_saturate, tanh | 9.3 | 8.7 | 1,122 |
| effects/adaa_saturate, cubic | 5.0 | 5.3 | 2,095 |
| effects/chorus | 21.8 | 21.6 | 477 |
| effects/compressor | 23.6 | 26.8 | 442 |
| effects/delay | 4.9 | 5.0 | 2,125 |
| effects/delay_line | 2.7 | 2.6 | 3,882 |
| effects/distortion | 1.8 | 1.8 | 5,692 |
| effects/equalizer | 9.3 | 10.4 | 1,114 |
| effects/flanger | 3.8 | 4.1 | 2,725 |
| effects/gate | 2.8 | 2.9 | 3,697 |
| effects/limiter (5 ms lookahead) | 5.6 | 5.9 | 1,850 |
| effects/phaser | 25.6 | 25.5 | 407 |
| effects/plate (mono in, stereo out, per input sample) | 7.3 | 7.5 | 2,839 |
| effects/reverb | 24.6 | 26.8 | 424 |
| filters/comb_filter | 3.7 | 3.6 | 2,822 |
| filters/dc_filter | 3.0 | 3.2 | 3,510 |
| filters/decimator | 4.8 | 4.8 | 2,152 |
| filters/diode_filter | 15.1 | 17.3 | 692 |
| filters/dirty_filter | 13.4 | 15.2 | 779 |
| filters/fir_halfband_decimator | 2.8 | 2.5 | 3,695 |
| filters/formant_filter | 7.7 | 7.7 | 1,359 |
| filters/iir_halfband_decimator | 2.2 | 2.3 | 4,804 |
| filters/ladder_filter | 17.6 | 19.4 | 590 |
| filters/linkwitz_riley_filter | 2.4 | 2.5 | 4,318 |
| filters/onepole_filter | 2.4 | 2.5 | 4,364 |
| filters/phaser_filter | 26.4 | 26.5 | 395 |
| filters/sallen_key_filter | 7.4 | 7.5 | 1,403 |
| filters/svf_filter | 2.8 | 2.9 | 3,709 |
| filters/trapezoidal_svf | 3.4 | 3.6 | 3,025 |
| filters/upsampler | 0.8 | 0.9 | 12,996 |
| modulators/envelope | 5.4 | 4.9 | 3,829 |
| modulators/random_lfo | 2.0 | 2.0 | 10,648 |
| modulators/synth_lfo | 7.3 | 6.9 | 2,834 |
| modulators/trigger_random | 0.8 | 0.9 | 26,726 |
| producers/noise | 2.4 | 2.5 | 8,672 |
| producers/sample_source | 1.3 | 1.2 | 16,596 |
| utilities/legato_filter | 0.7 | 0.8 | 29,388 |
| utilities/loudness_match (4 inputs, per input sample) | 2.6 | 2.7 | 2,030 |
| utilities/peak_meter | 2.1 | 2.2 | 5,022 |
| utilities/portamento_slope | 0.5 | 0.8 | 42,205 |

VERIFIED: `make metrics`: a stereo instance at 48 kHz holds 64 KiB of Wasm memory for onepole_filter, trapezoidal_svf and adaa_saturate, 1,088 KiB for delay_line with 2 s capacity, 384 KiB for the plate with 0.5 s of predelay capacity and 128 KiB for yin with its default window. The processor Wasm files are 1 to 34 KB (legato_filter 1,045 B to yin 33,877 B, 2026-12-04).

VERIFIED: `scripts/tapping-eval.mjs` on the same machine (2026-12-05, Node 26.13.1 and Bun 1.4.3, load average near 7) ran the tap detector over the 154 s of the evaluation's 16 takes at 24 kHz in 39 ms with Node (3,944 times realtime) and 42 ms with Bun, 7.4 and 6.9 times faster than defuss-drum-machine's original, which computes its FFT in Wasm and the rest in JavaScript. Its Wasm module is 53,287 bytes.

VERIFIED: `scripts/sung-eval.mjs` on the same machine (2026-12-05, Node 26.13.1, while other jobs compiled) ran the sung-note accumulator over the 653 s of Cantoria's twelve single-voice stems at 44.1 kHz in 471 ms (about 1,400 times realtime). Its Wasm module is 39,828 bytes.

VERIFIED: `scripts/chords-eval.mjs` on the same machine (2026-12-05, load average 5 to 13) ranked the median gesture of the lab's 147 isolated guitar takes from their 44.1 kHz files in 1.93 ms with the spectral fusion and 12.0 ms with Basic Pitch in Node 26.13.1 (2.75 ms and 15.8 ms in Bun 1.4.3); from audio already at 22,050 Hz fusion took 1.22 ms; in an earlier back-to-back run the lab's numpy took 3.69 ms per gesture against the port's 1.08 ms. `scripts/basic-pitch-eval.mjs` timed one 2 s Basic Pitch window at 2.9 ms in Node, where onnxruntime 1.32.0 on one thread took 25 to 28 ms the same day (`scripts/basic-pitch-reference.py speed`). The modules are 62,977 bytes (chords) and 166,725 bytes (basic_pitch, of which 115,868 are weights).

VERIFIED: one YIN analysis takes 1.4 to 1.6 µs (p50) for a 512-sample window and 9.2 to 12.4 µs for 4,096 samples, with lags up to half the window (`make bench`, Node 26.13.1, 2026-12-04). [ARCH.md](ARCH.md#pitch-detection) has the full table against a direct SIMD loop.

[ARCH.md](ARCH.md) covers the design, the quality measurements and the toolchain decisions.

## License

GPL-3.0-or-later, because modules are ported from Vital's GPL-3.0-or-later sources (`vendor/vital/`, Copyright 2013-2019 Matt Tytel). The tap detector derives from defuss-drum-machine, which its author relicensed from AGPL-3.0-only to GPL-3.0-or-later for this port; its test recordings are CC0 (`tests/fixtures/analysis/tapping/RECORDINGS.md`). The bundled ringbuf.js is MPL-2.0 and the vendored PFFFT (`c/pffft/`, compiled into the analysis modules) is under the FFTPACK v5 license; see [THIRD_PARTY.txt](THIRD_PARTY.txt). This package is not affiliated with Vital Audio.
