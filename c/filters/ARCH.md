# Filters

The filters group holds modules that shape a signal's spectrum or change its sample rate. Each gives one output channel per input channel, except linkwitz_riley_filter, which splits a stereo input into a low and a high band. A Vital port sits in the group of its Vital source folder, `vendor/vital/src/synthesis/filters/`, so comb_filter, which is built on a delay line, is a filter. A module that wraps a filter in an LFO, an envelope follower or a dry/wet mix is an [effect](../effects/ARCH.md): the phaser effect sweeps phaser_filter, and the compressor splits its bands with linkwitz_riley_filter.

## Modules

Fifteen modules are ports of Vital's filters; trapezoidal_svf is this library's own. Each header is the module's main documentation, with its Vital source, its parameters, the reasons for its design and its measurements. Parameter names, ranges and defaults are in each spec, `src/filters/<module>.ts`.

| Module | Job | Origin | Channels |
|---|---|---|---|
| [dc_filter](dc_filter.h) | DC blocker: a fixed highpass with a one-second time constant | Vital `dc_filter.cpp` | one out per input channel |
| [onepole_filter](onepole_filter.h) | Lowpass or highpass, 6 dB per octave | Vital `one_pole_filter.h`, with the exact bilinear coefficient | one out per input channel |
| [trapezoidal_svf](trapezoidal_svf.h) | Second-order state-variable filter with the eight RBJ cookbook responses | this library, after Simper (Cytomic 2013) | one out per input channel |
| [svf_filter](svf_filter.h) | Vital's digital state-variable filter: pass blend, six styles, drive, hard-tanh output | Vital `digital_svf.cpp` | one out per input channel |
| [sallen_key_filter](sallen_key_filter.h) | Vital's "analog" filter: a Sallen-Key pair with saturating resonance, five styles | Vital `sallen_key_filter.cpp` | one out per input channel |
| [ladder_filter](ladder_filter.h) | Moog-style ladder of four saturating one-pole stages, five styles | Vital `ladder_filter.cpp` | one out per input channel |
| [diode_filter](diode_filter.h) | 24 dB diode ladder with a highpass in front that follows the cutoff | Vital `diode_filter.cpp` | one out per input channel |
| [dirty_filter](dirty_filter.h) | Pass-blended one-poles driving a resonant loop that saturates harder as it resonates | Vital `dirty_filter.cpp` | one out per input channel |
| [formant_filter](formant_filter.h) | Four bandpasses on vowel formants, moved between four vowels | Vital `formant_filter.cpp` and `formant_manager.cpp` | one out per input channel |
| [comb_filter](comb_filter.h) | Comb and flanger with filtered feedback | Vital `comb_filter.cpp` | one out per input channel |
| [phaser_filter](phaser_filter.h) | 4, 8 or 12 first-order allpass stages summed with the dry signal | Vital `phaser_filter.cpp` | one out per input channel |
| [linkwitz_riley_filter](linkwitz_riley_filter.h) | Fourth-order crossover whose two bands sum to an allpass | Vital `linkwitz_riley_filter.cpp` | 2 in; 4 out: low left, low right, high left, high right |
| [iir_halfband_decimator](iir_halfband_decimator.h) | Decimation by 2 through two polyphase allpass chains, order 9 or 25 | Vital `iir_halfband_decimator.cpp` | one out per input channel |
| [fir_halfband_decimator](fir_halfband_decimator.h) | Decimation by 2 through a 32-tap linear-phase FIR | Vital `fir_halfband_decimator.cpp` | one out per input channel |
| [decimator](decimator.h) | Decimation by 1, 2, 4 or 8 through chained IIR half-band stages | Vital `decimator.cpp` | one out per input channel |
| [upsampler](upsampler.h) | Upsampling by 1, 2, 4 or 8 through IIR half-band interpolation (Vital repeats samples) | Vital `upsampler.cpp` | one out per input channel |

The ports share the helpers of [c/lib/](../lib/ARCH.md). The diagram shows the stages, tables and modules each filter builds on; it leaves out `utils.h` and `futils.h`, which most ports call.

```mermaid
flowchart LR
  OP["c/lib/one_pole.h<br/>one-pole stage"]
  FS["c/lib/filter_state.h<br/>settings, coefficient table"]
  MEM["c/lib/memory.h<br/>delay memory"]
  SVF["svf_filter<br/>dap_digital_svf voice"]
  FOR["formant_filter<br/>four SVF voices"]
  FAM["sallen_key, ladder,<br/>diode and dirty filters"]
  PH["phaser_filter"]
  COMB["comb_filter"]
  ONE["onepole_filter"]
  IIR["iir_halfband_decimator"]
  DEC["decimator"]
  FS --> SVF --> FOR
  FS --> FAM
  OP --> FAM
  FS --> PH
  OP --> PH
  OP --> COMB
  MEM --> COMB
  OP --> ONE
  IIR --> DEC
```

