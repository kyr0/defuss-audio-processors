# Project interface (defuss-vae layout): the same verbs for humans, agents and CI; `make` lists them with usage.
# Service: RUN = foreground command; stdout/stderr → var/log/$(NAME).*, pid → tmp/$(NAME).pid (both gitignored).
# test/coverage/lint/e2e exit 2 (UNKNOWN) until defined: the verifier runs them on every gate,
# and e2e must leave fresh files in output/ (the consumer's results or a Playwright report).
# Toolchain: new projects start on bun (JS/TS) or uv (Python); each placeholder names the default recipe.
# RUN e.g. `bun run src/index.ts` (bun loads .env) | `uv run --env-file .env python -m app`; apps log ISO-8601 UTC first, exit cleanly on SIGTERM.
NAME ?= defuss-audio-processors
RUN  ?=
N    ?= 50
export RUN
# Config: KEY=value lines of the gitignored .env reach every recipe and the app `start` runs. Make reads them, so
# `#` starts a comment and `$` must be `$$`; values needing either belong in the app's own .env loader.
-include .env
ENV_KEYS := $(shell sed -n 's/^\([A-Za-z_][A-Za-z0-9_]*\)=.*/\1/p' .env 2>/dev/null)
ifneq ($(ENV_KEYS),)
export $(ENV_KEYS)
endif
# Installer default dirs as a fallback (uv, bun, mise shims, rustup, go install, dotnet tools): shell recipes find tools
# setup just installed, while tools already on PATH keep precedence.
export PATH := $(PATH):$(HOME)/.local/bin:$(HOME)/.bun/bin:$(HOME)/.local/share/mise/shims:$(HOME)/.cargo/bin:$(HOME)/go/bin:$(HOME)/.dotnet/tools
LOG   = var/log/$(NAME)
PID   = tmp/$(NAME).pid
ALIVE = [ -f $(PID) ] && kill -0 "$$(cat $(PID))" 2>/dev/null

.PHONY: help setup start stop restart status log metrics bench test coverage lint e2e verify wasm build
.DEFAULT_GOAL := help

help: ## list the verbs with their usage (default goal)
	@awk -F':.*## ' '/^[a-zA-Z0-9_ -]+:.*## /{printf "  %-12s %s\n", $$1, $$2}' $(firstword $(MAKEFILE_LIST))

# Fresh clone or machine: tools pinned in mise.toml, official installers for a missing uv/bun, then exactly the
# locked deps. Only declared toolchains are touched, so an existing npm/poetry project is never migrated silently.
setup: ## install pinned tools (mise.toml) and exactly the locked dependencies
	@if [ -f mise.toml ] || [ -f .tool-versions ]; then command -v mise >/dev/null 2>&1 || curl -fsSL https://mise.run | sh; mise install; fi
	@if [ -f uv.lock ]; then command -v uv >/dev/null 2>&1 || curl -LsSf https://astral.sh/uv/install.sh | sh; uv sync --locked; fi
	@if [ -f bun.lock ] || [ -f bun.lockb ]; then command -v bun >/dev/null 2>&1 || curl -fsSL https://bun.sh/install | bash; bun install --frozen-lockfile; fi
	bunx playwright install chromium

start stop restart status log: ; @echo "∅ $@: no service (library)"

# C → Wasm: one module per processor, compiled by the wasi-sdk clang that mise.toml pins (no Emscripten, no JS glue).
# -fno-slp-vectorize: the SLP vectorizer packs the SVF's scalar recurrence into f32x4 and made it ~30% slower in V8.
WASI_SDK := $(or $(WASI_SDK),$(shell mise where github:WebAssembly/wasi-sdk 2>/dev/null))
CC_WASM  := $(WASI_SDK)/bin/clang
MODULES  := onepole svf saturate delay plate
WASM_CFLAGS  := --target=wasm32-wasip1 -std=c11 -O3 -msimd128 -fno-slp-vectorize -Wall -Wextra -Werror
WASM_LDFLAGS := -nostartfiles -Wl,--no-entry -Wl,--gc-sections -Wl,--strip-all -Wl,-z,stack-size=16384 -lm

wasm: $(MODULES:%=wasm/%.wasm) ## compile every C processor to wasm/<name>.wasm
wasm/%.wasm: wasm/%.c wasm/abi.h c/dap.h c/%.h Makefile
	@[ -x "$(CC_WASM)" ] || { echo "UNKNOWN[wasm] BC no wasi-sdk clang at '$(CC_WASM)'; run: make setup"; exit 2; }
	$(CC_WASM) $(WASM_CFLAGS) -o $@ $< $(WASM_LDFLAGS)

build: ## compile Wasm and bundle dist/ with pkgroll
	bun run build
metrics: wasm ## print each module's Wasm size and per-instance memory
	@bun scripts/metrics.ts
bench: build ## time offline rendering of every processor under Node (V8) and Bun (JSC) → output/bench-*.json
	@mkdir -p output
	node scripts/bench.mjs output/bench-node.json
	bun scripts/bench.mjs output/bench-bun.json
test: wasm ## DSP contracts against their specs, runtime and control-ring behavior
	bun test tests
coverage: wasm ## the same tests with Bun line coverage
	bun test --coverage tests
lint: ## oxlint (warnings fail) and typecheck; C warnings fail in `make wasm`
	bun run lint
e2e: ## pack, install in a clean consumer, render input/ offline, then live vs offline in real Chromium → output/
	@mkdir -p output tmp
	bun e2e/run.ts

# What CI runs; the gate runs the same verbs one by one and fails while verify skips any. Fail-fast order: cheapest first.
verify: lint test coverage e2e ## what CI runs: every gate verb, cheapest first
