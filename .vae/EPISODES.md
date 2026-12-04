# Episodes

<!-- Newest last. The gate appends FAIL|DONE|FINDING; past 100 entries it trims only its own oldest DONE|FAIL|learned
FINDING (git keeps them). Leads (LESSON, FINDING learn=none) stay until wrap settles them; doctor fails above 30.
Agents append `<UTC ISO> s=<session> LESSON <VAE-DIALECT>` only for a falsified HYPOTHESIS, a dead end, or a root cause.
Session start injects the 3 newest open entries: LESSON, FINDING learn=none, FAIL without a later DONE.
Wrap: EVERY lead becomes a test | .vae/VERIFY.py rule | one MEMORY line with BC, then delete; OR delete BC evidence. -->

2026-12-04T12:27:35Z s=afb39ba7 FINDING src/rings.ts:Control constructor; src/live.ts:live learn=test: tests/runtime.test.ts 'a control ramp starts from the initial value' reads the first ramp record (300, not the 1000 default)
2026-12-04T12:27:35Z s=afb39ba7 FINDING src/rings.ts:controlRing learn=test: same test asserts a 1 s ramp at 48 kHz fits the default ring
2026-12-04T12:27:35Z s=afb39ba7 FINDING src/worklet.ts:DspProcessor.process learn=test: make e2e 'svf + ramp' run (2,501 records) now 0 differing samples; e2e asserts differing==0 for every run
2026-12-04T12:27:35Z s=afb39ba7 FINDING src/worklet.ts:DspProcessor.process learn=none: real-time safety bound; no browser fault-injection test of a stalled audio thread
2026-12-04T12:27:35Z s=afb39ba7 FINDING c/plate.h:dap_plate_floats|dap_plate_init learn=none: no sample rate found where the two differed; the shared function removes the divergence structurally; tests/plate.test.ts renders 22.05 to 192 kHz
2026-12-04T12:27:35Z s=afb39ba7 FINDING c/plate.h:dap_plate_update_decay learn=test: tests/plate.test.ts RT60 checks for 0.1..10 s at 48 kHz and 1 s at 22.05..192 kHz
2026-12-04T12:27:35Z s=afb39ba7 FINDING Makefile:WASM_CFLAGS learn=memory: .vae/MEMORY.md [speed claims] line; ARCH.md compiler table
2026-12-04T12:27:35Z s=afb39ba7 FINDING src/live.ts:live learn=test: make e2e runs every processor live; it fails if the node cannot be created or never processes
2026-12-04T12:27:35Z s=afb39ba7 FINDING Makefile:WASI_SDK learn=none: probe: cp .env.example .env && make wasm built
2026-12-04T12:27:35Z s=afb39ba7 FINDING tests/runtime.test.ts:late records learn=test: the test itself
2026-12-04T12:27:35Z s=afb39ba7 FINDING ARCH.md learn=none: vae prose: 0 findings
2026-12-04T12:27:35Z s=afb39ba7 FINDING src/*.ts, wasm/*.c file headers learn=none: documentation only
2026-12-04T12:27:35Z s=afb39ba7 FINDING c/*.h, src/*.ts, wasm/*, e2e/*, scripts/* comments learn=none: documentation only
2026-12-04T13:28:58Z s=afb39ba7 FAIL lint
2026-12-04T13:29:34Z s=afb39ba7 DONE fp=5963110727c2 cov=91.9% paths=AGENTS.md,ARCH.md,Makefile,README.md(+47)
2026-12-04T13:29:34Z s=afb39ba7 FINDING tsconfig.json:exclude learn=none: structural: the consumer has its own tsc run in e2e; a fresh-clone CI run would catch a recurrence
2026-12-04T14:01:31Z s=b1183a63 FAIL prose
2026-12-04T14:05:13Z s=b1183a63 DONE fp=e42234d85ae0 cov=93.1% paths=ARCH.md,Makefile,README.md,c/fft.h(+33)
2026-12-04T14:05:13Z s=b1183a63 FINDING c/pffft/pffft_priv_impl.h:2202 validate_pffft_simd learn=test: tests/runtime.test.ts asserts every module, FFT included, imports nothing
2026-12-04T14:05:13Z s=b1183a63 FINDING c/pffft/pffft_priv_impl.h:1307 pffft_new_setup learn=test: tests/fft.test.ts and tests/yin.test.ts run transforms on placed setups for sizes 32 to 4096
2026-12-04T14:05:13Z s=b1183a63 FINDING c/pffft/pffft_priv_impl.h:348 passf8_ps learn=none: make wasm fails on any recurrence
2026-12-04T14:05:13Z s=b1183a63 FINDING scripts/yin-ab.mjs:51 warm-up learn=memory: applies to every per-call Wasm timing in this repo; .vae/MEMORY.md line added
2026-12-04T14:05:13Z s=b1183a63 FINDING ARCH.md:105 P09 learn=none: documentation only
2026-12-04T14:05:13Z s=b1183a63 FINDING README.md:70 P08 learn=none: documentation only
2026-12-04T14:05:13Z s=b1183a63 FINDING ARCH.md:124 B01 learn=none: gate prose check catches UNKNOWN on verified pages
2026-12-04T14:56:00Z s=b1183a63 DONE fp=0236abfd5b21 cov=93.1% paths=plans/2026-12-04_14-54_vital-port.md
2026-12-04T14:56:00Z s=b1183a63 FINDING plans/2026-12-04_14-54_vital-port.md:13 P03 learn=none: documentation only
2026-12-04T14:56:00Z s=b1183a63 FINDING plans/2026-12-04_14-54_vital-port.md:26 B04 learn=none: documentation only
2026-12-04T14:56:00Z s=b1183a63 FINDING plans/2026-12-04_14-54_vital-port.md:38 L03 learn=none: documentation only
2026-12-04T14:56:00Z s=b1183a63 FINDING plans/2026-12-04_14-54_vital-port.md:43 T06 learn=none: static prose check covers arrows
2026-12-04T15:38:22Z s=b1183a63 DONE fp=334eb39a8604 cov=94.4% paths=ARCH.md,Makefile,README.md,c/analysis/fft.h(+71)
2026-12-04T15:38:22Z s=b1183a63 FINDING tests/vital.ts:expectFixture learn=none: helper contract documented in its doc comment; exercised by every module test
2026-12-04T15:38:22Z s=b1183a63 FINDING src/offline.ts:render learn=test: tests/runtime.test.ts asserts the rejection
2026-12-04T15:38:22Z s=b1183a63 FINDING e2e/consumer/offline.mjs:pkg learn=none: make e2e fails on recurrence
2026-12-04T15:38:22Z s=b1183a63 FINDING tests/filters/dc_filter.test.ts:time constant learn=none: documented in c/filters/dc_filter.h
2026-12-04T15:38:22Z s=b1183a63 FINDING Makefile:VITAL_CPP learn=none: oracle build fails on recurrence
2026-12-04T15:38:22Z s=b1183a63 FINDING c/*/*.h, wasm/*/*.c, c/pffft/*, ARCH.md:104, THIRD_PARTY.txt:14, tests/dsp.ts:108 learn=none: a check for dangling path references in comments would need a parser for prose paths; one-off after a move
2026-12-04T15:38:22Z s=b1183a63 FINDING plans/2026-12-04_14-54_vital-port.md learn=none: documentation only
2026-12-04T16:10:32Z s=b1183a63 DONE fp=ccd0e14d7757 cov=95.2% paths=e2e/consumer/offline.mjs,e2e/consumer/page.mjs,e2e/run.ts,package.json(+3)
2026-12-04T16:10:32Z s=b1183a63 FINDING e2e/run.ts:runs check learn=none: make e2e exercises both branches on every run (two generators, eight processors)
2026-12-04T16:10:32Z s=b1183a63 FINDING e2e/consumer/offline.mjs:chosen.legato_filter learn=none: make e2e fails on recurrence
2026-12-04T16:10:32Z s=b1183a63 FINDING package.json:exports learn=none: the e2e discovers modules from these exports
2026-12-04T16:10:32Z s=b1183a63 FINDING tests/fixtures/filters/dc_filter/*.json:oracle.harness learn=none: provenance refresh only
2026-12-04T16:36:45Z s=b1183a63 DONE fp=87fb4ff48bc1 cov=95.9% paths=Makefile,c/effects/compressor.h,c/effects/distortion.h,c/filters/linkwitz_riley_filter.h(+94)
2026-12-04T16:36:45Z s=b1183a63 FINDING Makefile:wasm/%.wasm learn=none: a stale build shows only when an included header changes semantically; a check would need to compare against a clean build each gate
2026-12-04T16:36:45Z s=b1183a63 FINDING vendor/vital/src/common/synth_parameters.cpp learn=none: vendor/vital/UPSTREAM.txt lists it
2026-12-04T16:36:45Z s=b1183a63 FINDING e2e/consumer/page.mjs:chosen.distortion,compressor learn=none: make e2e covers it
2026-12-04T16:36:45Z s=b1183a63 FINDING c/effects/distortion.h:header learn=none: requirement interpretation documented in the header
2026-12-04T16:36:45Z s=b1183a63 FINDING c/effects/compressor.h, c/effects/distortion.h, c/filters/linkwitz_riley_filter.h learn=none: covered by tests and the runtime contracts
2026-12-04T16:36:45Z s=b1183a63 FINDING c/effects/compressor.h:49, c/effects/distortion.h:29, c/filters/linkwitz_riley_filter.h:19 learn=none: the docs gate rejects files without the prefix, so a recurrence is caught there
2026-12-04T16:36:45Z s=b1183a63 FINDING tests/fixtures/**/*.json:oracle.harness learn=none: provenance refresh only
2026-12-04T16:41:00Z s=b1183a63 DONE fp=eab41c5ea370 cov=96.1% paths=Makefile,c/producers/sample_source.h,c/vital/mt19937.h,e2e/consumer/offline.mjs(+106)
2026-12-04T16:41:00Z s=b1183a63 FINDING wt/producers staged changes learn=none: orchestrator merges staged worktree work through the main gate
2026-12-04T16:41:00Z s=b1183a63 FINDING src/live.ts:processorOptions, src/worklet.ts:constructor learn=none: bun run lint typechecks both sides
2026-12-04T16:41:00Z s=b1183a63 FINDING src/index.ts learn=none: e2e consumer typecheck passes
2026-12-04T16:41:00Z s=b1183a63 FINDING Makefile:VITAL_CPP learn=none: make oracle fails on recurrence
2026-12-04T16:41:00Z s=b1183a63 FINDING e2e/consumer/page.mjs, e2e/consumer/offline.mjs learn=none: make e2e covers it
2026-12-04T16:41:00Z s=b1183a63 FINDING src/live.ts:LiveOptions.sample learn=none: no browser measurement yet
2026-12-04T16:45:42Z s=b1183a63 DONE fp=f6c2921dbaaa cov=97.5% paths=ARCH.md,c/effects/delay.h,c/effects/phaser.h,c/effects/reverb.h(+217)
2026-12-04T16:45:42Z s=b1183a63 FINDING wt/effects-b, wt/filters-a, wt/filters-b staged changes learn=none: orchestrator merges staged worktree work through the main gate
2026-12-04T16:45:42Z s=b1183a63 FINDING tests/filters/{svf,sallen_key,ladder,diode,dirty,formant}_filter.test.ts:runCase learn=none: duplication removed; later ports reuse the helper
2026-12-04T16:45:42Z s=b1183a63 FINDING ARCH.md:Quality, Filters learn=none: docs corrected
2026-12-04T16:45:42Z s=b1183a63 FINDING e2e/consumer/page.mjs:chosen.delay, e2e/consumer/offline.mjs:chosen.delay,reverb learn=none: make e2e covers it
2026-12-04T16:45:42Z s=b1183a63 FINDING c/filters/*.h, c/effects/{phaser,delay,reverb}.h learn=none: covered by tests/runtime.test.ts
2026-12-04T16:49:51Z s=b1183a63 DONE fp=abc4d07552ac cov=97.8% paths=c/effects/compressor.h,c/effects/delay.h,c/effects/phaser.h,c/effects/reverb.h(+206)
2026-12-04T16:49:51Z s=b1183a63 FINDING c/vital/mt19937.h vs c/vital/random_generator.h learn=none: one owner per helper; the brief now says to check c/vital before adding
2026-12-04T16:49:51Z s=b1183a63 FINDING wt/modulators uncommitted work learn=none: orchestrator merges worktree work through the main gate
2026-12-04T16:49:51Z s=b1183a63 FINDING e2e/consumer/offline.mjs:chosen.envelope,trigger_random learn=none: make e2e covers it
2026-12-04T16:49:51Z s=b1183a63 FINDING c/modulators/*.h learn=none: covered by tests/runtime.test.ts
2026-12-04T16:49:51Z s=b1183a63 FINDING tests/modulators/records.ts learn=none: follow-up, not a defect
2026-12-04T16:49:51Z s=b1183a63 FINDING c/effects/{compressor,delay,phaser,reverb}.h, c/filters/{comb,phaser}_filter.h, c/modulators/{envelope,random_lfo,synth_lfo}.h, c/producers/sample_source.h, c/utilities/portamento_slope.h, tools/vital-oracle/cases/effects_dynamics.cpp learn=none: git grep 'not vendored' finds none; the range comparison is a follow-up
2026-12-04T16:52:11Z s=b1183a63 DONE fp=1afe9c6c7381 cov=97.8% paths=plans/2026-12-04_14-54_vital-port.md
2026-12-04T16:52:11Z s=b1183a63 FINDING plans/2026-12-04_14-54_vital-port.md:83 B (evidence), P (precision) learn=none: counts in pages are now taken from the repo, not recalled
2026-12-04T17:16:00Z s=b1183a63 DONE fp=2ccc3a338d5a cov=97.8% paths=ARCH.md,Makefile,README.md,c/analysis/ARCH.md(+9)
2026-12-04T17:16:00Z s=b1183a63 FINDING c/vital/memory.h:3, c/vital/filter_state.h:3, c/vital/one_pole.h:2 learn=none: comment facts; c/vital/ARCH.md's used-by column comes from the same grep
2026-12-04T17:16:00Z s=b1183a63 FINDING Makefile:oracle learn=none: make oracle fails visibly on recurrence; no rule needed
2026-12-04T17:16:00Z s=b1183a63 FINDING README.md:examples learn=none: examples checked by running them
2026-12-04T17:16:00Z s=b1183a63 FINDING ARCH.md:Ports from Vital; c/*/ARCH.md learn=none: page facts verified against repo and fixtures
2026-12-04T17:16:00Z s=b1183a63 FINDING README.md, c/*/ARCH.md vs c/effects/compressor.h and src/effects/distortion.ts learn=none: tracked for the ranges merge
2026-12-04T17:16:00Z s=b1183a63 FINDING c/vital/filter_state.h:11 learn=none: the docs gate rejects the form
2026-12-04T17:19:44Z s=b1183a63 DONE fp=6b570997a7f0 cov=97.8% paths=c/effects/compressor.h,c/effects/delay.h,c/effects/distortion.h,c/effects/phaser.h(+222)
2026-12-04T17:19:44Z s=b1183a63 FINDING src/*/*.ts specs and c/*/*.h clamps (28 ports) learn=none: headers now say VERIFIED with the entry names and conversion
2026-12-04T17:19:44Z s=b1183a63 FINDING c/effects/compressor.h, src/effects/distortion.ts learn=none: doc facts corrected
2026-12-04T17:19:44Z s=b1183a63 FINDING c/filters/phaser_filter.h learn=none: design reason documented
2026-12-04T17:19:44Z s=b1183a63 FINDING tests/{synth_lfo,random_lfo,sample_source,comb_filter,formant_filter,phaser_filter}.test.ts learn=none: tests assert recorded inputs, not defaults
2026-12-04T17:19:44Z s=b1183a63 FINDING tools/vital-oracle/cases/{modulators,producers,utilities}.cpp, e2e/consumer/page.mjs:102 learn=none: comments match the code
2026-12-04T17:19:44Z s=b1183a63 FINDING c/utilities/legato_filter.h learn=none: stays open
2026-12-04T17:19:44Z s=b1183a63 FINDING tools/vital-oracle/cases/utilities.cpp:6 learn=none: docs gate requires a claim per changed file
2026-12-04T17:44:25Z s=b1183a63 DONE fp=770d22b7725e cov=97.8% paths=ARCH.md,c/effects/reverb.h,c/filters/ladder_filter.h,c/vital/ARCH.md(+5)
2026-12-04T17:44:25Z s=b1183a63 FINDING c/filters/ladder_filter.h, wasm/filters/ladder_filter.c learn=none: speed claim reproduced independently
2026-12-04T17:44:25Z s=b1183a63 FINDING c/vital/simd.h:48-49 learn=none: lane semantics checked by tests/vital/simd.test.ts
2026-12-04T17:44:25Z s=b1183a63 FINDING tests/vital/simd.test.ts:NaN handling learn=none: engine-defined NaN bits; memory line added
2026-12-04T17:44:25Z s=b1183a63 FINDING ARCH.md:Compiler decisions, c/vital/ARCH.md learn=none: docs follow code
2026-12-04T17:44:25Z s=b1183a63 FINDING scripts/ab.mjs learn=none: one measuring tool for M6
2026-12-04T18:03:04Z s=b1183a63 DONE fp=7827819d1036 cov=97.8% paths=c/effects/compressor.h,c/filters/diode_filter.h,c/filters/dirty_filter.h,c/filters/linkwitz_riley_filter.h(+10)
2026-12-04T18:03:04Z s=b1183a63 FINDING c/effects/compressor.h, wasm/effects/compressor.c learn=none: speed claim reproduced
2026-12-04T18:03:04Z s=b1183a63 FINDING c/filters/diode_filter.h:mono under JSC learn=none: trade-off accepted; cause open
2026-12-04T18:03:04Z s=b1183a63 FINDING tests/effects/compressor_simd.test.ts, tests/filters/models_simd.test.ts learn=none: bit-exactness guarded by tests
2026-12-04T18:03:04Z s=b1183a63 FINDING c/filters/{diode,dirty,sallen_key}_filter.h:_step split learn=none: one control path
2026-12-04T18:03:04Z s=b1183a63 FINDING c/vital/ARCH.md:simd.h row, .vae/MEMORY.md learn=none: docs and memory follow code
