# Project interface (defuss-vae layout): the same verbs for humans, agents and CI; `make` lists them with usage.
# Service: RUN = foreground command; stdout/stderr → var/log/$(NAME).*, pid → tmp/$(NAME).pid (both gitignored).
# test/coverage/lint/e2e exit 2 (UNKNOWN) until defined: the verifier runs them on every gate,
# and e2e must leave fresh files in output/ (the consumer's results or a Playwright report).
# Toolchain: new projects start on bun (JS/TS) or uv (Python); each placeholder names the default recipe.
# RUN e.g. `bun run src/index.ts` (bun loads .env) | `uv run --env-file .env python -m app`; apps log ISO-8601 UTC first, exit cleanly on SIGTERM.
NAME ?= defuss-audio-processors
# The service is the docs site: docs/ served as GitHub Pages serves it (scripts/serve-docs.ts, DOCS_PORT in .env).
RUN  ?= bun scripts/serve-docs.ts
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

.PHONY: help setup start stop restart status log metrics bench test coverage lint e2e verify wasm build oracle docs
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

# Own process group (setsid, else job control) so stop reaps children too; redirected stdio keeps agent shells from hanging.
start: ## serve docs/ detached on 127.0.0.1 (DOCS_PORT, default 8484): pid in tmp/, stdout|stderr appended to var/log/
	@mkdir -p var/log tmp
	@if $(ALIVE); then echo "running pid=$$(cat $(PID))"; exit 0; fi; \
	[ -n "$$RUN" ] || { echo "UNKNOWN[start] BC RUN unset"; exit 6; }; \
	if command -v setsid >/dev/null 2>&1; then nohup setsid sh -c "$$RUN" >>$(LOG).stdout 2>>$(LOG).stderr </dev/null & \
	else set -m; nohup sh -c "$$RUN" >>$(LOG).stdout 2>>$(LOG).stderr </dev/null & set +m; fi; \
	echo $$! >$(PID); sleep 1; \
	if $(ALIVE); then echo "running pid=$$(cat $(PID)) url=http://127.0.0.1:$${DOCS_PORT:-8484}/"; else echo "dead; see: make log"; exit 1; fi

stop: ## SIGTERM the service group, SIGKILL after 5 s
	@if $(ALIVE); then p=$$(cat $(PID)); kill -s TERM -- -$$p 2>/dev/null || kill -s TERM $$p; \
	i=0; while kill -0 $$p 2>/dev/null && [ $$i -lt 50 ]; do sleep 0.1; i=$$((i+1)); done; \
	kill -s KILL -- -$$p 2>/dev/null || true; fi; rm -f $(PID); echo stopped

restart: stop start ## stop, then start

# LSB codes (make prints them as Error N): 0 running, 1 dead with stale pid, 3 stopped.
status: ## running | dead (stale pid) | stopped, as LSB exit codes
	@if $(ALIVE); then echo "running pid=$$(cat $(PID))"; \
	elif [ -f $(PID) ]; then echo "dead pid=$$(cat $(PID)); see: make log"; exit 1; \
	else echo stopped; exit 3; fi

log: ## tail stdout and stderr logs (N=50 lines)
	@for f in $(LOG).stdout $(LOG).stderr; do [ -f $$f ] && { echo "== $$f"; tail -n $(N) $$f; }; done; \
	ls $(LOG).* >/dev/null 2>&1 || echo "∅ no logs for $(NAME)"