## Verification

Each port is compared with Vital's own output, recorded by the oracle (see [Ports from Vital](../../ARCH.md#ports-from-vital)), and checked against an analytic model of its job. "Bit for bit" means a tolerance of 0. A nonzero tolerance has one of two measured causes, which the test names: **libm**, where musl's `tanf` in Wasm rounds some coefficients 1 ULP away from Apple's libm in the oracle, and **flush**, where the port zeroes recursive state below 1e-20 while Vital keeps computing subnormal values. The bound sits above the measured worst case, which the table gives in parentheses.

VERIFIED by the test files named in the table:

| Module | Against Vital's recordings | Analytic check | Test |
|---|---|---|---|
| dc_filter | 3 cases, bit for bit | a step falls to 1/e after one second within 0.2% | `tests/filters/dc_filter.test.ts` |
| onepole_filter | lowpass and highpass bit for bit against Vital's stage fed this module's coefficient; cutoff changed on every sample within 1e-7 (7.5e-8, libm) | the -3 dB point within 0.001 cents of the cutoff from 1 Hz to 20 kHz at 44.1 to 192 kHz; the bilinear first-order response within 1e-4 | `tests/filters/onepole_filter.test.ts`, `tests/filters/filters.test.ts` |
| trapezoidal_svf | none, not a port | all eight modes within 2e-4 of the RBJ cookbook's complex response; a 20 Hz lowpass at Q 10 within 0.01 dB | `tests/filters/filters.test.ts` |
| svf_filter | 3 of 4 cases bit for bit; modulation within 1e-6 (7.0e-7, libm); every case bit for bit with Vital's recorded table | 12 dB low, band and high passes and the 24 dB lowpass match the bilinear SVF prototype within 1e-4 of the complex response | `tests/filters/svf_filter.test.ts` |
| sallen_key_filter | 2 of 3 cases bit for bit; modulation within 4e-7 (2.7e-7, libm); bit for bit with the recorded table | the 12 dB lowpass is the linearized Sallen-Key pair within 1e-5, the 24 dB one within 1e-4 | `tests/filters/sallen_key_filter.test.ts` |
| ladder_filter | 2 of 3 cases bit for bit; modulation within 3e-7 (1.7e-7, libm); bit for bit with the recorded table | the 12 and 24 dB lowpasses are the linearized ladder within 1e-4 | `tests/filters/ladder_filter.test.ts` |
| diode_filter | 2 of 3 cases bit for bit; modulation within 1e-7 (3.3e-8, libm); bit for bit with the recorded table | 24 dB per octave within 1 dB from 2 to 4 kHz at a 500 Hz cutoff; style 0 at blend 2 adds a 12 dB highpass at half the cutoff | `tests/filters/diode_filter.test.ts` |
| dirty_filter | 2 of 3 cases bit for bit; modulation within 3e-6 (1.7e-6, libm, amplified by the saturating loop); bit for bit with the recorded table | the 12 and 24 dB lowpasses fall 12 and 24 dB per octave within 1 dB from 2 to 4 kHz | `tests/filters/dirty_filter.test.ts` |
| formant_filter | style1 bit for bit; vowels within 1e-6 (4.5e-7, libm), spread within 3e-7 (1.1e-7, libm); bit for bit with the recorded table | the peaks of vowels A and I within 3% of their table frequencies; spread 1 gives one peak within 0.5% of 831 Hz | `tests/filters/formant_filter.test.ts` |
| comb_filter | 7 of 9 cases bit for bit; two band-spread cases within 5e-7 (2.8e-7, libm) | tones from 500 Hz to 2 kHz follow the loop's transfer function within 0.05 dB | `tests/filters/comb_filter.test.ts` |
| phaser_filter | noise and sweep bit for bit; impulse within 1e-18 (1.1e-19, flush) | the notches of all three taps at the frequencies the stage phase predicts, below -100 dB (measured 120 to 137 dB deep); peaks at 0 dB within 0.01 dB | `tests/filters/phaser_filter.test.ts` |
| linkwitz_riley_filter | sweep and noise bit for bit; two impulses within 1e-18 (2.4e-19, flush) | each band is the squared Butterworth biquad and the bands sum to an allpass, within 2e-5 at 1 and 2.5 kHz and 2e-3 at 120 Hz | `tests/filters/linkwitz_riley_filter.test.ts` |
| iir_halfband_decimator | 3 of 4 cases bit for bit; impulse within 1e-20 (4.9e-21, flush) | the polyphase formula in double within 1e-6; tones from 1 to 14 kHz at the filter's response within 0.01 dB, or below -100 dB | `tests/filters/iir_halfband_decimator.test.ts` |
| fir_halfband_decimator | 3 cases, bit for bit | the FIR sum in double within 1e-6; tones from 100 Hz to 11 kHz at the coefficients' response within 0.01 dB, from 14 kHz below -100 dB | `tests/filters/fir_halfband_decimator.test.ts` |
| decimator | 4 cases, bit for bit (the core's decimated samples) | by 2 they equal the sharp half-band decimator's; by 4 the response is the product of both stages' within 0.01 dB, or below -100 dB; the output keeps every image of a tone 90 dB below it | `tests/filters/decimator.test.ts` |
| upsampler | none: it interpolates where Vital repeats | the output depends only on every F-th input sample; a tone comes out within 0.01 dB with every image 90 dB below it; after a decimator a tone above the decimated band stays 90 dB down | `tests/filters/upsampler.test.ts` |

The shared tests in `tests/runtime.test.ts` also hold for every module here: the spec matches the Wasm module, values beyond a range render as the range limit, and any split into process calls gives the same samples.

## Shared decisions

### Cutoffs in Hz on Vital's notes

Vital's filters take their cutoff as a MIDI note and compute Hz = 8.1757989156 × 2^(note / 12). svf_filter, sallen_key_filter, ladder_filter, diode_filter and dirty_filter take the Hz value itself and read Vital's coefficient at the ratio Hz / sample rate, so the user sets a frequency rather than a note. VERIFIED (each of those headers): a Hz value that Vital computes from a note gives Vital's frequency ratio bit for bit. comb_filter also takes Hz and converts it with Vital's `frequencyToMidiNote`. phaser_filter and formant_filter keep Vital's MIDI notes; formant_filter's vowel tables are notes.

### The coefficient table

Vital reads a one-pole gain from a table of 2,052 values with Catmull-Rom interpolation instead of calling `tan` per block, and fills that table once at startup with libm's `tanf`. The ports read the same table the same way ([filter_state.h](../lib/filter_state.h), [lookup_table.h](../lib/lookup_table.h)), so they compute Vital's coefficients. The Wasm build fills the table with musl's `tanf`. VERIFIED (`tests/lib/helpers.test.ts`, `tests/filters/svf_filter.test.ts`): 258 of the 2,052 entries of the shared table and 188 of svf_filter's own table differ from the oracle's by 1 ULP. A test build with `-DDAP_TEST_TABLE` loads the table Vital recorded, and with it every recorded case of svf_filter, sallen_key_filter, ladder_filter, diode_filter, dirty_filter and formant_filter matches bit for bit; that isolates libm as the only cause of their tolerances.

The lookup evaluates its function at 2048 / 2047 times the requested ratio. VERIFIED (svf_filter.h, phaser_filter.h): svf_filter matches its prototype once its cutoff is taken 0.85 cent sharp, and phaser_filter's notches sit 0.85 cent above the cutoff's. onepole_filter reads no table: it computes the exact bilinear coefficient instead of Vital's warped one. VERIFIED (`tests/filters/onepole_filter.test.ts`): Vital's coefficient puts the -3 dB point 88 cents low at 10 kHz and 378 cents low at 20 kHz, where this module's lies within 0.001 cents of the cutoff.

### Control rate

Vital spreads a parameter change across each `process()` call. The ports apply changes every 64 samples counted from the stream start, and within that block they glide resonance, drive, output gain and the blend weights linearly as Vital does, behind a two-stage glide of resonance, drive, blend and gain (10 ms, the blend 20 ms) stepped once per block, which removes the click that Vital's glide alone makes on a jump (c/lib/vital_filter.h; VERIFIED 2026-12-06: the worst jump score fell from 14.3 to 1.75), and the cutoff glides from the boundary as Vital's FilterModule smooths it (a 5 Hz one-pole in MIDI notes, the coefficient per sample; [c/lib/vital_filter.h](../lib/vital_filter.h)). VERIFIED (2026-12-06, q-filters unit): Vital's models fed through its SmoothValue equal the ports within 7.2e-6. The six model filters with a drive (svf, sallen_key, ladder, diode, dirty, phaser) run at `oversampling` 1x, 2x (the default, Vital's own: `sound_engine.cpp:219-220`) or 4x between the IIR halfbands of c/lib/halfband.h, which add 3.114 or 4.356 samples of delay; their glides span the same audio time at every factor, and 1x renders bit for bit as before. At 1x Vital's ladder is unstable above about 10 kHz (a pole outside the unit circle), the port with it; 2x removes it (ladder_filter.h). [svf_filter.h](svf_filter.h) describes the scheme; the other model filters refer to it. Exceptions:

