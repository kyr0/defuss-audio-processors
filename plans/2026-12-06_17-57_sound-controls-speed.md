# Sound, controls and speed: what the modules still lack

Asked 2026-12-06: is there room left for optimization, for example a cleaner clipper? The axes the human named are
audio quality, missing parameters and inputs, controls the cards lack, and performance. This plan measures each axis
across the 60 processors, proposes changes ranked by what a listener hears, and stops for review. Nothing here is
built yet.

Method. Probes ran outside the repository against the current build (HEAD 49b07fc), through each module's `render()`:

- Aliasing: a bin-exact sine (5000.2 Hz or 999.8 Hz, amplitude 0.5, 48 kHz) and a 65,536-point Blackman-Harris
  spectrum. The figure is the power outside the harmonics (8 bins around each) over the fundamental's power.
- Click score: a 220 Hz sine at 0.5 with one parameter jumping from its default to 25% or 75% of its range at frame
  24,000. The score is the largest second difference in the 64 samples after the jump over the largest one while
  steady, before or after. Below 3 the change is smooth; a step in gain or cutoff scores in the tens to thousands.
  The score misses steps in waveshapers, whose steady clipped output already has large second differences.
- The stereo imager's card was played in Chromium through the docs page at 127.0.0.1:8484.

## 1. Clicks when a parameter changes

VERIFIED: 54 of the 214 continuous parameters the probe changed scored above 3, so a change steps the output. Turning such a knob
on a live card steps it at each move, which is heard as zipper noise. All 54, by module, the highest score first
(jumps from the default to 25% or 75% of the range, as under Method):

| Module | Parameter (score) |
| --- | --- |
| delay_line | `time` (1,979.9) |
| delay | `frequency` (1,876.4) |
| ladder_filter | `cutoff` (1,427.7), `blend` (20.2), `drive` (11.2) |
| multiband_compressor | `highCrossover` (1,348.1), `lowLowerThreshold` (1,185.8), `bandLowerThreshold` (1,030.1), `lowCrossover` (720.7), `bandUpperThreshold` (574.5), `bandUpperRatio` (126.7), `bandGain` (9.6), `lowGain` (8.5) |
| sallen_key_filter | `cutoff` (1,062.3), `blend` (25.7), `drive` (13.1) |
| dirty_filter | `cutoff` (1,043.4), `blend` (6.0) |
| svf_filter | `cutoff` (971.8), `blend` (25.5), `gain` (6.9) |
| linkwitz_riley_filter | `cutoff` (781.7) |
| frequency_shifter | `feedback` (701.3), `mix` (303.9) |
| vocoder | `gain` (425.3), `lowFrequency` (274.5), `flatten` (220.7), `q` (210.5), `mix` (141.9), `highFrequency` (7.1) |
| trapezoidal_svf | `cutoff` (253), `q` (6.2) |
| onepole_filter | `cutoff` (145.1) |
| phaser_filter | `cutoff` (140.4) |
| diode_filter | `cutoff` (119.8), `drive` (5.3) |
| plate | `mix` (97.6) |
| dynamic_eq | `gain` (61.2) |
| adaa_saturate | `output` (48.3), `mix` (5.2) |
| reverb | `size` (31.3), `chorusAmount` (4.7) |
| sidechain_compressor | `makeup` (30.3), `mix` (16.5) |
| transient_shaper | `output` (26.0) |
| distortion | `drive` (13.2) |
| phaser | `center` (12.6), `blend` (8.9), `phaseOffset` (5.3), `mix` (3.9) |
| equalizer | `bandGain` (7.3), `lowGain` (6.1) |
| stereo_imager | `monoBelow` (4.5) |
| comb_filter | `resonance` (3.0, above 3 before rounding) |

