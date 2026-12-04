# CLI gist

<!-- Commands future agents need that the Makefile verbs do not cover (setup, env, data, deploy):
- VERIFIED[purpose] `cmd`: only after an observed success
- UNKNOWN[purpose] BC gap
Budget 2 KiB (`vae.py doctor --repo .`); entries are injected at session start. -->
- VERIFIED[wasm toolchain] `mise where github:WebAssembly/wasi-sdk` gives wasi-sdk 34 (clang 23.1, wasm32 sysroots only); `make wasm` uses it, `WASI_SDK=<dir>` overrides.
- VERIFIED[e2e] `make e2e` writes output/e2e-browser.json (live vs offline per processor, chain counters), output/e2e-offline.json and output/<processor>.wav.
