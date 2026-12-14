# defuss-audio-processors

Single-purpose audio processors written in C and compiled to WebAssembly. Each processor does one job: a filter filters, a reverb makes a tail, a pitch detector measures. Of the 69 processors, 31 are ported from the synthesizer Vital and keep the controls their Vital processor has, such as the delay's feedback and wet mix; the multiband compressor adds its two crossovers, which Vital fixes. Another 34 are this library's own. defuss_reverb comes from the defuss-reverb package, a dependency, the DM-909 and DM-808 drum machines from the defuss-drum-machine package, an optional peer, and the LM-1's multisound player from the defuss-music-workstation package, another optional peer. Four synthesizers of the defuss-va-synth package, also an optional peer, play as producers too: the JL8000, the LA-303, the LS-101 and the Vaccine B. They run in that package's own engines rather than as Wasm modules of this one (see [Instruments](#instruments-the-defuss-va-synth-synths)). Of this library's own, the sidechain compressor, transient shaper, clipper, adaa_saturate, exciter, frequency shifter, vocoder and pitch shifter have a dry/wet control; the rest leave mixing, feedback and dry/wet balance to your own glue code. The package also holds eight tools that are not processors: an FFT, a sample-rate converter, a tap detector that turns taps on a table into kick events, Spotify's Basic Pitch note model, a chord ranker, a sung-note accumulator, a key detector and a tempo detector. Every processor has an offline export that renders arrays in browsers, Node and Bun, and a live export that runs it in an AudioWorklet whose audio and control move through [ringbuf.js](https://github.com/padenot/ringbuf.js) rings.

## Try every module in the browser

`docs/` is a static page with one card per export: the 69 processors, the 4 instruments and the 8 tools. The hero holds a guitar rig to play and edit (defuss-shadcn's workflow editor): the input (the default audio input, another device or a recording) into a reverb and a saturator side by side, both into a mixer, into the output, which a click mutes. Modules from the effects, filters and the mixer can be added from Add module and cabled between their stereo ports, and a module's Details or a double click opens its card's view in a window, without the input picker; its on/off switch plays its input through. The header's search field and ⌘K palette find a module by name, parameter or description with defuss-search: by words at once, and by meaning too once its 2.28 MB model has loaded from Hugging Face, which happens only when the search opens (`?models=off` keeps it to words). Under the hero, the six sections are links with a picture each; a section lists its modules, each with its picture, its channels, its sentence and its import line, and a module opens its card, with a Back button up one level. The page holds the controls of the one card shown, the others wait in templates. Each card runs its module live, in an AudioWorklet between rings while its knobs send control events, or offline, rendering the selected recording and playing the result; its status line reports how fast the render ran. The input is one of five recordings in `docs/audio/`, synthesized by `scripts/docs-audio.ts`: an electric piano playing C, Am, F and G, drums and bass at 100 BPM and a sung melody, mixed through this package's chorus, defuss_reverb's Classic Plate and the limiter and set to -16 LUFS by its loudness meter, dry plucks with silence between them, and the song, the dry melody in the center over the piano in stereo. The delays, reverbs and the gate start on the plucks, the transient shaper, clipper, dynamic EQ, tape stop, stutter and tempo card on the groove, the pitch shifter and the exciter on the voice, the stereo imager on the song and the other cards on the keys, each with its own input picker; the sidechain compressor, the vocoder and the envelope follower have a second picker for their key input, the groove that ducks the keys or the voice that speaks through them; the analyzers also take the microphone, live or as a 5 s take that Render analyses. Live, a microphone feeds the analyzers without being played back, so speakers cannot feed it back. A card with an input shows it beside its output, before and after, as a spectrum live and a waveform when rendered. The oscillator cards play a pulsed arpeggio from their note knob by default ("pattern pulsed"), a steady tone with it off. Every card that plays a module has an on/off switch that crossfades to the input without clicking, and the cards with an input a "Gain compensation" switch, on by default, that plays the module at the input's loudness through `utilities/loudness_match` and pauses while a solo or listen mode plays (the stereo imager's mid and side, the dynamic EQ's listen); the bottom bar shows the worst share of a chosen buffer the modules took to process (PEAK SHARE), the output meter with a Panic button that stops every demo, the page's tempo, which every card with a tempo follows (100 BPM, the groove's) and tape stop's times offer in beats, and the master volume.

`make docs` rebuilds the site and `make start` serves it at http://127.0.0.1:8484/ (`DOCS_PORT` in `.env` picks another port; `make stop` ends it, `make log` shows its requests). Any static file server works as well, and GitHub Pages publishes it from the `docs/` folder of the branch. The host needs to send no COOP or COEP header: `docs/coi.js` is a service worker that adds both, because live mode needs `SharedArrayBuffer`. VERIFIED: `make e2e` serves `docs/` without those headers to Chromium 151, which runs every card offline and live with sound at the output and requests nothing from another origin; the chord card names C, Am, F and G on the keys recording, the key card names C major on it, the sung-notes card finds the melody's nine notes, the tap card finds at least 16 taps in the groove, the tempo card reads it at 100 BPM within 1 BPM, and the sidechain compressor ducks the keys on the groove's hits.

## Processors

Modules are grouped by what they do. Each processor's import path exports it under the name in the table, plus `spec`, `load`, `render` and `live`; pitch_shifter's also exports `pitchShifterLatency(sampleRate)`, clipper's `clipperLatency(sampleRate, params)` and volume_shaper's `customShape(points)`. The tools' paths export the functions in the table: the FFT's `create` and `fft`, the resampler's `resample`, `create` and `resampler`, and the tap detector's `detectTaps`, `TapDetector` and the calibration and rhythm functions of [Tap detection](#tap-detection). "One per input" means one output channel per input channel, as many as you pass; a generator takes no input and makes the stated outputs. Each group's `c/<group>/ARCH.md` explains its modules, and each header `c/<group>/<module>.h` documents one module, its Vital source and its measurements.

### Filters ([c/filters/ARCH.md](c/filters/ARCH.md))

| Import path | Export | Job | Channels | Origin |
|---|---|---|---|---|
| `defuss-audio-processors/filters/dc_filter` | `dcFilter` | DC blocker: a fixed highpass with a one-second time constant | one per input | Vital |
| `defuss-audio-processors/filters/onepole_filter` | `onepoleFilter` | Lowpass or highpass, 6 dB per octave, with an exact cutoff | one per input | Vital's stage, exact coefficient |
| `defuss-audio-processors/filters/trapezoidal_svf` | `trapezoidalSvf` | State-variable filter with the eight RBJ cookbook responses | one per input | this library |
| `defuss-audio-processors/filters/svf_filter` | `svfFilter` | Vital's digital state-variable filter: pass blend, six styles, drive, 1x/2x/4x oversampling | one per input | Vital |
| `defuss-audio-processors/filters/sallen_key_filter` | `sallenKeyFilter` | Vital's "analog" Sallen-Key filter with saturating resonance, 1x/2x/4x oversampling | one per input | Vital |
| `defuss-audio-processors/filters/ladder_filter` | `ladderFilter` | Vital's Moog-style ladder filter, 1x/2x/4x oversampling | one per input | Vital |
| `defuss-audio-processors/filters/diode_filter` | `diodeFilter` | Vital's 24 dB diode ladder filter, 1x/2x/4x oversampling | one per input | Vital |
| `defuss-audio-processors/filters/dirty_filter` | `dirtyFilter` | Vital's "dirty" filter, which saturates harder as it resonates, 1x/2x/4x oversampling | one per input | Vital |
| `defuss-audio-processors/filters/formant_filter` | `formantFilter` | Four bandpasses on vowel formants, moved between vowels | one per input | Vital |
| `defuss-audio-processors/filters/comb_filter` | `combFilter` | Comb and flanger with filtered feedback | one per input | Vital |
| `defuss-audio-processors/filters/phaser_filter` | `phaserFilter` | 4, 8 or 12 allpass stages summed with the dry signal, 1x/2x/4x oversampling | one per input | Vital |
| `defuss-audio-processors/filters/linkwitz_riley_filter` | `linkwitzRileyFilter` | Crossover into a low and a high band that sum to an allpass | 2 in; 4 out: low left, low right, high left, high right | Vital |
| `defuss-audio-processors/filters/iir_halfband_decimator` | `iirHalfbandDecimator` | Decimation by 2 through allpass chains, each output held for 2 frames | one per input | Vital |
| `defuss-audio-processors/filters/fir_halfband_decimator` | `firHalfbandDecimator` | Decimation by 2 through a linear-phase FIR, each output held for 2 frames | one per input | Vital |
| `defuss-audio-processors/filters/decimator` | `decimator` | Decimation by 1, 2, 4 or 8, each output interpolated back to the input rate | one per input | Vital |
| `defuss-audio-processors/filters/upsampler` | `upsampler` | Upsampling by 1, 2, 4 or 8 through half-band interpolation | one per input | Vital |

### Effects ([c/effects/ARCH.md](c/effects/ARCH.md))

| Import path | Export | Job | Channels | Origin |
|---|---|---|---|---|
| `defuss-audio-processors/effects/adaa_saturate` | `adaaSaturate` | Antialiased waveshaper (tanh, hard clip, cubic) with an output trim, a dry/wet mix and 1x to 4x IIR-halfband oversampling | one per input | this library |
| `defuss-audio-processors/effects/distortion` | `distortion` | Vital's six waveshapers and degraders behind one drive control, run at 1x, 2x (default, as Vital's engine) or 4x | one per input | Vital |
| `defuss-audio-processors/effects/multiband_compressor` | `multibandCompressor` | Three-band compressor with upward compression or expansion and movable crossovers (Vital's fixed 120 Hz and 2.5 kHz by default) | one per input | Vital |
| `defuss-audio-processors/effects/phaser` | `phaser` | Phaser filter swept by a triangle LFO, mixed with the dry signal | 2 in, 2 out | Vital |
| `defuss-audio-processors/effects/delay_line` | `delayLine` | Fractional delay line; a time change crossfades over 10 ms | one per input | this library |
| `defuss-audio-processors/effects/delay` | `delay` | Vital's stereo feedback delay, ping-pong styles included | 2 in, 2 out | Vital |
| `defuss-audio-processors/effects/defuss_reverb` | `defussReverb` | Twelve algorithmic reverbs (three Dattorro plates, halls, a chamber, a room, two spaces, gated, velvet and shimmer) with 67 programs, freeze, ducking and pre and post EQ; MIDI program changes and controllers drive it | 2 in, 2 out | the defuss-reverb package (MIT) |
| `defuss-audio-processors/effects/gate` | `gate` | Noise gate with hysteresis, hold, a closed-gain range and a highpass on its detector (`keyHighpass`), detection linked across channels; `mode` expander turns it into a downward expander at `ratio` 1 to 10 below the threshold | one per input | this library |
| `defuss-audio-processors/effects/limiter` | `limiter` | True-peak lookahead limiter with an input gain to push into its ceiling and one gain for both channels; its lookahead is its latency | 2 in, 2 out | this library |
| `defuss-audio-processors/effects/reverb` | `reverb` | Vital's 16-line feedback-delay-network reverb with chorus and predelay | 2 in, 2 out | Vital |
| `defuss-audio-processors/effects/chorus` | `chorus` | Vital's chorus: up to four voice pairs of modulated delays | 2 in, 2 out | Vital |
| `defuss-audio-processors/effects/flanger` | `flanger` | Vital's flanger: a short feedback delay swept by a triangle LFO | 2 in, 2 out | Vital |
| `defuss-audio-processors/effects/equalizer` | `equalizer` | Vital's 3-band EQ: low shelf or high pass, peak or notch, high shelf or low pass | one per input | Vital |
| `defuss-audio-processors/effects/parametric_eq` | `parametricEq` | Eight-band parametric EQ: matched bells and shelves, Butterworth cuts to 48 dB per octave, notch and band pass, all as state-variable filters that sweep smoothly; each band on every channel, the mid, the side, the left or the right | one per input | this library, after M. Vicanek's matched designs |
| `defuss-audio-processors/effects/dynamic_eq` | `dynamicEq` | One bell or shelf whose gain follows a bandpass detector above a threshold, cut or boost within a range; the library's de-esser | one per input | this library, SVF after Simper (Cytomic 2013), gain computer after Giannoulis, Massberg and Reiss (JAES 2012) |
| `defuss-audio-processors/effects/sidechain_gate` | `sidechainGate` | The gate keyed by another signal: the key's two channels open and close the audio (trance gating, a kick-gated reverb return), with the gate's parameters, hold and expander; reads gainReduction, open and holding | 4 in: audio left, right, key left, right; 2 out | this library, the gate's core |
| `defuss-audio-processors/effects/sidechain_compressor` | `sidechainCompressor` | Compressor whose key input (or the audio itself) drives the gain: soft knee, key highpass, makeup, parallel mix and a lookahead of up to 10 ms (its latency), for ducking and pumping | 4 in: audio left, right, key left, right; 2 out | this library, after Giannoulis, Massberg and Reiss (JAES 2012) |
| `defuss-audio-processors/effects/sidechain_eq` | `sidechainEq` | The dynamic EQ's band moved by a key (or the audio): carves a bass's low band only while the kick plays | 4 in: audio left, right, key left, right; 2 out | this library, the core of dynamic_eq |
| `defuss-audio-processors/effects/transient_shaper` | `transientShaper` | Raises or lowers attack and sustain independently of level, with differential envelopes, detection linked, and a mix for parallel shaping | one per input | this library, on the principle of SPL's Transient Designer |
| `defuss-audio-processors/effects/clipper` | `clipper` | Clipper with a variable knee, antiderivative antialiasing and 1x to 8x IIR-halfband oversampling; output gain, parallel mix and a delta monitor; a safety stage, on by default, holds the ceiling with a 1 ms lookahead | one per input | this library, halfbands after L. de Soras' HIIR |
| `defuss-audio-processors/effects/exciter` | `exciter` | Harmonic exciter: the band above a frequency, at a set level whatever its own, through an antialiased odd/even saturator at 2x, lowpassed by a tone control and added to the dry signal; listen solos what it adds | one per input | this library |
| `defuss-audio-processors/effects/stereo_imager` | `stereoImager` | Mid/side width from mono to double, in up to three bands (low and high width multipliers at Linkwitz-Riley crossovers, the mid through the matching allpasses), optional mono low end (Linkwitz-Riley 24 dB/octave side highpass with the matching mid allpass), mid or side solo; every control glides | 2 in, 2 out | this library |
| `defuss-audio-processors/effects/frequency_shifter` | `frequencyShifter` | Frequency shifter (single sideband up or down, or ring modulation) with feedback and stereo spread | 2 in, 2 out | this library, after O. Niemitalo's allpass pair |
| `defuss-audio-processors/effects/pitch_shifter` | `pitchShifter` | Phase-vocoder pitch shifter, ±24 semitones and cents, with onset phase reset, optional formant preservation and a formant shift of ±12 semitones; latency one FFT frame | one per input | this library, after Laroche and Dolson (WASPAA 1999) |
| `defuss-audio-processors/effects/vocoder` | `vocoder` | Channel vocoder: 8 to 32 log-spaced fourth-order bands, an envelope follower per band, carrier flattening (the output follows the modulator), formant shift and unvoiced sibilance | 4 in (carrier L, R, modulator L, R), 2 out | this library, after Dudley (J. O. Smith III, SASP) |
| `defuss-audio-processors/effects/tape_stop` | `tapeStop` | Tape stop and restart: the read head slows to a halt along a curve, spins back up to the original speed (never above), then crossfades onto the live input in 20 ms | one per input | this library |
| `defuss-audio-processors/effects/stutter` | `stutter` | Beat repeat of a tempo-synced slice with gate length, decay, pitch per repeat (tape-style, rising or falling), reverse and raised-cosine declick fades; inactive passes bit for bit | one per input | this library |
| `defuss-audio-processors/effects/volume_shaper` | `volumeShaper`, `customShape` | Volume shaper: a drawn gain curve repeated per 1/16 to 4 bars (duck, pump, ramps, gate or custom) with depth, phase, raised-cosine step edges and a `position` event for host sync; depth 0 passes bit for bit | one per input | this library |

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
| `defuss-audio-processors/analysis/correlation_meter` | `correlationMeter` | Stereo correlation (-1 to 1), balance and side-over-mid energy in dB, one-pole averaged | 2 in; 3 out: the readings, every sample | this library |
| `defuss-audio-processors/analysis/key_detect` | `detectKey`, `KeyDetector`, `camelot`, `keyName`, `keyProfile` | Ranks the 24 major and minor keys of a recording, each with its Camelot code, from its chroma and Faraldo's EDM key profiles (or Krumhansl-Kessler, Temperley); not a processor | an API, see [Key detection](#key-detection) | this library; profiles from Faraldo et al. (ECIR 2016, AES 2017), Krumhansl and Kessler (1982), Temperley (2007) |
| `defuss-audio-processors/analysis/tempo_detect` | `detectTempo`, `TempoDetector` | Tempo in BPM of a recording with a steady beat, the time of its first beat, a confidence and the runner-up tempi; not a processor | an API, see [Tempo detection](#tempo-detection) | this library |

### Modulators ([c/modulators/ARCH.md](c/modulators/ARCH.md))

| Import path | Export | Job | Channels | Origin |
|---|---|---|---|---|
| `defuss-audio-processors/modulators/envelope` | `envelope` | DAHDSR envelope with curved stages | generator, 1 out | Vital |
| `defuss-audio-processors/modulators/synth_lfo` | `synthLfo`, `customShape` | LFO with Vital's shapes or a drawn one, free, tempo-synced or keytracked | generator, 2 out | Vital |
| `defuss-audio-processors/modulators/random_lfo` | `randomLfo` | Random LFO: perlin noise, sample and hold, half sine or Lorenz attractor | generator, 2 out | Vital |
| `defuss-audio-processors/modulators/trigger_random` | `triggerRandom` | A random value per note-on, glided to over `smooth` (5 ms; 0 steps as Vital) | generator, 1 out | Vital |
| `defuss-audio-processors/modulators/envelope_follower` | `envelopeFollower` | The level of a stereo input as a control in [0, 1], peak or RMS, mapped in dB, invertible for ducking | 2 in, 1 out | this library |
| `defuss-audio-processors/modulators/interpolator` | `interpolator` | Automation glide: the output moves from where it is to each new value over a time, along a curve (straight, fast first or slow first); the value comes from its parameter or, with `source` input, from its input, such as a parameter_producer's output | 1 in (read with `source` input), 1 out | this library |
| `defuss-audio-processors/modulators/step_gate` | `stepGate`, `stepPattern` | Trance gate: up to 32 step levels at a tempo division with swing, gate length, attack and release, depth and a right-channel step offset | generator, 2 out | this library |

### Producers ([c/producers/ARCH.md](c/producers/ARCH.md))

| Import path | Export | Job | Channels | Origin |
|---|---|---|---|---|
| `defuss-audio-processors/producers/sample_source` | `sampleSource` | Plays a recording, transposed, once, looped or bouncing | generator, 2 out | Vital |
| `defuss-audio-processors/producers/arp` | `arp`, `ARP_KEYS`, `ARP_SCALES` | Arpeggiator for parameters and notes: one value of a range (from, to, step) per step of a tempo division in 15 patterns (up, down, up down, converge, diverge, pinky, thumb, random, random walk, ...), seeded, on a grid that does not drift; with a key and scale its values are that key's notes, and an octave shifts them; a second output marks each step | generator, 2 out | this library |
| `defuss-audio-processors/producers/parameter_producer` | `parameterProducer`, `envelopePoints` | Animates a parameter in steps or curves: the arp's patterns, or a looping curve of up to 16 points in beats, snapped to the range's values while quantize is on; it contains no interpolator, so it feeds one one way | generator, 1 out | this library |
| `defuss-audio-processors/producers/dm909` | `dm909` | A TR-909 voice board's circuit model, played by its triggers (MIDI velocities) and General MIDI drum notes; its seven analog voices sound, its hi-hats and cymbals need the original sample ROMs and stay silent | generator, 2 out | defuss-drum-machine (optional peer) |
| `defuss-audio-processors/producers/dm808` | `dm808` | A TR-808 voice board's circuit model, played by its triggers (MIDI velocities, accented from 101) and General MIDI drum notes, with the selectors for congas, claves and maracas | generator, 2 out | defuss-drum-machine (optional peer) |
| `defuss-audio-processors/producers/lm1` | `lm1`, `lm1Collection` | The LM-1's multisound player: 16 voices playing one multisound of a collection (a .dmw pack, its recording input) with an envelope, a filter, tuning, pan, pitch bend and the damper, played by MIDI notes through its map | generator, 2 out | defuss-music-workstation (optional peer) |
| `defuss-audio-processors/producers/jl8000` | `jl8000` | The defuss JL8000: an emulated JP-8000 board, booting a free firmware image, played by MIDI; 59 patch parameters | generator, 2 out | defuss-va-synth (optional peer) |
| `defuss-audio-processors/producers/la303` | `la303` | The defuss LA-303: a TB-303 voice's circuit model under its emulated controller, played by MIDI notes; 8 panel controls | generator, 2 out | defuss-va-synth (optional peer) |
| `defuss-audio-processors/producers/ls101` | `ls101` | The defuss LS-101: a monophonic analog voice under an emulated 80C49 controller, played by MIDI; 30 panel controls | generator, 2 out | defuss-va-synth (optional peer) |
| `defuss-audio-processors/producers/vaccine_b` | `vaccine_b` | The defuss Vaccine B: an emulated Virus B board, booting the user's own firmware image, played by MIDI; 197 single-program parameters | generator, 2 out | defuss-va-synth (optional peer) |
| `defuss-audio-processors/producers/noise` | `noise` | White, pink, brown, blue, violet or velvet noise at a set RMS level, seeded, with a set correlation of its two channels | generator, 2 out | this library |
| `defuss-audio-processors/producers/sine` | `sine` | Sine test tone or modulation source at a MIDI note and cents, spurs below -140 dBc | generator, 1 out | this library |
| `defuss-audio-processors/producers/saw` | `saw` | Band-limited sawtooth, rising or falling, aliases more than 100 dB down | generator, 1 out | this library, windowed-sinc BLEP |
| `defuss-audio-processors/producers/triangle` | `triangle` | Band-limited triangle with symmetry (toward a saw), aliases more than 100 dB down | generator, 1 out | this library, windowed-sinc BLAMP |
| `defuss-audio-processors/producers/square` | `square` | Band-limited square and pulse with width, aliases more than 100 dB down | generator, 1 out | this library, windowed-sinc BLEP |

### Utilities ([c/utilities/ARCH.md](c/utilities/ARCH.md))

| Import path | Export | Job | Channels | Origin |
|---|---|---|---|---|
| `defuss-audio-processors/utilities/peak_meter` | `peakMeter` | Peak, RMS and remembered peak per channel | 2 in; 6 out: peak, RMS, remembered peak, each left then right | Vital |
| `defuss-audio-processors/utilities/legato_filter` | `legatoFilter` | Passes voice triggers, dropping a note-on after a note-on while legato is on | generator, 1 out | Vital |
| `defuss-audio-processors/utilities/portamento_slope` | `portamentoSlope` | A pitch in MIDI notes that glides to its target after a note-on | generator, 1 out | Vital |
| `defuss-audio-processors/utilities/mixer` | `mixer` | Mixes eight slots (off, mono or stereo) at unity; mono mode downmixes stereo slots without losing an anti-phase low end; every mode and slot switch crossfades over 10 ms | 16 in: slot k on channels 2k-2, 2k-1 (mono: 2k-2); 2 out (mono on both) | this library |
| `defuss-audio-processors/utilities/loudness_match` | `loudnessMatch` | Plays a processed signal at the loudness of its dry source, for A/B listening | 4 in: dry left, right, processed left, right; 2 out | this library |
| `defuss-audio-processors/utilities/resampler` | `resample`, `create` | Converts a recording to another sample rate; not a processor | an API, see [Resampling a recording](#resampling-a-recording) | this library |

### Parameters

Each processor's `spec.params` lists every parameter with its default, range and unit; the source is `src/<group>/<module>.ts`. The Wasm module clamps values to those ranges. trapezoidal_svf, onepole_filter and linkwitz_riley_filter also clamp their frequencies to 0.49 × the sample rate. Enumerated parameters take the index of their value name.

A parameter event reaches the processor on its exact frame. This library's own processors and onepole_filter act on that sample; loudness_meter and loudness_match take it there, and their output shows it where their 100 ms step or 10 ms sub-block ends; pitch_shifter takes `semitones`, `cents`, `formant` and `formantShift` with its next FFT frame, one every 512 samples at 48 kHz. Parameters whose jump would click glide from their frame on over 10 ms (`c/lib/smooth.h`; frequencies in octaves, gains in dB, mixes linearly), most on its two-stage glide, which starts without a corner: adaa_saturate's `drive`, `output` and `mix`; the clipper's `drive`, `ceiling`, `knee`, `output`, `mix` and `delta`; the exciter's `frequency`, `drive`, `tone` and `listen`; frequency_shifter's `shift`, `spread`, `mix` and `feedback`; the vocoder's band frequencies, `q`, `formantShift`, `gain`, `flatten`, `unvoiced` and `mix`; volume_shaper's `depth` and every jump of its curve; the dynamics modules' controls (attack and release glide the follower's coefficient; a range or a follower's low and high apply at once while the output glides onto the new curve); the oscillators (sine, saw, triangle, square) glide `level` (in dB) and `phase` (the shorter way round) from 48 samples after the frame; and pitch_shifter's `mix`. defuss_reverb smooths its wet level and trims over 2 ms and steps or crossfades the rest, so many of its changes click by this package's measure (tests/clicks.test.ts bounds each at its measured score); the reverb, from the 64-sample boundary, glides wet and its shelves' gains per sample, decay and its cutoffs per block, its chorus amount over 30 ms, and crossfades a size or predelay change over 10 ms; the stutter latches its parameters at a repeat's start, under its fades. The Vital filter models (svf, sallen_key, ladder, diode, dirty and phaser filters) glide their cutoff from the 64-sample boundary as Vital's FilterModule does (a 5 Hz one-pole in MIDI notes); resonance, drive, blend and the svf's gain glide across each block as in Vital, behind a two-stage glide of 10 ms (the blend 20 ms) that keeps a jump from clicking; formant_filter glides x, y and transpose as Vital does (5 Hz) and resonance and spread like the filter models; the phaser glides mix, feedback, phaseOffset and modDepth over 10 ms and blend over 20 ms; onepole_filter and trapezoidal_svf glide cutoff (and q and gain) over 10 ms, linkwitz_riley_filter its cutoff in two stages over 10 ms. comb_filter glides its cutoff from the boundary over Vital's 31.8 ms in two stages, reading its delay line at a period per sample, and its resonance, blend and transpose over 10 ms; chorus glides every continuous parameter but `frequency` and `voices` over 10 ms; flanger glides `wet` and `feedback` over 10 ms and crossfades its delay over 10 ms when `center` or `phaseOffset` changes. The other ports from Vital apply it at the next 64-sample boundary counted from the stream start, because Vital applies a change once per `process()` call; envelope and legato_filter act on a trigger's own sample. Of those, envelope glides a `sustain` change and fades the jump of a power change over 10 ms, and synth_lfo glides `smoothTime` over 10 ms, where Vital's changes click. [ARCH.md](ARCH.md#ports-from-vital) explains the rule and its exceptions.

## Install

```sh
bun add defuss-audio-processors
```

The install brings defuss-reverb (MIT), the package `effects/defuss_reverb` loads its Wasm, parameters and MIDI map from. defuss-reverb names this package as its peer, so both share one copy.

`producers/dm909` and `producers/dm808` load the defuss-drum-machine package, an optional peer this package does not install: add it beside this one to use them (`bun add defuss-drum-machine`). It is AGPL-3.0-only, so an app that ships the drum machines ships AGPL code; this package stays GPL-3.0-or-later, and section 13 of either license lets the two combine.

`producers/lm1` loads the defuss-music-workstation package the same way (`bun add defuss-music-workstation`). It is MIT; it is a peer rather than a dependency because it carries 100 MB of sound collections.

`producers/jl8000`, `la303`, `ls101` and `vaccine_b` load the defuss-va-synth package the same way, an optional peer (`bun add defuss-va-synth`). It is GPL-3.0-only and AGPL-3.0-only, so the same holds for an app that ships the synths. Its engines need a cross-origin-isolated page live, as this package's modules do.

## Offline rendering

`render` returns one `Float32Array` per output channel. An event sets a parameter at an exact frame, and `{ frame, reset: true }` clears the processor's state there (filter memory, delay lines, reverb tail), as `control.reset` does live. [Parameters](#parameters) says when a port from Vital acts on a parameter event.

```ts
import { trapezoidalSvf } from 'defuss-audio-processors/filters/trapezoidal_svf';
import { defussReverb } from 'defuss-audio-processors/effects/defuss_reverb';

const [left, right] = await trapezoidalSvf.render({
  sampleRate: 48000,
  input: [inLeft, inRight],
  params: { mode: 0, cutoff: 800, q: 2 },
  events: [
    { frame: 24000, param: 'cutoff', value: 4000 },
    { frame: 36000, reset: true }, // clear the filter memory
  ],
});
const wet = await defussReverb.render({ sampleRate: 48000, input: [left, right], params: { preset: 3, decay: 2.5 }, tail: 3 });
```

A processor with latency, the limiter (its lookahead), the clipper with `safety` on (the default) at 2x and above (`clipperLatency(sampleRate, params)` frames, 48 at 48 kHz), sidechain_compressor (its `lookahead` parameter, round(lookahead × sample rate) frames, 0 by default) and pitch_shifter (`pitchShifterLatency(sampleRate)` frames, 2,047 at 48 kHz), needs a `tail` of at least that latency, or the end of the input stays inside it.

Events on one frame apply in the order you list them, so a reset listed after a note-on of its frame cancels that note-on. A reset keeps the parameters. A reset clears all audio state, so silence after a reset gives exactly a fresh instance's output (`tests/runtime.test.ts` checks every processor). A port from Vital keeps the control state Vital's reset keeps: its 64-sample grid, parameter glides and LFO phases. `render` rejects an event whose frame is not a finite number and a reset event that also carries `param` or `value`.

`ramp(param, from, to, startFrame, frames, step)` builds the events of a linear parameter ramp, one step every `step` frames (default 32). For streaming or custom loops, `createEngine(spec, await processor.load(), sampleRate, channels)` returns the `Engine` that `render` uses: fill `engine.inputs`, call `engine.process(frames)` with at most `engine.block` frames, read `engine.outputs`. `engine.modulate(id, range, initial)` starts a modulation (null ends it) and `engine.modulation(id, amount)` moves the parameter from its set value until the next call.

### WAV files in Node and Bun

`readWav(path)` reads a WAV file into `{ sampleRate, channels }`, and `writeWav(path, sampleRate, channels)` writes channels as 32-bit floats, so a file on disk goes through a processor or a rack and back. This rack saturates a stereo drum loop, then compresses it:

```js
import { readWav, renderRack, writeWav } from 'defuss-audio-processors';
import { adaaSaturate } from 'defuss-audio-processors/effects/adaa_saturate';
import { sidechainCompressor } from 'defuss-audio-processors/effects/sidechain_compressor';

const { sampleRate, channels } = await readWav('drums.wav'); // a rack takes two channels
const output = await renderRack({
  nodes: [
    { id: 'sat', kind: 'processor', processor: 'effects/adaa_saturate', params: { drive: 9, output: -6, mix: 0.3 } },
    // source 1 (internal): the compressor hears the audio itself instead of a key
    { id: 'comp', kind: 'processor', processor: 'effects/sidechain_compressor', params: { source: 1, threshold: -18, ratio: 3, attack: 0.01, makeup: 3 } },
  ],
  audio: [{ from: 'input', to: 'sat' }, { from: 'sat', to: 'comp' }, { from: 'comp', to: 'output' }],
}, { sampleRate, input: channels, processors: { 'effects/adaa_saturate': adaaSaturate, 'effects/sidechain_compressor': sidechainCompressor } });
await writeWav('drums-enhanced.wav', sampleRate, output);
```

[`examples/drum-enhance.mjs`](examples/drum-enhance.mjs) is this chain as a script that also takes mono files: run `make build` once, then `node examples/drum-enhance.mjs in.wav out.wav` or the same with `bun`. VERIFIED (`make e2e`): run from the packed package on a mono 16-bit drum recording at 24 kHz, Node and Bun write the same samples, in stereo, as many frames as the input holds.

`decodeWav(bytes)` and `encodeWav(sampleRate, channels)` are the codec under them, for browsers too. The decoder reads integer PCM of 8, 16, 24 or 32 bits and 32- or 64-bit floats, in plain or WAVE_FORMAT_EXTENSIBLE headers; integers scale so the most negative sample reads -1, and floats keep values above 1. `readWav` and `writeWav` need Node 22.3 or later, or Bun, and `writeWav` does not create folders. VERIFIED: `tests/recorders/wav.test.ts` and `tests/files.test.ts`.

### Generators

Every modulator but envelope_follower, which reads a stereo input, is a generator, and so are sample_source, noise, the drum machines, legato_filter and portamento_slope: they take no input, so `render` takes a number of `frames` instead. A trigger is a parameter event, such as a `gate` of 1 for a note-on and 0 for a note-off:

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

envelope, legato_filter and the drum machines act on a trigger's own sample; synth_lfo, random_lfo, trigger_random, sample_source and portamento_slope act on a note-on at the next 64-sample boundary. noise has no trigger: a `seed` event restarts its sequence on that sample. step_gate acts on a `restart` event (value 1) on its own sample: step 1 starts there. arp and parameter_producer act on a `restart` event the same way; their range, step, type and seed apply from the next step, and `envelopePoints(points)` from parameter_producer's entry point returns the events that set its envelope's points and count. `customShape(points)` from the synth_lfo entry point returns the events that draw a custom LFO shape, and `stepPattern(levels)` from step_gate's the events that set the pattern and step count. Live, a generator has no input rings and makes one render quantum per audio callback.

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

A ranking's `score` is a relative template similarity, not a probability; a gesture whose loudest 10 ms stays below `minLevel` returns `status: 'silence'` (default -50 dBFS, since a microphone's noise floor was ranked as chords; `-Infinity` keeps only the lab's test for digital silence), one without pitch evidence `status: 'no_pitch_evidence'`. `simple: true` ranks base forms only: a seventh, sixth or ninth chord reads as its triad and a diminished seventh as dim (`simpleChord('D:9')` is `'D:maj'`), and each base form takes the place and score of its best chord, so the five choices are distinct; off by default, as in the lab. The docs site's chords card ranks with `engine: 'fusion'` and `simple: true` by default. The lab's evaluation path (`analyze`, `foldActivations`) has no level floor, so the parity below is unaffected. The `engine` option picks the evidence: `basic-pitch` (the default, as in the lab: the note activations of [Basic Pitch](#note-activations-basic-pitch), whose module loads on first use), `fusion`, `nnls` (harmonic note templates fitted by nonnegative least squares) or `chroma` (spectral peaks). In the lab's study, Basic Pitch put the labelled chord first on 120 of 144 guitar takes and the exact sung pitch classes first on 58 of 58 quartet windows; fusion did on 96 and 27, in about a sixth of the time. `first: true` ranks only the first 550 ms. `rankNotes` takes note names or MIDI numbers, so the notes of [Sung notes](#sung-notes) rank directly, with `bass`, `root` and `complete` (unplayed chord tones count against a chord) and `equally_scored_at_cutoff` for ties the five hide. `learnProfile({ templates, validation })` fits an instrument profile from labelled takes, and `rankWithProfile(profile, take)` then returns probabilities conditional on the 24 major and minor triads.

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

### Key detection

The key detector ranks the 24 major and minor keys of a whole recording, each with its Camelot code, the wheel DJs mix by. It sums the chord ranker's chroma over half-second segments and correlates it with key profiles rotated to each tonic; the default profile is Faraldo's EDM profile, measured on electronic dance music.

```ts
import { detectKey, KeyDetector } from 'defuss-audio-processors/analysis/key_detect';

const { keys, chroma } = await detectKey(recording);          // { sampleRate, channels }
keys[0];   // { key: 'C major', tonic: 0, mode: 'major', camelot: '8B', score: 0.77 }
await detectKey(recording, { profile: 'krumhansl', chroma: 'nnls' });
```

`keys` holds all 24 keys, best first; `score` is the Pearson correlation of the recording's chroma with the key's profile (-1 to 1). `chroma` is the recording's pitch-class profile from C, its largest bin 1. Profiles: `edma` (default; Faraldo et al., EDM medians), `bgate` (Faraldo et al. 2017, non-diatonic degrees zeroed), `krumhansl` (Krumhansl and Kessler's probe-tone ratings), `temperley` (Kostka-Payne). Chroma: `fusion` (default), `nnls` or `peak`, the chord ranker's three front ends. Silence gives `keys: []`. `KeyDetector.open({ sampleRate, channels? })` takes blocks with `push()`; `result()` ranks the half-second segments complete so far, `finish()` adds the rest. `camelot(tonic, mode)` and `keyName(tonic, mode)` name a key.

VERIFIED (`tests/analysis/key_detect.test.ts`): I-IV-V-I cadences of additive tones rank their key first in all 24 keys at 44.1 and 48 kHz with every profile and chroma; `docs/audio/keys.wav` (C, Am, F, G) reads C major with EDMA, BGATE and Krumhansl. The relative minor shares the major key's notes, so a progression such as Am F C G cannot be told from C Am F G by its chroma. VERIFIED (`make e2e`): Node and Chromium read the guitar take `input/c-major.wav` as C major (8B), whole and in 128-frame blocks. [c/analysis/ARCH.md](c/analysis/ARCH.md#key-detection) has the method and the measurements.

### Tempo detection

The tempo detector finds the beat rate of a recording with a steady beat, the time of its first beat and the tempi it compared.

```ts
import { detectTempo, TempoDetector } from 'defuss-audio-processors/analysis/tempo_detect';

const { bpm, confidence, beatOffset, candidates } = await detectTempo(recording, { min: 60, max: 200, prior: 128 });
const beats = (k: number) => beatOffset + (k * 60) / bpm;   // seconds of beat k
```

`bpm` is the beat rate between `min` and `max` (defaults 60 and 200; 30 to 300); `prior` (default 128) centers the one-octave tempo prior that, with pulse trains, picks between a tempo and its half or double. `beatOffset` is the time of the first beat in seconds, from -1/8 to 7/8 of a beat (a recording that starts on the beat may read a few ms negative). `confidence` (0 to 1) is the autocorrelation of the onset envelope one beat apart. `candidates` lists the tempi compared, best first, scores relative to the best. Silence, a constant or a recording shorter than two beats at `max` (about 0.6 s at the default 200 BPM) give `bpm: 0` and no candidates. `TempoDetector.open({ sampleRate, channels? })` takes blocks with `push()`; `result()` estimates from the audio so far, `envelope()` returns the onset and kick envelopes (100 frames per second), `finish()` adds the last frames. The tempo is one number for the whole recording: the detector does not follow a tempo that drifts.

VERIFIED (`tests/analysis/tempo_detect.test.ts`): four-on-the-floor loops at 120, 128, 138 and 174 BPM read within 0.1 BPM with no octave error and the first beat within 15 ms; `docs/audio/groove.wav` reads 100 BPM within 0.1. VERIFIED (`make e2e`): Node and Chromium read a synthesized click track at 128 BPM from 0.25 s as 128.0005 BPM with its first beat at 0.2501 s, whole and in 128-frame blocks. [c/analysis/ARCH.md](c/analysis/ARCH.md#tempo-detection) has the method, the measurements and a known octave confusion.

### Volume shaper

`volumeShaper` repeats a gain curve every `division` at `bpm`: the sidechain duck of a kick without a key input (the default, silent on each beat and back to full by 3/4 of it), a pump, a ramp up or down, a gate, or a curve drawn with `customShape(points)` from its entry point (up to 100 points, the same encoding as synth_lfo's). Cycle starts fall on whole samples rounded from the grid and do not drift. To follow a host's transport, send a `position` event (beats from a bar line, modulo 16) on the frame where playback starts and after every locate or loop, and `bpm` on each tempo change; `position` 0 restarts the curve on the bar. Jumps of the curve and of `depth` glide over 10 ms; vertical steps become raised cosines of `edge` seconds before the step.

```ts
import { volumeShaper, customShape } from 'defuss-audio-processors/effects/volume_shaper';

const [left, right] = await volumeShaper.render({
  sampleRate: 48000,
  input: [padLeft, padRight],
  params: { bpm: 128, division: 2, depth: 0.9 }, // the duck on every quarter note
  events: [
    { frame: 0, param: 'position', value: 0 }, // beat 0 of the bar on frame 0
    ...customShape([{ x: 0, y: 0.1 }, { x: 0.5, y: 1, power: -3 }, { x: 1, y: 1 }], 96000), // a drawn curve from 2 s on
  ],
});
```

### Musical clock and drawn curves

`MusicalClock` maps the stream frame to project beats for clocked devices: a `TempoMap` of segments in quarter-note beats, each holding its tempo or ramping it linearly in elapsed seconds (`slope`, BPM per second), a `MeterMap` for bars (a 7/8 bar spans 3.5 quarter notes), and commands on frames: `play`, `stop`, `seek`, `loop` and `tempo`. `advance(frames)` returns the spans of the next frames; `grid(span, division)` gives the frames where multiples of `division` beats start, rounded once from absolute time since the latest play, seek, loop wrap or tempo change, so they never drift. A span's `epoch` changes at every play, seek while playing and loop wrap. VERIFIED (`tests/clock.test.ts`): ten minutes at 123.45 BPM keep every sixteenth within half a frame of its analytic time, a loop across a tempo ramp repeats on the same frames every pass, and the grid does not depend on how the stream is split.

A `Curve` is a drawn shape over one cycle as plain data: points with stable ids, each starting a `hold`, `line`, `power` or `cubic` segment to the next, in a unipolar or bipolar domain, one cycle per `rate.beats` or `rate.hz`. A `power` segment is the shipped custom shapes' curve, so the points of `customShape` play the same levels as a curve (VERIFIED: `tests/curve.test.ts` renders volume_shaper within 2e-6 of `evaluateCurve`). Two points on one x are a step. `checkCurve` validates a curve read from a file; `bakeCurve(curve, maxError)` builds tables within `maxError` of the curve, off the audio thread, and `curveSignal` writes a baked curve's values for the clock's spans, following the project through seeks, loops and tempo changes. The values can drive a parameter through `render`'s `modulation`. The other way, `curveShape(curve, maxError)` turns a unipolar curve into the points of `customShape` for the shipped volume shaper and LFO: power segments map exactly when they share their smoothing, a hold becomes a step, and a cubic is cut into straight pieces, more where it bends, until each is within `maxError`; past 100 points it throws. VERIFIED (`tests/curve.test.ts`): the volume shaper plays a converted curve of a hold, a line, a cubic and a power bend within 1e-3 of the curve, away from its step. `envelopeCurve({ loop, points })` turns `parameter_producer`'s envelope (times in beats, values, a curve in [-1, 1] per segment) into a curve without loss, since its segment shape is a power segment of bend -8 × curve, and `envelopeOf(curve, maxError)` gives the points back (exactly for what `envelopeCurve` made; other segments cut into pieces, at most 16 points). VERIFIED (`tests/curve.test.ts`): the producer renders an envelope with curves and a step within 1e-6 of the converted curve, sample for sample over two loops.

```ts
import { bakeCurve, checkCurve, curveSignal, MusicalClock, TempoMap } from 'defuss-audio-processors';

const curve = checkCurve(JSON.parse(savedText));          // { format: 'defuss-curve', version: 1, points, rate, ... }
const baked = bakeCurve(curve, 1e-4);
const clock = new MusicalClock(48000, new TempoMap([{ beat: 0, bpm: 128 }]));
clock.schedule({ frame: 0, kind: 'play' });
const signal = new Float32Array(48000);
for (let at = 0; at < signal.length; at += 128) curveSignal(baked, clock.advance(128), signal.subarray(at), at);
```

### Racks: graphs with delay compensation

A curve node's `sync` chooses how its phase moves: `project` (the default) follows the playhead through seeks and loops, `free` runs on the stream clock whatever the transport does, and `oneshot` waits for a `trigger` event (`{ frame, kind: 'trigger', node }`), plays the curve once and holds its end value; a trigger restarts a free or one-shot curve. VERIFIED (`tests/rack.test.ts`): a free curve ignores a seek that moves a project curve, a free curve of one beat runs at 2 Hz at 120 BPM with the transport stopped, and a one-shot holds its start until the trigger, plays one cycle, holds its end and plays again on a second trigger.

A `curve` event (`{ frame, kind: 'curve', node, curve, fade? }`) replaces a curve node's curve on its frame, every point at once: a hard step, or a linear crossfade over `fade` seconds for a curve that drives an audio gain. `liveRack` bakes the curve before it posts the event, so the audio thread only swaps tables. VERIFIED (`tests/rack.test.ts`): a 100-point edit plays the old curve up to its frame and the new one from it, sample for sample; with a fade the output is the linear blend, then the new curve alone; a free curve keeps its phase through an edit; in Chromium a live rack with a faded edit plays what `renderRack` renders.

`meters()` on a prepared rack (and on `liveRack`'s result) returns the largest |sample| of each output channel of every node since the last call, the rack's input and output included, for a view's meters. VERIFIED: `tests/rack.test.ts`, and in Chromium the live rack's output meter equals the peak of the buffer it played, its input meter the source's.

A `midi` node turns MIDI into control signals: `midi` events (`{ frame, kind: 'midi', node, data: [0x90, 60, 100] }`) on their frames, filtered by channel, note range and velocity range, give four outputs in [0, 1]: the gate, the note with its bend (/ 127), the velocity and one controller. The newest held note wins; a `reset` of the node, CC 120 or CC 123 ends every held note. VERIFIED (`tests/midi/control.test.ts`, `tests/rack.test.ts`): a note's gate opens a gain on the note-on frame and closes it on the note-off frame in blocks of 256 and of 37, a reset ends a held note on its frame, and a cable over the range 0 to 127 sets a sine to the key played.

A cable on a processor's parameter steps it once per 64 frames counted from the rack's start, with the cable's value at the frame before each step; so a rack renders the same samples whatever blocks a host hands `processInto`. VERIFIED (`tests/rack.test.ts`): random blocks of 1 to 256 frames render, bit for bit, what blocks of 256 render, with an LFO on an oscillator's note, a tempo-synced delay over a tempo ramp, MIDI, a base event, a reset and a seek; before the windows were counted from the rack's start, such a split changed the benchmark rack's samples from frame 243 on, and the test fails.

A gain node's base event glides to its value along a smoothstep over `glide` seconds (default 5 ms, 0 for a step on the event's frame), so a level or a mute does not click. VERIFIED: `tests/rack.test.ts`.

A processor node's `sync` sets parameters from the rack's tempo: `sync: { time: { beats: 0.75 } }` gives delay_line a dotted eighth, `{ frequency: { beats: 1, unit: 'Hz' } }` an LFO one cycle per beat. The value follows the tempo map every 64 frames while the transport plays, and holds the playhead's tempo while it is stopped. VERIFIED (`tests/rack.test.ts`): an echo comes 375 ms after an impulse at 120 BPM and 750 ms after one past a step to 60 BPM; an LFO synced to one beat at 120 BPM renders sample for sample as one set to 2 Hz; a parameter that is set as well as synced, or a base event on it, is refused.

`patchToRack(doc, modules, processors)` from `defuss-audio-processors/ui/patch/to-rack` turns a saved v1 patch into a rack, so a patch made in the editor renders offline or plays in one node: the modules with their saved parameters (off modules bypassed), parameter cables in the knob's scale, the mixer as a unity sum, meters and analyzers passing their input on, a muted output as silence. It refuses recorders, MIDI cables and the mixer in mono or switched off, naming the node or cable, and lists the MIDI input and output nodes it leaves out. VERIFIED (`tests/ui/patch-rack.test.ts`): the default rig renders bit for bit the sum of its two effects' renders, and an LFO cabled to a cutoff renders bit for bit what `render` gives with the same modulation.

`liveRack(context, doc, { processors, events })` plays the same rack in one AudioWorklet node: connect a stereo source to `node` and `node` to a destination; `enqueue(events)` queues more events against `position`, and `latency` is the delay from input to output. VERIFIED (`make e2e`, Chromium): a rack with a pitch shift ducked by a curve, steps gating the dry path, a bypass switched and a gain changed during the run plays in an OfflineAudioContext the samples `renderRack` renders, every one, 2047 frames later.

`replace(doc, { frame, fade, events })` on a live rack swaps in another document while it plays: the rack is compiled on the main thread, built in the worklet one engine per render quantum, and takes over on `frame` (default: once built) with a smoothstep crossfade of `fade` seconds (default 0.02). The clock goes on through the swap, and a `doc.tempo` takes effect on the swap frame. The new rack starts from silence, so the old rack's tails end with the fade. The call resolves with the swap's `{ ok: true, revision, frame }`; `revision` and `playing` say which rack is scheduled and which one sounds. A replacement made for an older revision resolves `{ ok: false, revision }` and changes nothing, so two editors never undo each other's edit unseen. `RackSlot` does the same in a host's own loop: `replace(plan, { revision, frame, fade, events, tempo }, reply)`, then `processInto`. VERIFIED (`tests/rack-slot.test.ts`): before the swap frame the old rack plays sample for sample, then the crossfade, then the new rack alone; a replacement that sounds the same continues sample for sample across the swap; swapping a 220 Hz tone for a frequency shift of it scores below 3 on `tests/click.ts`'s measure with the default fade, where 5 ms scored 3.91; a stale revision, a second replacement while one is built, or an event the new rack lacks is refused and the old rack plays on. VERIFIED (`make e2e`, Chromium 151): a live rack replaced on frame 12000 by a pitch shift plays the samples `RackSlot` gives offline, every one, and reports revision 1 playing with latency 2047.

`telemetry()` on a prepared rack, a `RackSlot` or a live rack returns each processor's own readings since the last call, by node and name: `{ lim: { gainReduction: 1.02 } }`, the largest reduction in dB of the gain the limiter or the gate applied, or the sidechain compressor's detector asked for (before makeup and mix). The multiband compressor reports `lowGainReduction`, `bandGainReduction` and `highGainReduction`, each band's largest cut of its detector gain, and `lowGainBoost`, `bandGainBoost` and `highGainBoost`, its largest lift, since a positive lower ratio lifts quiet passages; both are in dB before the band's output gain and the mix. The clipper reports `clippedSamples`, the input samples (each channel's) whose driven value leaves the curve's line, |drive x| > (1 - knee) ceiling, summed since the last read rather than kept at its largest (`fold: 'sum'`, which a live rack's drains add up), and `inputPeak`, `outputPeak` and `outputTruePeak` (BS.1770-4 Annex 2), linear; they are measured around the core, which renders bit for bit as before, at a cost of x1.24 in V8 and x1.20 in JavaScriptCore at drive 12 (about 5 ns per sample, 3 of them the true-peak meter). The gate and the keyed gate (`sidechain_gate`) also report `open` and `holding`, 1 when the gate was open, or holding open past its close level, since the last read: the gate at the end of each process call, the keyed gate on every sample. The transient shaper reports `attackDifference` and `sustainDifference`, its detector's E - A and R - E in dB (capped at 24, as the gain uses them), read at the end of each process call: a trace for a view, at no measurable cost. A spec lists the readings a module keeps in `telemetry`. VERIFIED (`tests/telemetry.test.ts`): the limiter's reading is within 0.01 dB of the reduction read from its output against its delayed input, a read with nothing processed reads 0, and the gate's expander 12 dB under its threshold at 2:1 reads 12 dB; the clipper's count equals the curve's definition counted from its input at three settings, a rack drained block by block adds it up, and at 4x with safety its sample peak stays at the ceiling while its true peak reads above it; the keyed gate keyed by its own audio renders bit for bit what the gate renders at four settings (`tests/effects/sidechain_gate.test.ts`), and reads open on a steady key and holding 25 ms after it inside a 50 ms hold; the transient shaper reads 19.5 dB of attack difference over a tone's onset, under 0.1 dB on the held tone, and 19.9 dB of sustain difference after a 20 dB drop; in Chromium a live limiter reads what the offline rack reads over the same frames.

`stamps` holds factory racks to start from, each with a stable `id`, a `version`, the `processors` it names and its `rack` document: `stamps['trance-pump']` (also `trancePump`) is a quarter-note duck on the clock, -15 dB on the beat and back to unity by 70% of it; `stamps['acid-movement']` (`acidMovement`) is a ladder lowpass at 300 Hz that an envelope on every 16th opens by 2.5 octaves, with accents. Render one with `renderRack(stamp.rack, { processors: { 'filters/ladder_filter': ladderFilter }, ... })` or edit its document. VERIFIED (`tests/stamps.test.ts`): Trance Pump is -15 dB within 0.01 dB on every beat, below -12 dB through the first 30 ms, and exactly 1 from 70% of the beat; after a seek its gain follows the playhead within 1e-6; Acid Movement's sound above 1 kHz rises by more than 10 dB 20 to 40 ms after each 16th over its level at the step's end, and a base an octave up raises the closed sound by more than 10 dB while the envelope still opens it. `stamps['random-hold']` (`randomHold`) and `stamps['smooth-random']` (`smoothRandom`) move a lowpass an octave either way from 1.2 kHz with random_lfo, a new seeded value on every eighth or a Perlin drift between values. VERIFIED (`tests/stamps.test.ts`): Random Hold's source changes only within 64 frames of an eighth, Smooth Random's never by more than 0.001 between samples after its first 128 while it covers more than 0.1, and both render the same samples twice. `stamps['gated-reverb']` (`gatedReverb`) is the dry signal plus a fully wet room whose return a keyed gate (`effects/sidechain_gate`) opens on each hit and cuts 180 ms later; `stamps['reverb-send']` (`reverbSend`) is a hall on a send, and `freezeEvents(frame, on)` freezes its tail: the send glides shut and the decay goes to 100 s, its largest, so the tail holds without growing. VERIFIED (`tests/space.test.ts`): the gated room sounds through its hold and is more than 40 dB under the ungated tail 0.5 s after a hit; frozen, the tail 1.7 s on is within 10 dB of its level at the freeze where unfrozen it falls by 32 dB, and a hit after the freeze does not reach it.

`renderRack(doc, options)` renders a graph of processors, gains and drawn curves offline, and `PreparedRack.prepare` gives the same graph for a host's own loop (`enqueue(events)`, `processInto(input, output, frames)`). A document lists `nodes` (`{ kind: 'processor', processor: 'effects/pitch_shifter', params }`, `{ kind: 'gain', gain }`, `{ kind: 'curve', curve }`), `audio` cables between node ids and `input` and `output` (into a node's `in` or `key`), and `mod` cables that move a parameter by an amount of its knob's turn. Cables into one input sum. The rack sorts the graph once and refuses a cycle, naming it: `a cycle without delay: b to c to d to b`. Each path is delayed so every node's inputs meet on the same program frame (the processors' `spec.latency`: 2047 frames for pitch_shifter at 48 kHz, the limiter's lookahead), and `renderRack` flushes and trims the rack's latency, so its output lines up with its input. A gain node multiplies per sample, so a curve or an oscillator on its `gain` moves it at audio rate; a processor's parameter moves in 64-frame steps. Events (`base`, `reset`, `bypass`, and the clock's `play`, `seek`, `loop`, `tempo`) apply at their program frame, so automation lands with the audio it belongs to; bypass crossfades over 5 ms to the input delayed by the node's latency. VERIFIED (`tests/rack.test.ts`): a dry branch and an inverted pitch_shifter branch at 0 st cancel within 2e-6, also across a bypass switched during playback, and show both impulses 2047 frames apart without compensation; a gain moved by a 1 kHz sine equals the analytic product within 1e-6; a bass ducked by a curve on the clock matches the curve computed in double within 2e-5 across a loop, a seek and a same-frame base change.

```ts
import { renderRack } from 'defuss-audio-processors';
import { pitchShifter } from 'defuss-audio-processors/effects/pitch_shifter';

const [left, right] = await renderRack({
  nodes: [{ id: 'up', kind: 'processor', processor: 'effects/pitch_shifter', params: { semitones: 12 } }],
  audio: [{ from: 'input', to: 'output' }, { from: 'input', to: 'up' }, { from: 'up', to: 'output' }],
}, { sampleRate: 48000, processors: { 'effects/pitch_shifter': pitchShifter }, input: [dryLeft, dryRight], tail: 0.1 });
```

A rack is saved as a `.drack` file (`RACK_EXTENSION`): `writeRackFile(name, rack, { presets })` returns its DSON text, and `await readRackFile(text, processors)` reads one back. The file hosts the module presets its nodes use: `presets: { dark: { name: 'Dark', processor: 'filters/ladder_filter', params: { cutoff: 400 } } }`, and a processor node with `preset: 'dark'` takes those parameters, with any it sets itself over them. `rackOf(file)` resolves the presets into the RackDoc that `renderRack` and `PreparedRack` take, so one file carries a rack with custom settings per module and refers to no other file. Reading refuses, with the reason, text that is not DSON, a patch editor file (`.dpatch`), a newer version, a node naming a preset the file lacks or one for another processor, and, given the processors, everything `compileRack` refuses. A processor node can name a recording it plays, `{ kind: 'processor', processor: 'producers/sample_source', sample: 'tone' }`, from `assets: { tone: { sampleRate, channels } }` in the rack's options; compiling loads it once, so a missing recording, one the processor does not take or one longer than its capacity is refused before anything plays, and without a `capacity` the processor is sized to it. A rack file hosts its recordings too (`writeRackFile(name, rack, { assets })`), each with a SHA-256 over its rate, layout and samples (`assetHash`) that reading checks: an altered or cut-short recording is refused. Pass `assets: file.assets` to `renderRack`, `PreparedRack` or `liveRack`. Rack files need the optional peer `defuss-dson`, loaded when one is read or written. VERIFIED (`tests/rack-file.test.ts`): a written file reads back as it was, a node on a preset renders the same samples as the rack with the values inline, and a sample player on a hosted recording renders what `sample_source` renders with it; `make e2e` writes, reads and renders one from the packed package, and in Chromium a live rack plays its recording sample for sample as the offline render.

An audio cable's `channel` picks the first of the two source channels it takes, so `{ from: 'xover', channel: 2, to: 'high' }` takes a crossover's high band. `splitBands(id, from, [low, high], [lowNode, midNode, highNode])` gives the nodes and cables that split a source into three bands with Linkwitz-Riley crossovers: the low band also passes a crossover at `high` with its two outputs summed, so it carries the same allpass phase as the other two, and the three bands left alone add up to the source through the two allpasses, flat at both crossovers. A `width` node (`{ kind: 'width', width }`, 0 to 4) sets the stereo width per sample, L' = M + wS and R' = M - wS, copying its input bit for bit at 1; a curve moves it at audio rate, as it moves a gain. VERIFIED (`tests/bands.test.ts`): the neutral split nulls against the cascade of the two crossovers within 2e-6, tones at 200, 630 and 2000 Hz keep their level within 0.01 dB, and the width node keeps mono at every width, scales a side signal by the width and copies its input at 1.

A `pan` node (`{ kind: 'pan', pan }`, -1 to 1) balances a stereo signal per sample: the far side falls along a quarter sine, cos(|p| pi / 2), to silence at either end, and the near side stays, so the centre copies the input bit for bit; base events glide and curves move it as they move a gain. `mixSlots(slots, into)` builds mixer slots from it: each slot hears a node through a level (a gain node) and a pan, optionally with a send into a bus, taken before the level (`pre`) or after the pan, and sums into `into`. Mute and solo are levels (`slotGain`), so `mixEvents(slots, frame)` changes them on a frame and each level glides 5 ms. Nothing limits the sum: a host meters it and adds a limiter where it wants one. VERIFIED (`tests/mix.test.ts`): hard panned to the other side a signal is silent, at -0.5 the far side is the input times cos(pi / 4) within 1e-7; slots at 0.8 and 1.5 on one source give 2.3 times it, past full scale; a solo silences the other slots, and lifting it on a frame fades them in over 240 frames at 48 kHz; a send after the pan is silent at level 0, a pre send is not.

A modulation cable's `map` reads its source as `signed` (a unipolar u as 2u - 1, moving a parameter both ways) or `unsigned` (a bipolar s as (s + 1) / 2). A modulation cable's `mode` says how the parameter takes it (`ModOptions`): by default it moves the knob by its signal times its amount, as an LFO's 0 to 1 does; `value` carries a value in the parameter's own units, such as an arp's notes 48 to 72, which at amount 1 sets the parameter to the value and at 0.5 halfway between the knob and it (`modulated(range, base, amount, depth)`); `event` fires an event parameter of a processor, such as an envelope's gate: the parameter is written 1 when its signal rises to 0.5 and 0 when it falls, never in between, because the modules read every write of 0.5 or more as a new event. VERIFIED (`tests/ui/cable-modes.test.ts`): an arp's value cable plays its notes on a square whatever the note knob, at 0.5 halfway, and a step gate's event cable opens and closes an envelope as the same gate events written on the steps do. A trigger cable in `triggers` (`{ from, channel, to, threshold, rearm }`) restarts a free or one-shot curve each time its source rises to `threshold` (default 0.5) from below `rearm` (default half of it): a midi node's gate restarts a curve on each note-on, an envelope follower on each hit of its input, and a signal hovering at the threshold fires once. VERIFIED: `tests/bands.test.ts`.

Shaper facades build rack documents from these pieces (`SHAPER_PROCESSORS` lists the processors they may name). `volumeShaperRack({ curve, depth | floorDb, sync, retrigger, bands })` multiplies the input by 1 - depth + depth x curve per sample; `retrigger: { from: 'midi' }` restarts the curve on each note-on of the midi node `keys`, `{ from: 'input', thresholdDb }` on each hit of the input above the threshold; `bands: { crossovers, depth: [low, mid, high], curves }` shapes three bands apart. `widthShaperRack({ curve, range, bands })` moves the width between the range's two ends, per band for mono bass. `filterMovementRack({ cutoff, octaves, limits, curve | follower })` moves a filter's cutoff to cutoff x 2^(octaves x s) within the limits, from a curve (`signed` for both ways) or, as an auto-wah, from an envelope follower on the input, optionally keyed through a high-pass; the cutoff steps every 64 frames, the engine's modulation step. VERIFIED (`tests/shapers.test.ts`): depth 0 and a width range of [1, 1] copy the input bit for bit, retriggered on the input the duck keeps each of three kicks under a tenth of its level where the project clock lets the second through, a held source puts the cutoff where trapezoidal_svf set there measures within 0.01 dB (200, 800 and 3200 Hz for 0, 0.5 and 1 at 4 octaves), and a loud tone opens the auto-wah by more than 10 dB over a quiet one.

### Step patterns

A `StepPattern` is step_gate's grid as data, with what the module lacks: per step a `probability`, a `ratchet` (1 to 8 hits inside the step, after the swing), a `tie` into the next step and a `slew` up to each hit's level. `stepSignal` writes its gate level for the clock's spans, and a rack plays it as a `steps` node whose output moves a gain or a parameter. Whether a hit plays is a hash of the seed, the stream, the pass, the step and the hit, so a seek or a loop replays the same hits; `mode: 'repeat'` draws the same variation every pass and `'evolve'` a new one. VERIFIED (`tests/steps.test.ts`): the same hits for any block split, probability 0 and 1 play none and all, ratchets stay inside their swung step, and a one-bar loop replays its first pass exactly.

### Measured frequency response

`measureResponse(processor, params, { sampleRate, frequencies })` renders an impulse through a module offline, after half a second of silence so its smoothers settle, and returns the gain in dB and the phase in radians at each frequency: the response of the Wasm the host plays, for a module whose filters are designed in C. `into` and `output` choose the input channels the impulse enters and the output channel read. VERIFIED (`tests/response.test.ts`): a parametric EQ bell of +6 dB reads 6 dB and zero phase at its center within 0.05 dB and 0.01 rad, a 24 dB/oct low cut -3.01 dB at its cutoff and -24.1 dB an octave below, every band off 0 dB, and a band on the left channel leaves the right one bit for bit.

### De-essing and the multiband compressor's unity

`dynamicEqRack(bands, { delta })` chains up to four dynamic_eq bands in a rack (`DYNAMIC_EQ` names the processor), and with `delta` puts out what they removed, the input minus the result, on one timeline. `SIBILANCE` holds starting points: `low` and `high` (a high shelf from 4.5 or 6.5 kHz, its detector a band at 5.5 or 7.5 kHz) and `wideband` (the whole voice down while an ess sounds). `learnThreshold(dynamicEq, band, input, sampleRate)` sets a band's threshold from voiced material: the band's own detector signal (its listen output) in 10 ms frames, the median frame's peak (the voice's usual level in the band) plus 6 dB, so the band acts where an ess rises above it. VERIFIED (`tests/deesser.test.ts`): on a 200 Hz voice-like tone with 7 kHz bursts the learned threshold is between -40 and -25 dB, the high preset with it cuts the bursts at 7 kHz by more than 4 dB and leaves the voice between them within 0.1 dB, and the delta and the result add up to the input within 1e-6.

`MULTIBAND_UNITY` (from `effects/multiband_compressor`) sets every ratio to 0 and every band gain to 0 dB, so the module passes its input through its crossovers only; `multibandCrossovers(params)` gives the crossovers it applies (the high one at least an octave above the low one, none where the layout does not split) and `multibandTimes(params, sampleRate)` each band's attack and release in milliseconds, which the card shows beside its 0 to 1 knobs. VERIFIED: `tests/effects/multiband_unity.test.ts` nulls the unity preset against the two crossovers' allpasses in cascade within 2e-6 after the first 64 samples, which Vital's port fades in over; `e2e/docs.ts` reads the card's 2.8 ms and 40 ms at the defaults.

### Decay times and grid presses

`decayTime(ir, sampleRate, band?)` measures an impulse response's decay: Schroeder's backward integration of its energy, a least-squares line from -5 to -35 dB (T30), extrapolated to 60 dB; `band` ([low, high] Hz) first filters the response through a band-pass, forward and backward. VERIFIED (`tests/space.test.ts`): defuss_reverb's Classic Plate reads its `decay` setting within 15% from 1 to 4 s (1.25 times it at 0.5 s), Vital's reverb reads 1.4 to 1.9 times its `decay` at 1 and 2 s, and a plate whose treble decays at a quarter of the rate above 2 kHz decays faster in the 4 kHz octave than in the 500 Hz one.

`gridFrame(tempo, sampleRate, frame, beats, mode, start)` gives the frame of the grid line of `beats` at or after `frame` (`next`), at or before it (`previous`) or the closer one (`nearest`), for a transport playing from `start`: a host moves a stutter's or a tape stop's press there, so it captures the slice that starts on the line. VERIFIED (`tests/space.test.ts`): at 100 BPM a press 50 frames before a sixteenth, moved onto it, repeats the click 30 frames after the line and not the one 30 frames before it, which the unmoved press repeats.

### Tap tempo, sample cuts and pitch shapers

`tapTempo(taps)` gives a BPM from tap times in seconds: 60 over the median interval, leaving out intervals more than half again or less than half the median, a missed or a double tap. `prepareSample(recording, { start, end, loop, fade })` cuts a recording for `producers/sample_source`, at its own sample rate: a loop's last `fade` seconds (5 ms by default) are crossfaded with equal-gain weights into the audio just before its start, so playback runs on from the end into the start as the recording did; a cut that is not a loop fades in and out where its ends are not silent. `pitchShaperRack({ curve, semitones })` moves `effects/pitch_shifter`'s pitch by `semitones` at the curve's full value; `formantShiftRack` holds the pitch and moves `formantShift` instead. VERIFIED (`tests/mix.test.ts`): taps at 0.5 s read 120 BPM, with a missed or a double tap too; a looped cut's last frame is the frame before its start within 0.005 where the plain cut jumps by 0.9; a curve held at its full value moves a 440 Hz sine up an octave at 12 semitones (880 Hz more than ten times stronger than 440 Hz).

### Harmonics and noise readings

`harmonics(processor, params, { sampleRate, hz, levelDb, count })` plays a sine (1 kHz at -6 dBFS by default, moved onto the analysis window's nearest bin) through a module and gives the fundamental's output level in dBFS and harmonics 2 to `count` in dB under it; the saturator's card shows the line under its transfer curve and the exciter's card for a 3 kHz sine. `stereoLevels(channels, from)` gives each channel's RMS level in dBFS and the two channels' correlation. `NOISE_PRESETS` (from `producers/noise`) holds audition presets, each `level` the RMS of each channel in dBFS; the noise card has a button for each and reads the level and correlation of the noise at its settings. VERIFIED (`tests/color.test.ts`): the saturator's dry path (mix 0) reads -6 dBFS within 0.01 dB with no harmonic over -150 dB; its symmetric curves add no even harmonics, the cubic within its range the third alone; the exciter's even balance at 0.3 raises the second harmonic by more than 30 dB over 0; each preset reads its level within 0.3 dB and its correlation within 0.04 (brown noise, whose power lies below 20 Hz, within 1.5 dB and 0.1 over 2 s).

### Analysis as control

`pitchControl(hz, confidence, { sampleRate, confidence, hold, fallback })` turns `analysis/yin`'s two outputs into a note signal, MIDI note / 127 as `MidiControl`'s, and a voiced indicator (1 or 0): a frame is voiced at a confidence of 0.8 or more, and an unvoiced frame keeps the last voiced note for `hold` seconds (for good by default), then the `fallback` note (60). `learnFloor(input, sampleRate, { inputId, from, to })` learns a follower's floor from a quiet span of a named input, the louder channel's RMS in dBFS; `floorParams(calibration, { sampleRate, inputId })` gives `envelope_follower`'s `low` from it, 6 dB above, and refuses a calibration learned on another input or at another rate. `prefilteredFollower(id, from, { highpass, lowpass, params })` gives the nodes and cables of an envelope follower behind a highpass and a lowpass (`filters/trapezoidal_svf`). `cachedAnalysis(store, recording, { name, version, settings }, run)` keeps an analysis's result in a store of the host's under the recording's hash (`assetHash`), the analysis's name and version and its settings, so a change to any runs it again (`analysisKey` gives the key). VERIFIED (`tests/analysis-control.test.ts`): a 220 Hz tone reads note 57 and voiced, noise after it unvoiced, holding the note or after a 0.1 s hold the fallback; a floor learned on one microphone is refused for another; behind a 1 kHz highpass the follower stays under 0.45 for a 100 Hz tone and rises over 0.85 for a 4 kHz one; reordered settings hit the cache, a changed setting, version or recording runs the analysis again.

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

`live` starts a processor on the audio thread. It reads its input rings and writes its output rings; any thread may feed or drain them with ringbuf.js (`RingBuffer` is re-exported), and `RingReader` pops every frame waiting in a set of output rings, such as a meter's readings. Passing one processor's `output` as the next one's `input` chains them without a trip through the audio graph.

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

`control.set(name, value, frame)` takes an absolute frame of the processor's input stream, and `control.position` reports how many frames the processor has consumed. `control.busy` reports the milliseconds the audio thread has spent in the processor; the AudioWorklet scope has no high-resolution clock, so each render quantum adds the whole `Date.now()` ticks its work spans, which is exact on average and noisy over a few quanta. Setters return `false` when the control ring is full. `graphOutput` starts playing once `prefill` frames are queued (default 256) and counts in `lost` the frames of silence it plays for lack of data; `graphInput` counts in `lost` the frames it drops because its rings are full.

A live processor and a bridge run until their `AudioContext` closes, because their `process()` keeps them alive. `close()` on a `Live` or a `Bridge` stops one for good: the node leaves the graph and the audio thread stops running it from the next render quantum, so an app that removes a module from a running graph frees its CPU. Start the bridges that fill rings last: rings can exist before their bridge (`audioRings(channels, frames)`, then `graphInput(context, { rings })`). A bridge pushes a quantum every render quantum from its creation, so one created while the processors behind it still load queues those frames for good, as delay. VERIFIED: `make e2e` closes a running chain in Chromium and finds its counters standing still; the docs site's rig measured 37 to 149 ms per module with its bridges first and 5 to 8 ms with them last (2026-12-09).

`loadSample(recording)` swaps the recording of a running sample_source. Playback goes on at the same position in the new recording. The worklet loads it between two render quanta, and the promise resolves with the frame from which the new recording plays. You cannot choose that frame, because it depends on when the message reaches the audio thread. The guarantee is exactness: every frame before it came from the previous recording, every frame from it on from the new one, as with an `Engine` that loads the recording after that many frames. The capacity stays what the node was created with, sized to the first `sample` unless you pass `capacity`. A longer recording is rejected with a `RangeError`, and the previous one keeps playing.

```ts
const player = await sampleSource.live(context, { sample, capacity: 10 }); // room for recordings up to 10 s
const from = await player.loadSample(other); // the frame the new recording plays from
player.control.set('noteOn', 1);             // then restart it from its beginning
```

The channels are copied on the main thread and their buffers transferred, so the audio thread receives them without a copy. It still copies them into the module and builds the band-limited copies there, which is the same work as loading `sample` at creation.

`modulate(name, ring, range, options)` lets a control signal move a parameter (`options`: `ModOptions`, the value cables' `depth` or `event`, below): from the next render quantum the parameter is its set value moved by the ring's newest value, as a part of its knob's turn (`range`: `min`, `max` and the knob's scale, linear, exponential or a power; `paramRange(param)` in `ui/knob` gives the docs site's). A modulation of 0.5 moves a cutoff halfway up an exponential knob, so an amount means the same on every parameter. The ring has one channel (`audioRings(1, frames)`), filled by a `graphInput` bridge or by another processor. The processor reads it at most 64 frames apart and never waits for it: while it is empty the last value holds, and a backlog beyond 256 frames is dropped. `control.set` moves the set value under the modulation on the record's own frame, as without the cable, and `modulate(name, null)` ends the modulation with the value set by then. `render` takes the same signals offline as `modulation: { cutoff: { signal, range } }`, one amount per frame, read every 64 frames (`MOD_STEP`) as the live processor reads its ring, so both give the same samples for a ring fed in 64-frame steps (`tests/worklet.test.ts`).

```ts
import { graphInput } from 'defuss-audio-processors';

const lfo = new OscillatorNode(context, { frequency: 0.5 });
const depth = new GainNode(context, { gain: 0.3 });                     // the amount: 30% of the knob's turn
const mod = await graphInput(context, { channels: 1 });
lfo.connect(depth).connect(mod.node);
lfo.start();
tone.modulate('cutoff', mod.rings[0]!, { min: 20, max: 20000, scale: { kind: 'exponential' } });
```

VERIFIED: `make e2e` modulates a 200 Hz lowpass on noise in Chromium by a whole turn and back; its output's RMS went from 0.017 to 0.183 and back to 0.017 (2026-12-09). 36 module headers smooth their parameters with `c/lib/smooth.h`, which turns such steps into short ramps; no test listens for clicks under modulation.

## Module views

`defuss-audio-processors/ui/*` exports the controls the docs site shows for each module, as [defuss](https://www.npmjs.com/package/defuss) TSX components, so an app can show a module the way its card does. They need the optional peer dependencies `defuss` (3.4.9) and `defuss-query` (0.2.0) to render, and the styles and scripts of `defuss-shadcn` (0.10.2) to look and behave like the site. The processors themselves need none of them.

- `ui/module-view`: `ModuleView({ spec, id, power, match, pair, extras })`, the routing row (on and Gain compensation), the screens and the controls of a module.
- `ui/bind`: `bindModuleView(root, host)` wires the rendered view to a host with `set(name, value)` and `send(name, value)`, which plays the module where the app runs it; `attach(bind)` adds a module's own figures, and tabbed views show one group of controls at a time.
- `ui/pads`: the XY pad (`XYPad`, `bindXYPad`: any two parameters over their ranges, corner labels that can follow other parameters) and the step grid (`Steps`, `bindSteps`).
- `ui/<group>/<module>`: every module's and tool's view, one file each, tied to its processor (`processor`) or its tool's entry (`tool`), with its figures (`Figures`) and their binder (`bind`) where it has some, a tool's own controls (`Controls`), a meter's mapping of its readings onto its figures (`reading(root, values)`) and a tool's live analysis (`live(host)`, which reads mono blocks of a live input from its host, see `ui/analysis/live`). The EQs and dynamics draw their charts and set the knobs from their handles, the Vital filters and EQs measure their own response, the waveshapers their transfer curve, and the shaped effects, LFOs and producers render their curves through the module; a module without a figure exports only its processor.
- `ui/draw`: the screens' drawings (spectrum, waveform, series, heat map, notes) and `animate(draw, fps)`, the loop that redraws them at most `CHART_FPS` (20) times a second.
- `ui/analysis/live`: what the tools' views share: the `ToolHost` a tool's live analysis runs in (the input's rate, its mono blocks and analyser, the view, a status line) and the tables and helpers of their readouts.
- `ui/views`: `VIEWS`, every view file by its export path, each a loader, so an app imports only the views (and with them the modules) it shows.
- `ui/curve-edit`: the edits a curve editor offers (plan 01 A2), each a pure function from a `Curve` to a new one that `checkCurve` accepts: `movePoint` (held between its neighbours, on a grid with `snap`, never a third point on one x), `moveHandle` (a cubic stays monotone in x), `insertPoint` (on a line or a hold the curve keeps its values), `deletePoint`, `setSegment`, `reverseX` (the value at x becomes the original's at 1 - x), `invertY`, `normalize`, `duplicate` (two cycles in one), `factoryShape('ramp' | 'triangle' | 'square' | 'duck')`, and `CurveHistory` for undo and redo by completed gesture. VERIFIED: `tests/ui/curve-edit.test.ts` checks reversed, inverted and duplicated curves against `evaluateCurve` at 1000 phases.
- `ui/curve-editor`: `CurveEditor({ label })` and `bindCurveEditor(root, curve, onChange)`, a curve editor on those edits: a wide graph (drag a point, Shift for a tenth of the motion, the grid unless Alt is held; drag a cubic's handles; double click to add or remove a point; focused, the arrows move the selected point, [ and ] select another, Delete removes it, Ctrl or Cmd with Z, Shift+Z or Y, C and V undo, redo, copy and paste), a toolbar of the whole-curve edits, the factory shapes and the grid, and a list of every point's x, y, segment and bend as numbers. `onChange` hears each completed gesture's curve. The volume shaper's and the LFO's cards draw their custom shape with it (`ui/custom-shape`) and send each edit through `curveShape`. A view keeps such a sequence for its module's start in its `data-sequence` element (`sequenceOf(root)` from `ui/bind`), which a card and the patch engine replay after the parameters, live or offline, so a curve drawn before Play plays from the first sample; the curve itself is a view option, so a saved patch keeps it and reopens it. A rack exported from a patch carries the parameters only, not the custom shape. VERIFIED: `e2e/docs.ts` moves a point with the arrows and the pointer in the volume shaper's card, sees the custom shape selected, and undoes the drag, and an edit on the LFO's card selects its custom shape; `tests/ui/curve-editor.test.ts` checks the events the host hears, the start sequence, the saved curve and its restore. While a module plays, its host tells the view with DOM events on the view's root (`announcePlay`, `announceStop` and `announceInput` from `ui/bind`): the editor then draws a cursor at the cycle's phase and, for the volume shaper, a dashed ghost of the input's peak level by phase, so a kick shows where the duck sits; a button hides the graph and keeps the knobs. VERIFIED: in Chromium the cursor moves while the volume shaper's card plays live and goes away on stop, and the ghost is drawn; `tests/ui/curve-editor.test.ts` checks the cursor's phase and the fold of a click on every beat into its bin.
- `ui/effects/defuss_reverb`: defuss-reverb's own figures (its frequency panel, space pad, Freeze and Clear) above the knobs. Import `defuss-reverb/ui/style.css` for their styles. A preset change shows the program's values on the knobs. Clear sends `dap-reset` (`RESET_EVENT` in `ui/bind`), which the cards and the patch editor answer by resetting the module.
- `ui/producers/dm909`, `ui/producers/dm808`: the defuss-drum-machine package's face for each machine, its voice strips with their knobs and pads that strike each instrument, in place of the rack. Import `defuss-drum-machine/dap/ui.css` for its styles.
- `ui/producers/lm1`: this package's controls for the LM-1, without its note parameters, which its MIDI map writes. Its collection is the host's, as a sample source's recording is (`PatchHost.sample(module)`).
- `ui/producers/jl8000`, `la303`, `ls101`, `vaccine_b`: this package's controls for each instrument's parameters, every one a whole number. The Vaccine B's view adds a file field for the user's firmware image, which sets `vaccine_b.firmware` for the page's life.
- `ui/patch/*`: a patch editor, the docs site's hero rig, for an app such as a DAW (below).
- `ui/recorders/*`: the sample recorder and the MIDI recorder (below).
- `ui/modulators/midi_transformer` and `ui/midi-monitor`: the MIDI transformer's view and the monitor that draws what passes through it (below).
- `ui/charts`: the shared figure binders (`onDrag`, `chart`, `measured`, `transferCurve`, `shape`); `ui/transfer`, `ui/response`, `ui/previews`, `ui/curves` and `ui/points`: the measurements and drawings they use; `ui/units`: the unit conversions (MIDI notes and Hz, dB).

```ts
import { renderSync, renderToString } from 'defuss/server';
import { formantFilter } from 'defuss-audio-processors/filters/formant_filter';
import { ModuleView } from 'defuss-audio-processors/ui/module-view';
import { Figures } from 'defuss-audio-processors/ui/filters/formant_filter';

const el = renderSync(ModuleView({ spec: formantFilter.spec, id: 'formant', power: true, pair: true, extras: Figures() }));
const html = renderToString(el); // static markup; in the page, bindModuleView(root, host) gives it behaviour
```

Components return markup only, and the binders add the behaviour, because the docs site renders the views at build time and morphs them into the page, and a morph does not run defuss's mount hooks.

### Patches

`defuss-audio-processors/ui/patch/*` edits and plays patches: modules between an input and an output, which move like the modules but cannot be deleted, joined by audio cables (stereo, summed at an input) and parameter cables (a modulator's control signal to a module's parameters, each with its amount), in defuss-shadcn's workflow editor. They need the optional peers `defuss-dson` (1.5.1), `defuss-storage` (0.4.1) and `defuss-store` (0.1.0) besides the views' own.

- `model`: the patch document, its nodes, ports and cables (`patchNode`, `audioCable`, `paramCable`), `validate`, and `diff`, the operations that turn one document into another. Ports carry `audio`, `param` or `midi`; a cable joins ports of one type. A patch has one audio input and one audio output, and any number of MIDI input and MIDI output nodes (`MIDI_INPUT`, `MIDI_OUTPUT`).
- `engine`: `PatchEngine.start(host, doc)` plays a document in the host's context and `apply(doc, ops)` applies each edit while it plays; a cable fades in and out, so an edit does not click. The host gives the context, the destination, the module views and the input's source. While it plays, a modulator's window draws its output's last 2 s, and every knob a parameter cable moves carries the cable's ring (defuss-shadcn's knob): its range, and where the source moves the knob now. An analyzer node (module kind `meter` or `analyzer`) passes its input on unchanged, so it sits in a chain or ends a branch: a meter runs in the AudioWorklet and its window shows its readings, an analysis tool runs on the main thread and its window shows its live analysis, as their cards do; a tool's options restart it and are saved with the patch. A parameter cable also reaches a note (an oscillator's, an LFO's, portamento's), a tempo and the events: an envelope's gate and kill, a note-on, a restart (a signal from 0.5 up holds a gate, its rise fires the others). A cable from the arp, the parameter producer, the interpolator or portamento carries a value in the parameter's units, so it sets the parameter at amount 1: a new one from the arp takes the note at 100%, and the square plays the arp's notes. VERIFIED (`e2e/docs.ts`): in Chromium an arp plays a square's A3 and A4 with its note knob at A2, and a step gate on an envelope's gate moves the square's level by 60 dB.
- `route`: the on/off crossfade and the loudness match around a module, as the docs cards play it.
- `windows`: each module's view in a defuss-shadcn window, without an input picker.
- `patch`: `PatchEditorView`, the editor's markup: Play, Add module, Patches, undo, redo, full screen, the canvas with its zoom controls, the parameter cable panel, the patches panel and the canvas's context menu.
- `editor`: `mountPatch(options)` gives the markup its behaviour: the node types, the palette, double click for a module's window, the cable panel, the input select, and saving, opening, exporting and importing patches. Export rack saves the patch as a rack file (`.drack`, through `patchToRack`) to render headless; a patch a rack cannot play yet (a recorder, a MIDI cable) is refused with the reason. A right click opens the context menu: on the canvas the palette, which adds the module where the menu opened; on a module Details and Delete; on a cable Delete cable. A double click on a cable removes it, and so does pulling a cable off its input and letting go over no module. Full screen sets `data-fullscreen` on the editor and asks the browser to show the page full screen; the app's CSS lays the editor over the page.
- The page loads defuss-shadcn's `workflow`, `window` and `context-menu` scripts and styles.
- `format`: the patch file, `{ format: 'defuss-patch', version: 1, name, saved, doc }` as DSON text; `readPatch` refuses other formats, newer versions and malformed documents with the reason.
- `store`: saved patches by name in the browser's origin private file system (`opfsPatches()`), or in any defuss-storage adapter (`patchStore(adapter)`). A save writes a new file and then a small head that names it, so a save that fails partway (out of quota, say) leaves the name's last revision readable; patches saved before 2026-12-10, one file per name, still open, and their next save moves them over. VERIFIED: `tests/ui/patch-store.test.ts`, on disk too.
- `devices`: the input devices, a device opened without voice processing, and the input the user chose last, kept in `localStorage` by defuss-store.
- `midi`: Web MIDI with SysEx, asked for when a MIDI node first lists or opens a device; the device lists (`midiInputs`, `midiOutputs`), a device opened for its messages or to send them at their times, and `describeMidi` for a node that shows what passes. A MIDI cable passes each message on unchanged with its time (milliseconds on `performance.now()`'s clock, Web MIDI's; `midiClock(context)` maps it to the context's). A host offers sources of its own through `PatchHost.midiSource`, as the docs site's demo phrase. `liveVoice(context, live, voice, silent)` plays a running module from MIDI (below).

```ts
import { mountPatch } from 'defuss-audio-processors/ui/patch/editor';
import { PatchEngine } from 'defuss-audio-processors/ui/patch/engine';
import { openInput, rememberInput } from 'defuss-audio-processors/ui/patch/devices';
import { viewFile } from 'defuss-audio-processors/ui/patch/windows';
import { animate } from 'defuss-audio-processors/ui/draw';

const context = new AudioContext();
let engine: PatchEngine | null = null;
// the engine reads the chain's delay and draws the windows' screens 20 times a second (CHART_FPS)
animate(() => engine?.tick());
mountPatch({
  root, desktop, modules, doc, remembered: rememberInput(),   // root: PatchEditorView's markup in the page
  play: async (doc, view) => (engine = await PatchEngine.start({
    context, destination: context.destination, view,
    processor: async (path) => (await viewFile(path)).processor!,
    source: (value) => openInput(context, value),
  }, doc)),
  stop: (e) => { e.stop(); engine = null; },
});
```

VERIFIED: `make e2e` imports every patch module in a clean consumer, renders the editor's markup, round-trips a patch file and saves one on defuss-storage's memory adapter; the docs site's e2e plays its hero patch, cables an LFO to a lowpass's cutoff and hears it open (the output's brightness 0.73 against 0.0008 at amount 0, 2026-12-09), saves a patch in the browser's OPFS, opens it after an edit, exports and imports it, runs all eleven analyzers in a playing patch and reads their windows, zooms, goes full screen, uses each context menu, removes cables with a double click and by pulling one off its input, and keeps a remembered input across a reload; `tests/ui/patch-*.test.ts` check the model, the format, the store and the remembered input. VERIFIED: `make e2e` installs the packed package and `defuss` in a clean consumer, renders the formant filter's view there with one control per shown parameter and no input picker, and loads all 77 view files, each naming its module, its tool, its recorder or its monitor; `tests/ui/pads.test.ts` drives the XY pad on custom parameters and ranges; the docs site renders every card from these views, equal to its markup before them.

### Recorders

`defuss-audio-processors/ui/recorders/*` records and plays takes in the page, as patch modules (kinds `recorder` and `midi-recorder`) and as the docs site's cards. Each one has a Record button (again to pause), Play and Pause, Stop (the playhead goes back to where it started), Loop, Reverse and Position toggles, a position knob that parameter cables move, the input at the left and the recording at the right under its own ruler, a zoom group on each chart, Download, Clear, and a Select file button with a drop target.

- `sample_recorder`: audio in, audio out. Its store is stereo 32-bit float at the context's rate, at most 10 minutes (about 23 MB a stereo minute at 48 kHz). The charts zoom from 20 pixels a sample to the whole take; Download writes a 32-bit float WAV, and a loaded file goes through the browser's decoder.
- `midi_recorder`: MIDI in, MIDI out. It keeps every message as received (notes, controllers, pitch bend, SysEx) and plays them back unchanged; only the piano roll parses notes, one row per note, named C4 and so on, the highest at the top. Download writes a Standard MIDI File (format 0, 480 ticks a quarter at 120 BPM); a loaded one may be format 0, 1 or 2, with tempo changes and running status.
- Recording onto a take adds to it from the playhead (overdub); Clear starts a new one. Input that arrives while the take plays lands where the playhead was when it arrived, so a take recorded over a looping region wraps inside it, as a looper pedal's does.
- A pass plays from the playhead to the end of the take or its loop region (Reverse: down to its start); with Position on, it starts at the position's share of that span, read again for each pass of a loop.
- `recorder`: the `Recorder` controller shared by both, attached to a context with `attach(io)` (the patch engine and the docs cards do it) and let go with `attach(null)`; a `Medium` holds what differs (`SampleMedium`, `MidiMedium`). `timeline` holds the charts' time axis and `charts` their drawings.

The stores, codecs and transport are pure and come from the package root, for an app that keeps takes without these views: `PcmStore` (chunks written additively, with a peak pyramid that draws any zoom from a few values a column), `MidiStore`, `readSmf` and `writeSmf`, `encodeWav`, and `Transport` with `passFrom`, `nextPass` and `startAt` (the passes cut into pieces of at most a second, each started on its frame, and the playhead at any context time).

VERIFIED: `make test` covers the stores, the codecs, the passes, the transport and the time axis (`tests/recorders/*`, `tests/ui/recorder-timeline.test.ts`); the docs site's e2e records the keys in a patch, loops them into the output, zooms to 20 px a sample and out to the whole take, seeks, loops a dragged region, reverses, moves each positional pass with an LFO, overdubs (the RMS rose from 0.118 to 0.155 with the length kept, 2026-12-09), downloads and loads a WAV, loads a dropped one and clears; it records the demo phrase in a MIDI recorder, plays it to a MIDI output, downloads a MIDI file holding notes, a controller, pitch bend and SysEx, and loads it back; and both cards record and play. A recorder does not compensate a microphone's own input and output latency, so an overdub played along to the take through speakers lands that much late; input that comes through the patch (a recording, a module) lands on its frame.

### MIDI into producers, and the MIDI transformer

Every producer takes MIDI, as a patch module (kind `producer`: MIDI in, audio out) and on its docs card (a MIDI in select with the demo phrase): sine, saw, triangle, square, noise and the sample source. So do the modulators a note starts (kind `triggered`: MIDI in, a control signal out; the arp is kind `sequencer`, which adds a MIDI out, below): the arp and the parameter producer restart on each note-on, the trigger random draws a new value, and the envelope opens with each note and closes when the last one ends. A producer with MIDI plugged in is silent between notes; unplugged, its knobs play again.

- A producer plays one note at a time, the newest held, and returns to a note still held when the newest ends. A chord sounds as its last note.
- The pitch is the note (the sample source transposes from C4), plus the channel's pitch bend at ±2 semitones, the General MIDI default range. The knob's level is the level at velocity 127; lower velocities scale the amplitude by (velocity / 127)².
- `MidiVoice` (package root) turns messages into a module's parameter changes, from the `VOICES` table of the modules it drives. `liveVoice` (`ui/patch/midi`) sets them on the running module at the frame due at each message's time (`Live.first`: the context frame of the module's frame 0).
- What a module computes is heard after its output ring and its route; the output bridge alone starts once 256 frames wait (`graphOutput`'s prefill). That lag is not subtracted, so a producer sounds a few milliseconds after a MIDI output node sends the same note.

The MIDI transformer (`modulators/midi_transformer` in a patch, kind `midi-transformer`: MIDI in, parameters, MIDI out) changes MIDI as it passes, with one of four algorithms:

- Can't Go Wrong moves each note to the nearest note of a key and one of 20 scales (the seven modes, harmonic and melodic minor, Phrygian and Lydian dominant, altered, Hungarian minor, double harmonic major, both pentatonics, blues, whole tone and both diminished scales). A note halfway between two of them goes down.
- Note Repeater plays each note 1 to 16 more times, `delay` ms apart, each copy as long as the note.
- Microtuner detunes each pitch class by its own knob, C to B, -100 to 100 cents.
- Humanizer delays each note, offsets its velocity and detunes it. In random mode, each is drawn per note within its knob's range: the delay from 0 to `timing` ms, the others within ± their knob. In params mode, the knobs' values apply as they stand, so the cables on them set them.
- Parameter cables move its knobs, from an LFO, a random LFO, the step gate, the envelope follower or the trigger random.
- Detune leaves as a pitch bend on the note's channel, sent just before its note-on, because MIDI 1.0 has no per-note pitch. Notes held together on one channel share the bend.
- A note-off follows the plan its note-on got, so a setting changed while a note is held never leaves a note hanging. Everything else (controllers, programs, SysEx) passes unchanged.
- Each output leaves at once, stamped with its time, so delays need no timer.
- `MidiTransformer`, `quantize` and `SCALES` come from the package root. The view's roll draws the last 4 s: the notes heard in grey under the notes sent.

```ts
import { MidiTransformer } from 'defuss-audio-processors';

const t = new MidiTransformer();
t.process(Uint8Array.of(0x90, 60, 100), performance.now(), { algorithm: 0, key: 2, scale: 0 }); // C4 into D major: B3
t.process(Uint8Array.of(0x90, 64, 100), performance.now(), { algorithm: 1, repeats: 2, delay: 125 }); // E4 now, +125 ms, +250 ms
```

VERIFIED: `make test` checks the voice and every algorithm (`tests/midi/*`): the scales against the modes their names say, every note of every key and scale against a brute-force nearest search, the repeater's copies and lengths, the bends' values and clamps, the humanizer's ranges and its seed. The docs site's e2e plays a patch of a MIDI input, a transformer, a sine and a MIDI output, with an LFO cabled to the transformer's delay (2026-12-09):

- the sine is silent (peak 3.8e-7) while its MIDI input sends nothing;
- it plays the demo phrase moved into D major (B3, E4, G4, B4 heard) and is silent between the phrases;
- the repeater sends 15 note-ons for 5, with the LFO moving the first copy's delay (467, 171 and 275 ms);
- the microtuner bends E 50 cents down (a bend of 6144);
- the humanizer in params mode sends each note 40 ms late at velocity 76 for 96 with the velocity knob at -20;
- a sample source plays the keys on the phrase's notes.

On the cards, the sine plays C4, E4, G4 and C5, the envelope opens and closes with the phrase, and the transformer card repeats each note three times and plays them.

### The arp in a key, and its MIDI out

With `scale` on, the arp plays its range as notes of a key. `key` names the root, C to B, and `scale` one of the MIDI transformer's 20 scales; 0 is off and plays the range's values as they are. `from` and `to` are then MIDI notes, moved into the range to the scale's nearest notes, and `step` counts notes of the scale, rounded to a whole number of at least 1. So 60 to 72 in steps of 2 in C major plays C4, E4, G4 and B4. `octave` adds 12 per octave, with or without a scale. Key, scale and octave apply from the next step, as the range does. The second output is 1 on the first sample of each step, so a repeated value still marks its step.

In a patch the arp is kind `sequencer`: MIDI in (a note restarts it), parameters, a control signal out and a MIDI out. On its MIDI out each step ends the note before and plays its value as a note, on channel 1 at velocity 100; a value outside 0 to 127 rests (`ArpNotes`, package root). So an arp plays any module that takes MIDI: the producers, the drum machines, the synths and the LM-1.

- The live arp runs in the AudioWorklet, which sends no timed message out. While a MIDI cable leaves the arp, a second instance of its Wasm runs on the main thread 0.15 s ahead. It sends the notes stamped with their frames' times, as a device does, and a receiver plays each on its frame.
- The first MIDI cable restarts the arp 0.15 s ahead, and the copy starts there from the arp's current values, so both play the same steps. Every later change (a knob, an event, a note's restart) reaches both on the same frame (`Control.follow`). A change the copy has passed lands on the first frame it has not made, so with a MIDI cable plugged a knob reaches the arp up to 0.15 s later.
- Cables into the arp's parameters move only the live arp, because the copy has no audio graph. With such a cable, its notes can drift from its control output.
- A patch's offline render carries no MIDI, as for every MIDI cable.

```ts
import { ArpNotes } from 'defuss-audio-processors';
import { arp } from 'defuss-audio-processors/producers/arp';

const [value, step] = await arp.render({ sampleRate: 48000, frames: 48000, params: { from: 60, to: 72, step: 2, scale: 1 } });
const notes = new ArpNotes().block(value, step, 0); // C4 on at frame 0, then off and E4 on at the next step, ...
```

VERIFIED: `tests/producers/arp.test.ts` holds every scale to the transformer's and checks C major and A minor ranges, a range moved into the scale, octaves, changes from the next step and the step marks; `tests/midi/arp-notes.test.ts` checks the notes. In Chromium the patch editor's arp in C major plays C4, E4, G4 and B4 on a sine through its MIDI out, and an arp in A minor plays the LA-303.

### MIDI maps: the reverb and the drum machines

A module can carry a MIDI map of its own, `spec.midi(bytes)`: the parameter changes one message makes. defuss_reverb has one, defuss-reverb's own. It works on every channel:

| Message | Sets |
|---|---|
| Program change 0 to 66 | `preset`: the program, all but tempo, bypass and Gain compensation |
| CC 91 | `wet`, value / 127 |
| CC 74 | `brightness`, -9 to 9 dB |
| CC 71 | `decay`, 0.1 × 300^(value / 127) s |
| CC 1 | `modDepth`, 0 to 2 ms |
| CC 64, note 60 | `freeze`: held from 64 or a note-on, released below 64 or by its note-off |
| CC 120, CC 123 | `freeze` released |

In a patch the reverb is kind `midi-effect`: audio in and out, plus a MIDI input. Its card has a MIDI in select, like a producer's. `liveMidiMap` (`ui/patch/midi`) sets the changes when each message is due and shows them on the view's controls, so a program change moves the knobs to the program. The changes go on the next frame, not on a computed one: a module with inputs counts frames by the input it received, so `Live.first` gives no frame for a context time. A controller that lands a few milliseconds late is not heard.

VERIFIED: tests/effects/defuss_reverb.test.ts checks the map message by message and that a freeze it sets holds the tail; e2e/docs.ts plays the demo phrase into the reverb in the patch editor, and its sustain pedal sets Freeze in the reverb's window.

The drum machines' maps are the defuss-drum-machine package's: a General MIDI drum note-on on any channel strikes its instrument at the note's velocity, and every other message does nothing. On the DM-909, 35 and 36 strike the kick, 37 the rim shot, 38 and 40 the snare, 39 the clap, 41 and 43 the low tom, 45 and 47 the mid tom, 48 and 50 the high tom, 42 and 44 the closed hi-hat, 46 the open hi-hat, 49 the crash and 51 the ride. On the DM-808, 35 and 36 strike the bass drum, 38 the snare, 42 and 46 the hi-hats, 49 the cymbal and 56 the cowbell; its conga, clave and maracas notes (62 to 64, 75, 70) set their selector switch first, and its tom, rim shot and clap notes set it back. In a patch a drum machine is kind `producer`, and its card's MIDI in starts on the demo beat, a bar of General MIDI drums. A producer takes its map's changes on the frame they are due, so a hit lands on time.

VERIFIED: tests/producers/drums.test.ts plays a note's changes through this package's runtime, on their frame, and hears the 808's conga note set its selector; e2e/docs.ts plays the demo beat on the drum machines' cards.

### The LM-1: a multisound player

`producers/lm1` is the defuss-music-workstation package's DAP build of its LM-1 voice engine (`defuss-music-workstation/dap`), a Wasm module of this package's ABI like the drum machines. It plays one multisound of a collection at a time with 16 voices. The collection is its recording input: `lm1Collection(bytes, sampleRate)` turns a .dmw pack's bytes into that recording, and `render` and `live` size the capacity to it unless one is given. Without a collection it plays nothing.

```js
import { lm1, lm1Collection } from 'defuss-audio-processors/producers/lm1';

const sample = lm1Collection(await (await fetch('libre.dmw')).arrayBuffer(), 48000);
const [left, right] = await lm1.render({ sampleRate: 48000, frames: 48000, sample,
  events: lm1.spec.midi([0x90, 60, 100]).map((c) => ({ frame: 0, ...c })) });
```

Its MIDI map writes a note as parameters, `key` and then `noteOn` with the velocity, or `noteOff`; a program change sets `sound`, CC 7 the level, CC 64 the damper, and CC 120 and 123 release every note. The envelope, filter, tuning and pan apply from the next note; level, bend and the damper at once. In a patch it is kind `producer`. The docs site gives it Libre Studio as the package publishes it for the web (MIT): `dist/libre.dmw.br`, 18.7 MB of Brotli for a 31.8 MB pack of 235 multisounds, and its entry in `dist/collections.json`, which gives that size and SHA-256. The site unpacks it with defuss-brotli and checks both before it plays, on first use of the LM-1.

VERIFIED: tests/producers/lm1.test.ts plays A4 on Libre Studio's sine at 440 Hz from its frame, and refuses a capacity smaller than the collection; the shared module tests check its parameters against its Wasm. In Chromium, the packaged consumer's live run equals its offline render sample for sample, and the docs e2e plays its card and the demo phrase through it in the patch editor.

### Instruments: the defuss-va-synth synths

`producers/jl8000`, `la303`, `ls101` and `vaccine_b` are the defuss-va-synth package's instruments, each wrapped by `instrument(name, facade)` (exported from the package root). They emulate their boards, CPUs included, in that package's own engines; the JL8000 and the Vaccine B run theirs in a Worker, which this package's AudioWorklet cannot host. So an instrument is a generator with two outputs but no Wasm module of this package: its `spec` has no `wasm`, `load()` rejects, and a rack cannot hold it. `isInstrument(processor)` tells one apart.

- MIDI plays it as bytes, every message the instrument takes (notes, controllers, program changes, SysEx, and MIDI clock for the LS-101's and LA-303's sequencers); a message on any channel moves onto channel 1, the one it hears. Offline, `render({ sampleRate, frames, midi: [{ frame, bytes }] })` plays whole messages on their frames. Live, `live.receive(bytes, time)` plays one at a `performance.now()` time in ms, a Web MIDI timestamp.
- Its parameters are the instrument's, by name, whole numbers that it rounds and clamps. Each goes to the instrument as the MIDI its device takes: a DT1 SysEx on the JL8000, a parameter change on the Vaccine B, a CC on the LS-101 and a panel SysEx on the LA-303. Events, `control.set` at a frame and `control.reset` (all notes off and all sound off) work as on a Wasm module.
- Live, the instrument's audio node plays into a graph bridge that fills the output rings, so a host plays it as a generator of this package; its frame clock is the bridge's. A parameter cable is read on the main thread every 10 ms, and a change of the whole value it reaches sends that value; offline, a `modulation` signal becomes the same values on its 64-frame steps.
- The Vaccine B boots no firmware of its own: pass the user's Virus B image as `firmware` to `render` or `live`, or set `vaccine_b.firmware` once. Without one, both reject with a message asking for it. The JL8000 boots the package's free image unless given another, and takes 2 s for it.

In a patch an instrument is kind `producer`; its card's MIDI in starts on the demo phrase, and Render plays the phrase offline.

VERIFIED: tests/producers/instruments.test.ts renders the LA-303, the LS-101 and the JL8000 offline, silent before a note's frame and sounding after it, and checks that a cable's signal renders as the event of its whole value. In Chromium, the packaged consumer (e2e/run.ts) plays the three live through `receive`, and a cutoff cable makes the LA-303's notes brighter than the same notes before it. The docs e2e plays their cards and the LA-303 in the patch editor. On 2026-12-12, with a Virus B image chosen in its card's firmware field, the Vaccine B rendered and played live in Chromium; e2e/docs.ts checks only that the card asks for an image, since no image is published.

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

`wasm/abi.h` turns such a module into a Wasm processor that this package's `Engine` and worklet can drive; `wasm/effects/reverb.c` shows a module with fixed I/O. `c/analysis/fft.h` calls the vendored PFFFT, and so does every core that includes it: `yin.h`, the tap detector's `tap_spectrum.h`, the chord ranker's `chord_spectral.h` (and through it `key_detect.h`), `basic_pitch.h`, `sung_notes.h`, `tempo_detect.h` and `c/effects/pitch_shifter.h`. A build that includes any of them also compiles `c/pffft/pffft.c`.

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

VERIFIED: the rows of the fifteen processors of the EDM plan (correlation_meter, clipper, dynamic_eq, exciter, frequency_shifter, parametric_eq, pitch_shifter, sidechain_compressor, stereo_imager, stutter, tape_stop, transient_shaper, vocoder, envelope_follower and step_gate) come from `make bench` on the same machine on 2026-12-05 (Node 26.13.1 and Bun 1.4.3), while other jobs held the load average near 8, so they may read up to 20% high as well: in that run the older rows' processors measured a median 5% slower than in the table (from 15% faster to 16% slower). The modules whose defaults leave the input untouched run with settings from `scripts/bench.mjs`: parametric_eq with all eight bands on, stereo_imager at width 1.5 with mono below 120 Hz, stutter repeating, and tape_stop stopping every 5 s and starting 2 s later, so its ramps fill 80% of the render. dynamic_eq runs its defaults, under which the cut on noise mostly holds at the range, so its coefficients are reused; with a gain that moves on every sample it measured 14.3 ns per sample in Node and 10.7 in Bun in the A/B of its header.

VERIFIED: transient_shaper and vocoder changed after their rows were measured: the transient shaper's 1 ms gain smoother and the vocoder's amplitude envelopes (fixes for crackle, 2026-12-05) cost x1.08 and x1.23 in interleaved A/B runs against the previous builds (`scripts/ab.mjs`, Node 26.13.1; the numbers are in each header), so their rows read that much low; the transient shaper's 3 ms two-stage gain glide (clicks on the groove, 2026-12-07) cost another x1.02 to x1.10 (Node and Bun, `scripts/ab.mjs`).

VERIFIED: the rows of the six Vital filter models with a drive (svf, sallen_key, ladder, diode, dirty, phaser), distortion, exciter and delay_line, and the new sidechain_eq and volume_shaper, come from `make bench`'s render timings on the same machine on 2026-12-06 (Node 26.13.1 and Bun 1.4.3, load average 5 to 9). The filters, distortion and exciter now run at 2x by default (plans/2026-12-06_17-57_sound-controls-speed.md, decision 2), which costs x2.2 to x3.4 their 1x rows; `oversampling: 0` gives back the 1x cost. delay_line's crossfade replaced the 50 ms glide and runs x0.77 its old row. In the same run every other row measured within x0.8 to x1.25 of the table: the other modules of that plan glide only while a parameter moves. The table predates two later changes. Builds no longer run wasm-opt (2026-12-07): in an A/B without it, six modules measured x0.95 to x1.04, and reverb x0.90 in Bun. pitch_shifter's atan2 is now a polynomial: x0.97 in both runtimes. Every other change of the click plan measured within the A/A spread at rest (plans/2026-12-06_22-30_clicks-everywhere.md).

| Processor | ns per sample, Node | ns per sample, Bun | Times realtime, Node |
|---|---|---|---|
| analysis/correlation_meter (stereo in, 3 readings out) | 5.2 | 5.4 | 1,998 |
| analysis/loudness_meter (stereo in, 7 readings out) | 6.9 | 8.4 | 1,518 |
| analysis/yin (window 2,048, hop 10 ms, per input sample) | 12.5 | 13.3 | 1,669 |
| effects/adaa_saturate, tanh | 9.3 | 8.7 | 1,122 |
| effects/adaa_saturate, cubic | 5.0 | 5.3 | 2,095 |
| effects/chorus | 21.8 | 21.6 | 477 |
| effects/clipper (4x oversampling, safety off) | 17.0 | 16.7 | 612 |
| effects/delay | 4.9 | 5.0 | 2,125 |
| effects/delay_line | 2.1 | 2.4 | 4,978 |
| effects/distortion (2x default) | 6.1 | 6.5 | 1,711 |
| effects/dynamic_eq (defaults: on noise the cut holds at the range) | 5.0 | 4.9 | 2,077 |
| effects/equalizer | 9.3 | 10.4 | 1,114 |
| effects/exciter (2x default) | 28.5 | 29.1 | 366 |
| effects/flanger | 3.8 | 4.1 | 2,725 |
| effects/frequency_shifter | 12.4 | 12.4 | 840 |
| effects/gate | 2.8 | 2.9 | 3,697 |
| effects/limiter (5 ms lookahead) | 5.6 | 5.9 | 1,850 |
| effects/multiband_compressor | 23.6 | 26.8 | 442 |
| effects/parametric_eq (eight bands on) | 14.2 | 13.9 | 731 |
| effects/phaser | 25.6 | 25.5 | 407 |
| effects/pitch_shifter (2,048-sample frames, hop 512) | 37.9 | 40.2 | 275 |
| effects/defuss_reverb (its default program, Luminous Hall; defuss-reverb 0.1.1, measured 2026-12-12) | 69.2 | 70.3 | 151 |
| effects/reverb | 24.6 | 26.8 | 424 |
| effects/sidechain_compressor (4 inputs, per input sample) | 2.8 | 3.1 | 1,848 |
| effects/sidechain_eq (4 inputs, per input sample) | 4.7 | 5.0 | 1,107 |
| effects/stereo_imager (width 1.5, mono below 120 Hz) | 2.4 | 2.5 | 4,350 |
| effects/stutter (repeating) | 0.7 | 0.8 | 14,663 |
| effects/tape_stop (stop and start ramps 80% of the time) | 5.9 | 5.7 | 1,770 |
| effects/transient_shaper | 7.3 | 8.4 | 1,419 |
| effects/vocoder (4 inputs, per input sample) | 10.6 | 10.7 | 490 |
| effects/volume_shaper | 1.0 | 1.0 | 10,641 |
| filters/comb_filter | 3.7 | 3.6 | 2,822 |
| filters/dc_filter | 3.0 | 3.2 | 3,510 |
| filters/decimator (held output, before 2026-12-07) | 4.8 | 4.8 | 2,152 |
| filters/diode_filter (2x default) | 33.6 | 36.7 | 310 |
| filters/dirty_filter (2x default) | 30.9 | 31.2 | 338 |
| filters/fir_halfband_decimator | 2.8 | 2.5 | 3,695 |
| filters/formant_filter | 7.7 | 7.7 | 1,359 |
| filters/iir_halfband_decimator | 2.2 | 2.3 | 4,804 |
| filters/ladder_filter (2x default) | 39.1 | 39.6 | 266 |
| filters/linkwitz_riley_filter | 2.4 | 2.5 | 4,318 |
| filters/onepole_filter | 2.4 | 2.5 | 4,364 |
| filters/phaser_filter (2x default) | 59.2 | 56.4 | 176 |
| filters/sallen_key_filter (2x default) | 18.8 | 18.6 | 554 |
| filters/svf_filter (2x default) | 9.4 | 9.2 | 1,103 |
| filters/trapezoidal_svf | 3.4 | 3.6 | 3,025 |
| filters/upsampler (repetition, before 2026-12-07) | 0.8 | 0.9 | 12,996 |
| modulators/envelope | 5.4 | 4.9 | 3,829 |
| modulators/envelope_follower (stereo in, 1 out, per input sample) | 2.5 | 2.8 | 4,142 |
| modulators/random_lfo | 2.0 | 2.0 | 10,648 |
| modulators/step_gate (2 outputs, per frame) | 3.6 | 3.9 | 5,851 |
| modulators/synth_lfo | 7.3 | 6.9 | 2,834 |
| modulators/trigger_random | 0.8 | 0.9 | 26,726 |
| producers/noise | 2.4 | 2.5 | 8,672 |
| producers/sample_source | 1.3 | 1.2 | 16,596 |
| utilities/legato_filter | 0.7 | 0.8 | 29,388 |
| utilities/loudness_match (4 inputs, per input sample) | 2.6 | 2.7 | 2,030 |
| utilities/peak_meter | 2.1 | 2.2 | 5,022 |
| utilities/portamento_slope | 0.5 | 0.8 | 42,205 |

VERIFIED: `make metrics`: a stereo instance at 48 kHz holds 64 KiB of Wasm memory for onepole_filter, trapezoidal_svf and adaa_saturate, 1,088 KiB for delay_line with 2 s capacity, 5,312 KiB for Vital's reverb with its default 1 s of predelay capacity and 128 KiB for yin with its default window; defuss_reverb, whose Wasm comes from the defuss-reverb package (143,259 B), holds 16,576 KiB (2026-12-12). The processor Wasm files are 1 to 58 KB (legato_filter 1,045 B to pitch_shifter 57,066 B, 2026-12-05); tape_stop and stutter hold 4,160 and 2,304 KiB for their buffers of 6.4 s and 6 s per channel.

VERIFIED: `scripts/tapping-eval.mjs` on the same machine (2026-12-05, Node 26.13.1 and Bun 1.4.3, load average near 7) ran the tap detector over the 154 s of the evaluation's 16 takes at 24 kHz in 39 ms with Node (3,944 times realtime) and 42 ms with Bun, 7.4 and 6.9 times faster than defuss-drum-machine's original, which computes its FFT in Wasm and the rest in JavaScript. Its Wasm module is 53,287 bytes.

VERIFIED: `scripts/sung-eval.mjs` on the same machine (2026-12-05, Node 26.13.1, while other jobs compiled) ran the sung-note accumulator over the 653 s of Cantoria's twelve single-voice stems at 44.1 kHz in 471 ms (about 1,400 times realtime). Its Wasm module is 39,828 bytes.

VERIFIED: `scripts/chords-eval.mjs` on the same machine (2026-12-05, load average 5 to 13) ranked the median gesture of the lab's 147 isolated guitar takes from their 44.1 kHz files in 1.93 ms with the spectral fusion and 12.0 ms with Basic Pitch in Node 26.13.1 (2.75 ms and 15.8 ms in Bun 1.4.3); from audio already at 22,050 Hz fusion took 1.22 ms; in an earlier back-to-back run the lab's numpy took 3.69 ms per gesture against the port's 1.08 ms. `scripts/basic-pitch-eval.mjs` timed one 2 s Basic Pitch window at 2.9 ms in Node, where onnxruntime 1.32.0 on one thread took 25 to 28 ms the same day (`scripts/basic-pitch-reference.py speed`). The modules are 62,977 bytes (chords) and 166,725 bytes (basic_pitch, of which 115,868 are weights).

VERIFIED: one YIN analysis takes 1.4 to 1.6 µs (p50) for a 512-sample window and 9.2 to 12.4 µs for 4,096 samples, with lags up to half the window (`make bench`, Node 26.13.1, 2026-12-04). [ARCH.md](ARCH.md#pitch-detection) has the full table against a direct SIMD loop.

[ARCH.md](ARCH.md) covers the design, the quality measurements and the toolchain decisions.

## License

GPL-3.0-or-later, because modules are ported from Vital's GPL-3.0-or-later sources (`vendor/vital/`, Copyright 2013-2019 Matt Tytel). The tap detector derives from defuss-drum-machine, which its author relicensed from AGPL-3.0-only to GPL-3.0-or-later for this port; its test recordings are CC0 (`tests/fixtures/analysis/tapping/RECORDINGS.md`). The bundled ringbuf.js is MPL-2.0 and the vendored PFFFT (`c/pffft/`, compiled into the analysis modules that transform and into `effects/pitch_shifter`) is under the FFTPACK v5 license; see [THIRD_PARTY.txt](THIRD_PARTY.txt). This package is not affiliated with Vital Audio.
