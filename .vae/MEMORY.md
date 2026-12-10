# Agent memory

<!-- One tagged line per durable fact NOT derivable from code, git or docs:
- VERIFIED[scope] fact BC evidence
- HYPOTHESIS[scope] claim BC observation; falsifier=`cmd`
- UNKNOWN[scope] gap BC missing evidence
[scope] = the narrowest path|module|command|condition the evidence covers, not a topic: the entry decides nothing
outside it, and recurrence inside one subsystem never widens it.
Every line carries its BC and stays within 240 chars. Replace stale lines instead of appending.
Mechanizable lessons belong in tests or .vae/VERIFY.py.
Budget 4 KiB (`vae.py doctor --repo .`); entries are injected at session start. -->
- VERIFIED[speed claims] judge Wasm speed by interleaved A/B rounds in one Node process (variant .wasm builds in tmp/, render() with spec.wasm overridden); a single best-of run misled on the SLP flag BC 2026-12-04 A/B svf 4.9 vs 3.5 ms.
- VERIFIED[tests/delay.test.ts] decimal delay times are not whole samples in float32 (100/48000 s → 100.0000076); exact-delay tests use 2^-k s BC 2026-12-04 failing test.
- VERIFIED[c/plate.h] allpasses ring on their own (0.70 coefficient ≈ 0.44 s RT60), so short decays measured 0.58 s until coefficients were capped by the requested RT60 BC 2026-12-04 Schroeder probe.
- VERIFIED[scripts/yin-ab.mjs] per-call Wasm timings need thousands of untimed calls first: with a 200-call warm-up, V8/JSC tier-up fell into the first case and tripled its p95 (yin FFT 3.96 vs 1.29 µs) BC 2026-12-04 rerun with 4,000 calls.
- VERIFIED[c/pffft] vendored C can add WASI imports (PFFFT's printf self-checks imported fd_write); tests/runtime.test.ts asserts every module imports nothing BC 2026-12-04 WebAssembly.Module.imports.
- VERIFIED[c/lib/simd.h] V8 (Node 26) may give a NaN result another sign in vector than in scalar Wasm (clamp(-NaN, +inf, -NaN): -NaN vs +NaN); JSC matched; the Wasm spec leaves NaN sign and payload open, so SIMD-vs-scalar tests compare NaN as NaN, numbers bit for bit BC 2026-12-04 tests/lib/simd.test.ts.
- VERIFIED[SIMD modules] JSC: putting each lane count's process loop in its own noinline function sped diode_filter up (x0.93) and slowed dirty_filter (x1.07 stereo, x1.18 quad); not a general rule, measure per module with scripts/ab.mjs BC 2026-12-04 simd-models A/B.
- VERIFIED[SIMD modules] JSC ran phaser_filter's lane state 24% slower held in many v128 locals than in memory (32.1 vs 25.9 ns/sample); V8 did not care; a per-sample style branch cost svf_filter up to x1.76 in V8, per-block style loops fixed it BC 2026-12-04 ab.mjs runs.
- VERIFIED[render tail] render() returns as many frames as the input plus `tail`; a module with latency (limiter lookahead) needs tail >= its latency, or the cut end fakes inter-sample overs (a false 0.38 dB limiter overshoot) BC 2026-12-04 loudness agent.
- VERIFIED[c/effects/delay.h] power-of-two lane buffers written at one offset alias one cache set: padding each chorus lane by 16 floats made even the scalar chorus x0.67 faster; a v128 load overlapping a float just stored stalls (flanger x1.85 slower until idle lanes followed lane 0's period) BC 2026-12-04 simd-2 A/B.
- VERIFIED[src/worklet.ts] a live node never stops on its own: every AudioWorklet processor returns true from process(), so it runs until its AudioContext closes; the docs site closes one context per session BC 2026-12-05 docs site review.
- VERIFIED[gate runs] never end a turn while a background gate runs: the Stop hook starts its own verify, so two `make e2e` overlap and race on dist/ (pkgroll --clean-dist) and tmp/e2e/consumer (a missing dist file, a 60 s browser timeout); run the gate in the foreground BC 2026-12-05 overlapping e2e logs 16:05:08 and 16:05:12.
- VERIFIED[per-sample libm] libm exp/log per sample dominated the exciter (~90%) and correlation_meter; own f64x2 polynomials written for parallel evaluation beat both libm and the step-by-step polynomial form (exciter x0.455 vs x0.69 Node, x0.56 vs x0.74 Bun) BC 2026-12-05 W2 A/B, tmp/wt-archive/edm-modules/opt/notes.txt.
- VERIFIED[vae prose --fix] `vae.py prose --fix --repo . ARCH.md` rewrote typography in 9 other files too (site UI strings, a vendored C header, the chords formula's · as -); run it without --fix and edit the named page by hand BC 2026-12-08 git diff after the run.
- VERIFIED[gate docs step] each docs.json `why` must start with `VERIFIED:`|`HYPOTHESIS:`|`UNKNOWN:` (colon; `VERIFIED.` is refused), and a file marked `file: updated` must carry such a literal label in its own comments (`// VERIFIED (date)` is refused); each miss costs a full re-verify BC 2026-12-10 gate STATE lines for e2e/consumer/page.mjs and scripts/rack-bench.mjs.
- VERIFIED[src/worklet.ts] Chromium 151 drops a message holding a WebAssembly.Module posted to an AudioWorklet port (`messageerror`, `onmessage` never runs, no reply); a SharedArrayBuffer in such a message arrives; processorOptions carry modules, so a rack replacement travels in a courier node's processorOptions BC 2026-12-10 e2e probe.
- VERIFIED[c/effects/gate.h] V8 (Node 26) ran the gate x1.20 slower after per-sample min tracking for telemetry, and x1.10 with only unrelated ABI code added, while JSC (Bun) stayed x1.01; a short loop's speed in V8 shifts with code shape, so A/B every touched module in both engines BC 2026-12-10 scripts/ab.mjs variants.
- VERIFIED[shared tree] `git apply --unidiff-zero` of a subset of -U0 hunks misplaces every hunk after a skipped one (by the skipped hunk's length: a README paragraph landed inside a code block); split a patch by hunks with context, or rebuild each file and diff it against a backup BC 2026-12-10 splitting my telemetry hunks from another session's WAV hunks.