- onepole_filter, trapezoidal_svf and dc_filter take no part in it: their parameters, where they have any, act on the next sample; onepole_filter and trapezoidal_svf glide cutoff (and q and gain) over 10 ms through c/lib/smooth.h. linkwitz_riley_filter keeps the 64-sample boundary and glides its cutoff from there in two stages over 10 ms; the multiband compressor's crossovers do not use that glide (its test renders a stepped build).
- formant_filter applies a change one block late, and a new instance runs its first block with every setting 0, because Vital's router runs the four SVFs before the operators that compute their settings. VERIFIED (`tests/filters/formant_filter.test.ts`): with that lag the port equals Vital's recordings, and a change lands one block after its boundary. x, y and transpose glide as Vital's FormantModule smooths them (a 5 Hz one-pole per sample), one block late with the rest; resonance and spread take the two-stage glide of the model filters. VERIFIED (`tests/filters/formant_filter.test.ts`): a transpose jump follows a double-precision model of that one-pole within 2.8e-5 of the peak.
- comb_filter glides from the boundary in two stages: its cutoff over Vital's 31.8 ms with the period read per sample (Vital's `midi_cutoff_buffer`), resonance, blend and transpose over 10 ms; in the band-spread styles the filter gain follows a gliding blend per sample. Why two stages for the cutoff where Vital has a one-pole: with the one-pole, cutoff jumps in the flange styles scored up to 6.24, with two stages at most 1.32 (VERIFIED 2026-12-06, c/filters/comb_filter.h).

