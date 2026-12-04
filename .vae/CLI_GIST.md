# CLI gist

<!-- Commands future agents need that the Makefile verbs do not cover (setup, env, data, deploy):
- VERIFIED[purpose] `cmd`: only after an observed success
- UNKNOWN[purpose] BC gap
Budget 2 KiB (`vae.py doctor --repo .`); entries are injected at session start. -->
- VERIFIED[wasm toolchain] `mise where github:WebAssembly/wasi-sdk` gives wasi-sdk 34 (clang 23.1, wasm32 sysroots only); `make wasm` uses it, `WASI_SDK=<dir>` overrides.
- VERIFIED[e2e] `make e2e` writes output/e2e-browser.json (live vs offline per processor, chain counters), output/e2e-offline.json and output/<processor>.wav.
- VERIFIED[make] macOS make 3.81 compares file times to the second: a header restored within the second of a build leaves a stale .wasm; `touch` the header before `make` (seen 2026-12-04 in mutation checks).