The clipper, exciter, parametric_eq, limiter, gate and pitch_shifter parameters scored below 3; for the clipper's and exciter's drive that holds only within the limit stated under Method. VERIFIED: Vital
smooths a filter's cutoff before the filter sees it. `vendor/vital/src/synthesis/modules/filter_module.cpp:66`
creates the cutoff, in MIDI notes, as an audio-rate `SmoothValue`, a one-pole toward the target with decay
exp(-2 pi 5 Hz / fs) per sample (`utilities/smooth_value.cpp:34`). Resonance, drive and blend are not smoothed
there; the filters glide them linearly over each processing call, as the ports already do. The ports test the
filter cores against Vital's oracle, which feeds the cores directly, so they never carried that smoother.

Proposal P1: a shared per-sample smoother in `c/lib/smooth.h`, a one-pole of about 10 ms toward each target. It runs
in the log domain for frequencies and times and in the linear domain for gains and mixes, and it snaps to the target
within a tolerance, so a parameter that never changes renders bit for bit as now. Each listed module gets it. A delay
time glides at tape speed instead of jumping.

Proof: a generic test in `tests/` that renders every processor's every continuous parameter as the probe does and
requires a score below 3. It fails on the current build for the 54 parameters and passes after for 47 of them, and it
keeps new modules smooth. The other 7 are the Vital filters' `blend` (ladder, sallen_key, svf, dirty) and `drive`
(ladder, sallen_key, diode): Vital glides them linearly over each processing call and does not smooth them before
(`filter_module.cpp:67-69` creates them without `smooth_value`), and decision 2 keeps that. The test lists them as
exceptions with that reason and still bounds each one by its score here (5.3 to 25.7), so a change that makes them
worse fails. Each touched module also keeps a test that its defaults render as the previous build does.

## 2. Aliasing of the waveshapers

VERIFIED (probe, 5000.2 Hz / 999.8 Hz, dB):

| Module and setting | Aliasing |
| --- | --- |
| clipper, drive 18, 4x | -70.5 / -91.3 |
| clipper, drive 18, 4x, safety on | -22.7 / -44.8 |
| clipper, docs preset (drive 12, knee 0.3), safety on | -26.7 / -75.5 |
| clipper, drive 18, 1x | -15.0 / -41.1 |
| exciter, defaults | -59.9 / -150.0 |
| exciter, docs preset (1.5 kHz, drive 24, amount 1) | -35.1 / -98.1 |
| adaa_saturate, drive 18, shapes 0, 1, 2 | -23.4, -20.6, -19.4 / -89.8, -49.1, -53.6 |
| adaa_saturate, docs preset (drive 6) | -50.8 / -151.4 |
| distortion, drive 18, soft clip, hard clip | -17.9, -15.0 / -76.0, -41.1 |
| distortion, docs preset (drive 12) | -28.2 / -93.6 |
| ladder_filter, cutoff 18 kHz, drive 18 / drive 0 | -3.2 / -4.4; -21.3 / -63.5 |
| dirty, diode, svf, sallen_key filter, cutoff 18 kHz, drive 18 | -21.0, -20.1, -17.4, -31.4 / -47.2, -70.7, -52.1, -105.3 |

The distortion's folds, bit crush and downsample alias above 0 dB at drive 18. They are those types' sound and stay
as they are.

UNKNOWN: why the ladder filter at drive 18 puts as much power outside the harmonics at 1 kHz as at 5 kHz. Aliasing
alone would fall with the frequency, so it may self-oscillate or turn chaotic. Probe: its spectrum at drive 18 for
cutoffs from 1 to 18 kHz.

VERIFIED: Vital's own `oversampling` setting defaults to index 1 of 0 to 3
(`vendor/vital/src/common/synth_parameters.cpp:339`), and the engine runs at `1 << oversampling` times the rate
(`vendor/vital/src/synthesis/synth_engine/sound_engine.cpp:219-220`): 2x by default. The ports run Vital's filters
and distortion at 1x.

Proposals:

- P2a The clipper's `safety`. The clamp after decimation brings back the aliasing that oversampling removed (-22.7 dB
  at 5 kHz). Replace it with a smooth peak limiter after decimation: a short lookahead of about 1 ms and a gain that
  moves smoothly. The gain is then a slow modulation instead of a corner at every peak. Proof: no sample above the
  ceiling (the existing test) and aliasing with safety on within 6 dB of safety off at 5 kHz. Cost: the lookahead
  adds latency with safety on only.
- P2b A cleaner clipper. Second-order ADAA at the oversampled rate (Bilbao, Esqueda, Parker, Välimäki 2017).
  HYPOTHESIS: it lowers the 5 kHz figure by 10 dB or more at each factor, so 2x then sounds like 4x does now.
  Falsifier: the probe at 2x and 4x. The curve is piecewise polynomial, so its second antiderivative stays exact
  per piece.
- P2c adaa_saturate: an `oversampling` parameter (1x, 2x, 4x) through `c/lib/halfband.h`, as the clipper has, with
  1x as the default so that existing renders stay bit for bit.
- P2d exciter: 2x oversampling of the wet path only, which keeps the dry path untouched. Its docs preset aliases at
  -35.1 dB at 5 kHz.
- P2e Vital filters and distortion: an `oversampling` parameter. 2x as the default is closer to Vital, and 1x keeps
  every current render. Decision 2 below.

## 3. Missing parameters and inputs

What a trance or EDM producer reaches for and the module lacks. Priority A: a common use is impossible without it.
Priority B: a common use is awkward without it.

| Module | Missing | Why | Priority |
| --- | --- | --- | --- |
| dynamic_eq | a key input (2 more inputs, as sidechain_compressor) | carving a bass's band only while the kick plays, a common EDM mixing move | A |
| sidechain_compressor | `lookahead` (0 to 10 ms) | ducks a kick's first cycle; without lookahead any attack lets the onset through | A |
| clipper | `output` (dB), `mix`, `delta` (hear what the clip removes) | gain staging after a clipper, parallel clipping, setting the drive by ear | A |
| stutter | `pitch` per repeat (semitones), `reverse` | the rising stutter of a build-up | B |
| tape_stop | times in beats (a page conversion from a tempo) | stops land on the bar | B |
| exciter | `listen` (the added harmonics alone), `tone` (a lowpass on them) | setting the band and drive by ear; taming fizz | B |
| parametric_eq | stereo, mid or side per band | mid/side EQ in mastering | B |
| stereo_imager | width per band (three bands) | wide highs with a narrow low-mid, the usual master imaging | B |
| pitch_shifter | `formantShift` in semitones, beyond on and off | vocal character changes | B |
| all tempo-synced cards | one page-wide tempo | step_gate, stutter, delay and the LFOs each keep their own | B |

