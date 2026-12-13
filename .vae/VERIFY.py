"""Project-local verifier policy. Agents MAY extend it; every gate executes it fail-closed."""

CONFIG = {
    "coverage_min": 60,
    "lint_command": None,          # None → `make lint` (uv run ruff check . | bunx oxlint --deny-warnings).
    "test_command": None,          # None → `make test`. Commands run in the repo root.
    "coverage_command": None,      # None → `make coverage`; output needs `TOTAL <n>%` or an `All files |…|` table.
    "integration_commands": [],    # [] → `make integration` if present.
    "e2e_commands": [],            # [] → `make e2e`: build + consume the publishable artifact.
    # globs e2e depends on: e2e reruns only when one (or a build file: Makefile, package.json, bun.lock, tsconfig.json)
    # changed. The read set of e2e/run.ts and e2e/docs.ts (2026-12-06): the package build (src, c, wasm), the consumer
    # and its inputs (e2e, input), the docs freshness rebuild and the page (site, docs, scripts/build-docs.ts,
    # scripts/serve-docs.ts, THIRD_PARTY.txt and LICENSE, which the docs copy), tests/dsp.ts (e2e/docs.ts imports it)
    # and the toolchain pin (mise.toml: the wasi-sdk that compiles the modules). A change to other tests, plans, tools,
    # vendor or the other scripts leaves the e2e result valid (plans/2026-12-06_17-57_sound-controls-speed.md, G2).
    # examples/* since 2026-12-10: e2e runs examples/drum-enhance.mjs from the packed package.
    "e2e_paths": ["src/*", "c/*", "wasm/*", "site/*", "e2e/*", "input/*", "docs/*", "examples/*", "scripts/build-docs.ts",
                  "scripts/serve-docs.ts", "tests/dsp.ts", "mise.toml", "THIRD_PARTY.txt", "LICENSE"],
    "timeout_s": 600,             # make e2e runs every docs card offline and live in Chromium (about 70 s more, 2026-12-05)
    # `init` on a GitHub remote writes .github/workflows/verify.yml (uv/bun via their official setup actions) unless a
    # workflow already runs `make verify`, these commands or every verify verb. None → make setup, make verify.
    "ci": None,                    # None | False (no CI workflow) | ["make setup", "make ci"] (one step each)
    "layout": True,                # Makefile verbs + gitignored secrets, runtime state, dist/, caches and package folders.
    "strict": True,               # docs.pages, gitignore and package block; False makes them warnings (a project created before 0.6.0 has False).
    "gitignore_exempt": [],        # required ignore lines this project may skip, e.g. ["dist/"] for a GitHub Action that commits its build.
    "toolchain": True,             # new (sub)projects start on bun (JS/TS) / uv (Python): newly added npm/yarn/pnpm/poetry/pipenv/pdm/pip lockfiles fail.
    # Static check of every changed doc page (*.md|*.mdx|*.markdown); False disables it.
    # allow: {glob: characters a page may use as house style}, e.g. {"docs/de/*.md": "\u201e\u201c"} for German quotes.
    # phrases: extra slop regexes (any language), case-insensitive, flagged as findings.
    # html: globs of HTML pages that are prose (a project site, e.g. ["docs/*.html"]), checked in their text and
    # reader-facing attributes; other HTML files (templates, reports) are code.
    # HYPOTHESIS: most projects need no allow entry; add one only for a page whose house style needs a flagged character.
    # README.md covers the root and each package with a changed CLI|API; ARCH.md each package with changed production code
    # or deployment|schema files. A page covers the folders below it up to the next package manifest; tests, examples,
    # docs, config and data need none.
    "readme": {"exclude": []},     # folder globs exempt from README.md coverage; False drops it (the root still needs one)
    "arch": {"exclude": []},       # folder globs exempt from ARCH.md coverage; False drops it
    # Changed package.json: packageManager, description, license, author; new packages also type, linter, library build.
    "package": {"manager": "bun", "type": "module", "lint": "oxlint", "library_build": "pkgroll"},  # False disables
    # Optional for edit runs (references/EDIT.md): "guidelines" (textsorte, zielgruppe, kommunikationsziel, hausstil,
    # geschuetzte_begriffe: terms a replacement must keep) and "edit" (max_part_chars, heading_depth, attempts, the
    # budgets, tool_scope, trace, max_tokens_total); unset keys keep pro-edit's defaults.
    # AGENTS.md carries the plugin's VAE-DIALECT block, where → is a defined operator.
    "prose": {"allow": {"AGENTS.md": "\u2192"}, "phrases": [], "html": []},
}

# Deterministic invariants only; no semantic guesses.
# kinds: command | file_exists | contains | regex | not_regex
# When none of these can express an invariant (it needs parsing, several files, a running program or project
# semantics), plan the check like a test: write .vae/checks/<id>.py (stdlib, exits non-zero and prints what to fix)
# and add {"id": "<id>", "kind": "command", "command": "python3 .vae/checks/<id>.py", "claim": "..."}.
# scope: "path" = one exact file; "glob" = every changed code file matching (fnmatch); "glob" + "docs": True = every
# changed doc page matching, e.g. {"id": "docs.arch.diagram", "kind": "contains", "path": "docs/ARCHITECTURE.md",
# "text": "```mermaid", "claim": "architecture page keeps its diagram"}.
RULES = [{
    "id": "tests.no-mocks",
    "kind": "not_regex",
    "glob": "*",
    # Every alternative contains an escape, so this file never matches its own pattern.
    "pattern": r"unittest\.mock|from\s+unittest\s+import\s+mock|MagicMock\(|mock\.patch|mocker\.|"
               r"jest\.(?:mock|fn|spyOn)\(|vi\.(?:mock|fn|spyOn)\(|sinon\.|gomock\.|mock\.Mock\b|Mockito\.|@Mock\s|mockk\(|"
               r"@Mock(?:ito)?Bean\b|new\s+Mock<|Mock\.Of<|Substitute\.For<|A\.Fake<|mockall:{2}|#\[automock\]",
    "claim": "tests exercise real subsystems, not mock frameworks",
}, {
    "id": "tests.bun-path-not-filter",
    "kind": "not_regex",
    "path": "Makefile",
    # `bun test tests` is a substring filter: it also ran the test suites of the gitignored checkouts in plans/
    # (defuss-drum-machine's engine test timed out in make test, 2026-12-05). `./tests` is a path.
    "pattern": r"bun test (?:--\S+ )*tests\b",
    "claim": "make test and make coverage run only this repo's tests/ (a ./tests path, not a substring filter)",
}, {
    "id": "build.no-wasm-opt",
    "kind": "regex",
    "path": "Makefile",
    # clang runs any wasm-opt found on PATH after linking, which mise does not pin: Homebrew's binaryen 133 rewrote
    # every module on one machine and not on others (2026-12-07). The flag keeps builds to the pinned wasi-sdk.
    "pattern": r"WASM_CFLAGS\s*:=.*--no-wasm-opt",
    "claim": "the wasm build does not run an unpinned wasm-opt from PATH",
}, {
    "id": "docs.nothing-ignored",
    "kind": "command",
    # GitHub Pages serves docs/ as committed: the `dist` and `defuss-drum-machine/` ignores kept the module packages'
    # files in docs/lib/ out of git, so the drum machines, synths, LM-1 and defuss-reverb failed on the site but not on
    # a local build (2026-12-13). Every file the docs build writes must be committable.
    "command": "test -z \"$(git ls-files --others --ignored --exclude-standard docs)\"",
    "claim": "no file of the built docs site is gitignored",
}]