### Rate changers at one rate

The engine runs every module at one rate, with one output frame per input frame. The two half-band decimators hold each decimated sample y[m] for 2 frames, starting on the frame that completes its pair. decimator and upsampler interpolate instead, through the IIR half-band cascade of `c/lib/halfband.h`: decimator brings y[m] back to the input rate over the F = 2^oversampling frames from the one that completes its group, and upsampler interpolates F samples from every F-th input sample. A hold is a zero-order hold, whose images fall off only as sin(x) / x. VERIFIED (2026-12-07, decimator.h and upsampler.h): with the hold, the decimator's output at 4x and 8x carried -14.9 and -8.9 dB of energy off a tone's harmonics, heard as aliasing; with interpolation it carries about -90 dB. A distortion between the repeating upsampler and the decimator gained almost nothing from oversampling (-40.7 against -39.1 dB at 48 kHz); with interpolation, oversampling gives -53.6, -66.0 and -78.1 dB at 2x, 4x and 8x. Zero-stuffing would keep y[m] on its frame but divide the level by F and leave the images at full level; F output frames per input frame would need another engine contract. Glue code that runs cores at two rates reads `dap_decimator.y` or calls `dap_iir_halfband_decimate` or `dap_fir_halfband_decimate` directly, one pair in and one sample out.

decimator chains the stages of iir_halfband_decimator. Every stage but the last uses the order-9 filter, and the last, which sets the transition band at the output rate, uses the order-25 one:

```mermaid
flowchart LR
  X["input<br/>8 frames per output sample"] --> S1["half-band stage<br/>order 9"]
  S1 --> S2["half-band stage<br/>order 9"]
  S2 --> S3["half-band stage<br/>order 25"]
  S3 --> Y["y[m]<br/>held for 8 frames"]
```

### Flushing

