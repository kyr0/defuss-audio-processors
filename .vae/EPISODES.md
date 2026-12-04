# Episodes

<!-- Newest last. The gate appends FAIL|DONE|FINDING; past 100 entries it trims only its own oldest DONE|FAIL|learned
FINDING (git keeps them). Leads (LESSON, FINDING learn=none) stay until wrap settles them; doctor fails above 30.
Agents append `<UTC ISO> s=<session> LESSON <VAE-DIALECT>` only for a falsified HYPOTHESIS, a dead end, or a root cause.
Session start injects the 3 newest open entries: LESSON, FINDING learn=none, FAIL without a later DONE.
Wrap: EVERY lead becomes a test | .vae/VERIFY.py rule | one MEMORY line with BC, then delete; OR delete BC evidence. -->

2026-12-04T12:20:13Z s=afb39ba7 FAIL prose,env.example
2026-12-04T12:27:35Z s=afb39ba7 DONE fp=557b413c2f57 cov=91.9% paths=AGENTS.md,ARCH.md,Makefile,README.md(+47)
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