# C → Wasm: one module per processor, compiled by the wasi-sdk clang that mise.toml pins (no Emscripten, no JS glue).
# -fno-slp-vectorize: the SLP vectorizer packs the SVF's scalar recurrence into f32x4 and made it ~30% slower in V8.
WASI_SDK := $(or $(WASI_SDK),$(shell mise where github:WebAssembly/wasi-sdk 2>/dev/null))
CC_WASM  := $(WASI_SDK)/bin/clang
# Modules are discovered: wasm/<group>/<name>.c wraps the core c/<group>/<name>.h. The analysis group and
# effects/pitch_shifter link PFFFT.
# -DNDEBUG: the vendored PFFFT asserts, and an assert would import WASI's fd_write for its message.
# --no-wasm-opt: clang runs any wasm-opt it finds on PATH after linking (Homebrew's binaryen 133 here), which nothing
# pins, so a build depended on the machine. VERIFIED (2026-12-07, scripts/ab.mjs, 10 rounds, Node / Bun): without it
# svf_filter x0.98 / x1.02, reverb x1.04 / x0.90, exciter x1.00 / x1.00, chorus x0.99 / x1.00, clipper x0.98 / x1.01,
# saw x1.02 / x0.95; no consistent gain to keep it for.
MODULES  := $(patsubst wasm/%.c,%,$(wildcard wasm/*/*.c))
WASM_CFLAGS  := --target=wasm32-wasip1 -std=c11 -O3 -msimd128 -fno-slp-vectorize -DNDEBUG -Wall -Wextra -Werror --no-wasm-opt
WASM_LDFLAGS := -nostartfiles -Wl,--no-entry -Wl,--gc-sections -Wl,--strip-all -Wl,-z,stack-size=16384 -lm
PFFFT := c/pffft/pffft.c
PFFFT_DEPS := $(wildcard c/pffft/*.c c/pffft/*.h c/pffft/simd/*.h) c/analysis/fft.h
$(filter wasm/analysis/% wasm/effects/pitch_shifter.wasm,$(MODULES:%=wasm/%.wasm)): EXTRA_SRC := $(PFFFT)
$(filter wasm/analysis/% wasm/effects/pitch_shifter.wasm,$(MODULES:%=wasm/%.wasm)): $(PFFFT_DEPS)

wasm: $(MODULES:%=wasm/%.wasm) ## compile every C module to wasm/<group>/<name>.wasm
# Every core header is a prerequisite of every module: a port includes other cores (c/lib/*, a crossover in the
# compressor), and rebuilding all modules takes seconds.
wasm/%.wasm: wasm/%.c wasm/abi.h wasm/module.h $(wildcard c/*.h c/*/*.h) Makefile
	@[ -x "$(CC_WASM)" ] || { echo "UNKNOWN[wasm] BC no wasi-sdk clang at '$(CC_WASM)'; run: make setup"; exit 2; }
	$(CC_WASM) $(WASM_CFLAGS) -o $@ $< $(EXTRA_SRC) $(WASM_LDFLAGS)

# A/B variant of the YIN module with the direct SIMD difference function instead of the FFT one (tests, make bench).
tmp/yin-direct.wasm: wasm/analysis/yin.c wasm/abi.h wasm/module.h c/dap.h c/analysis/yin.h $(PFFFT_DEPS) Makefile
	@mkdir -p tmp
	$(CC_WASM) $(WASM_CFLAGS) -DDAP_YIN_DIRECT=1 -o $@ $< $(PFFFT) $(WASM_LDFLAGS)

# Reference fixtures from Vital's original modules (vendor/vital), compiled natively with a JUCE stand-in. Not part of
# the gate, which reads the committed tests/fixtures/. -ffp-contract=off keeps the compiler from fusing multiply-adds
# (Wasm has none), and ORACLE_FLAGS (.env) adds host flags such as an -isysroot. ORACLE_ONLY=<group>[/<module>] limits
# the run.
ORACLE_CXX  ?= clang++
VITAL_SRC   := vendor/vital/src
VITAL_CPP   := $(addprefix $(VITAL_SRC)/synthesis/framework/,processor.cpp processor_router.cpp value.cpp utils.cpp feedback.cpp operators.cpp) \
               $(wildcard $(addprefix $(VITAL_SRC)/synthesis/,effects/*.cpp filters/*.cpp modulators/*.cpp producers/sample_source.cpp utilities/*.cpp)) \
               $(VITAL_SRC)/common/line_generator.cpp
ORACLE_CXXFLAGS := -std=c++17 -O2 -ffp-contract=off -w -include algorithm -include futils.h -Itools/vital-oracle \
               $(addprefix -I$(VITAL_SRC)/synthesis/,framework lookups effects filters modulators producers utilities) \
               -I$(VITAL_SRC)/common -Ivendor/vital/third_party $(ORACLE_FLAGS)
ORACLE_OBJ  := $(VITAL_CPP:$(VITAL_SRC)/%.cpp=tmp/vital-oracle/%.o)
ORACLE_HARNESS := $(wildcard tools/vital-oracle/*.h tools/vital-oracle/*.cpp tools/vital-oracle/cases/*.cpp)

tmp/vital-oracle/%.o: $(VITAL_SRC)/%.cpp
	@mkdir -p $(@D)
	$(ORACLE_CXX) $(ORACLE_CXXFLAGS) -c $< -o $@
tmp/vital-oracle/oracle: $(ORACLE_OBJ) $(ORACLE_HARNESS) Makefile
	@printf '#define ORACLE_FLAGS "%s"\n#define ORACLE_HARNESS "%s"\n' "$(ORACLE_CXXFLAGS)" "$$(cat $(ORACLE_HARNESS) | shasum -a 256 | cut -c1-16)" > tmp/vital-oracle/build.h
	$(ORACLE_CXX) $(ORACLE_CXXFLAGS) -include tmp/vital-oracle/build.h -o $@ $(filter %.cpp,$(ORACLE_HARNESS)) $(ORACLE_OBJ)
oracle: tmp/vital-oracle/oracle wasm/analysis/fft.wasm ## record Vital's reference output into tests/fixtures/ (ORACLE_ONLY=<group>[/<module>])
	tmp/vital-oracle/oracle tests/fixtures $(ORACLE_ONLY)
	bun scripts/fixture-stats.ts tests/fixtures

build: ## compile Wasm and bundle dist/ with pkgroll
	bun run build
docs: build ## build the package, then the docs site into docs/ (GitHub Pages serves docs/index.html): every module live and offline
	bun scripts/build-docs.ts
metrics: wasm ## print each module's Wasm size and per-instance memory
	@bun scripts/metrics.ts
# scripts/tapping-eval.mjs also times defuss-drum-machine's original tap detector when plans/defuss-drum-machine (gitignored,
# built) is present, and the port alone otherwise. scripts/sung-eval.mjs evaluates the sung-note accumulator on Cantoria's
# single-voice stems when plans/defuss-chord-ranking/data holds them (gitignored, CC BY-NC 4.0) and warns otherwise.
# scripts/chords-eval.mjs compares the chord ranker with the lab's results on its corpora in the same folder.
bench: build tmp/yin-direct.wasm ## time every processor, a representative rack's render quanta, YIN's FFT vs direct difference, the tap detector, the sung-note accumulator, the chord ranker and Basic Pitch under Node (V8) and Bun (JSC) → output/
	@mkdir -p output
	node scripts/bench.mjs output/bench-node.json
	bun scripts/bench.mjs output/bench-bun.json
	node scripts/rack-bench.mjs output/rack-bench-node.json
	bun scripts/rack-bench.mjs output/rack-bench-bun.json
	node scripts/yin-ab.mjs output/yin-ab-node.json
	bun scripts/yin-ab.mjs output/yin-ab-bun.json
	node scripts/tapping-eval.mjs --out=output/tapping-eval-node.json
	bun scripts/tapping-eval.mjs --out=output/tapping-eval-bun.json
	node scripts/sung-eval.mjs --out=output/sung-eval-node.json
	bun scripts/sung-eval.mjs --out=output/sung-eval-bun.json
	node scripts/chords-eval.mjs --out=output/chords-eval-node.json
	bun scripts/chords-eval.mjs --out=output/chords-eval-bun.json
	node scripts/basic-pitch-eval.mjs --skip-corpus --out=output/basic-pitch-node.json
	bun scripts/basic-pitch-eval.mjs --skip-corpus --out=output/basic-pitch-bun.json
# --timeout: Bun's default of 5 s per test failed the SIMD limiter comparison (0.95 s alone) at 5.6 s while other
# projects' jobs held the machine at a load average of 41 (2026-12-10); the heavy tests need room on a shared machine.
test: wasm tmp/yin-direct.wasm ## DSP contracts against their specs, runtime and control-ring behavior
	bun test --timeout 60000 ./tests
coverage: wasm tmp/yin-direct.wasm ## the same tests with Bun line coverage
	bun test --timeout 60000 --coverage ./tests
lint: ## oxlint (warnings fail) and typecheck; C warnings fail in `make wasm`
	bun run lint
e2e: ## pack, install in a clean consumer, render input/ offline, live vs offline in real Chromium, then the docs site's every card → output/
	@mkdir -p output tmp
	bun e2e/run.ts
	bun e2e/docs.ts

# What CI runs; the gate runs the same verbs one by one and fails while verify skips any. Fail-fast order: cheapest first.
verify: lint test coverage e2e ## what CI runs: every gate verb, cheapest first