Every recursive state passes through `dap_flush`, which zeroes magnitudes below 1e-20, because Wasm has no flush-to-zero mode (root [ARCH.md](../../ARCH.md#subnormal-numbers)). Vital does not flush, so a port leaves Vital's output only in a tail that has already decayed below 1e-20; the flush tolerances in the table above measure that.

## Modules that relate

- **trapezoidal_svf and svf_filter.** Both are trapezoidal state-variable filters. trapezoidal_svf computes exact coefficients in double, offers the eight RBJ cookbook responses with Q and gain in dB, and acts on every sample. svf_filter keeps Vital's arithmetic, coefficient table, pass blend, drive and hard-tanh output stage, so it sounds like Vital and can be tested against it sample for sample. The human chose on 2026-12-04 to keep this library's SVF next to Vital's under a distinct name (`plans/2026-12-04_14-54_vital-port.md`).
- **svf_filter and formant_filter.** svf_filter.h exports `dap_digital_svf`, one Vital SVF voice driven block by block; formant_filter runs four of them as bandpasses.
- **onepole_filter and dc_filter.** dc_filter has no parameter: its corner sits at about 0.16 Hz at every sample rate, so it can stay in a signal path. onepole_filter has a cutoff to set; a highpass at 5 to 20 Hz also blocks DC.
- **The three decimators.** iir_halfband_decimator costs 5 or 13 multiplies per output sample and is not linear-phase. fir_halfband_decimator costs 32, is linear-phase with 15.5 input samples of delay, and does not keep unity gain: VERIFIED (`tests/filters/fir_halfband_decimator.test.ts`) its response is -1.30 dB at DC. Vital's sound engines use the IIR one, and decimator chains it for factors up to 8.
- **upsampler and decimator.** Vital's effects engine upsamples by repetition, runs its effects at the higher rate and decimates at the end, where the half-band stages remove the images the repetition leaves. Here the upsampler interpolates, so the effects see no images either.
- **linkwitz_riley_filter and the compressor.** The compressor ([effects](../effects/ARCH.md)) splits its bands with Linkwitz-Riley crossovers at 120 and 2500 Hz, so the bands add back to an allpass.
- **phaser_filter and the phaser.** The phaser effect runs phaser_filter in its clean mode with a cutoff per sample from its LFO.

## Vital's behavior kept, and deviations

The ports keep Vital's numbers, quirks included, because the recordings contain them; the flushing above applies to all of them. VERIFIED (the headers named in the table, with the tests and probes they cite):

| Module | Kept from Vital | Deviation |
|---|---|---|
| [comb_filter](comb_filter.h) | the loop is one sample longer than the period, so the first peak sits 18 cents below a 1 kHz cutoff; the period is capped at 32,760 samples, so below 1.5 Hz at 48 kHz the comb stops following the cutoff | a reset clears the whole delay line and both one-pole filters at its own sample; Vital clears the newest max_period + 1 samples at the next block, so a longer period after its reset reads older input (recording `reset_period`: up to 0.96 on silence); resonance, blend and transpose glide over 10 ms and the cutoff over 31.8 ms in two stages (Vital: a one-pole cutoff, unsmoothed others), the band-spread gain per sample while the blend glides |
| [upsampler](upsampler.h) | interpolates through IIR half-bands where Vital repeats each sample; Vital has no state | a reset clears the interpolators and the samples waiting between group starts |
| [decimator](decimator.h) | interpolates each decimated sample back to the input rate where the port held it; Vital's decimated samples stay bit for bit in the core | a reset also clears the interpolators |
| [dirty_filter](dirty_filter.h) | the dual style's drive multiplier does not glide; the unresonant front stages run without feedback | resonance, drive and blend reach Vital's per-call glides through the two-stage glide of svf_filter's row |
| [diode_filter](diode_filter.h) | the 20 Hz feedback highpass and its coefficients | a reset also clears the feedback highpass, which holds past input; Vital leaves it, and keeps sounding on silence after a reset (recording `reset_silence`: up to 8.4e-3); resonance and drive reach Vital's per-call glides through the two-stage glide of svf_filter's row |
| [formant_filter](formant_filter.h) | the one-block lag and a first block with every setting 0 | a style change glides to the new vowels, where Vital switches between two instances and clears the new one; resonance and spread reach Vital's per-call glides through the two-stage glide |
| [linkwitz_riley_filter](linkwitz_riley_filter.h) | Vital's float32 direct form, which loses accuracy at low cutoffs (0.01 dB at 120 Hz) | the cutoff is a parameter; Vital fixes it at construction |
| [onepole_filter](onepole_filter.h) | Vital's one-pole stage, operation for operation | the exact bilinear coefficient; no saturation curve |
| [svf_filter](svf_filter.h) | Vital's table, glides and hard tanh | the shelving style's display cutoff, which Vital's audio path never reads, is left out; resonance, drive, blend and gain reach Vital's per-call glide through a 10 ms two-stage glide (the blend 20 ms), so a change takes 46 ms (92 ms) where Vital takes one block |
| [sallen_key_filter](sallen_key_filter.h), [ladder_filter](ladder_filter.h), [phaser_filter](phaser_filter.h) | Vital's per-call glides | the same two-stage glide in front of Vital's per-call glides (svf_filter's row) |
| [fir_halfband_decimator](fir_halfband_decimator.h) | Vital's coefficients, -1.30 dB at DC | none |