A module the library still lacks for EDM: a volume shaper, a drawn curve repeated per beat or bar on the audio (the
duck of a kick without a key input). step_gate gives steps with attack and release, not a drawn curve. A shape
editor exists on the site (the LFO's custom points).

Each new parameter follows the card plan's M4 contract (`plans/2026-12-05_22-48_card-ux.md`). Its default renders
bit for bit what the build before renders, and a test pins its effect.

## 4. The cards

VERIFIED (Chromium, the imager card on keys with its preset width 1.8 and monoBelow 150, live): mid and side are 1.4
dB apart with match loudness on (-23.9 and -25.3 dB) and 3.3 dB apart with it off. The side's share of power below
about 150 Hz is 5.4 dB lower than the mid's. The control works, but the two sound alike. Three causes, all measured:

- keys.wav is a wide recording: L/R correlation 0.55, side 5.3 dB below mid. Its side carries the same notes as its
  mid.
- Width 1.8 raises the side by 5.1 dB, to the mid's level.
- Match loudness removes most of the remaining level difference.

Proposals:

- P4a The imager card plays a recording whose mid and side differ, for example the voice in the center and the
  plucks spread wide. Then mid is the voice and side the plucks.
- P4b Match loudness stays on but skips the imager's mid and side outputs, which are monitoring modes whose level
  difference is the point. Decision 1 below.
- P4c A page-wide tempo (section 3).
- P1 also fixes the zipper of turning knobs on live cards.

The other session handed `site/` to this plan on 2026-12-06 and asks for a message before the card work starts.

## 5. Speed

VERIFIED (README speed table, Apple M5 Max): the slowest processor, pitch_shifter, takes 37.9 ns per sample in Node.
That is about 550 times faster than realtime, the others faster still. The next slowest are phaser_filter 26.4,
phaser 25.6, reverb 24.6, multiband_compressor 23.6 and chorus 21.8. Speed is the axis with the least to gain. What
remains is per-sample libm calls: `exp` and `log` took about 90% of the exciter's time until the 2026-12-05 A/B
replaced them with the module's own polynomials (`.vae/MEMORY.md`, "per-sample libm").

P5: a probe lists the modules that call `expf`, `logf`, `powf`, `sinf` or `tanhf` inside their per-sample loops,
then A/B with `scripts/ab.mjs` on the ones that do. Only changes that win in both Node and Bun are kept.

P1 and P2 cost time. A smoother is a multiply-add per parameter per sample, and 2x oversampling roughly doubles a
waveshaper's cost. Each change states its measured cost in its header, as the transient shaper's smoother does.

## 6. The gate's own cost

VERIFIED from 114 archived gate runs (`var/log/vae/archive`): `make test` takes a median 38.5 s and `make coverage`
43.0 s. Both run the same 93 files in `./tests`, so every gate runs the suite twice. In 5 of the 114 pairs only one
run failed: two on trees whose test count changed between the runs, three with equal counts (a drum-machine test of
parallel agreement and two SIMD equality tests in the plain run, the vocoder's tests during its rewrite in the
coverage run). HYPOTHESIS: the tree changed under these runs or the tests are flaky; nothing ties a failure to
instrumentation. VERIFIED: the docs e2e takes a median 165 s, p90 227 s. 72 s of that are fixed waits: 300 ms after
each of 89 offline runs and 600 ms after each of 76 live runs. Any code edit reruns the e2e, because
`CONFIG["e2e_paths"]` is empty.

| Change | Saving per gate | Assurance lost | Cheapest falsifier |
| --- | --- | --- | --- |
| G1 run the suite once, under coverage (`test_command` builds only, or a plugin option that counts the coverage run as the test run) | about 38 s | failures that appear only without instrumentation; HYPOTHESIS none, see above | inject a failing assertion: the coverage check must fail |
| G2 `e2e_paths` over every e2e input (`src/*`, `c/*`, `wasm/*`, `site/*`, `e2e/*`, `input/*`, `docs/*`, `scripts/build-docs.ts`, `scripts/serve-docs.ts`) | 165 s on gates where only tests, plans or other scripts changed | none if the globs cover the read set | edit a file in each glob: the gate must rerun e2e |
| G3 wait for a condition instead of the fixed 300 and 600 ms | up to 72 s | errors that surface later than the condition: UNKNOWN | rerun each of the 165 runs 10 times |

G1 needs care: a gate line reading `tests.unit` over a build-only command misleads its reader. The plugin option is
the cleaner form.

## Decisions (2026-12-06: the human took the recommendations)

1. Match loudness stays on by default on every card; it skips the stereo imager's mid and side outputs, which are
   monitoring modes whose level is the information (P4b), and the imager card plays a source with distinct mid and
   side (P4a).
2. The Vital filters with drive and the distortion get `oversampling` with 2x as the default, as in Vital. Their
   tests against Vital's oracle set 1x, the rate the oracle records at. The Vital filters also get Vital's cutoff
   smoother (5 Hz one-pole in MIDI notes); resonance, drive and blend keep Vital's per-call glides.
3. Every row of section 3, the volume shaper included.
4. G2 only. G1 belongs in the plugin, not in this repository's verifier policy: a `tests.unit` line over a
   build-only command would mislead. G3 stays out while what the fixed waits catch is UNKNOWN.

## Units

The card work (controls for new parameters, P4, the page-wide tempo, tape_stop's beats, the volume shaper's card)
is this plan's: the other session handed `site/` over on 2026-12-06 and asks for a message before the work starts. The units below touch only their modules' `c/`, `wasm/`,
`src/` and `tests/` files, each in its own worktree under `../defuss-audio-processors.wt/`. Shared files
(`package.json`, `README.md`, `c/*/ARCH.md`, the generic click test) are merged in main.

| Unit | Modules | Items |
| --- | --- | --- |
| q-filters | svf, ladder, sallen_key, dirty, diode, phaser, comb, onepole, linkwitz_riley filters; trapezoidal_svf | Vital's cutoff smoother on the ports, the shared smoother on trapezoidal_svf; `oversampling` (2x default) on the filters with drive; the ladder's drive-18 spectrum |
| q-vitalfx | delay, delay_line, distortion, phaser, reverb, plate, equalizer, multiband_compressor | smoothing of the flagged parameters; distortion `oversampling` (2x default) |
| q-dynamics | sidechain_compressor, dynamic_eq, transient_shaper | smoothing; sidechain `lookahead`; dynamic_eq key input |
| q-tone | clipper, exciter, adaa_saturate | smooth-limiter safety, second-order ADAA, `output`, `mix`, `delta`; exciter 2x wet path, `listen`, `tone`; adaa_saturate `oversampling` (1x default) and smoothing |
| q-stereo | stereo_imager, parametric_eq | `monoBelow` smoothing, width per band (three bands); stereo, mid or side per EQ band |
| q-pitch | frequency_shifter, vocoder, pitch_shifter, stutter | smoothing; pitch_shifter `formantShift`; stutter `pitch` and `reverse` |
| q-shaper | volume_shaper (new) | a drawn curve repeated per beat or bar on the audio |

## Milestones

Each milestone is one commit through the gate; reverting it undoes it.

- [x] M0 `c/lib/smooth.h` and its test in main, before the units branch. Done in 5c848f2.
- [x] M1 P1 smoothing and the generic click test. Proof: the test fails on 49b07fc for the 54 parameters and passes
  after for 47, with the 7 Vital per-call glides of P1 bounded by their current scores; the defaults render bit for
  bit. Done: `tests/clicks.test.ts` covers every continuous parameter of every effect and filter (259 checks). It
  bounds the Vital per-call glides, the two integer counts, and five scores that the plan's probe missed: clipper and
  adaa_saturate `drive`, chorus `wet` and `modDepth`, limiter `ceiling`. VERIFIED: the builds from before the plan
  score the same five, so they are open work, not regressions. Each unit's tests check bit identity for constant
  settings.
- [x] M2 P2a and P2b, the clipper (451d091; P2b measured and dropped, the numbers in `c/effects/clipper.h`). Proof: the aliasing figures above improve as stated, and no sample exceeds the
  ceiling with safety on.
- [x] M3 P2c to P2e, oversampling where approved (451d091, 73aeaf7, 91dc90e). Proof: the probe's figures per module and the measured cost.
- [x] M4 Section 3, the approved rows (c015848, a91fc15, 451d091). Proof: the M4 contract of the card plan.
- [x] M5 P4 and the card work (6058282), after a message to the other session. Proof: the Chromium probe, with mid and side at least 6 dB apart or
  plainly different in spectrum.
- [x] M6 P5, the libm probe and A/B: done as M2 of plans/2026-12-06_22-30_clicks-everywhere.md (pitch_shifter's
  atan2 adopted; dynamics' log2 and adaa_saturate's exp kept on libm, with the measurements there).
- [x] M7 G1 to G3, the approved ones (G2, 6058282). Proof: each falsifier in section 6.
