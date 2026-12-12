# Episodes

<!-- Newest last. The gate appends FAIL|DONE|FINDING; past 100 entries it trims only its own oldest DONE|FAIL|learned
FINDING (git keeps them). Leads (LESSON, FINDING learn=none) stay until wrap settles them; doctor fails above 30.
Agents append `<UTC ISO> s=<session> LESSON <VAE-DIALECT>` only for a falsified HYPOTHESIS, a dead end, or a root cause.
Session start injects the 3 newest open entries: LESSON, FINDING learn=none, FAIL without a later DONE.
Wrap: EVERY lead becomes a test | .vae/VERIFY.py rule | one MEMORY line with BC, then delete; OR delete BC evidence. -->

2026-12-04T12:27:35Z s=afb39ba7 FINDING src/worklet.ts:DspProcessor.process learn=none: real-time safety bound; no browser fault-injection test of a stalled audio thread
2026-12-04T12:27:35Z s=afb39ba7 FINDING c/plate.h:dap_plate_floats|dap_plate_init learn=none: no sample rate found where the two differed; the shared function removes the divergence structurally; tests/plate.test.ts renders 22.05 to 192 kHz
2026-12-04T12:27:35Z s=afb39ba7 FINDING Makefile:WASI_SDK learn=none: probe: cp .env.example .env && make wasm built
2026-12-04T12:27:35Z s=afb39ba7 FINDING ARCH.md learn=none: vae prose: 0 findings
2026-12-04T12:27:35Z s=afb39ba7 FINDING src/*.ts, wasm/*.c file headers learn=none: documentation only
2026-12-04T12:27:35Z s=afb39ba7 FINDING c/*.h, src/*.ts, wasm/*, e2e/*, scripts/* comments learn=none: documentation only
2026-12-04T13:29:34Z s=afb39ba7 FINDING tsconfig.json:exclude learn=none: structural: the consumer has its own tsc run in e2e; a fresh-clone CI run would catch a recurrence
2026-12-04T14:05:13Z s=b1183a63 FINDING c/pffft/pffft_priv_impl.h:348 passf8_ps learn=none: make wasm fails on any recurrence
2026-12-04T14:05:13Z s=b1183a63 FINDING ARCH.md:105 P09 learn=none: documentation only
2026-12-04T14:05:13Z s=b1183a63 FINDING README.md:70 P08 learn=none: documentation only
2026-12-04T14:05:13Z s=b1183a63 FINDING ARCH.md:124 B01 learn=none: gate prose check catches UNKNOWN on verified pages
2026-12-04T14:56:00Z s=b1183a63 FINDING plans/2026-12-04_14-54_vital-port.md:13 P03 learn=none: documentation only
2026-12-04T14:56:00Z s=b1183a63 FINDING plans/2026-12-04_14-54_vital-port.md:26 B04 learn=none: documentation only
2026-12-04T14:56:00Z s=b1183a63 FINDING plans/2026-12-04_14-54_vital-port.md:38 L03 learn=none: documentation only
2026-12-04T14:56:00Z s=b1183a63 FINDING plans/2026-12-04_14-54_vital-port.md:43 T06 learn=none: static prose check covers arrows
2026-12-04T15:38:22Z s=b1183a63 FINDING tests/vital.ts:expectFixture learn=none: helper contract documented in its doc comment; exercised by every module test
2026-12-04T15:38:22Z s=b1183a63 FINDING e2e/consumer/offline.mjs:pkg learn=none: make e2e fails on recurrence
2026-12-04T15:38:22Z s=b1183a63 FINDING tests/filters/dc_filter.test.ts:time constant learn=none: documented in c/filters/dc_filter.h
2026-12-04T15:38:22Z s=b1183a63 FINDING Makefile:VITAL_CPP learn=none: oracle build fails on recurrence
2026-12-04T15:38:22Z s=b1183a63 FINDING c/*/*.h, wasm/*/*.c, c/pffft/*, ARCH.md:104, THIRD_PARTY.txt:14, tests/dsp.ts:108 learn=none: a check for dangling path references in comments would need a parser for prose paths; one-off after a move
2026-12-04T15:38:22Z s=b1183a63 FINDING plans/2026-12-04_14-54_vital-port.md learn=none: documentation only
2026-12-04T16:10:32Z s=b1183a63 FINDING e2e/run.ts:runs check learn=none: make e2e exercises both branches on every run (two generators, eight processors)
2026-12-04T16:10:32Z s=b1183a63 FINDING e2e/consumer/offline.mjs:chosen.legato_filter learn=none: make e2e fails on recurrence
2026-12-04T16:10:32Z s=b1183a63 FINDING package.json:exports learn=none: the e2e discovers modules from these exports
2026-12-04T16:10:32Z s=b1183a63 FINDING tests/fixtures/filters/dc_filter/*.json:oracle.harness learn=none: provenance refresh only
2026-12-04T16:36:45Z s=b1183a63 FINDING Makefile:wasm/%.wasm learn=none: a stale build shows only when an included header changes semantically; a check would need to compare against a clean build each gate
2026-12-04T16:36:45Z s=b1183a63 FINDING vendor/vital/src/common/synth_parameters.cpp learn=none: vendor/vital/UPSTREAM.txt lists it
2026-12-04T16:36:45Z s=b1183a63 FINDING e2e/consumer/page.mjs:chosen.distortion,compressor learn=none: make e2e covers it
2026-12-04T16:36:45Z s=b1183a63 FINDING c/effects/distortion.h:header learn=none: requirement interpretation documented in the header
2026-12-04T16:36:45Z s=b1183a63 FINDING c/effects/compressor.h, c/effects/distortion.h, c/filters/linkwitz_riley_filter.h learn=none: covered by tests and the runtime contracts
2026-12-04T16:36:45Z s=b1183a63 FINDING c/effects/compressor.h:49, c/effects/distortion.h:29, c/filters/linkwitz_riley_filter.h:19 learn=none: the docs gate rejects files without the prefix, so a recurrence is caught there
2026-12-04T16:36:45Z s=b1183a63 FINDING tests/fixtures/**/*.json:oracle.harness learn=none: provenance refresh only
2026-12-04T16:41:00Z s=b1183a63 FINDING wt/producers staged changes learn=none: orchestrator merges staged worktree work through the main gate
2026-12-04T16:41:00Z s=b1183a63 FINDING src/live.ts:processorOptions, src/worklet.ts:constructor learn=none: bun run lint typechecks both sides
2026-12-04T16:41:00Z s=b1183a63 FINDING src/index.ts learn=none: e2e consumer typecheck passes
2026-12-04T16:41:00Z s=b1183a63 FINDING Makefile:VITAL_CPP learn=none: make oracle fails on recurrence
2026-12-04T16:41:00Z s=b1183a63 FINDING e2e/consumer/page.mjs, e2e/consumer/offline.mjs learn=none: make e2e covers it
2026-12-04T16:41:00Z s=b1183a63 FINDING src/live.ts:LiveOptions.sample learn=none: no browser measurement yet
2026-12-04T16:45:42Z s=b1183a63 FINDING wt/effects-b, wt/filters-a, wt/filters-b staged changes learn=none: orchestrator merges staged worktree work through the main gate
2026-12-04T16:45:42Z s=b1183a63 FINDING tests/filters/{svf,sallen_key,ladder,diode,dirty,formant}_filter.test.ts:runCase learn=none: duplication removed; later ports reuse the helper
2026-12-04T16:45:42Z s=b1183a63 FINDING ARCH.md:Quality, Filters learn=none: docs corrected
2026-12-04T16:45:42Z s=b1183a63 FINDING e2e/consumer/page.mjs:chosen.delay, e2e/consumer/offline.mjs:chosen.delay,reverb learn=none: make e2e covers it
2026-12-04T16:45:42Z s=b1183a63 FINDING c/filters/*.h, c/effects/{phaser,delay,reverb}.h learn=none: covered by tests/runtime.test.ts
2026-12-04T16:49:51Z s=b1183a63 FINDING c/vital/mt19937.h vs c/vital/random_generator.h learn=none: one owner per helper; the brief now says to check c/vital before adding
2026-12-04T16:49:51Z s=b1183a63 FINDING wt/modulators uncommitted work learn=none: orchestrator merges worktree work through the main gate
2026-12-04T16:49:51Z s=b1183a63 FINDING e2e/consumer/offline.mjs:chosen.envelope,trigger_random learn=none: make e2e covers it
2026-12-04T16:49:51Z s=b1183a63 FINDING c/modulators/*.h learn=none: covered by tests/runtime.test.ts
2026-12-04T16:49:51Z s=b1183a63 FINDING tests/modulators/records.ts learn=none: follow-up, not a defect
2026-12-04T16:49:51Z s=b1183a63 FINDING c/effects/{compressor,delay,phaser,reverb}.h, c/filters/{comb,phaser}_filter.h, c/modulators/{envelope,random_lfo,synth_lfo}.h, c/producers/sample_source.h, c/utilities/portamento_slope.h, tools/vital-oracle/cases/effects_dynamics.cpp learn=none: git grep 'not vendored' finds none; the range comparison is a follow-up
2026-12-04T16:52:11Z s=b1183a63 FINDING plans/2026-12-04_14-54_vital-port.md:83 B (evidence), P (precision) learn=none: counts in pages are now taken from the repo, not recalled
2026-12-04T17:16:00Z s=b1183a63 FINDING c/vital/memory.h:3, c/vital/filter_state.h:3, c/vital/one_pole.h:2 learn=none: comment facts; c/vital/ARCH.md's used-by column comes from the same grep
2026-12-04T17:16:00Z s=b1183a63 FINDING Makefile:oracle learn=none: make oracle fails visibly on recurrence; no rule needed
2026-12-04T17:16:00Z s=b1183a63 FINDING README.md:examples learn=none: examples checked by running them
2026-12-04T17:16:00Z s=b1183a63 FINDING ARCH.md:Ports from Vital; c/*/ARCH.md learn=none: page facts verified against repo and fixtures
2026-12-04T17:16:00Z s=b1183a63 FINDING README.md, c/*/ARCH.md vs c/effects/compressor.h and src/effects/distortion.ts learn=none: tracked for the ranges merge
2026-12-04T17:16:00Z s=b1183a63 FINDING c/vital/filter_state.h:11 learn=none: the docs gate rejects the form
2026-12-04T17:19:44Z s=b1183a63 FINDING src/*/*.ts specs and c/*/*.h clamps (28 ports) learn=none: headers now say VERIFIED with the entry names and conversion
2026-12-04T17:19:44Z s=b1183a63 FINDING c/effects/compressor.h, src/effects/distortion.ts learn=none: doc facts corrected
2026-12-04T17:19:44Z s=b1183a63 FINDING c/filters/phaser_filter.h learn=none: design reason documented
2026-12-04T17:19:44Z s=b1183a63 FINDING tests/{synth_lfo,random_lfo,sample_source,comb_filter,formant_filter,phaser_filter}.test.ts learn=none: tests assert recorded inputs, not defaults
2026-12-04T17:19:44Z s=b1183a63 FINDING tools/vital-oracle/cases/{modulators,producers,utilities}.cpp, e2e/consumer/page.mjs:102 learn=none: comments match the code
2026-12-04T17:19:44Z s=b1183a63 FINDING c/utilities/legato_filter.h learn=none: stays open
2026-12-04T17:19:44Z s=b1183a63 FINDING tools/vital-oracle/cases/utilities.cpp:6 learn=none: docs gate requires a claim per changed file
2026-12-04T17:44:25Z s=b1183a63 FINDING c/filters/ladder_filter.h, wasm/filters/ladder_filter.c learn=none: speed claim reproduced independently
2026-12-04T17:44:25Z s=b1183a63 FINDING c/vital/simd.h:48-49 learn=none: lane semantics checked by tests/vital/simd.test.ts
2026-12-04T17:44:25Z s=b1183a63 FINDING tests/vital/simd.test.ts:NaN handling learn=none: engine-defined NaN bits; memory line added
2026-12-04T17:44:25Z s=b1183a63 FINDING ARCH.md:Compiler decisions, c/vital/ARCH.md learn=none: docs follow code
2026-12-04T17:44:25Z s=b1183a63 FINDING scripts/ab.mjs learn=none: one measuring tool for M6
2026-12-04T18:03:04Z s=b1183a63 FINDING c/effects/compressor.h, wasm/effects/compressor.c learn=none: speed claim reproduced
2026-12-04T18:03:04Z s=b1183a63 FINDING c/filters/diode_filter.h:mono under JSC learn=none: trade-off accepted; cause open
2026-12-04T18:03:04Z s=b1183a63 FINDING tests/effects/compressor_simd.test.ts, tests/filters/models_simd.test.ts learn=none: bit-exactness guarded by tests
2026-12-04T18:03:04Z s=b1183a63 FINDING c/filters/{diode,dirty,sallen_key}_filter.h:_step split learn=none: one control path
2026-12-04T18:03:04Z s=b1183a63 FINDING c/vital/ARCH.md:simd.h row, .vae/MEMORY.md learn=none: docs and memory follow code
2026-12-04T18:08:30Z s=b1183a63 FINDING c/filters/phaser_filter.h, c/filters/formant_filter.h:catmull_weights, lookup_cubic learn=none: one owner per helper
2026-12-04T18:08:30Z s=b1183a63 FINDING c/filters/phaser_filter.h, c/filters/formant_filter.h learn=none: speed claims reproduced
2026-12-04T18:08:30Z s=b1183a63 FINDING c/filters/svf_filter.h:mono learn=none: trade-off accepted
2026-12-04T18:08:30Z s=b1183a63 FINDING c/filters/phaser_filter.h:mono learn=none: small regression accepted, documented
2026-12-04T18:08:30Z s=b1183a63 FINDING c/filters/formant_filter.h:230 learn=none: comment matches code
2026-12-04T18:08:30Z s=b1183a63 FINDING README.md:Measurements learn=none: page numbers come from the bench JSON
2026-12-04T18:08:30Z s=b1183a63 FINDING c/vital/ARCH.md, .vae/MEMORY.md, .vae/CLI_GIST.md learn=none: docs and memory follow code
2026-12-04T18:08:54Z s=b1183a63 FINDING plans/2026-12-04_14-54_vital-port.md:Status B (evidence), P (precision) learn=none: plan numbers come from the bench JSON and git log
2026-12-04T19:20:33Z s=b1183a63 FINDING c/vital/ -> c/lib/, dap_vital_* -> dap_lib_*, DAP_VITAL_* -> DAP_LIB_* learn=none: behavior-neutral rename proven by cmp
2026-12-04T19:20:33Z s=b1183a63 FINDING tests/lib/simd.c:ONE_POLE_TICK learn=none: renames must cover token pasting; grep for the bare token too
2026-12-04T19:20:33Z s=b1183a63 FINDING tests/fixtures/**/*.json learn=none: provenance fields only
2026-12-04T19:20:33Z s=b1183a63 FINDING c/lib/ARCH.md:1 learn=none: naming by purpose, origin in a column
2026-12-04T20:34:10Z s=b1183a63 FINDING tests/modulators/records.ts, tests/filters/comb_filter.test.ts:renderWithResets learn=none: duplicate machinery removed
2026-12-04T20:34:10Z s=b1183a63 FINDING ARCH.md:164, ARCH.md:Live processing, e2e/consumer/check.ts learn=none: docs and consumer types follow the API
2026-12-04T20:34:10Z s=b1183a63 FINDING src/worklet.ts:port.onmessage learn=none: live swap verified in Chromium
2026-12-04T20:34:10Z s=b1183a63 FINDING reset semantics of comb_filter, delay, formant_filter, phaser, reverb learn=none: open, tracked in the plan
2026-12-04T20:34:10Z s=b1183a63 FINDING src/live.ts:loadSample learn=none: open
2026-12-04T20:53:06Z s=b1183a63 FINDING c/effects/delay.h:dap_multi_delay learn=none: existing module unchanged, proven by cmp
2026-12-04T20:53:06Z s=b1183a63 FINDING tools/vital-oracle/cases/effects_composites.cpp learn=none: verification route documented
2026-12-04T20:53:06Z s=b1183a63 FINDING c/effects/{chorus,flanger,equalizer}.h:sample rate learn=none: deliberate deviation documented
2026-12-04T20:53:06Z s=b1183a63 FINDING ARCH.md, c/effects/ARCH.md, c/lib/ARCH.md, README.md learn=none: page facts counted from the repo
2026-12-04T20:53:06Z s=b1183a63 FINDING package.json, e2e/consumer/{page,offline}.mjs learn=none: e2e covers the new modules
2026-12-04T20:53:06Z s=b1183a63 FINDING c/effects/chorus.h:speed learn=none: tracked in the plan
2026-12-04T20:57:54Z s=b1183a63 FINDING wt/sources, wt/loudness staged changes learn=none: orchestrator merges staged worktree work through the main gate
2026-12-04T20:57:54Z s=b1183a63 FINDING e2e/consumer/offline.mjs:resampler check learn=none: test signal must be inside the passband
2026-12-04T20:57:54Z s=b1183a63 FINDING e2e/consumer/page.mjs:CAPACITY learn=none: e2e exercises the new modules for real
2026-12-04T20:57:54Z s=b1183a63 FINDING e2e/consumer/offline.mjs:loudness_meter, loudness_match learn=none: module-specific inputs
2026-12-04T20:57:54Z s=b1183a63 FINDING c/producers/noise.h:41, c/utilities/resampler.h:41, c/effects/gate.h:40,76 learn=none: prefix form; the docs gate rejects the old form
2026-12-04T20:57:54Z s=b1183a63 FINDING c/effects/limiter.h learn=none: open: a stricter true-peak detector
2026-12-04T20:57:54Z s=b1183a63 FINDING .vae/MEMORY.md learn=none: memory line
2026-12-04T21:17:07Z s=b1183a63 FINDING package.json:exports learn=none: orchestrator defect found by the docs agent, fixed
2026-12-04T21:17:07Z s=b1183a63 FINDING ARCH.md:75 learn=none: page fact follows the new run
2026-12-04T21:17:07Z s=b1183a63 FINDING c/effects/limiter.h:40, c/utilities/loudness_match.h:34 learn=none: claims attributed to their evidence
2026-12-04T21:17:07Z s=b1183a63 FINDING README.md, ARCH.md, c/{analysis,effects,utilities,producers,lib}/ARCH.md learn=none: pages cover the new modules
2026-12-04T21:17:07Z s=b1183a63 FINDING README.md:speed table learn=none: open
2026-12-04T21:23:00Z s=b1183a63 FINDING tests/runtime.test.ts:reset contract learn=none: contract for every processor, new ones included by discovery
2026-12-04T21:23:00Z s=b1183a63 FINDING c/filters/comb_filter.h:dap_comb_filter_reset learn=none: audio state cleared at the reset's sample
2026-12-04T21:23:00Z s=b1183a63 FINDING c/filters/diode_filter.h learn=none: deviation from Vital by the audio-state rule, recorded
2026-12-04T21:23:00Z s=b1183a63 FINDING c/filters/upsampler.h learn=none: port-only state cleared
2026-12-04T21:23:00Z s=b1183a63 FINDING tools/vital-oracle/cases/resets.cpp, tests/fixtures learn=none: provenance stays consistent
2026-12-04T21:23:00Z s=b1183a63 FINDING c/filters/comb_filter.h:38, c/filters/diode_filter.h:240 learn=none: prefix form
2026-12-04T21:23:00Z s=b1183a63 FINDING README.md:114, ARCH.md Resets, c/filters/ARCH.md learn=none: pages follow the new behavior
2026-12-04T21:23:00Z s=b1183a63 FINDING tools/vital-oracle/cases/resets.cpp:12 learn=none: claim added
2026-12-04T22:02:01Z s=b1183a63 FINDING c/effects/delay.h:dap_multi_delay4, c/effects/chorus.h learn=none: claim reproduced
2026-12-04T22:02:01Z s=b1183a63 FINDING c/lib/true_peak.h:dap_true_peak4_tick, c/effects/limiter.h learn=none: claim reproduced
2026-12-04T22:02:01Z s=b1183a63 FINDING tests/effects/delay_simd.test.ts, tests/modulators/synth_lfo_simd.test.ts, tests/lib/true_peak_simd.test.ts learn=none: bit-exactness proven by tests
2026-12-04T22:02:01Z s=b1183a63 FINDING c/filters/diode_filter.h learn=none: open cause
2026-12-04T22:02:01Z s=b1183a63 FINDING scripts/bench.mjs learn=none: bench covers every processor
2026-12-04T22:02:01Z s=b1183a63 FINDING 8 core headers learn=none: prefix form
2026-12-04T22:02:01Z s=b1183a63 FINDING README.md speed table, c/lib/ARCH.md learn=none: pages follow the measurements
2026-12-04T22:02:01Z s=b1183a63 FINDING yin, adaa_saturate tanh, loudness_meter K-weighting, mono comb_filter under Bun learn=none: bit-exact rule limits these
2026-12-04T23:10:05Z s=b1183a63 FINDING plans/2026-12-04_23-09_tapping.md:3,9 P (precision) learn=none: one time base per page
2026-12-04T23:10:05Z s=b1183a63 FINDING plans/2026-12-04_23-09_tapping.md:14 B (evidence) learn=none: no unmeasured figures
2026-12-04T23:10:05Z s=b1183a63 FINDING plans/2026-12-04_23-09_tapping.md:36 B (evidence) learn=none: claim prefix
2026-12-04T23:57:13Z s=b1183a63 FINDING tests/fixtures/analysis/tapping/reference.json learn=none: provenance reproducible from the repo root
2026-12-04T23:57:13Z s=b1183a63 FINDING scripts/tapping-eval.mjs learn=none: equivalence and speed claims reproduced
2026-12-04T23:57:13Z s=b1183a63 FINDING .gitignore learn=none: human edit kept; gate check satisfied
2026-12-04T23:57:13Z s=b1183a63 FINDING c/analysis/tap_{calibration,detector,spectrum}.h learn=none: prefix form
2026-12-04T23:57:13Z s=b1183a63 FINDING scripts/tapping-eval.mjs, scripts/tapping-reference.mjs learn=none: claims added
2026-12-04T23:57:13Z s=b1183a63 FINDING src/analysis/tapping.ts learn=none: drop-in for defuss-drum-machine
2026-12-04T23:57:13Z s=b1183a63 FINDING src/analysis/tap_rhythm.ts:estimatePulse learn=none: open: pulse thresholds
2026-12-05T01:44:46Z s=b1183a63 FINDING plans/2026-12-05_01-40_chords.md:3 B01 learn=none: One-off invented detail in a plan header; no mechanical check distinguishes it.
2026-12-05T01:44:46Z s=b1183a63 FINDING plans/2026-12-05_01-40_chords.md:13 B01 learn=none: Claim now carries its evidence; nothing recurring.
2026-12-05T01:44:46Z s=b1183a63 FINDING plans/2026-12-05_01-40_chords.md:24 P06 learn=none: Epistemic labeling fix in this page only.
2026-12-05T01:44:46Z s=b1183a63 FINDING plans/2026-12-05_01-40_chords.md:48 L01 learn=none: Claim corrected against rank.py; no recurrence mechanism.
2026-12-05T01:44:46Z s=b1183a63 FINDING plans/2026-12-05_01-40_chords.md:54 P08 learn=none: Precision fix; the agent measuring the rate decision reads scipy's code directly.
2026-12-05T02:19:12Z s=b1183a63 FINDING c/analysis/sung_notes.h:52 claim form learn=none: Brief already states the rule; a one-off in an agent's header.
2026-12-05T02:19:12Z s=b1183a63 FINDING README.md:Sung notes B05 learn=none: Overgeneralization in my own draft; fixed against the header's VERIFIED claim.
2026-12-05T02:19:12Z s=b1183a63 FINDING README.md:Measurements B01 learn=none: Attribution fix; no mechanical check.
2026-12-05T02:19:12Z s=b1183a63 FINDING README.md:Sung notes A10 learn=none: Structure fix in this page.
2026-12-05T02:19:28Z s=b1183a63 FINDING plans/2026-12-05_01-40_chords.md:109 learn=none: Milestone bookkeeping per the plan's own rule.
2026-12-05T02:41:53Z s=b1183a63 FINDING scripts/chords-eval.mjs:38 learn=none: Consistent with the other corpus evaluations; checked with --lab=/nonexistent (exit 0).
2026-12-05T02:41:53Z s=b1183a63 FINDING README.md:Chord ranking B03 learn=none: Precision fix in my text.
2026-12-05T02:41:53Z s=b1183a63 FINDING src/analysis/chords.ts:2 B02 learn=none: Scope of a claim restored to its source.
2026-12-05T02:42:17Z s=b1183a63 FINDING plans/2026-12-05_01-40_chords.md:M1 learn=none: Milestone bookkeeping per the plan's rule.
2026-12-05T02:54:17Z s=b1183a63 FINDING src/analysis/chords.ts:neural learn=none: Resource fix, single owner of the shared instance; covered by the chords and basic_pitch tests (37 pass).
2026-12-05T02:54:17Z s=b1183a63 FINDING tests/analysis/chords.test.ts:380 learn=none: Test updated with the contract change.
2026-12-05T02:54:17Z s=b1183a63 FINDING README.md:Measurements B01 learn=none: Attribution fix.
2026-12-05T02:54:17Z s=b1183a63 FINDING c/analysis/ARCH.md:Basic Pitch B04 learn=none: Numbers restored to the measurements.
2026-12-05T02:54:17Z s=b1183a63 FINDING plans/2026-12-05_01-40_chords.md:Integrate learn=none: Honest milestone state.
2026-12-05T02:54:17Z s=b1183a63 FINDING scripts/basic-pitch-weights.py:header() learn=none: Generated files are edited through their generator; one-off.
2026-12-05T14:13:05Z s=b1183a63 FINDING site/tool-card.ts:basic_pitch offline learn=none: a display alignment; the e2e checks the card renders and plays, not pixel positions
2026-12-05T14:13:05Z s=b1183a63 FINDING site/tool-card.ts:screen labels learn=none: label text
2026-12-05T14:13:05Z s=b1183a63 FINDING package.json:devDependencies learn=none: dependency hygiene
2026-12-05T14:42:16Z s=b1183a63 FINDING scripts/serve-docs.ts:main learn=none: error-message shape; a test would need to occupy a port and spawn the script
2026-12-05T14:42:16Z s=b1183a63 FINDING scripts/serve-docs.ts:DOCS_PORT default learn=none: which ports are free depends on the machine
2026-12-05T16:11:08Z s=b1183a63 FINDING ARCH.md:207 P (precision) learn=none: A wording fix; vae.py prose passes.
2026-12-05T16:11:08Z s=b1183a63 FINDING site/site.css:.mk-header, .dap-transport-inner learn=none: Headless Chromium does not show the flicker, so no check can reproduce it; the user confirms in a real browser.
2026-12-05T16:24:03Z s=b1183a63 FINDING c/producers/ARCH.md:73 B (evidence) learn=none: A wording fix; vae.py prose passes.
2026-12-05T19:49:19Z s=b1183a63 FINDING site/processor-card.ts:live level tacho learn=none: the tacho now reads the module output through its own AnalyserNode before the match; a display detail without a mechanical recurrence check
2026-12-05T19:49:19Z s=b1183a63 FINDING site/processor-card.ts:live result area learn=none: live() hides the result area for regular cards
2026-12-05T19:49:19Z s=b1183a63 FINDING ARCH.md:Docs site mermaid + VERIFIED paragraph (B, P) learn=none: page text narrowed to the evidence
2026-12-05T22:09:08Z s=4f09d0b7 FINDING src/effects/vocoder.ts:9 learn=none: documentation wording; no mechanical check for doc-to-code agreement
2026-12-05T22:09:08Z s=4f09d0b7 FINDING src/analysis/tempo_detect.ts:31 learn=none: documentation wording
2026-12-05T22:09:08Z s=4f09d0b7 FINDING README.md:7 L03 learn=none: prose; the docs e2e checks the cards themselves
2026-12-05T22:09:08Z s=4f09d0b7 FINDING README.md:323 P07; src/analysis/tempo_detect.ts:27 learn=none: documentation precision
2026-12-05T22:09:08Z s=4f09d0b7 FINDING c/analysis/ARCH.md:128,:35 B04 learn=none: documentation precision
2026-12-05T22:09:08Z s=4f09d0b7 FINDING site/tool-card.ts:384 learn=none: cost over long sessions is not cheaply checkable in e2e
2026-12-05T22:09:08Z s=4f09d0b7 FINDING c/lib/dynamics.h:dap_dyn_coefficient learn=none: an accuracy limit of float state, documented rather than changed
2026-12-05T22:45:53Z s=b1183a63 FINDING c/effects/vocoder.h: carrier normalization paragraph learn=none: wording after a design change; no mechanical check fits prose accuracy
2026-12-05T22:45:53Z s=b1183a63 FINDING c/effects/vocoder.h:345 and :41-58 (S, line length) learn=none: style only; transient_shaper.h:35 was 148 columns before this change (HEAD line 28) and is left as it was
2026-12-05T22:50:25Z s=b1183a63 FINDING plans/2026-12-05_22-48_card-ux.md: What exists, envelope cards (P) learn=none: a count in a plan; no mechanical check
2026-12-05T22:50:25Z s=b1183a63 FINDING plans/2026-12-05_22-48_card-ux.md: Decisions 2 (B, P) learn=none: epistemic precision in prose; reviewed by the gate's page step
2026-12-05T22:50:25Z s=b1183a63 FINDING plans/2026-12-05_22-48_card-ux.md: Decisions 4 (P) learn=none: wording
2026-12-05T22:50:25Z s=b1183a63 FINDING plans/2026-12-05_22-48_card-ux.md: gate row (L) learn=none: plan text; M4's bit-exact default test will enforce it when implemented
2026-12-05T22:51:33Z s=4f09d0b7 FINDING 205ae32/f59f32e delta: c/effects/transient_shaper.h, c/effects/vocoder.h, site/tool-card.ts, tests/dsp.ts, e2e/docs.ts learn=none: no defect
2026-12-05T23:11:12Z s=b1183a63 FINDING site/catalog.ts:controls (labels inside groups) learn=none: visual wording; checked by screenshot, not mechanically
2026-12-05T23:11:12Z s=b1183a63 FINDING site/catalog.ts:COMPRESSOR_BANDS caption learn=none: pre-existing caption bug found while reviewing the screenshot; the catalog test counts captions, not their words
2026-12-05T23:22:21Z s=b1183a63 FINDING tests/site/catalog.test.ts: grouping test learn=none: a test's own markup regex; the failure surfaced it at once
2026-12-05T23:22:21Z s=b1183a63 FINDING plans/2026-12-05_22-48_card-ux.md: M2 scope learn=none: plan wording
2026-12-05T23:30:17Z s=b1183a63 FINDING site/layouts.ts: new parameters learn=none: the existing test caught it as designed
2026-12-05T23:30:17Z s=b1183a63 FINDING site/processor-card.ts: limiter view learn=none: new parameter mapping
2026-12-05T23:30:17Z s=b1183a63 FINDING site/catalog.ts + processor-card.ts: compressor captions learn=none: follows the module header's rule
2026-12-05T23:30:17Z s=b1183a63 FINDING README.md speed table: adaa_saturate learn=none: host load; no defect
2026-12-05T23:55:26Z s=b1183a63 FINDING e2e/docs.ts:293 learn=none: lint catches it
2026-12-05T23:55:26Z s=b1183a63 FINDING tests/effects/compressor.test.ts + site/curves.ts learn=none: refactor
2026-12-06T12:02:32Z s=b1183a63 FINDING site/stereo-field.ts (method) learn=none: recorded in ARCH.md and the module header; tests place mono, one-sided and out-of-phase signals
2026-12-06T13:30:12Z s=b1183a63 FINDING site/app.ts:router commit learn=none: scroll position is a presentation detail the user did not specify; probed, not pinned by a test
2026-12-06T13:30:12Z s=b1183a63 FINDING site/app.ts:show, site/catalog.ts:renderBrowser learn=none: accessibility fix; no requirement to pin
2026-12-06T13:30:12Z s=b1183a63 FINDING c/producers/ARCH.md:Oscillators learn=none: prose gate B01 flags HYPOTHESIS in verified-only pages
2026-12-06T13:30:12Z s=b1183a63 FINDING README.md:7 learn=none: doc corrected from the source table
2026-12-06T13:30:12Z s=b1183a63 FINDING site/site.css learn=none: dead CSS
2026-12-06T13:30:12Z s=b1183a63 FINDING tests/producers/oscillator.test.ts learn=none: test harness corrections; the acceptance criteria are unchanged
2026-12-06T13:56:48Z s=b1183a63 FINDING site/site.css:filled buttons, .dap-card-actions live pressed rule learn=none: a colour, not a requirement a test should pin; probed in the browser
2026-12-06T13:56:48Z s=b1183a63 FINDING site/index.html, site/app.ts:data-scroll-modules learn=none: scroll target probed; e2e covers the routes it no longer uses
2026-12-06T13:56:48Z s=b1183a63 FINDING site/catalog.ts:renderCard learn=none: layout request; e2e exercises every card's buttons
2026-12-06T14:22:21Z s=b1183a63 FINDING site/processor-card.ts:live, oscillator pattern tick learn=none: live timing through rAF; probed in the browser, the offline pattern is pinned by tests/site/pulse.test.ts
2026-12-06T14:22:21Z s=b1183a63 FINDING site/site.css:.dap-module-link .dap-import learn=none: presentation
2026-12-06T14:22:21Z s=b1183a63 FINDING site/index.html, THIRD_PARTY.txt learn=none: license record kept with the asset
2026-12-06T16:16:23Z s=b1183a63 FINDING c/effects/exciter.h:dap_exciter_process, follower mean square learn=none: derived from the decay rate; subnormal cost depends on the CPU, not observable in these tests
2026-12-06T16:16:23Z s=b1183a63 FINDING site/catalog.ts PRESETS exciter, CARD_INPUTS learn=none: demo settings by the user's choice; recorded in the preset's comment
2026-12-06T18:08:40Z s=4f09d0b7 FINDING plans/2026-12-06_17-57_sound-controls-speed.md:25-27 T06 learn=none: plan prose reviewed against PROSE.md and the probe outputs; no mechanical check for a claim's wording
2026-12-06T18:08:40Z s=4f09d0b7 FINDING plans/2026-12-06_17-57_sound-controls-speed.md:section 6 B01/P learn=none: plan prose reviewed against PROSE.md and the probe outputs; no mechanical check for a claim's wording
2026-12-06T18:08:40Z s=4f09d0b7 FINDING plans/2026-12-06_17-57_sound-controls-speed.md:section 2 B01 learn=none: plan prose reviewed against PROSE.md and the probe outputs; no mechanical check for a claim's wording
2026-12-06T18:08:40Z s=4f09d0b7 FINDING plans/2026-12-06_17-57_sound-controls-speed.md:section 1 P learn=none: plan prose reviewed against PROSE.md and the probe outputs; no mechanical check for a claim's wording
2026-12-06T18:08:40Z s=4f09d0b7 FINDING plans/2026-12-06_17-57_sound-controls-speed.md:section 3 R/P learn=none: plan prose reviewed against PROSE.md and the probe outputs; no mechanical check for a claim's wording
2026-12-06T18:22:35Z s=4f09d0b7 FINDING plans/2026-12-06_17-57_sound-controls-speed.md:section 1 L04 learn=none: a page table against a probe log; no mechanical check
2026-12-06T18:22:35Z s=4f09d0b7 FINDING plans/2026-12-06_17-57_sound-controls-speed.md:section 1 P03/B03 learn=none: page precision
2026-12-06T18:22:35Z s=4f09d0b7 FINDING plans/2026-12-06_17-57_sound-controls-speed.md:P1/M1 against decision 2 L03 learn=none: plan logic; M1's test will encode it
2026-12-06T18:22:35Z s=4f09d0b7 FINDING plans/2026-12-06_17-57_sound-controls-speed.md:section 5 P02/B03 learn=none: page precision
2026-12-06T18:50:06Z s=4f09d0b7 FINDING site/tempo.ts:1-4 (comment) learn=none: comment precision
2026-12-06T18:50:06Z s=4f09d0b7 FINDING site/catalog.ts imports learn=none: caught before running: an import graph concern, the build and e2e pass
2026-12-06T18:50:06Z s=4f09d0b7 FINDING site/beats.ts:1-3, site/tempo.ts:8-9 learn=none: comment wording
2026-12-06T18:58:27Z s=4f09d0b7 FINDING c/lib/smooth.h one-pole corner (reported by q-pitch and q-dynamics) learn=none: audibility of a C1 corner in a 10 ms glide is not established; falsifier: a listening or masking test at crest-phase jumps
2026-12-06T19:07:55Z s=4f09d0b7 FINDING README.md/c/effects/ARCH.md learn=none: pages; the prose check passed
2026-12-06T19:19:28Z s=4f09d0b7 FINDING c/effects/clipper.h P2b learn=none: a measured negative result recorded in the header; no code to test
2026-12-06T19:33:35Z s=4f09d0b7 FINDING c/filters/ladder_filter.h anomaly learn=none: documented in the header; Vital's own design, matched by the oracle
2026-12-06T19:33:35Z s=4f09d0b7 FINDING c/lib/vital_filter.h comment learn=none: comment
2026-12-06T19:41:15Z s=4f09d0b7 FINDING open: reverb predelay and others learn=none: reported to the user as follow-up; the click metric's window is a known limit
2026-12-06T19:47:24Z s=4f09d0b7 FINDING clipper.drive, adaa_saturate.drive, chorus.wet, chorus.modDepth, limiter.ceiling learn=none: pre-existing; a fix is a follow-up the user decides
2026-12-06T19:47:24Z s=4f09d0b7 FINDING README speed table learn=none: measurements; benches are not gated
2026-12-06T19:47:24Z s=4f09d0b7 FINDING plans/2026-12-06_17-57_sound-controls-speed.md learn=none: page
2026-12-06T22:51:42Z s=4f09d0b7 FINDING c/filters/ladder_filter.h, c/lib/vital_filter.h, .vae/MEMORY.md learn=none: Housekeeping, no rule needed.
2026-12-06T22:51:42Z s=4f09d0b7 FINDING docs/ (generated) learn=none: The existing e2e freshness check caught it.
2026-12-06T22:51:42Z s=4f09d0b7 FINDING scripts/click-scores.ts:7 learn=none: A comment, no behavior change.
2026-12-06T23:40:53Z s=4f09d0b7 FINDING README.md, c/effects/ARCH.md, c/lib/ARCH.md, c/modulators/ARCH.md learn=none: Docs follow the code.
2026-12-06T23:50:01Z s=4f09d0b7 FINDING README.md, c/filters/ARCH.md, c/lib/ARCH.md, c/effects/ARCH.md learn=none: Docs follow the code.
2026-12-06T23:50:01Z s=4f09d0b7 FINDING evidence paths learn=none: Same handling as the earlier worktree removal.
2026-12-06T23:58:42Z s=4f09d0b7 FINDING worktree evidence learn=none: Evidence stays reachable after worktree removal.
2026-12-07T00:08:13Z s=4f09d0b7 FINDING tests/cc.ts, scripts/basic-pitch-eval.mjs learn=none: Same toolchain everywhere.
2026-12-07T00:38:34Z s=4f09d0b7 FINDING c/lib/dynamics.h (tried, reverted) learn=none: Recorded in the plan's M2 so nobody repeats it blind: the stub upper bound (x0.62) overstated the reachable gain.
2026-12-07T00:38:34Z s=4f09d0b7 FINDING plans/2026-12-06_22-30_clicks-everywhere.md, plans/2026-12-06_17-57_sound-controls-speed.md, README.md learn=none: Docs follow the code.
2026-12-07T12:43:57Z s=4f09d0b7 FINDING scripts/docs-audio.ts, docs/audio/groove.wav learn=none: Recording fix; e2e covers its consumers.
2026-12-07T13:24:14Z s=4f09d0b7 FINDING site/catalog.ts, site/site.css, ARCH.md learn=none: Visual layout, checked by screenshot.
2026-12-07T13:50:19Z s=4f09d0b7 FINDING site/catalog.ts, site/processor-card.ts, site/icons.ts learn=none: Covered by e2e docs runs.
2026-12-07T14:00:02Z s=4f09d0b7 FINDING site/tool-card.ts, site/catalog.ts learn=none: Visual; e2e docs runs cover the card.
2026-12-07T14:54:11Z s=4f09d0b7 FINDING site/processor-card.ts, site/catalog.ts, site/icons.ts, tests/site/catalog.test.ts learn=none: e2e docs covers the card.
2026-12-07T15:17:06Z s=4f09d0b7 FINDING site/coi.js, site/card.ts learn=none: Browser state; e2e covers the isolated path.
2026-12-07T15:17:06Z s=4f09d0b7 FINDING site/index.html learn=none: Copy edit.
2026-12-07T15:41:34Z s=4f09d0b7 FINDING scripts/build-docs.ts, THIRD_PARTY.txt, site/licenses/onnxruntime-web.txt, package.json, bun.lock learn=none: Build output checked.
2026-12-07T18:11:34Z s=4f09d0b7 FINDING site/processor-card.ts live/offline modulator, follower, split, delay_line, pitch, steps, value, meter learn=none: a canvas look is not mechanically checkable beyond the e2e drawn-canvas check; the e2e delay-line check now measures dry sound in the first 1.2 s at a 1.5 s del
2026-12-08T22:49:34Z s=4f09d0b7 FINDING src/ui/module-view.tsx Raw learn=none: layout is checked by screenshots, not mechanically; the wrapper goes away as P3 moves the figures
2026-12-09T00:55:02Z s=4f09d0b7 FINDING scripts/build-docs.ts / docs/CNAME learn=none: covered by the freshness check
2026-12-09T00:55:02Z s=4f09d0b7 FINDING e2e/docs.ts final log learn=none: one-line guard; the full e2e always has runs
2026-12-09T12:05:18Z s=4f09d0b7 FINDING site/site.css .dap-patch-files learn=none: a style rule; no check reads a closed popover's visibility, and one would pin this panel's CSS
2026-12-09T15:17:03Z s=4f09d0b7 FINDING src/ui/patch/editor.ts:canvas pointerup (pulled cable) learn=none: found by reading the workflow up() path; the e2e covers the drag that begins on the input, and a two-step-then-pan sequence is a gesture order no test drives ye
2026-12-09T16:27:03Z s=4f09d0b7 FINDING src/ui/patch/editor.ts:canvas keydown (input and output stay) learn=none: found by reading the listener scope; a key test on the panel would pin which element hosts the listener rather than a requirement
2026-12-09T23:45:17Z s=4f09d0b7 FINDING e2e/docs.ts:midi section learn=none: a defect of the new test itself, fixed in it; the product's output was right (the bend 6144, 15 note-ons for 5)
2026-12-10T01:30:24Z s=7c46fd42 FINDING plans/01-existing-processors-20261210-bfd26955.md:9,41,159,277 + plans/02-missing-devices-20261210-bfd26955.md:5 T04 learn=none: one handoff bundle; nothing recurring to encode
2026-12-10T01:30:24Z s=7c46fd42 FINDING plans/01-existing-processors-20261210-bfd26955.md, plans/02-missing-devices-20261210-bfd26955.md T06 learn=none: already a MEMORY line
2026-12-10T01:30:24Z s=7c46fd42 FINDING plans/02-missing-devices-20261210-bfd26955.md:83 T06 learn=none: encoding defect of this handoff
2026-12-10T01:30:24Z s=7c46fd42 FINDING plans/02-missing-devices-20261210-bfd26955.md:348 T04 learn=none: path differs per layout; stated in the page
2026-12-10T01:30:24Z s=7c46fd42 FINDING plans/01-existing-processors-20261210-bfd26955.md:62 R03 learn=none: plan content, reported to the user
2026-12-10T01:30:24Z s=7c46fd42 FINDING plans/01-existing-processors-20261210-bfd26955.md:9 B09 learn=none: evidence pinned in the page
2026-12-10T01:30:24Z s=7c46fd42 FINDING plans/audit/reference_checks.py, plans/audit/reference-results.json B01 learn=none: no defect
2026-12-10T02:34:47Z s=7c46fd42 FINDING ARCH.md:29-30 learn=none: one-off stale doc
2026-12-10T03:20:19Z s=7c46fd42 FINDING src/clock.ts:wrapFrame learn=none: found by review; a tie needs a constructed tempo to reproduce
2026-12-10T03:20:19Z s=7c46fd42 FINDING Makefile:test,coverage learn=none: environmental load, fixed in the verb for every heavy test
2026-12-10T03:32:10Z s=7c46fd42 FINDING tests/steps.test.ts:ratchet case learn=none: test precision, no code defect
2026-12-10T03:32:10Z s=7c46fd42 FINDING ARCH.md:72 B01 learn=none: prose rule
2026-12-10T03:53:45Z s=7c46fd42 FINDING c/effects/gate.h gate mode learn=none: one-off comparison against the previous build, recorded in c/effects/ARCH.md
2026-12-10T03:53:45Z s=7c46fd42 FINDING scripts/ab.mjs:29 learn=none: a developer script outside the gate; the next run of it shows the failure at once
2026-12-10T04:07:16Z s=7c46fd42 FINDING src/rack.ts:runEngine sync learn=none: documented limit
2026-12-10T04:07:16Z s=7c46fd42 FINDING tests/producers/noise.test.ts:pearson learn=none: lint caught it
2026-12-10T04:19:58Z s=7c46fd42 FINDING process: test edited during a gate run learn=none: kept the attested tree equal to the verified one
2026-12-10T04:40:12Z s=7c46fd42 FINDING gate docs attestation learn=none: attestation format
2026-12-10T05:20:41Z s=7c46fd42 FINDING scripts/rack-bench.mjs learn=none: benchmark under make bench
2026-12-10T05:51:31Z s=7c46fd42 FINDING src/curve.ts / src/rack.ts:curveValue one-shot end learn=none: read of bakeCurve; the one-shot test checks the held value
2026-12-10T05:51:31Z s=7c46fd42 FINDING branch-wide observability and pages learn=none: grep and vae.py prose
2026-12-10T13:30:43Z s=7c46fd42 FINDING src/live.ts liveRack playing() learn=none: the interleaving depends on main-thread scheduling; no deterministic browser test can force the reply to lag the swap
2026-12-10T13:30:43Z s=7c46fd42 FINDING e2e/run.ts browser wait learn=none: the runner itself now reports it; no further check needed
2026-12-10T15:03:44Z s=a6e635fa FINDING examples/drum-enhance.mjs:from|to defaults learn=none: a usability default of one example script; e2e passes explicit paths, and a test that pins a default path would pin config, not behavior
2026-12-10T15:03:44Z s=a6e635fa FINDING review scope: Makefile, src/effects/gate.ts, src/effects/limiter.ts, src/live.ts, src/protocol.ts, src/rack.ts, src/spec.ts, wasm/abi.h, docs/* (regenerated) learn=none: shared working tree, not a code defect
2026-12-10T15:28:10Z s=7c46fd42 FINDING c/effects/gate.h, c/effects/limiter.h (fminf) learn=none: a disproved hypothesis; the measurement is in c/effects/ARCH.md
2026-12-10T15:28:10Z s=7c46fd42 FINDING src/spec.ts TelemetrySpec.fold learn=none: YAGNI removal; nothing to guard
2026-12-10T15:28:10Z s=7c46fd42 FINDING src/rack.ts PreparedRack.telemetry learn=none: documented behavior
2026-12-10T15:39:34Z s=a6e635fa FINDING review scope: Makefile, c/effects/ARCH.md, c/effects/gate.h, c/effects/limiter.h, e2e/consumer/page.mjs, src/effects/gate.ts, src/effects/limiter.ts, src/engine.ts, src/live.ts, src/protocol.ts, src/rack.ts, src/spec.ts, src/worklet.ts, tests/runtime.test.ts, tests/telemetry.test.ts, wasm/abi.h, wasm/effects/gate.c, wasm/effects/limiter.c, docs/* (regenerated) learn=none: shared working tree, not a code defect
2026-12-10T15:42:30Z s=7c46fd42 FINDING tests/telemetry.test.ts sidechain case learn=none: test setup, the reading's contract (largest since the last read) is documented
2026-12-10T15:42:30Z s=7c46fd42 FINDING tests/stamps.test.ts high-band measure learn=none: the measure's comment records why four stages
2026-12-10T15:42:30Z s=7c46fd42 FINDING c/effects/ARCH.md sidechain paragraph learn=none: a tooling slip, checked by reading the result
2026-12-10T17:20:38Z s=7c46fd42 FINDING src/files.ts, src/recorders/wav.ts, examples/drum-enhance.mjs, e2e/consumer/files.mjs, site/audio.ts (6d66673) learn=none: scope statement: who reviewed which part
2026-12-10T17:35:47Z s=7c46fd42 FINDING tests/effects/dynamic_eq.test.ts wideband unity check learn=none: test setup
2026-12-10T18:02:34Z s=a6e635fa FINDING review scope: Makefile, c/effects/ARCH.md, c/effects/dynamic_eq.h, c/effects/gate.h, c/effects/limiter.h, c/effects/sidechain_compressor.h, c/effects/sidechain_eq.h, e2e/consumer/offline.mjs, e2e/consumer/page.mjs, src/effects/dynamic_eq.ts, src/effects/gate.ts, src/effects/limiter.ts, src/effects/sidechain_compressor.ts, src/effects/sidechain_eq.ts, src/engine.ts, src/live.ts, src/protocol.ts, src/rack.ts, src/spec.ts, src/stamps.ts, src/ui/layouts.ts, src/worklet.ts, tests/effects/dynamic_eq.test.ts, tests/runtime.test.ts, tests/stamps.test.ts, tests/telemetry.test.ts, wasm/abi.h, wasm/effects/gate.c, wasm/effects/limiter.c, wasm/effects/sidechain_compressor.c, docs/* (regenerated) learn=none: shared working tree and branch, not a code defect
2026-12-10T18:37:54Z s=7c46fd42 FINDING tests/ui/patch-store.test.ts first revision test learn=none: test written order-free
2026-12-10T22:15:21Z s=7c46fd42 FINDING gate e2e 21:57 (HTTP 404 reverb.wasm) learn=none: coordination, already in .vae/MEMORY.md (overlapping e2e runs race on dist/ and tmp/e2e/consumer)
2026-12-10T23:39:53Z s=a6e635fa FINDING review scope: Makefile, c/effects/ARCH.md, c/effects/compressor.h, c/effects/dynamic_eq.h, c/effects/gate.h, c/effects/limiter.h, c/effects/sidechain_compressor.h, c/effects/sidechain_eq.h, e2e/consumer/offline.mjs, e2e/consumer/page.mjs, e2e/consumer/ui.mjs, e2e/docs.ts, scripts/build-docs.ts, src/effects/dynamic_eq.ts, src/effects/gate.ts, src/effects/limiter.ts, src/effects/multiband_compressor.ts, src/effects/sidechain_compressor.ts, src/effects/sidechain_eq.ts, src/engine.ts, src/live.ts, src/offline.ts, src/producers/sample_source.ts, src/protocol.ts, src/rack-file.ts, src/rack.ts, src/spec.ts, src/stamps.ts, src/ui/curve-edit.ts, src/ui/layouts.ts, src/ui/patch/editor.ts, src/ui/patch/patch.tsx, src/ui/patch/store.ts, src/worklet.ts, tests/effects/dynamic_eq.test.ts, tests/rack-file.test.ts, tests/runtime.test.ts, tests/stamps.test.ts, tests/telemetry.test.ts, tests/ui/curve-edit.test.ts, tests/ui/patch-store.test.ts, wasm/abi.h, wasm/effects/gate.c, wasm/effects/limiter.c, wasm/effects/multiband_compressor.c, wasm/effects/sidechain_compressor.c, docs/* (regenerated) learn=none: shared working tree and branch, not a code defect
2026-12-12T06:23:44Z s=7c46fd42 FINDING src/ui/patch/midi.ts liveMidiMap learn=none: the jitter the timer added was not measured; e2e/docs.ts hears the demo beat on the 909 but does not time its hits
2026-12-12T06:23:44Z s=7c46fd42 FINDING tests/runtime.test.ts clamp test learn=none: a time limit, not a defect
2026-12-12T13:04:51Z s=7c46fd42 FINDING src/instrument.ts live(): the control's send learn=none: observable only live and below audibility (a value or two at the clamp); no thread but the main one reads the instrument, so no unit seam without an AudioContex
2026-12-12T13:04:51Z s=7c46fd42 FINDING tests/producers/instruments.test.ts cable test learn=none: a test expectation, not a code defect
