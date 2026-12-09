# Analysis

The analysis group holds modules that measure a signal instead of changing it: a module here turns audio into numbers, such as a pitch and a confidence or a loudness in LUFS, or exposes a transform for glue code to use. fft, yin, loudness_meter, sung_notes, correlation_meter and the key and tempo detectors are this library's own; tapping is ported from defuss-drum-machine, its author's tap-to-kick project (see [Tap detection](#tap-detection)), chords from the defuss chord-ranking lab (see [Chord ranking](#chord-ranking)), and basic_pitch runs Spotify's Basic Pitch model (see [Basic Pitch](#basic-pitch)). VERIFIED (`vendor/vital/src/synthesis/`, `plans/2026-12-04_14-54_vital-port.md`): Vital's synthesis code has no analysis folder, and its `FourierTransform` wraps IPP, JUCE or vDSP. Vital's level meter, peak_meter, also measures, but it lives in [utilities](../utilities/ARCH.md) because Vital keeps it in `utilities/`, and every Vital port stays in the group of its Vital folder.

## Modules

| Module | Job | Origin | Channels |
|---|---|---|---|
| [fft](fft.h) | Real FFT of one fixed size, forward and inverse, unscaled; not a processor | this library, over the vendored PFFFT 1.3.2 (`c/pffft/`) | an API: `create(size)` returns a transform with `time` and `spectrum` arrays in its own Wasm instance |
| [yin](yin.h) | YIN pitch detector whose difference function comes from the FFT | this library, after de Cheveigné and Kawahara (JASA 2002) | 1 in; 2 out: frequency in Hz and confidence, held until the next analysis |
| [tapping](tap_detector.h) | Finds taps on a table in a microphone signal and dates them to about 1 ms, after a calibration on room tone and example taps; not a processor | defuss-drum-machine's tapping module, ported (`tap_spectrum.h`, `tap_detector.h`, `tap_calibration.h`; rhythm in `src/analysis/tap_rhythm.ts`) | an API: `detectTaps`, `TapDetector`, the calibration and rhythm functions, in one Wasm instance per stream |
| [basic_pitch](basic_pitch.h) | Note activations of Spotify's Basic Pitch model: 88 notes by 172 frames of a 2 s window at 22,050 Hz; not a processor | Spotify Basic Pitch (Apache-2.0), its ONNX graph ported to C with the model's weights (`basic_pitch/`) | an API: `noteActivations`, `sliceActivation`, `BasicPitch`, one shared Wasm instance or one per `basicPitch.create()` |
| [chords](chord_decoder.h) | Ranks up to five chord names for one audio gesture or a set of notes; not a processor | the defuss chord-ranking lab (MIT), ported (`chord_spectral.h`, `chord_decoder.h`; notes, profile and pooling glue in `src/analysis/chords.ts`) | an API: `rankAudio`, `ChordGesture`, `rankNotes`, `learnProfile`, `rankWithProfile`, `rankActivations`, in a pool of Wasm instances |
| [sung_notes](sung_notes.h) | Collects the stable notes one singer sings while a chord slot is held, for chord spelling; not a processor | this library, on yin.h (see [Sung notes](#sung-notes)) | an API: `SungNotes`, `sungNotes`, `combine`, in one Wasm instance per gesture stream |
| [loudness_meter](loudness_meter.h) | Loudness meter in EBU Mode: momentary, short-term and integrated loudness, loudness range, maximum true peak | this library, after ITU-R BS.1770-4, EBU R 128 and EBU Tech 3341 and 3342 | 2 in; 7 out: the readings listed under [Loudness meter](#loudness-meter), each held for 100 ms |
| [correlation_meter](correlation_meter.h) | Stereo correlation, balance and side over mid from one-pole averages | this library | 2 in; 3 out: correlation, balance and side over mid, every sample |
| [key_detect](key_detect.h) | Ranks the 24 major and minor keys of a recording with their Camelot codes, from its chroma and rotated key profiles; not a processor | this library, on the chord ranker's front end; profiles from Faraldo et al., Krumhansl and Kessler, Temperley (see [Key detection](#key-detection)) | an API: `detectKey`, `KeyDetector`, `camelot`, `keyName`, `keyProfile`, in a pool of Wasm instances; a `KeyDetector` holds one until `finish()` |
| [tempo_detect](tempo_detect.h) | Tempo in BPM of a recording with a steady beat, its first beat, a confidence and the runner-up tempi; not a processor | this library, after Böck, Krebs and Schedl (2012) and Tzanetakis and Percival (2013, 2014) (see [Tempo detection](#tempo-detection)) | an API: `detectTempo`, `TempoDetector`, in a pool of Wasm instances; a `TempoDetector` holds one until `finish()` |

yin, tap_spectrum, chord_spectral, basic_pitch and tempo_detect include fft.h, sung_notes includes yin.h, key_detect includes chord_spectral.h, and fft.h calls PFFFT. A build that includes any of them also compiles `c/pffft/pffft.c`; so does `effects/pitch_shifter`, which includes fft.h. loudness_meter calls no FFT; it includes the K-weighting and true-peak helpers of [c/lib/](../lib/ARCH.md). correlation_meter needs only `c/dap.h`. Parameter names, ranges and defaults are in each spec, `src/analysis/<module>.ts`; the FFT's sizes are multiples of 32 whose other prime factors are 2, 3 and 5.

VERIFIED by the named tests:

| Module | Check | Test |
|---|---|---|
| fft | for sizes 32 to 4096, forward equals a double-precision DFT and inverse(forward(x)) equals size × x; sizes PFFFT cannot transform are rejected | `tests/analysis/fft.test.ts` |
| yin | at windows of 512 to 4,096 samples, frequency and confidence agree with a double-precision YIN within 1e-5 at every analysis, for both the FFT and the direct difference function; tones and harmonic tones from 82 Hz to 1.76 kHz land within 2 cents; a silent window gives 0 Hz; outputs change only on every `hop`-th sample | `tests/analysis/yin.test.ts` |
| tapping | on the original's evaluation and unit-test cases, the taps equal the original's frame for frame, with its profiles and result tables; band powers of sines, edge-bin splits and the time-domain features against references; profile checks and calibration errors; any block split gives the same taps | `tests/analysis/tapping.test.ts`, `tests/analysis/tap_rhythm.test.ts` |
| basic_pitch | note activations against onnxruntime 1.32.0 within 1e-3 on a sine and a square wave and 1e-4 on slices of a guitar take (measured 5.1e-4, 9.8e-5, 3.3e-5); every exact rewrite alone, all and none against the plain graph; the slice path pools what the full roll gives, bit for bit; sines peak on their note; input errors | `tests/analysis/basic_pitch.test.ts` |
| chords | the lab's outputs on its C-major take for every engine, timing and palette (conversion bit for bit against a float32 replay of scipy, evidence within 1.5e-8, scores within 1.0e-8, equal orders); its Basic Pitch activations ranked through `rankActivations`, and `rankAudio` with Basic Pitch equal to the lab's six rankings; profile probabilities within 1.6e-9; the lab's `rank_notes` cases; silence statuses; any block split | `tests/analysis/chords.test.ts` |
| sung_notes | synthetic sung phrases (E2 to A5) with vibrato, glides, scoops, breath noise and octave slips at 22.05, 44.1 and 48 kHz give exactly their notes and lowest note; each rule's removal fails its test; silence and noise give no notes; any block split gives the same notes | `tests/analysis/sung_notes.test.ts` |
| loudness_meter | the EBU Tech 3341 and 3342 test signals that can be synthesized, within their tolerances; a double-precision BS.1770-4 reference that keeps every gating block; readings change on the last sample of each 100 ms step; a reset equals a fresh meter; stand-by freezes the integrated loudness | `tests/analysis/loudness_meter.test.ts` |
| correlation_meter | dual mono reads exactly 1, 0 dB and -60 dB; inverted -1, 0 dB and +60 dB; independent noise within 0.05 of 0; a right channel switched on reads the exact step response within 1e-5 dB at 0.05, 0.6 and 3 s; noise with level steps and silence follows a double model within 1e-6 (correlation) and 1e-5 dB | `tests/analysis/correlation_meter.test.ts` |
| key_detect | I-IV-V-I cadences of additive tones rank their key first in all 24 keys at 44.1 and 48 kHz with every profile and chroma; `docs/audio/keys.wav` reads C major with EDMA, BGATE and Krumhansl | `tests/analysis/key_detect.test.ts` |
| tempo_detect | both envelopes equal a double-precision DFT of the header's equations, the onset envelope within 2e-3 relative to max(1, flux) and the kick envelope within 1e-4 relative to max(1, its sum); four-on-the-floor loops at 120, 128, 138 and 174 BPM, 30 s at 44.1 and 48 kHz, read within 0.1 BPM with the first beat within 15 ms; with the prior between a tempo and its half, the half scores 0.6 to 0.8 of the tempo; `docs/audio/groove.wav` reads within 0.1 BPM, its first beat within 15 ms of 0 | `tests/analysis/tempo_detect.test.ts` |

## Loudness meter

loudness_meter measures a stereo signal the way EBU R 128 asks a loudness meter to: every 100 ms it updates seven readings, which hold until the next update. Loudness is −0.691 + 10 log10(z_L + z_R), where z is the mean square of a channel after the K-weighting of ITU-R BS.1770-4, both channel weights 1.

| Output | Reading | Window and gating |
|---|---|---|
| 0 | momentary loudness M (LUFS) | the last 400 ms, ungated |
| 1 | short-term loudness S (LUFS) | the last 3 s, ungated |
| 2 | integrated loudness I (LUFS) | every 400 ms gating block since the reset, overlapping by 75%, gated at −70 LUFS and 10 LU below the absolute-gated loudness (BS.1770-4 equations 4 to 7) |
| 3 | loudness range LRA (LU) | EBU Tech 3342: the 95th minus the 10th percentile of the short-term values, one per 100 ms from complete 3 s windows, gated at −70 LUFS and 20 LU below their absolute-gated mean |
| 4 | maximum true peak (dBTP) | both channels since the reset, BS.1770-4 Annex 2 |
| 5 | maximum momentary loudness (LUFS) | since the reset, from 400 ms windows that end every 5 ms |
| 6 | maximum short-term loudness (LUFS) | since the reset, from 3 s windows that end every 5 ms |

A reading below −120, silence included, reads −120. The integrated loudness reads −120 until a gating block passes both gates, and the loudness range reads 0 until a short-term value does. Tech 3341 section 2.1 asks an EBU Mode meter to display the two maxima.

The readings change on the last sample of each step of round(sample rate / 10) samples, counted from the stream start or the last reset. VERIFIED (`tests/analysis/loudness_meter.test.ts`): at 48 kHz the momentary reading of a tone is still −120 at sample 4,798, changes at sample 4,799, holds through sample 9,598 and changes again at 9,599.

The parameter `running` implements the start, pause and continue of Tech 3341 section 2.2. With `running` at 0 (stand-by), no gating block or short-term value enters I and LRA, while M, S, the maxima and the true peak go on. A reset clears every reading and all history and restarts the 100 ms grid on its sample. VERIFIED (`tests/analysis/loudness_meter.test.ts`): after a reset the readings equal a fresh meter's on the rest of the signal; with stand-by from the 10th second, a tone that steps from −23 to −13 dBFS there keeps I at −23 LUFS within 0.01 LU, while M and the maximum short-term loudness read −13 LUFS.

```mermaid
flowchart LR
  IN["left, right"] --> KW["K-weighting<br/>c/lib/k_weighting.h"]
  IN --> TP["true peak per channel<br/>c/lib/true_peak.h"]
  KW --> SUB["energy per 5 ms sub-block<br/>ring of 3 s"]
  SUB --> MS["M: last 80 sub-blocks<br/>S: last 600"]
  MS --> MAX["max M, max S<br/>every 5 ms"]
  MS --> H["histograms of 0.01 LU<br/>gating blocks, short-term values"]
  H --> I["I: gated mean"]
  H --> LRA["LRA: gated percentiles"]
  TP --> PK["max true peak"]
```

### Verification against EBU Tech 3341 and 3342

The test synthesizes the test signals of EBU Tech 3341 V4 and Tech 3342 V4 (November 2023, Table 1 of each) from their descriptions. Three of Tech 3341's cases and two of Tech 3342's cannot be made that way: Tech 3341 case 6 is a 5.0 signal, which this stereo meter cannot take, and Tech 3341 cases 7 and 8 and Tech 3342 cases 5 and 6 are recordings of authentic programme, which the repository does not hold, so no test runs those five cases.

VERIFIED (`tests/analysis/loudness_meter.test.ts`; the measured values at 48 kHz are the ones `c/analysis/loudness_meter.h` and `c/lib/true_peak.h` record):

| Cases | Signal | Expected | Measured |
|---|---|---|---|
| 3341: 1, 2 | 20 s stereo sines at −23 and −33 dBFS | M, S, I at −23 and −33 LUFS ±0.1 | −22.99 and −32.99 LUFS |
| 3341: 3, 4, 5 | tone sequences | I at −23.0 LUFS ±0.1 | −23.01, −23.01, −22.98 LUFS |
| 3341: 9 | (1.34 s at −20, 1.66 s at −30 dBFS) × 5 | S at −23.0 ±0.1, constant after 3 s | −22.99 LUFS |
| 3341: 12 | (0.18 s at −20, 0.22 s at −30 dBFS) × 25 | M at −23.0 ±0.1, constant after 1 s | −22.96 LUFS |
| 3341: 10, 11, 13, 14 | tones after growing stretches of silence | max S and max M at the tone's level ±0.1 | within 0.007 LU |
| 3341: 15 to 19 | sines at fs/4, fs/6 and fs/8 | −6, −6, −6, −6, +3 dBTP, tolerance +0.2/−0.4 | −6.02, −5.98, −6.32, −6.03, +3.03 dBTP |
| 3341: 20 to 23 | one fs/4 period inside an fs/6 sine, at four sub-sample offsets | 0 dBTP, tolerance +0.2/−0.4 | −0.13, −0.08, −0.20, −0.08 dBTP |
| 3342: 1 to 4 | two or five tone segments of 20 s | LRA 10, 5, 20, 15 LU ±1 | 10.00, 5.00, 20.00, 15.00 LU |

The same test reads case 1 within ±0.1 LU of −23 LUFS at 44.1, 88.2, 96, 176.4 and 192 kHz; loudness_meter.h records −22.99 LUFS at each rate. The test tone is 1 kHz, which reads 0.007 LU above a 997 Hz tone (loudness_meter.h). Cases 20 to 23 need a signal made at 4 fs and decimated, and the document leaves the anti-aliasing filter open; the test uses a Kaiser-windowed sinc. Tech 3341 asks for a 10 ms taper on the true-peak sines without naming its shape, and the test uses a Hann fade.

VERIFIED (`tests/analysis/loudness_meter.test.ts`, measured values from loudness_meter.h): on noise in eight level steps, one of them silent, M and S agree with a double-precision BS.1770-4 reference that keeps every gating block within 3e-6 LU, I within 3e-7 LU and the loudness range of 25.0 LU within 0.0015 LU. The test bounds are 0.001, 0.01 and 0.02 LU.

### Gating without a list of blocks

Tech 3341 section 2.3 asks a live meter to regate every stored block at each update, and a list of blocks grows without bound. The meter keeps two histograms instead, one for gating blocks and one for short-term values, each of 10,000 bins of 0.01 LU from −70 to +30 LUFS; louder values share the top bin. Each bin holds its count and the exact sum of its blocks' powers. A gated mean is then exact except for the bin in which the relative gate falls: its blocks lie within 0.01 LU of the gate and are kept or dropped together by their mean. A percentile reads the mean loudness of its bin. Tech 3342 tolerates ±1 LU and Tech 3341 ±0.1 LU, ten times the bin width. The two histograms take 240,000 bytes of caller-owned memory (`dap_loudness_meter_bytes`).

### Maxima on a 5 ms grid

Each 100 ms step is split into 20 sub-blocks of 5 ms, whose K-weighted energies sit in a ring of 3 s; M and S are sums over the last 80 and 600 sub-blocks, so the maxima see windows that end every 5 ms. A 400 ms burst then misses its best-aligned window by at most 2.5 ms, which under-reads it by 10 log10(400 / 397.5) = 0.027 LU. Windows that end only every 100 ms could miss by 50 ms, an under-read of 10 log10(400 / 350) = 0.58 LU, beyond the ±0.1 LU of Tech 3341 cases 13 and 14. VERIFIED (`tests/analysis/loudness_meter.test.ts`): case 13 delayed by a further 2.5 ms, the worst offset for the 5 ms grid, still passes; loudness_meter.h records −23.02 LUFS. The window sums run incrementally and are recomputed from the ring at every step, so rounding cannot accumulate.

The true-peak reading lags the input by the 6 samples of the Annex 2 interpolator ([c/lib/](../lib/ARCH.md#bs1770-helpers)): a step's reading covers the waveform up to 6 samples before the step's end.

## Correlation meter

correlation_meter keeps one-pole averages (time constant `time`, default 0.6 s) of L², R², M² and S² and reads three values on every sample:

- the correlation (E[M²] − E[S²]) / sqrt(E[L²] E[R²]), which is E[LR] / sqrt(E[L²] E[R²]) because M² − S² = LR;
- the balance 10 log10(E[L²] / E[R²]);
- the side over mid 10 log10(E[S²] / E[M²]).

Both dB readings are clamped to ±60 dB. Averaging S² directly instead of deriving it from three nearly equal averages keeps a quiet side under a loud mid accurate, and exactly equal channels read exactly 1 and −60 dB. The averages are double: a float one-pole with a 3 s constant stalls short of a steady input by up to 2^−25 / b. VERIFIED (correlation_meter.h): a float model misses the exact step response by 0.0031 dB at 3 s and 8 kHz. A channel below −100 dBFS mean square is silent: correlation 0; silence reads balance 0 and side over mid −60. The readings change every sample, unlike loudness_meter's 100 ms hold, so the time constant shows to the sample. The test checks are in the table above.

## Key detection

key_detect resamples the recording to 22,050 Hz with the chord ranker's converter and cuts it into segments of 16 frames of the chord ranker's spectral front end: 4,096-sample Hann frames every 512 samples, 0.53 s per segment, every frame of the 512-sample grid analyzed once. Each segment's unit-norm chroma, weighted by the segment's RMS, adds to the recording's chroma. That chroma is Pearson-correlated with the major and minor profile rotated to each of the 12 tonics (Gómez 2006, as Faraldo's edmkey and Essentia compute it).

Why reuse the chord front end instead of writing an HPCP: one spectral path, already equal to the chord lab's bit for bit, serves chords and keys, and its 16-frame segments are about the 0.55 s slices it was tuned on. Why the fusion chroma by default: in a probe of 2026-12-05 on synthesized I-vi-IV-V, I-IV-V-I, I-V-vi-IV and i-iv-v-i progressions in 12 keys with 4 and 12 harmonics, the fusion ranked the key first in 96 of 96 with every profile, NNLS in 48 of 96 with Temperley's profiles and the peak chroma in 82 of 96 with EDMA. NNLS also reads `docs/audio/keys.wav` as F major, its F at 0.85 of its C.

VERIFIED (`tests/analysis/key_detect.test.ts`): cadences in all 24 keys, every profile and chroma, 44.1 and 48 kHz, rank first. Measured in the same probe (48 kHz, fusion), not tested:

- The second-ranked key is the parallel key for all 24 cadences with EDMA and BGATE; with Krumhansl the dominant for major and the parallel for minor; with Temperley the subdominant for major and the parallel for 11 of 12 minor.
- The relative key is never second on cadences. It cannot be told apart when the chroma is the same: Am F C G has the chroma of C Am F G.
- Detuning of −30 to +40 cents keeps 24 of 24 cadences; −40 cents keeps 22, ±50 cents 4 and 6, because the detector has no tuning correction, unlike Faraldo's.
- 180 s at 44.1 kHz took 112 ms, `keys.wav` (11 s) about 10 ms after the first call (Bun, one run while other agents compiled).

Temperley's profiles read `keys.wav` as F major, with C major second. The detector has no 200 Hz high-pass, unlike Faraldo's, and the chord front end's band starts at 57 Hz, so a bass below about A1 counts only by its harmonics. EDMA uses the thesis's two-decimal values (its Figure 6.5); the authors' edmkey code holds eight digits but has no license file, and its values divided by their maximum agree with the printed ones within 0.01. BGATE is the binary BGATE2 method; the AES 2017 paper's extra 'majmin' and 'other' labels are not ranked.

## Tempo detection

tempo_detect computes two envelopes at 100 frames per second from centered Hann frames whose length is the power of two nearest 46 ms (2,048 samples at 44.1 and 48 kHz): the logarithmic filtered spectral flux, log(1 + 1000 m) in bands of 12 per octave from 30 Hz to 16 kHz (Böck, Krebs and Schedl, ISMIR 2012), and a kick envelope, the linear flux of the bins below 150 Hz. The estimate:

1. smooths the onset envelope with a 20 ms Gaussian, as Ellis (2007) does, and removes its 1 s running mean;
2. takes the autocorrelation peaks under a one-octave log-Gaussian prior around 128 BPM (librosa's prior shape), adding each peak's double and half;
3. refines each lag by the autocorrelation peaks at 2, 4, 8 and more times it;
4. picks the candidate with the largest prior × periodicity × pulse-train score, the sum of the envelope at the pulses of the best phase divided by sqrt(pulse count), after Tzanetakis and Percival's pulse-train cross-correlation (ICASSP 2013, IEEE/ACM TASLP 2014);
5. places the first beat by the kick envelope when it repeats at the beat, else by the onset envelope.

Why sqrt(count): it makes half the true tempo score 1/sqrt(2) of it where a mean would tie, so the octave does not rest on the prior alone. Why the kick envelope places the beat: on four-on-the-floor loops the off-beat hats and bass raise the onset envelope more than the kick. With the phase taken from the onset envelope, all 16 test loops fail their first-beat check (a mutation run), and an earlier probe put their beat half a beat off.

VERIFIED (`tests/analysis/tempo_detect.test.ts`): the checks in the table above. Measured in probes of 2026-12-05, not tested: the 30 s loops read within 0.003 BPM and their first beat within 6 ms; a 5 s loop at 128 BPM within 0.03 BPM; a 138 BPM loop at 8 to 192 kHz within 0.004; the groove 100.04 BPM; 300 s at 44.1 kHz in 128 ms. A 90 BPM loop whose eighth-note bass is as loud as the beat reads 180, since its onset envelope repeats every eighth. The kick rule, phase from the kick envelope when its periodicity at the beat is at least 0.5, is a design threshold, checked on the loops (0.77 to 0.98) and the groove (0.10, so the onset envelope placed its beat within 4 ms). The detector assumes a steady tempo and does not track one that drifts.

## Shared decisions

- **One vendored FFT, tuned with the rest of the code.** PFFFT is under the FFTPACK v5 license, has a WebAssembly SIMD backend and transforms real signals at every power of two from 32. `c/pffft/UPSTREAM.txt` lists the files taken and the three local changes; the one that matters lets a setup live in caller-owned memory, because a module's bump allocator owns the heap and there is no `malloc`.
- **Caller-owned memory and scratch.** Like every core, fft.h, yin.h, loudness_meter.h and the tap headers allocate nothing: the FFT setup, yin's scratch buffer and the meter's histograms are carved from a caller block, and every transform passes the scratch. Without it PFFFT puts n floats on the stack, which for n = 4096 is the whole 16 KiB stack of a module.
- **No imports.** The modules compile with `-DNDEBUG`, because a PFFFT assert pulls in WASI's `fd_write`. VERIFIED: `tests/runtime.test.ts` checks that every Wasm module imports nothing.
- **The FFT path only.** yin ships the FFT difference function; the direct one builds with `DAP_YIN_DIRECT=1` for the tests and the A/B. VERIFIED (`make bench`, Node 26.13.1, 2026-12-04): the direct loop wins only on voiced frames of the 512-sample whistle preset, by about 0.25 µs at the median, and costs more on every other case measured; the real-time budget is set by the worst frame.

Root [ARCH.md](../../ARCH.md#pitch-detection) has the difference function's derivation, its signal flow and the full A/B table.

## Tap detection

tapping turns a person tapping a desk into kick events. It finds the contacts of fingers or sticks in a mono microphone signal at 16 to 96 kHz, dates each one to about 1 ms, and passes the contact times to rhythm functions for a tempo, a count-in clock and MIDI kicks. It is a port of the tapping module of defuss-drum-machine, which its author relicensed from AGPL-3.0-only to GPL-3.0-or-later for it (`plans/2026-12-04_23-09_tapping.md`). The original computed its FFT in a small Wasm kernel and everything else in JavaScript; the port moves the signal path into C and keeps the original's function names, types and profile JSON. The method's research basis and the original's evaluation are in its TAPPING.md; each header names the papers its rules follow.

```mermaid
flowchart LR
  PCM["mono PCM, 16-96 kHz"] --> SP["tap_spectrum.h, per 4 ms hop<br/>DC blocker, Hann window, PFFFT<br/>7 band powers, 4 energies of 1 ms"]
  SP --> DET["tap_detector.h<br/>candidate, identity, attack, floor adaptation"]
  SP --> CAL["tap_calibration.h<br/>room rows, one example tap per clip"]
  CAL --> LEARN["tapping.ts<br/>quantiles, templates, thresholds"]
  LEARN --> PROF["profile JSON"]
  PROF --> DET
  DET --> TAPS["taps: frame, velocity, SNR, similarity"]
  TAPS --> RH["tap_rhythm.ts<br/>pulse, count-in clock, kicks, rolls"]
```

The calibration measures the room's floor per band on room tone, then learns templates of the user's taps from 3 to 32 example windows, and optionally templates of unwanted sounds. A profile holds band statistics and spectral templates, no audio. The detector proposes a tap where several bands rise above the floor, accepts it when its spectrum matches the templates, and dates it by backtracking on 1 ms energies to the attack; c/analysis/tap_detector.h has the rules.

### Split between C and TypeScript

What runs per sample, per bin or per hop is C: the DC blocker, window, FFT and band sums (tap_spectrum.h), the detector's decisions (tap_detector.h), and the per-clip passes of the calibration (tap_calibration.h). What runs once per calibration or on tap times stays TypeScript: the quantiles over a room recording (a sorted `Float64Array`), the template statistics over at most 32 example taps, and the rhythm (plan decision 2), which works on at most 64 tap times. The room pass returns one row of dB levels per hop to TypeScript, because exact quantiles need every value, and a Wasm module here allocates only when it starts. An example tap needs no such list: the best hop and the hops within 14 ms of it fit in a ring of 8 (tap_calibration.h).

One Wasm module, `wasm/analysis/tapping.c`, serves four modes on one spectrum: detection, features, room rows and example taps. A `TapDetector` or a `TapSpectrum` owns an instance for its stream; `detectTaps`, `measureRoom` and the calibration reuse one instance per sample rate, because each use runs synchronously from its start to its last read. VERIFIED (2026-12-05): a fresh instance per call cost about 0.7 ms in Bun 1.4.3 and 0.1 ms in Node 26.13.1 on the evaluation's takes.

### Equivalence with the original

`scripts/tapping-reference.mjs` runs the original as it ships on `tests/analysis/tapping/evaluate.mjs`, a port of the original's evaluation and of the detector cases of its unit tests, and on the e2e example. It records every tap list and profile with their provenance in `tests/fixtures/analysis/tapping/reference.json`, so the tests run without the original's code. The recordings are CC0 and listed in `tests/fixtures/analysis/tapping/RECORDINGS.md`.

VERIFIED (`tests/analysis/tapping.test.ts`, 2026-12-05): all 87 recorded tap lists, 1,827 taps in composite takes, held-out takes, natural takes, finger rolls, background noise, synthetic taps at 16, 24, 44.1, 48 and 96 kHz and the example, have the original's frames, decision frames and velocities. The reported numbers differ by at most 2.5e-6 dB in SNR, 2.3e-8 in similarity and 3.6e-6 dB in the low/high ratio, and the 25 profiles by at most 1.2e-6 relative in a template component. The cause is the FFT: the port uses PFFFT, the original its own radix-2 loop, and both round in float. Every other operation is the original's in the same order, apart from libm calls that may round the last bit differently (musl here, V8's in the original), and the time-domain features are equal bit for bit.

VERIFIED (`tests/analysis/tapping.test.ts`, `scripts/tapping-eval.mjs`): the port reproduces every table of the original's evaluation exactly. The 16 composite takes hold 400 contacts: four count-in taps and three syncopated bars of real strikes over recorded office fan noise, at 74, 103, 127 and 162 BPM, from two recordings, each also high-passed at 880 Hz. A detection counts within ±25 ms.

| Detector | Hits / 400 | Extra | Missed | F1 | Median / p95 timing error, ms |
|---|---|---|---|---|---|
| Low-band peaks with upper-band contrast | 259 | 99 | 141 | 0.6834 | 8.49 / 17.10 |
| Positive kurtosis change (Hanna and Robine, ICASSP 2009) | 387 | 16 | 13 | 0.9639 | 4.92 / 8.10 |
| tapping, room calibration only | 397 | 5 | 3 | 0.9900 | 0.41 / 9.09 |
| tapping, room and tap calibration | 397 | 3 | 3 | 0.9925 | 0.41 / 8.89 |

The same evaluation (`reference.json`, which the port reproduces):

- **Kicks.** After the count-in, 334 of 336 kicks land on their sixteenth, with a tempo error of at most 0.357 BPM.
- **Natural takes.** Four held-out contacts of an untouched desk recording: 4 of 4 for every detector. A second performer's 10 contacts: 9 with 2 extras calibrated, 10 with 2 extras room-only.
- **Rolls.** Five held-out multi-finger bursts give 14 contacts, which the learned roll model groups into one kick per burst.
- **Background.** No calibrated profile reports a tap in 37 s of fan noise or in 10 s of room tone with a rising 50 Hz hum. Typing is the hard case: the four calibrated profiles report 0, 17, 51 and 63 taps in 13.6 s of keystrokes.
- **Latency.** The p95 time from a tap's attack to its report is 46 ms at 24 kHz. A candidate opens once the attack has entered the 42.7 ms window, a few hops after it, and closes half a window plus 8 ms (29.3 ms) later.

### Speed and size

VERIFIED (`scripts/tapping-eval.mjs`, 2026-12-05, Apple M5 Max under a load average near 7, 20 interleaved rounds after 3 warm-up rounds each): `detectTaps` over the 16 composite takes (153.8 s at 24 kHz) with the original's calibrated profiles took a median of 39.0 ms in Node 26.13.1 and 42.4 ms in Bun 1.4.3, 3,944 and 3,629 times realtime. The original took 289.5 and 294.5 ms, 7.4 and 6.9 times as long, with the same taps.

VERIFIED (interleaved A/B builds on the same takes, Node and Bun, 2026-12-05): the FFT takes about 45% of the detector's time and the band sums, the power per bin included, about 23%. The original's per-bin scatter into one or two bands cost 14% more than contiguous per-band sums in the same order, which compute the same floats. The log10 of the dB levels, once per band per hop, costs about 5%. The band sums and the dB levels are the original's arithmetic, which the frame-for-frame equivalence needs. pow runs only when a candidate closes.

VERIFIED (2026-12-05): `wasm/analysis/tapping.wasm` is 53,287 bytes and imports nothing. musl's table-driven pow accounts for 8.7 KB of it and cos for 2.8 KB; computing the window size by comparing squares instead of log2 and round saved 2.7 KB with the same size at every rate from 16 to 96 kHz. An instance holds 128 KiB of Wasm memory at 16 to 48 kHz and 192 KiB at 96 kHz.

## Sung notes

sung_notes lets one singer spell a chord: while the user holds a chord slot, it tracks the voice and returns the notes that stayed stable, with the lowest one, for the chord ranker. The chord-ranking study in `plans/defuss-chord-ranking` (its REPORT.md) describes this capture but has no implementation of it, so the rules are this library's own design (`plans/2026-12-05_01-40_chords.md`, decision 3). Each rule has a stated reason and a test that fails without it; `sung_notes.h` lists them.

```mermaid
flowchart LR
  PCM["mono PCM, 16-96 kHz"] --> YIN["yin.h every 10 ms<br/>window of at least 40 ms and two periods of fmin"]
  YIN --> V["voicing: confidence, level, range"]
  V --> SM["170 ms span<br/>median, trimmed mean"]
  SM --> LAB["frame counts for one semitone<br/>within 40 cents"]
  LAB --> RUN["runs of one note<br/>120 ms to accept, repeats merge"]
  RUN --> NOTES["notes: midi, start, end, cents, confidence"]
```

A frame is voiced when YIN's confidence reaches 0.6, the window's level reaches -60 dBFS and the frequency lies between `fmin` and `fmax`. The voiced pitches of a 170 ms span give a median and the mean of the pitches within 1.5 semitones of it. A boxcar mean over 0.17 s scales a 5 to 7 Hz vibrato by at most 0.17, and the trimming drops octave slips and the far side of a leap. A frame counts for a note when that mean lies within 40 cents of the semitone and most of the span agrees. Breaths and unvoiced frames end nothing, so a note interrupted by a breath stays one note. A run becomes a note after 120 ms of counted frames, and a run of the same note as the last accepted one merges into it. A glide slower than 6.7 semitones per second stops on notes. In the Cantoria windows of 1 and 2 s below, every note the accumulator added also appears in the reference pitch tracks.

A note HMM over pitch candidates, as in Tony (Mauch et al., 2015), would decode the whole track with transition and emission probabilities to set. These rules run in constant memory and time per frame and decide a frame 80 ms after it, so `current()` can show the notes while the slot is held.

`combine` joins separately recorded parts (overdubs) into one note set with the lowest note across parts. It does not align the parts in time: each part's times stay relative to its own recording.

### Evaluation on sung parts

`scripts/sung-eval.mjs` reads the Cantoria dataset (Cuesta and Gómez, Zenodo 10.5281/zenodo.5878677, CC BY-NC 4.0) from the gitignored `plans/defuss-chord-ranking/data`; no Cantoria audio is committed or shipped. It rebuilds the study's 327 windows of 300 ms, 58 of them stable in all four parts by agreement of the dataset's pYIN and CREPE tracks, and runs each separately recorded part through the accumulator.

VERIFIED (`scripts/sung-eval.mjs`, 2026-12-05, Node 26.13.1 and Bun 1.4.3 alike):

| Check | Result |
|---|---|
| Part-windows giving exactly the reference note | 232 of 232 |
| Windows whose four parts give exactly the reference pitch-class set | 58 of 58 |
| Windows whose lowest note is the reference bass | 58 of 58 |
| 1 s windows with one stable reference note: that note, alone | 226 of 250 (the rest add notes the reference also shows) |
| 2 s windows with one stable reference note: that note, alone | 65 of 99 (the rest add notes the reference also shows) |
| Nearly unvoiced part-windows with no note returned | 416 of 483 |

The 58 stable windows are the easy case: they were chosen where both reference trackers agree on one held note in every part. Cantoria is a choir with little vibrato; solo singers with wide vibrato, scoops or intonation drift past the 40-cent band were not measured. The YIN threshold was set to 0.1, YIN's own value, after the first Cantoria run showed no difference from 0.15; the other defaults were fixed before it. A voicing of 0.8 scored better on the 1 s windows (231 of 250) but was not adopted, because choosing it on the test set would overfit; that choice needs a separate development set.

## Chord ranking

chords names the chord of one gesture: a strum, a held chord, voices singing together, or a set of entered or sung notes. It is a port of the defuss chord-ranking lab (`plans/defuss-chord-ranking`, MIT, Copyright 2026 defuss chord-ranking contributors; `plans/2026-12-05_01-40_chords.md`). The lab measured its engines on public corpora in its REPORT.md; the port reproduces the lab's recorded result for every gesture, so the lab's figures below hold for the port.

```mermaid
flowchart LR
  REC["Recording, 8-192 kHz"] --> RS["resample_poly port<br/>to 22,050 Hz"]
  RS --> TRIM["10 ms RMS blocks<br/>trim room tone"]
  TRIM --> SL["five 550 ms slices<br/>sqrt-RMS weights"]
  SL --> STFT["Hann 4,096, FFT 8,192<br/>mean magnitude 57-5,400 Hz"]
  STFT --> NNLS["54 harmonic atoms<br/>FISTA NNLS"]
  STFT --> PK["spectral peaks<br/>peak chroma, low bass"]
  NNLS --> FUS["fusion: equal blend"]
  PK --> FUS
  FUS --> DEC["240 templates<br/>bass root, extension cost"]
  DEC --> TOP["top five names"]
```

The signal path, from the conversion to the decoder, is C (`chord_spectral.h`, `chord_decoder.h`, `wasm/analysis/chords.c`); the symbolic ranker, the profile maths (24 labels, a softmax temperature fitted with a port of scipy's bounded Brent search) and the pooling of instances stay TypeScript, because they work on at most 240 scores or 36-value vectors. The default engine, as in the lab, is Basic Pitch: `rankAudio` hands each slice's samples to [basic_pitch](#basic-pitch) and folds the returned note activations like the lab (`rankActivations` does the same for activations from elsewhere). The lab measured it ahead of the spectral engines on rank 1 (below); fusion takes about a sixth of the time and needs no 167 KB model.

### Equivalence with the lab

The arithmetic is the lab's in double, with two exceptions. The FFT is PFFFT in float32, where numpy uses float64. The stages numpy computes in float32 (the conversion, the block and slice RMS, the slice weights) are replayed in float32 in numpy's summation order and match it bit for bit.

The conversion to 22,050 Hz is a port of `scipy.signal.resample_poly` with its default filter, not the package's resampler, chosen by measurement. VERIFIED (`scripts/chords-eval.mjs --resampler=fast|high`, 2026-12-05): with `utilities/resampler`, 124 (fast) and 119 (high) of 25,920 GuitarSet rows and one of 443 Cantoria rows changed, and four GuitarSet totals moved by one. With the port none changed. The filter's half length is 10 * max(up, down) at the upsampled rate, so rates with no common factor with 22,050 Hz get long filters (44,101 Hz: 882,021 taps); the common rates 44.1, 48 and 96 kHz take a few thousand.

VERIFIED (`scripts/chords-eval.mjs`, 2026-12-05, Node 26.13.1 and Bun 1.4.3): every row of the lab's per-gesture results is equal (rank, top five, bass hint):

| Corpus | Gestures | Rows equal |
|---|---|---|
| Isolated guitar chords (severyn-k, 144 labelled takes and 3 noise takes) | 147 | 1,764 of 1,764 |
| Cantoría vocal quartet, stable 300 ms windows and exclusions | 58 | 443 of 443 |
| GuitarSet accompaniment events, chart and performed labels | 2,160 | 25,920 of 25,920 |
| Fender profile, 144 test takes | 144 | 144 of 144 |
| Isolated guitar chords with Basic Pitch | 147 | 588 of 588 |
| Cantoría windows with Basic Pitch | 58 | 327 of 327 |

The lab ran Basic Pitch on neither GuitarSet nor the profile, because Basic Pitch was trained on GuitarSet; neither does the port's evaluation.

### Accuracy (the lab's study, reproduced by the port)

The lab's results, which the port reproduces row for row (labelled chord within the five names, 240 candidates unless stated):

| Corpus and engine | Rank 1 | Within 5 |
|---|---|---|
| Isolated guitar, fusion, whole gesture | 96 of 144 | 142 of 144 |
| Isolated guitar, fusion, 24 major and minor candidates | 141 of 144 | 142 of 144 |
| Isolated guitar, fusion, first 550 ms | 67 of 144 | 130 of 144 |
| Cantoría windows, exact pitch-class set: chroma, NNLS, fusion | 8, 35, 27 of 58 | 37, 54, 48 of 58 |
| GuitarSet, lead-sheet chord, fusion | 646 of 2,160 | 1,412 of 2,160 |
| GuitarSet, performed root and pitch classes, fusion | 815 of 2,160 | 1,458 of 2,160 |
| Fender profile, 24 labels, conditional probabilities | 125 of 144 | 141 of 144 |
| Isolated guitar, Basic Pitch, whole gesture | 120 of 144 | 142 of 144 |
| Isolated guitar, Basic Pitch, 24 major and minor candidates | 142 of 144 | 143 of 144 |
| Cantoría windows, exact pitch-class set, Basic Pitch | 58 of 58 | 58 of 58 |

These measure one acoustic guitar, one player and one quartet; the lab's REPORT.md has the protocols and the limits.

### Speed

VERIFIED (`scripts/chords-eval.mjs`, 2026-12-05, load average 5 to 13): the median gesture of the isolated corpus, from its 44.1 kHz file, took 1.93 ms with fusion and 12.0 ms with Basic Pitch in Node 26.13.1, 2.75 ms and 15.8 ms in Bun 1.4.3.

VERIFIED (`scripts/chords-eval.mjs` and the lab's timing in `scripts/chords-reference.py bench`, back to back on 2026-12-05 while other agents compiled, load average near 5.5): the median gesture of the isolated corpus took 1.08 ms in Node 26.13.1 and 1.56 ms in Bun 1.4.3 from 22,050 Hz, and 1.72 ms and 2.48 ms from the file's 44.1 kHz, against the lab's 3.69 ms and 4.76 ms in numpy. The Wasm module is 62,977 bytes; an instance holds about 1.3 MB after building its dictionary, which takes about 10 ms in Node, so one-shot calls share a pooled instance and a `ChordGesture` holds its own until `finish()`.

## Basic Pitch

basic_pitch runs Spotify's Basic Pitch (Bittner et al., ICASSP 2022), a polyphonic note model of 36,037 parameters, in Wasm: the chord ranker's default front end and a general source of note evidence. The chord-ranking lab calls the model's ONNX export, `nmp.onnx`, through onnxruntime; this module computes the same graph in C from the model's own float32 weights (`c/analysis/basic_pitch/weights.h`, generated by `scripts/basic-pitch-weights.py`, which checks the file's SHA-256 and the graph's structure). It computes only the note output; the onset head feeds nothing the notes read and is left out, weights included.

```mermaid
flowchart LR
  IN["2 s window<br/>43,844 samples, 22,050 Hz"] --> CQT["CQT, nine octaves<br/>309 bins, 3 per semitone"]
  CQT --> LOG["log magnitude<br/>normalized over the window"]
  LOG --> HS["harmonic stack<br/>8 shifted copies"]
  HS --> CON["contour head<br/>3x39 and 5x5 convolutions"]
  CON --> NOTE["note head<br/>7x7 and 7x3 convolutions"]
  NOTE --> OUT["172 frames x 88 notes"]
```

A port of the graph beats an ONNX interpreter here for two reasons. The graph is fixed, so its shapes, paddings and weights become constants. And exact rewrites need the graph's meaning: four of them (only the frames a slice needs, the kernels' nonzero bands, the eight harmonic channels merged into one kernel, that kernel's correlation by FFT) change only the order of float additions. Each is a runtime option, so the tests check every one against the plain graph inside one module. VERIFIED (`c/analysis/basic_pitch.h`, 2026-12-05): they differ from the plain graph by at most 7.5e-7 and make a 2 s window 10 to 14 times faster than the plain graph.

VERIFIED (`scripts/basic-pitch-eval.mjs`, 2026-12-05, against onnxruntime 1.32.0 on one thread): the note activations differ by at most 7.5e-5 on the 735 slices of the lab's isolated guitar corpus and 8.9e-6 on its 58 quartet windows, with no change of any slice's loudest note. On test signals the difference reaches 5.1e-4 (a 440 Hz sine), where float32 rounding in near-silent CQT bins meets the log normalization; against a float64 evaluation of the graph the port is closer than onnxruntime on 12 of 13 test signals. Through the chord decoder, every ranking equals the lab's (see [Chord ranking](#chord-ranking)).

VERIFIED (`scripts/basic-pitch-eval.mjs`, interleaved rounds in one process, 2026-12-05, load average 5 to 13): one 2 s window takes 2.0 to 2.9 ms in Node 26.13.1 and Bun 1.4.3, five slices of a gesture 10 to 16 ms; onnxruntime took 25 to 28 ms per window. Without Wasm SIMD the same code takes 2.6 to 3.6 times as long. The module is 166,725 bytes, 115,868 of them weights, and an instance uses 7.5 MB.

