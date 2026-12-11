# Effects

The effects group holds modules that turn a signal into a processed sound through nonlinearity, time or dynamics: saturation, distortion, a clipper and an exciter; delays, reverbs, chorus, flanger and phaser; a three-band, a parametric and a dynamic equalizer; a multiband compressor (its core `compressor.h`, after Vital's class), a sidechain compressor, a transient shaper, a limiter and a gate; a stereo imager, a frequency shifter, a pitch shifter and a vocoder; a tape stop and a stutter. Vital's effects come from `vendor/vital/src/synthesis/effects/`, and its chorus, flanger and equalizer from the composite modules in `vendor/vital/src/synthesis/modules/`. A module that only shapes a spectrum is a [filter](../filters/ARCH.md), even when an effect is built from it; the equalizer is the exception, which the plan places here with Vital's other composite modules (`plans/2026-12-04_20-17_effects-loudness-api.md`, Contracts), and the parametric and dynamic equalizers join it (`plans/2026-12-05_20-50_edm-modules.md`, Contracts). A module that measures is in [analysis](../analysis/ARCH.md), or, for Vital's peak_meter, in [utilities](../utilities/ARCH.md).

## Modules

The group holds 28 modules. Eight are ports of Vital's effects, three of them (chorus, flanger, equalizer) from Vital's composite modules. The other 20 are this library's own: adaa_saturate, delay_line, plate, limiter and gate, and the twelve modules of the EDM plan (`plans/2026-12-05_20-50_edm-modules.md`), parametric_eq, dynamic_eq, sidechain_compressor, transient_shaper, clipper, exciter, stereo_imager, frequency_shifter, pitch_shifter, vocoder, tape_stop and stutter, sidechain_eq and volume_shaper of `plans/2026-12-06_17-57_sound-controls-speed.md`, and sidechain_gate of `plans/01-existing-processors-20261210-bfd26955.md` (A5), whose module file `wasm/effects/sidechain_gate.c` runs the gate's core on a key. Each header is the module's main documentation. Parameter names, ranges and defaults are in each spec, `src/effects/<module>.ts`.

| Module | Job | Origin | Channels | Capacity |
|---|---|---|---|---|
| [adaa_saturate](adaa_saturate.h) | Waveshaper (tanh, hard clip, cubic) with first-order antiderivative antialiasing and 1x, 2x or 4x oversampling through polyphase IIR halfbands; drive, output and mix glide | this library, after Parker, Zavalishin and Le Bivic (DAFx 2016) | one out per input channel | none |
| [distortion](distortion.h) | Vital's six waveshapers and degraders behind one drive control, at 1x, 2x (default) or 4x through polyphase IIR halfbands | Vital `distortion.cpp` | one out per input channel | none |
| [multiband_compressor](compressor.h) | Three-band compressor with upward compression or expansion below a lower threshold; every control glides in two stages (thresholds 60 ms) | Vital `compressor.cpp` | one out per input channel | none |
| [phaser](phaser.h) | phaser_filter swept by a triangle LFO, crossfaded with the dry signal | Vital `phaser.cpp` | 2 in, 2 out | none |
| [delay_line](delay_line.h) | Fractional delay line with Hermite interpolation; a time change crossfades over 10 ms | this library | one out per input channel | `maxTime` |
| [delay](delay.h) | Vital's stereo feedback delay in seven styles, ping-pong included | Vital `delay.cpp` | 2 in, 2 out | `maxTime` |
| [plate](plate.h) | Dattorro plate reverb with a dry/wet mix (wet only by default) | this library, after Dattorro (JAES 1997) | 1 in, 2 out | `maxPredelay` |
| [reverb](reverb.h) | Vital's 16-line feedback-delay-network reverb with chorus and predelay | Vital `reverb.cpp` | 2 in, 2 out | `maxDelay` |
| [chorus](chorus.h) | Up to four voice pairs of delays swept by a sine LFO, equal-power mix | Vital `modules/chorus_module.cpp` | 2 in, 2 out | fixed (4 x 4 lanes of 16,384 samples) |
| [flanger](flanger.h) | A short feedback delay swept by a triangle LFO | Vital `modules/flanger_module.cpp` | 2 in, 2 out | fixed |
| [equalizer](equalizer.h) | Three bands of two SVF voices each: low shelf or high pass, peak or notch, high shelf or low pass | Vital `modules/equalizer_module.cpp` | one per input | none |
| [limiter](limiter.h) | True-peak lookahead limiter: one gain for both channels keeps the output's true peak at or below a ceiling; ceiling and input gain glide | this library, detection after ITU-R BS.1770-4 Annex 2 | 2 in, 2 out | `lookahead`, which is also its latency |
| [gate](gate.h) | Noise gate with hysteresis, hold and a closed gain (`range`), detection linked across channels; attack and release glide | this library, gain follower after Giannoulis, Massberg and Reiss (JAES 2012) | one out per input channel | none |
| [sidechain_gate](../../wasm/effects/sidechain_gate.c) | The gate's detection, hold, expander and gain on a key: the key's two channels open and close the audio's | this library, gate.h's core | 4 in (audio, key), 2 out | none |
| [parametric_eq](parametric_eq.h) | Eight bands, each off, a matched bell or shelf, a Butterworth cut of 12 to 48 dB per octave, a notch or a band pass, as TPT state-variable filters; each on all channels, the mid, the side, the left or the right of each channel pair | this library, after M. Vicanek's matched designs (2016, 2025) | one out per input channel | none |
| [dynamic_eq](dynamic_eq.h) | One bell or shelf whose gain a bandpass detector drives above a threshold; the de-esser; every control glides | this library, SVF after Simper (Cytomic 2013) | one out per input channel | none |
| [sidechain_compressor](sidechain_compressor.h) | Feed-forward compressor driven by a key (or the audio), peak or RMS (10 ms) detection, soft knee, key highpass, makeup, mix; a lookahead of up to 10 ms delays the audio (its latency); listen puts the detector's signal on the outputs; every control glides | this library, after Giannoulis, Massberg and Reiss (JAES 2012) | 4 in (audio, key), 2 out | none |
| [sidechain_eq](sidechain_eq.h) | The dynamic EQ's band moved by a key (or the audio) through a bandpass detector; carving a bass while the kick plays; every control glides | this library, the core of dynamic_eq.h | 4 in (audio, key), 2 out | none |
| [transient_shaper](transient_shaper.h) | Attack and sustain shaping by differential envelopes, detection linked; every control glides | this library, principle of SPL's Transient Designer | one out per input channel | fixed (20 ms window, 7.5 KiB at 48 kHz) |
| [clipper](clipper.h) | Clipper with a knee from hard to soft, first-order ADAA and 1x to 8x oversampling through polyphase IIR halfbands; output gain, parallel mix and delta; a safety stage, on by default (1 ms lookahead peak limiter after decimation, latency 1 ms), that holds the ceiling; drive, ceiling, knee, output and mix glide | this library, ADAA after Parker et al. (DAFx 2016) and Bilbao et al. (IEEE SPL 2017), halfbands after L. de Soras' HIIR | one out per input channel | none |
| [exciter](exciter.h) | The band above a frequency, divided by its RMS level so drive alone sets the saturation, through an antialiased odd/even saturator, highpassed again and added to the dry signal, with the curve at 2x (default), a tone lowpass on the added signal and a listen switch; frequency and drive glide | this library | one out per input channel | none |
| [stereo_imager](stereo_imager.h) | Mid/side width with an optional mono low end (Linkwitz-Riley side highpass, matching mid allpass), in up to three bands (Linkwitz-Riley side split, the mid through the matching allpasses); every control glides | this library, SVF after A. Simper (Cytomic 2013) | 2 in, 2 out | none |
| [frequency_shifter](frequency_shifter.h) | Single-sideband frequency shifter or ring modulator with feedback and stereo spread; shift, spread, mix and feedback glide | this library, allpass pair after O. Niemitalo (2003) | 2 in, 2 out | none |
| [pitch_shifter](pitch_shifter.h) | Phase vocoder that moves each spectral peak with its region to r times its frequency, identity phase locking, onset phase reset, optional formant preservation | this library, after Laroche and Dolson (WASPAA 1999) | one out per input channel | none; latency n − 1 samples (2,047 at 44.1 and 48 kHz) |
| [vocoder](vocoder.h) | Channel vocoder, 8 to 32 bands of two cascaded TPT SVF bandpasses, carrier flattening, four bands per SIMD vector; every continuous parameter but attack and release glides | this library, after Dudley (J. O. Smith III, SASP) | 4 in (carrier, modulator), 2 out | none |
| [tape_stop](tape_stop.h) | Read head slowed to rate 0, spun back up to rate 1 and crossfaded onto the live input, cubic Hermite read | this library | one out per input channel | fixed (power of two >= 6.4 s + 4 samples per channel) |
| [stutter](stutter.h) | Beat repeat of the slice captured when `active` turns on, with gate, decay and raised-cosine fades | this library | one out per input channel | fixed (6 s per channel, the 1/2 note at 20 bpm) |
| [volume_shaper](volume_shaper.h) | A drawn gain curve repeated per tempo division: duck, pump, ramps, gate or custom points, raised-cosine step edges, host sync by `position`; depth and every jump of the curve glide | this library | one out per input channel | none |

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

Of this library's own effects, the limiter calls the true-peak detector of `c/lib/true_peak.h`; gate, sidechain_compressor, transient_shaper and dynamic_eq the dynamics toolkit of `c/lib/dynamics.h`; parametric_eq and exciter the matched designs and SVF sections of `c/lib/matched_biquad.h`, and exciter also adaa_saturate's fallback threshold; clipper and distortion the halfbands of `c/lib/halfband.h`; delay_line, plate and reverb `c/lib/smooth.h` (delay_line's crossfade length; the plate's two-stage glides of every coefficient and its mix; the reverb's two-stage glides of wet, decay, cutoffs, gains and chorus amount); frequency_shifter the lanes of `c/lib/simd.h`; and pitch_shifter the FFT of [analysis/fft.h](../analysis/ARCH.md), which links PFFFT into its module. frequency_shifter, vocoder, pitch_shifter, sidechain_compressor, transient_shaper, dynamic_eq, sidechain_eq, stereo_imager and volume_shaper glide the parameters whose jumps would click along the one-pole of `c/lib/smooth.h`; sidechain_eq is dynamic_eq's core with its detector on a key, in sidechain_compressor's fixed layout, because a key beside dynamic_eq's one output per input would need twice as many inputs as channels, which a spec cannot state. adaa_saturate, delay_line, plate, gate, stereo_imager, tape_stop and stutter need only `c/dap.h` (stutter its Hermite interpolator, for pitched repeats).

The dynamics modules glide in two stages (`dap_smooth2` of `c/lib/smooth.h`), and their attack and release glide their
follower coefficient (`c/lib/dynamics.h`). Two controls that feed a clamp apply at once instead, with the output gliding
onto the new curve: dynamic_eq's and sidechain_eq's range, and envelope_follower's low and high. A glide would carry the
clamp's corner across the signal at its own speed. VERIFIED (2026-12-06, tests/clicks.test.ts): tests/click.ts'
jumpScores below 3 for every continuous parameter except gate.threshold, the gate opening on the tone
(c/effects/gate.h).

## Verification

Each port is compared with Vital's output recorded by the oracle (see [Ports from Vital](../../ARCH.md#ports-from-vital)) and checked against an analytic model of its job; this library's own effects are checked against the analytic model or the standard alone. A nonzero tolerance has one of two measured causes, which the test names: **libm**, where musl's `cosf`, `sinf`, `powf` or `tanf` in Wasm rounds 1 ULP away from Apple's libm in the oracle, and **flush**, where the port zeroes state below 1e-20 while Vital keeps computing subnormal values. VERIFIED (phaser.h, reverb.h): in the libm cases the same C core compiled natively with Apple's libm equals the recordings bit for bit. Measured worst cases are in parentheses.

VERIFIED by the test files named in the table:

| Module | Against Vital's recordings | Analytic check | Test |
|---|---|---|---|
| adaa_saturate | none, not a port | a held input settles on the static curve; aliases below the fundamental at least 20 dB weaker than from the plain curve at +18 dB drive (observed 27 to 29 dB); small signals pass through (1 + z^-1) / 2; mix 0 passes the input bit for bit, mix 0.5 averages input and saturated signal, `output` scales by its dB; at 2x and 4x a double model within 1e-5, aliasing cut by at least 25 / 45 dB, a flat blend with the stated group delay; output and mix click below 3; jumps and slow turns of the glided parameters score below 3 (tests/click.ts jumpScores) | `tests/effects/adaa_saturate.test.ts` |
| distortion | 7 cases, bit for bit | each curve against its exact form: soft clip within 4.4e-4 of tanh while the scaled input stays within 6, hard clip within 2.8e-7, sine fold within 9.3e-4; the down sampler's hold period; the drive's glide within 1.9e-4 of the double one-pole; aliasing at 1x, 2x and 4x within 1 dB of the header's figures | `tests/effects/distortion.test.ts` |
| multiband_compressor | 7 of 8 cases bit for bit; impulse within 1e-16 (8.0e-18, flush lifted by the lower thresholds) | a steady level on the static curve within 0.002 dB (0.0013 dB); attack and release follow the envelope model within 3e-4 (1.8e-4); at moved crossovers the bands equal three linkwitz_riley_filter renders bit for bit and sum flat within 0.032 dB | `tests/effects/multiband_compressor.test.ts` |
| phaser | sweep bit for bit; noise under a 12 Hz LFO within 2e-6 (6.0e-7, libm) | with the LFO stopped, four notches below -100 dB and three peaks within 0.01 dB of 0 dB where the swept cutoff predicts | `tests/effects/phaser.test.ts` |
| delay_line | none, not a port | whole-sample times delay exactly; a fractional time delays a 1 kHz tone by that fraction; a time change follows the smoothstep crossfade within 1e-6; click scores below 3 | `tests/effects/delay_line.test.ts` |
| delay | 3 of 4 cases bit for bit; impulse within 1e-20 (6.7e-22, flush) | an echo arrives sample rate / frequency + 1 samples after its input; feedback scales each repeat; ping-pong alternates right, left, right; a time change follows the crossfade within 1e-6 | `tests/effects/delay.test.ts` |
| plate | none, not a port | the Schroeder RT60 within max(0.08 s, 4%) of `decay` from 0.1 to 10 s at 48 kHz, and 1 s within 0.1 s from 22.05 to 192 kHz; the tail ends in exact zeros; mix 0 passes the input to both channels bit for bit, other mixes equal the float blend; every parameter glides (jump and turn scores below 3, also with open filters, a 10 s decay or mix 0.5); a predelay change crossfades two reads over 10 ms (the sum of two plates within 1e-5) | `tests/effects/plate.test.ts` |
| reverb | 3 cases within 1e-6 (3.0e-7 on the sweep, 6.0e-8 on noise and a burst, libm) | the RT60 is decay × (1 + t_allpass / t_feedback) within 8% (5.8%) for decays of 3 and 10 s at sizes 0.5 and 1, at 44.1, 48 and 96 kHz; jump and turn scores below 3 for every parameter, also where Vital's changes clicked at other settings (lowCutoff at lowGain −24 dB scored 73.9); a predelay change is a crossfade of two reads, bit for bit against its float model | `tests/effects/reverb.test.ts` |
| chorus | 5 cases bit for bit, voice-pair changes and a reset included | a sine fit of each lane's delay over a 0.25 Hz LFO cycle: centers 409.19 and 841.26 samples (expected 409 and 841), amplitude 179.8 (expected 180), right lane a quarter cycle ahead; cases with parameter changes replay through a DAP_DELAY_VITAL_CHANGES build | `tests/effects/chorus.test.ts` |
| flanger | noise, a sweep with feedback up to 1 and a burst with a reset, bit for bit | with depth 0 the notches sit at the odd multiples of rate / (2(P + 1)) (163.69, 491.07, 818.45 Hz at note 64); with feedback 0.5 the peaks of 2.124 at multiples of rate / (P + 1); cases with parameter changes replay through a DAP_DELAY_VITAL_CHANGES build; a center change at depth 0 crossfades the held outputs within 4.7e-8 | `tests/effects/flanger.test.ts` |
| equalizer | noise within 1e-6 (7.2e-7, libm), sweep (2.4e-7, libm), impulse within 1e-19 (1.7e-20, flush), a burst with a reset bit for bit | all six modes against the SVF prototype through the prewarped bilinear transform within 2e-5 of the complex response (2.3e-7 to 3.6e-6) | `tests/effects/equalizer.test.ts` |
| limiter | none, not a port | on five signals at ceilings of −0.1, −1 and −6 dBTP, the output's true peak by the BS.1770-4 Annex 2 meter stays within 0.001 dB of the ceiling at 5 ms lookahead, 0.003 dB at 1 ms and 0.05 dB at 11 samples, and within 0.001 dB at 96 and 192 kHz; below the ceiling the output is the delayed input bit for bit, and with `gain` the delayed input times 10^(gain / 20) within 2^-22; pushed by +12 and +24 dB the true peak stays at the ceiling within 0.001 dB while the RMS rises; the latency; one gain for both channels; 1 − gain falls by e per `release` within 1% | `tests/effects/limiter.test.ts` |
| gate | none, not a port | a burst opens the gate on its first sample and closes it `hold` + 1 samples after its last; the gain follows its time constants within 1e-6; sine and noise bursts under three settings follow a double-precision model of gate.h within 1e-5 of their peak, also through `keyHighpass` at 100 Hz and 1 kHz; range 0 dB passes the input bit for bit; at `keyHighpass` 500 Hz a 60 Hz kick no longer holds a hi-hat gate open; the detector filter is 3.01 dB down at its cutoff and 12.32 dB an octave below; the audio stays unfiltered | `tests/effects/gate.test.ts` |
| parametric_eq | none, not a port | bands off and flat bells and shelves bit for bit; impulse responses within 2e-6 of the matched biquads computed in double; those within 0.1 dB of the analog prototypes up to 0.4 fs on the regions the header states, and never further off than the RBJ bell on 672 settings; cuts within 0.01 dB of the bilinear Butterworth; a mid band leaves the side within 1e-7 and a side band the mid; left and right bands pass the other channel bit for bit; a band changing form converts its state; constant settings render as 5c848f2 | `tests/effects/parametric_eq.test.ts` |
| dynamic_eq | none, not a port | below the threshold every type within 1e-4 dB of its analog prototype at the prewarped frequency; a steady tone at the band and detector frequency comes out with gain + dynamic gain within 7e-4 dB across levels, ratios, ranges and static gains; gain 0 with range 0 bit for bit | `tests/effects/dynamic_eq.test.ts` |
| sidechain_compressor | none, not a port | static gain within 0.01 dB of the paper's curve from -60 to 0 dB for three settings, with makeup and mix; the reduction follows the attack and release constants within 0.02 dB; kicks on the key duck a steady tone by more than 10 dB and release it within 0.5 dB; ratio 1, mix 0 and a silent key bit for bit; with ratio 1 the output is the audio delayed by round(lookahead x fs) samples, bit for bit; lookahead at the attack time reduces every sample of a kick's first cycle by more than 4 dB (4.42 to 8.01 dB measured), less than 1 dB without; the RMS detector reduces a steady 1 kHz sine by the ratio's share of its RMS level over the threshold within 0.05 dB (ratios 2, 4 and 10), a left-only key ducks both channels alike, listen passes a 1 kHz key within 0.01 dB and no program | `tests/effects/sidechain_compressor.test.ts` |
| sidechain_eq | none, not a port | a kick on the key holds a 100 Hz bass's band at the range within 0.03 dB and releases it within 0.02 dB; source internal equals dynamic_eq bit for bit; kick and noise keys within 3e-5 of dynamic_eq's model with the detector on the key | `tests/effects/sidechain_eq.test.ts` |
| transient_shaper | none, not a port | attack and sustain 0 bit for bit at any mix; steady tones from 30 Hz to 5 kHz within 0.0006 dB of unity at attack and sustain ±1; on a decaying burst attack +1 raises the first 10 ms by 13.7 dB and leaves the tail bit for bit, sustain −1 shortens the 20 dB fall; the gain moves at most 0.5 dB per sample (0.12 dB measured, 3 ms two-stage glide) and, on a bass under drums at the docs card's setting, has no corner (second difference below 0.01 dB); mix 0 passes the input bit for bit, mix 0.5 is the mean of dry and shaped within 2^-22, and a cut at mix 0.5 takes 3.68 dB off an onset (bound 6.02 dB) | `tests/effects/transient_shaper.test.ts` |
| clipper | none, not a port | no sample above the ceiling at 1x and with safety on; 1x bit for bit below the knee; a double model of the header within 2e-5; a 5 kHz sine at +18 dB drive aliases at least 30 dB less than the 1x clipper with safety off (measured 34.6 to 91 dB); the linear-region gain and the DC group delays; with safety on at 2x and above the aliasing at 5 kHz within 6 dB of safety off (0.8 dB measured), the latency bit for bit, switching safety crossfades; delta, mix and output; clicks below 3; jumps and slow turns of the glided parameters score below 3 (tests/click.ts jumpScores) | `tests/effects/clipper.test.ts` |
| exciter | none, not a port | amount 0 bit for bit; the added signal in the linear regime within 1e-3 dB of amount × HP² × (1 + z⁻¹)/2; a double model within 1e-5; added energy below frequency / 2 at least 30 dB under that above frequency; the halfband chain at 2x; a double model within 1e-5 with listen and tone; 2x cuts the 5 kHz aliasing by at least 25 dB; listen equals the render minus the input; jumps and slow turns of the glided parameters score below 3 (tests/click.ts jumpScores) | `tests/effects/exciter.test.ts` |
| stereo_imager | none, not a port | width 1 without the crossover bit for bit; M ± w S in float bit for bit; side highpass within 0.05 dB of the squared Butterworth; mono sum equals the allpassed input within 1e-6; a double model of stereo_imager.h within 1e-6; the band split within 4e-6 of a double model; lowWidth 0 and highWidth 0 follow the LR4 highpass and lowpass within 0.05 dB; the mono sum stays the allpassed input with the bands split; every continuous parameter below 3 on the click probe and a stereo probe | `tests/effects/stereo_imager.test.ts` |
| frequency_shifter | none, not a port | other sideband <= -44.25 dB from 30 Hz to 23 kHz and within 0.1 dB of the pair's analytic phase error; level within 0.001 dB; mix 0 bit for bit; a double model within 1e-5; SIMD equals scalar bit for bit; the mix and feedback glides within 1e-5 of a float model, ended by a reset; jumps and slow turns of the glided parameters score below 3 (tests/click.ts jumpScores) | `tests/effects/frequency_shifter.test.ts` |
| pitch_shifter | none, not a port | sines shifted by -24 to +24 semitones and ±100 cents within 1 cent of their target and 0.1 dB of their level; triads by the ratio within 1 cent; 0 semitones equals the input delayed by n − 1 samples within -120 dB; mix 0 is the delayed input bit for bit; the onset reset keeps a pulse train's crest factor within 1 dB; formantShift moves a vowel's envelope within 0.5 semitones; the mix glide within 1e-6 | `tests/effects/pitch_shifter.test.ts` |
| vocoder | none, not a port | a double model within 2e-5 at flatten 0, 0.5 and 1; a carrier 20 dB quieter gives the same output within 0.2 dB at flatten 1; the 30 dB cap within 0.05 dB below its edge; the -3 dB crossings and the band selectivity at flatten 0; steady tones without harmonics (below -80 dB) and beating partials unclipped (below -45 dB); every glide within 2e-5 of the model, ended by a reset; jumps and slow turns of the glided parameters score below 3 (tests/click.ts jumpScores) | `tests/effects/vocoder.test.ts` |
| tape_stop | none, not a port | a double model within 1e-6 at curves -1, 0 and 1; silence exactly N samples after a stop; bit for bit from M + X samples after a start and not one sample earlier; the lag and the crossfade's skipped length within 0.05 samples; a sine's pitch never above 1.001 times the original during spin-ups; no ramp steps the rate: a 220 Hz sine's second difference stays within 3 times its own through stops and starts at curves -1 to 1 | `tests/effects/tape_stop.test.ts` |
| stutter | none, not a port | repeats bit for bit equal to the slice between their fades at L = 5,625, 8,000 and 288,000 samples; a double model within 1e-6; the second difference at the seams of a sine below the analytic bound; reverse and integer-rate pitch bit for bit, the model with pitch, reverse and the ±48 semitone limit within 1e-6, Hermite images below -85 dB at 1 kHz and -45 dB at 5 kHz | `tests/effects/stutter.test.ts` |
| volume_shaper | none, not a port | a double model within 1e-6 (every ready curve, 19 changes, drawn curves); the duck 0 on the beat, 0.25 at 1/4, 0.75 at 1/2, 1 from 3/4; 10,000 cycles on round(k cb S) without drift; depth 0 bit for bit; the gain's steps and second differences within the raised-cosine bound of its edge; jumps and slow turns of the glided parameters score below 3 (tests/click.ts jumpScores) | `tests/effects/volume_shaper.test.ts` |

## Shared decisions

### Capacity in seconds

An effect with a delay memory takes its size as a capacity in seconds when the instance is created (`capacity` in `render` and `live`), and keeps it for the instance's life: the Wasm memory grows only during init, so the engine's views into it stay valid (root [ARCH.md](../../ARCH.md#wasm-modules)). The time parameters are clamped to what the capacity holds. Every memory is a power of two of samples, so indexing is a mask: delay and reverb round as Vital's memory does, delay_line and plate for the mask alone. VERIFIED (`tests/effects/delay.test.ts`): a delay capacity of 0.1 s at 48 kHz gets 8,192 samples and a longest delay of 8,190.

Vital allocates its reverb's predelay memory at a fixed 192,000 samples; the port sizes it from `maxDelay` like the other capacities.

The limiter's capacity, `lookahead`, sizes its delay memory too, but it bounds no time parameter: the limiter always delays by the whole lookahead, which is its latency, fixed for the instance's life (see [Limiter](#limiter)).

Three of this library's own effects take no capacity and size their memory from the sample rate when the instance starts: tape_stop holds 6.4 s per channel, one full slowdown and spin-up at the longest times; stutter 6 s, the half note at 20 bpm; transient_shaper its 20 ms window. pitch_shifter has a latency without a capacity: its FFT size n is fixed by the sample rate, and it delays by n − 1 samples, which `pitchShifterLatency(sampleRate)` returns. Like the limiter's, its renders need a `tail` of at least that latency.

### Channels and the dry/wet mix

delay, phaser and reverb are stereo in and stereo out, as in Vital, and their channels interact: ping-pong styles cross the channels, the phaser offsets the two LFO phases, and the reverb mixes all 16 lines. In distortion and the compressor Vital's channels are independent, so the module runs one core per input channel. The plate takes one channel and gives two. The limiter is stereo and the gate takes any number of channels; each computes one gain from all its channels and applies it to every channel, so the stereo image does not shift. sidechain_compressor, transient_shaper and dynamic_eq link their detection the same way. sidechain_compressor and vocoder take four inputs: the audio (the vocoder's carrier) as the first pair and the key (the vocoder's modulator) as the second. stereo_imager and frequency_shifter are stereo in and out.

The Vital ports keep the mix control of their Vital processor: `wet` in delay and reverb (an equal-power crossfade), `mix` in the phaser (linear) and in the compressor. Vital's distortion module adds a filter and a dry/wet mix around `distortion.cpp`; neither is part of the port. Seven of this library's own effects have a dry/wet control: `mix` in adaa_saturate, plate, transient_shaper, sidechain_compressor, frequency_shifter, vocoder and pitch_shifter, and `amount` in the exciter, which adds its band to the dry signal; delay_line, the limiter and the gate leave mixing to glue code. adaa_saturate's dry path is the plain input: its curve lags half a sample, at most 90 degrees at Nyquist, so the two paths cannot cancel, and an aligned dry would only add the curve's treble loss (the header's measurements).

### Control rate

The ports apply parameter changes every 64 samples counted from the stream start, as the other Vital ports do, and ramp what Vital ramps across a `process()` call over those 64 samples, such as wet and dry in delay and reverb, the output gain and mix in the compressor, and the mix, depth and stereo offset in the phaser. The ports also glide or crossfade the controls whose changes clicked (plans/2026-12-06_17-57_sound-controls-speed.md): each header names its glides and time constants, and a build with them renders what the build before them rendered while nothing moves. Each header lists its ramps. The state after init is Vital's after construction. VERIFIED (compressor.h, `tests/effects/reverb.test.ts`): at the start of a stream the compressor is dry and ramps in over the first block, and the reverb's first 64 input samples never reach its network. This library's own effects act on the sample of a change; delay_line crossfades a time change over 10 ms, and pitch_shifter takes `semitones`, `cents` and `formant` with its next FFT frame, every n/4 samples (512 at 48 kHz). VERIFIED (`tests/effects/pitch_shifter.test.ts`): a shift change applies from the next frame.

### Flushing

In the ports and in the effects that predate the EDM plan, values written into a delay memory and every recursive filter or envelope state pass through `dap_flush` (root [ARCH.md](../../ARCH.md#subnormal-numbers)). Vital flushes none of them, so a port leaves Vital's output only in tails below 1e-20. In the compressor the lower thresholds lift such a tail, which is why its impulse case needs 1e-16. The limiter is the exception: its delay memory holds the raw input, which feeds nothing back, and its release sets 1 − gain to 0 once it falls below 1e-6 (limiter.h). The gate flushes the distance of its gain from the target.

### Compressor band split

In the default multiband layout, the low crossover (`lowCrossover`, Vital's fixed 120 Hz by default) splits the input. Its high band passes the high crossover (`highCrossover`, 2500 Hz by default), which gives the band and high bands; its low band passes a second high crossover whose two outputs are summed again. Summing a crossover's outputs gives its allpass, so the low band gets the same phase shift as the other two. Each band has its own compressor, and the compressed bands are summed. The high crossover applied is at least an octave above the low one, max(`highCrossover`, 2 `lowCrossover`): crossovers an octave apart pass the band's center at about -3.9 dB, equal ones at -12 dB. A change applies at the next 64-sample boundary; the coefficients are recomputed and the filter states kept.

```mermaid
flowchart LR
  X["input"] --> S1["low crossover<br/>(120 Hz)"]
  S1 -->|low| S2["high crossover (2500 Hz)<br/>outputs summed"]
  S1 -->|high| S3["high crossover<br/>(2500 Hz)"]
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

### Downward expander mode

`mode` 1 keeps the gate's detection (threshold, hysteresis, hold, linked channels, `keyHighpass`) and changes only the closed target: `max(range, (ratio - 1)(peak dB - threshold))` instead of `range`, followed by the same attack and release. The peak is the largest |x| held for `hold`, then following |x| down until a new one, so a tone's gain reads its amplitude rather than every sample's |x|, which falls to zero twice per period and would modulate the tone. Why parameters appended to the gate rather than a new module: the detection and its tests stay one, and an old patch's seven parameters keep their ids. VERIFIED (`tests/effects/gate.test.ts`): a 100 Hz tone 12 dB under the threshold settles at 0, -12 and -36 dB at 1:1, 2:1 and 4:1, and at -80 dB (the range) at 10:1; a level between the two thresholds stays at unity from open and expanded from closed; sine and noise bursts follow a double-precision model within 1e-5 of their peak under three settings; a reset forgets the held peak. VERIFIED (2026-12-10, against the build before the mode, compared with Object.is): gate mode renders bit for bit the same under three settings, 1, 2 and 5 channels, a threshold event and a reset, and at the same speed (`scripts/ab.mjs`, 16 rounds, Node 26.13.1, load average 14: 2.82 and 2.85 ns per sample).

### Gain reduction readings

The limiter and the gate report the gain they applied (plans/01-existing-processors-20261210-bfd26955.md A3 telemetry): each process call tracks the smallest gain it multiplied the output by, and the module keeps the largest reduction in dB since the host last read it (`gainReduction` in the spec's `telemetry`, read through `dap_telemetry` of `wasm/abi.h`). Why from the core rather than from output over input: that ratio also counts the limiter's input gain and needs its delay, and near a zero crossing it is noise; the core knows the gain exactly. Only these two modules define `DAP_TELEMETRY`, so the other 72 binaries are byte-identical to the build before it. VERIFIED (2026-12-10): with the readings, both modules render bit for bit what the build before them rendered (21 renders: three levels of noise, defaults and changed settings, a parameter event); `tests/telemetry.test.ts` finds the limiter's reading within 0.01 dB of the reduction read from its output, and the gate's expander 12 dB under its threshold at 2:1 reading 12 dB. Cost, by `scripts/ab.mjs` against the build before (stereo, 16 interleaved rounds): the limiter 6.06 to 6.10 ns/sample under Node 26 (V8); the gate 2.81 to 3.37 ns/sample under Node 26 but 2.66 to 2.68 under Bun 1.4.3 (JavaScriptCore), about 0.14 µs more per stereo 128-frame quantum in V8 (ns per channel sample). A variant with only the ABI's telemetry code, the gate's loop unchanged, already took 10% longer in V8, so the cost is V8's code generation for this short loop rather than the comparison itself.

The sidechain compressor reports its detector's reduction (`gainReduction`): the largest followed reduction y_L of each process call in dB, after attack and release and before makeup and mix, the reading plan 01 A5 asks the detector to share. VERIFIED (2026-12-10): it renders bit for bit what the build before it rendered (12 renders: four settings, three levels, a threshold event); `tests/telemetry.test.ts` reads 13.5 dB for a tone 18 dB over a -24 dB threshold at 4:1 with instant attack, at makeup 0 and 6. Cost by `scripts/ab.mjs` (4 channels, 12 interleaved rounds, both orders): none measurable under Node 26 (V8), 4.05 to 4.92 ns per channel sample under Bun 1.4.3 (JavaScriptCore), about 0.44 µs more per 128-frame quantum; the gate showed the opposite engine's cost, so each module is measured in both.

The multiband compressor reports, per band, the largest cut (`lowGainReduction`, `bandGainReduction`, `highGainReduction`) and the largest lift (`lowGainBoost`, `bandGainBoost`, `highGainBoost`) of its detector gain clamp(upper_mult lower_mult, 0, 32), in dB before the band's output gain and the mix, over every channel. Why two readings per band rather than one signed gain: Vital's lower threshold lifts quiet passages (a positive lower ratio, the default 0.8), so a band can cut and lift within one read, and the readings keep only their largest value; a cut and a lift each fit that. A layout without a band reads 0 for it. Each band's tick tracks its smallest and largest gain in its vector lane; the module turns them into dB once per process call. VERIFIED (2026-12-10): it renders bit for bit what the build before it rendered (36 renders: 1, 2 and 4 channels, every layout, three settings, a threshold, crossover and layout event and a reset); `tests/telemetry.test.ts` finds the band's cut and lift within 0.01 dB of the gain read from the audio in the single-band layout, and a loud 40 Hz tone cutting only the low band and one at 8 kHz only the high band. A band whose lower ratio is 0 reads a lift of about 1e-6 dB, the error of Vital's fast pow at exponent 0. Cost by `scripts/ab.mjs` (stereo, 12 interleaved rounds, both orders): x1.01 under Node 26 (V8), within the rounds' spread under Bun 1.4.3 (JavaScriptCore).

## Sidechain compressor, transient shaper and dynamic EQ

The three share `c/lib/dynamics.h`: levels in dB with a −120 dB floor, the soft-knee gain computer and the smooth branching follower of Giannoulis, Massberg and Reiss (JAES 60(6), 2012), and a TPT state-variable filter for the detectors ([c/lib/](../lib/ARCH.md#dynamics-toolkit)).

**Dynamic EQ modes.** `mode` split moves the band; wideband keeps the band static and applies the dynamic gain to the whole program (plan 01 A5's wideband de-essing). Why both: a split de-esser leaves the voice's body alone and only dulls the "s", while a wideband one ducks the whole voice and keeps its tone color, which suits sources whose sibilance sits across a wide band. Why a function of its own for wideband blocks: split mode's loops then compile as before, and stay bit for bit and as fast as the build before. VERIFIED: c/effects/dynamic_eq.h (Mode) and tests/effects/dynamic_eq.test.ts.

**Sidechain compressor.** The gain reduction of the paper's soft-knee gain computer is followed in dB after the gain computer, the placement Giannoulis, Massberg and Reiss recommend, so attack and release act on the gain itself. The detector reads the sample peak of the key after a Butterworth highpass that only the detector hears, linked by the maximum over the two key channels, so a duck starts on a kick's first loud sample. Ratio 1, mix 0 and a silent key pass the audio bit for bit. `source` internal makes the audio its own key. VERIFIED (`tests/effects/sidechain_compressor.test.ts`):

- The static gain matches the paper's curve within 0.01 dB from −60 to 0 dB for three (threshold, ratio, knee) settings, and with makeup and mix.
- The reduction follows the attack and release time constants within 0.02 dB.
- 60 Hz kicks duck a steady 220 Hz tone by more than 10 dB 20 to 30 ms into each kick and release it within 0.5 dB before the next (release 0.1 s).
- A 50 Hz key at −6 dB ducks by 13.2 dB with the key highpass at 20 Hz and by 0.19 dB at 150 Hz.

**Transient shaper.** A 20 ms sliding window maximum is the fast follower; a slow-attack follower (`speed`) and a slow-release follower (`length`) follow it. The gain in dB is attack times their attack difference plus sustain times their sustain difference, each difference capped at 24 dB and the sum at ±24 dB. The window holds every crest of a tone above 25 Hz until the next arrives, so steady tones pass at unity where an exponential release would ripple at twice the tone's frequency. The cap per difference keeps the amounts proportional, because a difference from silence starts near 120 dB; without it an onset after silence hit the ±24 dB clamp at any attack above 0.2 (transient_shaper.h). An onset after silence still gets up to attack × 24 dB on its first samples, so the output can exceed full scale. The gain in dB glides through two one-poles of 1.5 ms each, so a step of the detector reaches the output without a corner: with a 1 ms one-pole the gain moved 2 to 4 dB within 2 ms wherever a crest of the groove's bass entered or left the window, and the bass clicked (2026-12-07); 2x oversampling would not have helped, as the aliasing was 71.8 dB below the signal (transient_shaper.h). VERIFIED (`tests/effects/transient_shaper.test.ts`): steady tones from 30 Hz to 5 kHz pass within 0.0005 dB of unity at attack and sustain ±1; on a 200 Hz burst decaying with 0.1 s, attack +1 raises its first 10 ms by 13.7 dB, attack −1 lowers them by 9.0 dB, and from 0.15 s on both pass it bit for bit; sustain −1 shortens its 20 dB fall from 0.235 s to 0.140 s, sustain +1 lengthens it to 0.51 s.

**Dynamic EQ.** One linear trapezoidal SVF band (bell, low shelf, high shelf) recomputes its coefficients per sample from G = gain + dynamic gain. The dynamic gain is the reduction of a hard-knee gain computer on a bandpass detector with its own frequency and Q, followed in dB and limited to `range`: a negative range cuts above the threshold, a positive one boosts. A dynamic bell changes only the band it detects, where a split-band de-esser dulls everything above its crossover. `listen` outputs the detector band. VERIFIED (`tests/effects/dynamic_eq.test.ts`): below the threshold every type is within 1e-4 dB of its analog prototype at the prewarped frequency; a steady tone at the band and detector frequency comes out with the band gain gain + dynamic gain within 7e-4 dB across levels, ratios, ranges and static gains; gain 0 with range 0 passes bit for bit.

## Parametric EQ, clipper and exciter

**Parametric EQ.** Eight bands in series, each off, a bell, a shelf, a Butterworth cut (12 to 48 dB per octave), a notch or a band pass. Bells and shelves use M. Vicanek's matched second-order designs ("Matched Second Order Digital Filters", 2016; "Matched Two-Pole Digital Shelving Filters", 2025) instead of the bilinear RBJ cookbook, because a bilinear bell or shelf cramps toward Nyquist. Every band runs as a TPT state-variable filter whose g and k carry the poles and whose output mix carries the zeros (`c/lib/matched_biquad.h` derives the exact mapping), because a direct-form biquad zips when its coefficients move. Channels share coefficients and run four per f32x4 vector; the active sections run chunk by chunk, so no per-sample branch picks a type, and all bands off copies the input. Shelves ignore Q. VERIFIED (`tests/effects/parametric_eq.test.ts`):

- Bands off and flat bells and shelves pass bit for bit.
- The module's impulse responses are within 2e-6 of the matched biquads computed in double from the papers.
- Those biquads are within 0.1 dB of the analog prototypes up to 0.4 fs on the stated regions: shelves to 5 kHz at any gain; bells with Q >= 0.707 to 1 kHz, Q >= 2 to 5 kHz and Q >= 5 to 11 kHz at ±12 dB. On 672 settings they are never further off than the RBJ bell.
- Cuts are within 0.01 dB of the bilinear Butterworth.

Outside those regions, wide bells near the top miss the analog bell by up to 2.8 dB at 48 kHz and 4.2 dB at 44.1 kHz, where the RBJ bell misses by up to 11.3 and 13.5 dB (measured once, parametric_eq.h; no test).

**Clipper.** A curve linear to (1 − knee) × ceiling that bends on a cubic to the ceiling with zero slope and curvature. At 2x, 4x (the default) or 8x, HIIR-designed polyphase IIR halfbands (`c/lib/halfband.h`) wrap a first-order ADAA of that curve (Parker, Zavalishin and Le Bivic, DAFx 2016; Bilbao et al., IEEE SPL 2017). The ADAA mean is computed segment by segment from polynomial means of the clamped end points, so it needs no tolerance and runs in float on four lanes. At 1x the curve runs plain: first-order ADAA would average consecutive samples in the linear region too (−3 dB at fs/4), and the plan wants 1x bit for bit below the knee. Band-limiting a clipped wave rings above the clip level; `safety`, on by default since 2026-12-07, holds the ceiling at 2x and above with a lookahead peak limiter after decimation (sliding minimum over 1 ms, 0.5 s hold and release, latency 1 ms), which keeps the antialiasing: 5 kHz at drive 18 and 4x aliases at -70.4 dB against the old clamp's -22.7 (q-tone unit, 2026-12-06). At 1x it still clamps. Second-order ADAA was measured and dropped: 13.0 and 11.2 dB less aliasing at 2x and 4x, but -5.9 dB at 20 kHz at 2x and x1.7 to 2.1 the cost, where the next factor does more for the same price (the header has the numbers). VERIFIED (`tests/effects/clipper.test.ts`):

- No sample exceeds the ceiling at 1x, nor with safety on at any oversampling; with safety off a peak exceeds it by at most 2.6 dB on a 5 kHz sine and 0.1 dB at 110 Hz.
- At 1x the input passes bit for bit below the knee.
- The module is within 2e-5 of a double-precision model of the header.
- A 5 kHz sine at +18 dB drive aliases at least 30 dB less than the 1x clipper with safety off (measured 34.6 to 91 dB) and at least 5 dB less with safety on (measured 5.5 to 8.7 dB).
- The linear-region gain is cos(pi f / (F fs)), and the DC group delay is 3.364, 4.481 and 4.944 samples at 2x, 4x and 8x.

**Exciter.** A 12 dB per octave TPT highpass at `frequency`, a saturator with unity small-signal gain that blends tanh u with the biased tanh(u + 1/2) − tanh(1/2) (`even` adds even harmonics), first-order ADAA in double on it (reusing adaa_saturate.h's log cosh), the same highpass again, added to the dry signal by `amount`. Saturating only the highpassed band keeps bass out of the nonlinearity; the second highpass removes the biased curve's DC and the intermodulation products below the band. The ADAA average dulls the wet path by cos(pi f / fs), −1.25 dB at 8 kHz and −6 dB at 16 kHz at 48 kHz; the dry path is untouched. VERIFIED (`tests/effects/exciter.test.ts`): amount 0 bit for bit; in the linear regime the added signal is amount × HP² × (1 + z⁻¹)/2 within 1e-3 dB; the module within 1e-5 of a double model; added energy below frequency / 2 at least 30 dB under that above frequency (noise: 41.7, 37.3 and 31.1 dB at 1, 3 and 8 kHz; sines 42.6 to 50.7 dB).

## Stereo imager and frequency shifter

**Stereo imager.** It scales the side signal S = (L − R) / 2 against the mid M = (L + R) / 2 (width 0 to 2), the design that keeps the mono sum: L' + R' = 2M at every width, where Haas widening, the plausible alternative, combs when summed to mono. Its `monoBelow` crossover runs the side through a fourth-order Linkwitz-Riley highpass, two Butterworth state-variable stages (A. Simper's linear trapezoidal SVF), and the mid through the matching Linkwitz-Riley allpass, which for this order is the SVF's own second-order allpass x − 2 sqrt2 band, one stage. The two share their phase at every frequency, so the image above the crossover keeps its shape. The state-variable form rather than the direct-form biquads of `filters/linkwitz_riley_filter`, because those lose accuracy in float at low cutoffs and this crossover reaches 20 Hz. Switching the crossover on or off steps the output between the plain and the allpassed mid. VERIFIED (`tests/effects/stereo_imager.test.ts`): width 1 without the crossover passes the input bit for bit (an explicit copy, since M + S rounds); widths compute M ± w S in float bit for bit; a side-only sine falls as the squared Butterworth highpass within 0.05 dB (measured within 0.0001 dB, −6.02 dB at the crossover, 24 dB per octave far below it); the mono sum equals the allpassed input mono sum within 1e-6; the module follows a double model of the header within 1e-6 of the input peak.

**Frequency shifter.** It forms the analytic signal I + jQ with O. Niemitalo's pair of four-section allpass chains (2003), one multiplication per section, and multiplies it by a quadrature oscillator: y = I cos − Q sin shifts up, a negative shift down, and ring mode outputs I cos. The four chains of both channels run in the lanes of one f32x4. An FIR Hilbert transformer would be linear phase but needs about 6,000 taps (Kaiser's estimate for 44 dB and a 20 Hz transition at 48 kHz) and half of that in latency; the allpass pair has none. The oscillator is a rotation in double, renormalized each sample. Feedback goes through a first-order highpass at fs / 4800 and a lowpass at 0.45 fs, because near 0 Hz and fs / 2 the two chains are in phase and I cos − Q sin gains up to sqrt2: a double model without that filter diverged at feedback 0.95 with a ±0.1 Hz shift (a probe of 2026-12-05). VERIFIED (`tests/effects/frequency_shifter.test.ts`): the float-rounded pair keeps 90 degrees within 0.7033 degrees from 22 Hz to 23,978 Hz at 48 kHz; sines from 30 Hz to 23 kHz shifted by ±25 to ±2000 Hz keep their level within 0.001 dB and the other sideband at most −44.25 dB (at 30 Hz), within 0.1 dB of tan(e / 2) for the pair's phase error e; mix 0 is bit for bit; the module follows a double model within 1e-5 with feedback up to 0.95; at feedback 0.95 the output peaked at 17.5 times the input over 10 s in the worst case tried (test bound 25); the SIMD build equals the scalar build bit for bit. Stability at feedback 0.95 is shown for the oscillator frozen at its worst angle, where the loop gain stays at or below 0.9557 on 200,001 frequencies, and by the simulations above; it is not proven for a turning oscillator (frequency_shifter.h).

## Pitch shifter

The pitch shifter is a phase vocoder that shifts in the frequency domain, after J. Laroche and M. Dolson, "New phase-vocoder techniques for pitch-shifting, harmonizing and other exotic effects" (IEEE WASPAA 1999). Its FFT has n = 2,048 points at 44.1 and 48 kHz, the nearest power of two to 43 ms at other rates, with periodic Hann analysis and synthesis windows, a hop of n/4 and zero-phase frames. Each frame:

1. finds the peaks, bins above both neighbours on each side;
2. cuts the spectrum into regions at the lowest bin between peaks;
3. measures each peak's frequency from its phase advance over one hop;
4. moves the whole region by (r − 1) times that frequency, with linear interpolation for the fractional bin;
5. rotates the region by a phase that accumulates (r − 1) times the peak's phase advance, so its bins keep their phase relations (identity phase locking).

This library adds a gain table that undoes the interpolation's mean loss (up to 0.86 dB at half a bin), a phase reset for regions that rise by more than 1.5 times in a frame whose spectral flux exceeds 0.4 of its magnitude sum, and formant preservation by a log envelope drawn between the peaks above the cepstrally smoothed mean. The alternatives lose: a two-tap delay-line shifter combs and flutters on chords, PSOLA handles one voice, and time-stretch plus resampling costs in proportion to the ratio and needs a resampler; the peak shifter costs the same at every ratio.

VERIFIED (`tests/effects/pitch_shifter.test.ts`):

- Sines shifted by −24 to +24 semitones and ±100 cents land within 1 cent of their target (measured within 0.001 cents), at their level within 0.1 dB, with envelope ripple under 1 dB and a residual under −40 dB (−52.6 dB at worst, the hop-rate sidebands of linear interpolation that the paper puts at −51 dB).
- Triads move by the ratio within 1 cent; a C4 triad, whose partials lie 2.7 to 2.9 bins apart, loses up to 1.5 dB on its middle note.
- A 100 Hz to 2 kHz sweep stays within 2 cents (measured 0.9).
- At 0 semitones the output is the input delayed by n − 1 samples within −120 dB (measured −139.7 dB), not bit for bit: the vocoder runs at every ratio, because a bypass would switch paths with a step when an automated shift passes 0. Mix 0 is the delayed input bit for bit.
- A pulse train after noise keeps its crest factor within 1 dB, 8 dB better than without the onset reset.
- With formant on, a synthetic vowel's partials stay on its envelope within 2 dB rms.

With formant on the level follows the envelope, because the shifted harmonics sample it at other places: on the docs voice recording +12 semitones measured −9.9 dB and −12 semitones +4.6 dB (a native probe of 2026-12-05, not a test). The onset threshold, a flux share of 0.4, comes from a numpy model of the frame analysis (pitch_shifter.h): steady white noise and a vibrato sine reached at most 0.25, 50% tremolo 0.20, a triad 0.04, and a frame after silence 1.0. A steady sound above 0.4 would get a phase reset and a small glitch.

The latency is n − 1 samples, the first output sample that every frame covering an input sample has reached; `pitchShifterLatency(sampleRate)` returns it.

## Tape stop, stutter and vocoder

### Tape stop

**Stop.** When `stop` turns on, the tape stop moves a read head over a circular buffer of the input, and the head's rate falls from 1 to 0 over `stopTime` as r = 1 − u^p, with p = 4^`curve`. The head's lag behind the newest sample is the running sum of 1 − r. The output is the head's cubic Hermite read times the rate, so the level follows the tape speed, as with a velocity-sensitive playback head. Without that gain, the head would come to rest on one sample: a DC value that steps to 0 when the stop completes.

**Start.** When `stop` turns off, the head starts on the live input of that moment. Its rate rises as r = u^p, the mirror of the slowdown, so `curve` means the same inertia in both directions: curve 1 stays slow long and speeds up late, like a heavy platter. The rate never exceeds 1, so the pitch never rises above the original. When the rate reaches 1, the head is L = M p/(p+1) samples behind the input, M/2 at curve 0 (0.125 s by default). The output then crossfades from the head to the live input over 20 ms, equal-power, and from there on it is a bit-for-bit copy.

The crossfade skips those L samples of material. A head that never runs faster than the tape has three ways to rejoin the input: jump to it, which this module does with the crossfade; keep L as latency; or overshoot the pitch to catch up, which the orchestrator ruled out. The crossfade lasts 20 ms because that spans a period of 50 Hz, so the bass crosses without a step, and stays below the roughly 30 ms in which two copies of a transient fuse. It is equal-power because the two sides are L apart and usually uncorrelated, so equal power holds the level where equal gain would dip 3 dB.

**Interruptions.** A start during a slowdown rises from the current rate at the same pace, over M (1 − r0) samples, and keeps the head's place; the crossfade then skips the slowdown's lag plus the spin-up's. A stop during a spin-up slows down from the current rate. A stop during the crossfade waits for its end, at most 20 ms. With `startTime` 0 the crossfade begins at once, so the input fades in over 20 ms. A render with `stop` on from its first sample is silent, because a value before the first sample sets the state without a ramp.

In play the module is a copy of the input with no latency. VERIFIED (`tests/effects/tape_stop.test.ts`):

- A double-precision model matches within 1e-6 at curves −1, 0 and 1.
- Silence starts exactly N samples after a stop.
- The output is bit for bit from M + X samples after a start, and not one sample earlier.
- With a linear-ramp input, the output reads back the lag within 0.05 samples, and the crossfade's skipped length L = M p/(p+1) within 0.05 samples.
- During spin-ups, a sine's pitch never exceeds 1.001 times the original.

### Stutter

The stutter records the slice [n0, n0 + L) when `active` turns on at n0, while the slice plays through. It then repeats the slice every L samples until `active` turns off. L is the division at `bpm`, rounded to whole samples. Each repeat sounds for round(`gate` × L) samples, is `decay` dB quieter than the one before, and fades in and out over raised-cosine edges of `fade` seconds; the first pass is the live input, so it does not fade in. At gate 1 every seam therefore dips to 0 and leaves no step. The on and off switches crossfade over `fade`. Turning `active` on again during the off fade starts the new slice when that fade ends. VERIFIED (`tests/effects/stutter.test.ts`): repeats are bit-for-bit equal to the slice between their fades, at L = 5,625, 8,000 and 288,000 samples; a double-precision model matches within 1e-6; on a sine, the second difference at the seams stays below the analytic bound for a raised-cosine-windowed sine.

### Vocoder

The vocoder is Dudley's channel vocoder (J. O. Smith III, SASP), a filter bank rather than an FFT vocoder, so it has no block latency and its band envelopes are smooth. Its 8 to 32 band centers are log-spaced between `lowFrequency` and `highFrequency`. Each band is two cascaded TPT SVF bandpasses, and adjacent bands cross at −3 dB, with `q` scaling that Q. The modulator runs through bands shifted by −`formantShift` semitones, and a branching follower on |band| weights the carrier's bands. A highpass at `highFrequency` adds sibilance (`unvoiced`).

**Flatten.** `flatten` (default 1) divides each carrier band by the largest of its own and its two neighbours' carrier envelopes. These are instant-attack followers, so the quotient never exceeds 1 and onsets cannot be amplified. The divisor is floored at 30 dB below the channel's strongest band, so silent bands and the noise floor are raised by 30 dB at most. The output then follows the modulator's level whatever the carrier's level and spectrum; flatten 0 is plain multiplication. The neighbour maximum replaces the plain "band / own envelope": a carrier partial lies in two or three overlapping bands, and one band away the fourth-order bandpass has turned the phase by about 155 degrees, so neighbours divided by their own envelopes come out at full level and cancel the partial. VERIFIED (vocoder.h, measured): the same 0.25 sine as carrier and modulator (modulator −15.1 dBFS) came out as follows.

| Divisor | At a band center | At a band crossing |
|---|---|---|
| Own envelope | −18.2 dBFS | −30.7 dBFS |
| Neighbour maximum | −14.0 dBFS | −19.8 dBFS |

At flatten 1 a pure-tone carrier leaks: flattening lifts its skirt into the modulator's bands up to the 30 dB cap, so a modulator four bands away from a sine carrier drives it at full level. That is spectral flattening by design; band selectivity holds at flatten 0, where the test checks it.

**Normalization.** The flattened path is scaled by κ/sqrt(G), where G = π/(4 Q ln ρ) is the bank's mean power gain, ρ the ratio between adjacent centers and κ = 1.78 a fitted constant; the plain path by 0.316/(σ_ref sqrt(Σ β_ana β_syn)), with β = sin(2 π f / fs)/(4Q) and σ_ref at −18 dBFS, matched to the flat path so that `flatten` changes timbre at about equal level. VERIFIED (measured, vocoder.h, 2026-12-05, defaults, `docs/audio/voice.wav` at −19.3 dBFS RMS as modulator):

| Carrier | Output RMS | Peak | Output RMS at flatten 0 |
|---|---|---|---|
| keys | −22.4 dBFS | −3.3 dBFS | −22.0 dBFS |
| plucks | −22.7 dBFS | −0.1 dBFS | −30.2 dBFS |
| groove | −24.4 dBFS | −0.6 dBFS | −37.0 dBFS |

At flatten 0 the output follows the carrier's level instead of the voice's. One constant cannot put both voice and noise near unity: κ keeps every docs carrier's peaks below 0 dBFS. VERIFIED (`tests/effects/vocoder.test.ts`): a double-precision model matches within 2e-5 at flatten 0, 0.5 and 1; a carrier 20 dB quieter gives the same output within 0.2 dB at flatten 1; the 30 dB cap is exact within 0.5 dB; on the docs voice over keys the output is within 3.5 dB of the voice's level with peaks below 0 dBFS, and flatten 0 and 0.5 within 1 dB of flatten 1; the −3 dB crossings and the flatten-0 band selectivity hold.

## Modules that relate

- **adaa_saturate and distortion.** distortion keeps Vital's six memoryless curves and runs them at 1x, 2x (default, as Vital's engine) or 4x through halfbands: a 5 kHz sine at drive 18 aliases at -17.9, -51.9 and -81.9 dB through the soft clip (q-vitalfx unit, 2026-12-06); it has no antiderivative smoothing. adaa_saturate averages its curve between consecutive inputs, which costs half a sample of delay and some treble (at 48 kHz, -2.0 dB at 10 kHz for small signals, root [ARCH.md](../../ARCH.md#quality)) and cuts the aliases by 27 to 29 dB. The human chose on 2026-12-04 to keep this library's saturation next to Vital's distortion under a distinct name (`plans/2026-12-04_14-54_vital-port.md`).
- **delay_line and delay.** delay_line is a plain fractional delay per channel: a time in seconds, gliding along a one-pole, with feedback and mixing left to glue code. delay is Vital's stereo effect: its time is a frequency, the number of repeats per second, because Vital's tempo sync hands it a rate; it saturates and filters its feedback and mixes the dry signal.
- **plate and reverb.** plate is Dattorro's figure-of-eight tank, mono in and stereo out with a linear dry/wet `mix`, whose `decay` is the RT60 it measures, within max(0.08 s, 4%). reverb is Vital's 16-line feedback delay network, stereo in and out with a wet mix. Its `decay` sets the loss of the long delays only; the allpass in front of each line adds time without loss. VERIFIED (`tests/effects/reverb.test.ts`): at size 0.5 and decay 3 s the RT60 measures 1.25, 1.53 and 1.57 times the decay at 44.1, 48 and 96 kHz.
- **compressor and linkwitz_riley_filter.** The compressor embeds three crossover cores and calls their per-sample split directly, without the filter module's 64-sample parameter step.
- **phaser and phaser_filter.** The phaser runs phaser_filter in its clean mode per channel and feeds it a cutoff for every sample from its LFO.
- **limiter and loudness_meter.** Both detect the true peak with `c/lib/true_peak.h`, so [loudness_meter](../analysis/ARCH.md#loudness-meter) reads a limited signal's maximum true peak at the ceiling, within the excess in the Annex 2 table above. The limiter's tests measure their output with that meter.
- **equalizer, parametric_eq and dynamic_eq.** equalizer is Vital's three bands of digital SVF voices. parametric_eq has eight bands of matched designs that do not cramp toward Nyquist, with cuts to 48 dB per octave. dynamic_eq is one band whose gain follows a detector.
- **compressor, sidechain_compressor and gate.** The compressor is Vital's three-band design with upward compression. sidechain_compressor is one band whose detector can hear a separate key, for ducking and pumping. Its follower is the smooth branching detector the gate uses, from the same paper.
- **adaa_saturate, clipper, exciter and limiter.** adaa_saturate and the clipper both antialias with first-order ADAA; the clipper adds a knee, a ceiling and oversampling, and the exciter saturates only the band above its frequency. A limiter after the clipper holds a true-peak ceiling.

## Vital's behavior kept, and deviations

VERIFIED (the headers named in the table, with the tests and probes they cite):

| Module | Kept from Vital | Deviation |
|---|---|---|
| [distortion](distortion.h) | the down sampler counts in pairs of samples; near +30 dB its float32 counter stops counting, so the hold never refreshes; a type change clears the hold; the drive glides through Vital's 5 Hz smoother | a reset, which Vital's Distortion lacks, also clears the hold; the oversampling factor is a parameter (default 2x), not halved at 88.2 kHz and above as Vital's engine halves it |
| [multiband_compressor](compressor.h) | a change of `enabledBands` resets the filters and envelopes; with more than one band, mix 0 gives the input through the crossovers' allpass | Vital's meter outputs are not ported; the crossovers are parameters, where Vital fixes them at 120 and 2500 Hz (`compressor.cpp:167`), with those values as defaults, so the default output is Vital's bit for bit; every continuous control glides (10 ms; 30 ms for thresholds, gains and crossovers) where Vital steps it |
| [phaser](phaser.h) | the LFO phase steps once per block; a phase of exactly 2^31 folds to modulation -3 instead of 1; the center glides through Vital's 5 Hz smoother | the filter runs at the true sample rate: Vital's phaser leaves its filter at 44,100 Hz whatever the host rate (probe, 2026-12-04); no display output and no host-time sync; mix, phaseOffset, feedback (10 ms) and blend (20 ms) glide where Vital steps them |
| [delay](delay.h) | the frequency glides with a 20 ms half-life and the period follows half the remaining way per block; the state after init (2 Hz, 100 samples) | styles are numbered 0 to 6, skipping Vital's code 4 (`kNumStyles`, which Vital runs like clampedUnfiltered); a time change after the first block crossfades the reads over 10 ms instead of gliding |
| [reverb](reverb.h) | the pre-filters and the low shelf take a new value one block late while they hold still; the first 64 input samples never reach the network | the predelay memory is sized by `maxDelay`, and a reset also clears it; Vital's unread stereo width input has no parameter; a size or predelay change crossfades two sets of reads over 10 ms; wet and the shelves' gains glide per sample over 10 ms, decay and the cutoffs in steps of a block over 10 ms, the chorus amount over 30 ms, each a two-stage glide (`dap_smooth2`) |
| [chorus](chorus.h), [flanger](flanger.h) | the delays sweep in from Vital's construction state over the first 0.15 s; the first 64 samples fade in | Vital never gives the modules' delays the host rate (idle processors are skipped by `ProcessorRouter::setSampleRate`; a probe read 44,100 at 48 kHz), so its delay times at 48 kHz are 0.919 of the set value; the ports use the true rate and the oracle records at it; chorus: every continuous parameter but frequency and voices glides (two stages, 10 ms); flanger: wet and feedback glide, and a center or phaseOffset change crossfades the delay over 10 ms while the old reads follow the old setting |
| [equalizer](equalizer.h) | cutoffs glide through Vital's 5 Hz smoother, also from the defaults to values set before the first sample | Vital's `EqualizerModule::setSampleRate` skips the cutoff smoothers; the ports set their rate too; the gains glide (10 ms) where Vital steps them |
