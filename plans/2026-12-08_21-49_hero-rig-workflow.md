# Hero rig: a workflow of live modules, module windows, module UIs as TSX

Status: decisions 1 to 4 answered by the user on 2026-12-08, each the recommended option; 5 and 6 are the plan's
defaults until the user changes them. Nothing is implemented. Tick `- [x]` when a milestone's proof passes, then run
`verify` on its scope.

## Requirements

All of these are VERIFIED: the user stated them on 2026-12-08.

- R1. The hero's right-hand side holds an editable workflow (defuss-shadcn's workflow component). Its example use case
  is a guitar rig.
- R2. An input node with a microphone symbol is always in the workflow and cannot be removed. It shows a select of the
  audio input, defaulting to the default input (usually a mono microphone), and has one L+R output connector.
- R3. Modules can be added between input and output. Their inputs are usually audio L/R, sometimes parametric, and
  cables route from module to module.
- R4. The default routing is: input into Reverb and Saturator in parallel, both into a mixer, and the mixer into the
  output at the bottom.
- R5. An output node with a speaker symbol is wired to the Web Audio output. It cannot be removed; a click mutes it.
- R6. A node shows the module's name, its icon and a details button.
- R7. A double click or the details button opens a defuss-shadcn window with the module's UI 1:1 as on the site's
  cards, but without an input picker.
- R8. Switching a module off routes its input straight to its output.
- R9. Built with defuss-morph, defuss-query and defuss TSX.
- R10. "Best case": each module's UI is a TSX file tied to its backend and exported by the library, and components
  share code (the analyzer charts and so on).

## Facts the plan rests on

- VERIFIED[workflow] Source: `node_modules/defuss-shadcn/dist/components/workflow/component-skill.md` (0.10.2). The
  component provides:
  - `locked` nodes, which cannot be moved, resized or deleted.
  - `mount(host, node, ctx)`, which draws a custom card body.
  - Typed ports. An input takes one connection unless `maxConnections` says otherwise. Cycles are refused by default.
  - The events `workflow-change`, `workflow-field-change` and `workflow-select`.
  - `export()`, `load()`, `node()`, `connect()` and `addNode()`, and a palette outlet.
  - A worker that draws from a Blob URL.
- VERIFIED[window] Source: `.../window/component-skill.md`.
  - A window is a non-modal `<dialog class="window">` inside a positioned `.window-desktop`.
  - `df$.shadcn.win.create({ title, icon, content, parent })` opens one, and the `close` event is native.
- VERIFIED[live] Source: README "Live processing" and `src/live.ts`.
  - `processor.live(ctx, { input, output })` reads and writes rings, and passing one module's `output` as the next one's
    `input` chains them off the audio graph.
  - Each ring has one consumer.
  - `graphInput` and `graphOutput` bridge between the Web Audio graph and the rings; `graphOutput` prefills 256 frames.
- VERIFIED[session] Source: `site/audio.ts` (`begin`, `end`, `Graph`).
  - One session plays at a time, each on a fresh AudioContext with the master chain, `views` and `meters`.
  - The footer's Panic, master meter and PEAK SHARE read the playing session.
- VERIFIED[cards] Source: `site/app.ts:35,64`, `site/catalog.ts` and `site/processor-card.ts`.
  - Cards are built at build time as HTML strings (catalog.ts, 577 lines, 48 module-specific `case`s) and cloned from
    `<template data-view>`.
  - `ProcessorCard` (934 lines) binds the controls and owns its own session: `live()` and `offline()` create the graph
    the controls drive.
  - The module's UI and the card's session are therefore not separable today.
- VERIFIED[on/off] Source: `site/routing.ts`. `routeLive` owns the on/off crossfade and its delay alignment, and also
  the loudness match. It connects to `g.master` itself.
- VERIFIED[mixer] Source: `site/processor-card.ts`, mix branch. The mixer takes 16 input channels (8 stereo slots),
  fed through a `ChannelMergerNode`, with slot modes `in1` to `in8`.
- VERIFIED[toolchain] Source: `package.json`, `bun.lock`, `tsconfig.json` and `scripts/build-docs.ts:93`.
  - `defuss` is not installed. defuss-morph 0.2.0 and defuss-query 0.2.0 are present only as dependencies of
    defuss-shadcn, and the site reaches them through `df$.morph`.
  - tsconfig has no JSX setting. The site bundles with `Bun.build` and the package builds with pkgroll.
- VERIFIED[defuss] Source: `npm view defuss@3.4.9`.
  - Exports: `.`, `./server`, `./client`, `./jsx-runtime` and `./jsx-dev-runtime`.
  - Dependencies include happy-dom, used for server rendering.

## Unknowns and their probes

Each probe is a scratch file in `tmp/`, run before the step that depends on it.

- UNKNOWN[hop latency] How much a graph-wired module adds: `graphInput`, then `live`, then `graphOutput`.
  - probe: a 3-module chain in Chrome, reading the bridge counters as `routeLive`'s `delay()` does.
  - If 3 hops add more than 30 ms, the engine chains straight runs ring to ring (fact [live]) and keeps the graph
    bridges for fan-in and fan-out only. That matters for a guitar rig, which is played through it.
- UNKNOWN[workflow under COEP] Whether the Blob worker starts on the isolated page.
  - probe: load workflow.js on `make start` and check `stats().renderer === 'worker'`. Its fallback, the main thread,
    also works.
- UNKNOWN[dblclick] Whether a double click on a mounted card body reaches the page; the editor owns pointer handling.
  - probe: the same scratch page.
- UNKNOWN[defuss toolchain] Whether defuss TSX builds through both bundlers and renders on the server.
  - probe: one component built with `Bun.build` (`jsxImportSource: 'defuss'`) and with pkgroll, rendered by
    `defuss/client` in the page and by `defuss/server` in `bun test`.
- UNKNOWN[defuss-query with defuss 3.4.9] Whether defuss-query 0.2.0's `$` and defuss's render share elements without
  conflict.
  - probe: a component mounted by defuss and queried and morphed by defuss-query in the scratch page.
- UNKNOWN[device labels] `enumerateDevices()` labels are empty until microphone permission is granted.
  - probe: list devices before and after `getUserMedia`. "Default input" stays the first item either way.

## P0 results (2026-12-08)

These come from Chromium (Playwright) on a COOP/COEP server (`tmp/probe/`), and from Bun.

- VERIFIED[workflow under COEP] `stats().renderer` is `worker`.
- VERIFIED[locked] Deleting a locked node is refused; deleting a module works.
- VERIFIED[dblclick] A double click on a mounted card body reaches the page's listener.
- VERIFIED[window] `win.create` opens a window in a fixed `.window-desktop` with TSX content.
- VERIFIED[defuss toolchain] defuss 3.4.9 works through every path:
  - TSX compiled by Bun (tsconfig `jsx: react-jsx`, `jsxImportSource: defuss`) gives VNodes that defuss-query 0.2.0's
    `df$(el).morph(vnode)` renders.
  - `defuss/server` `renderSync` followed by `renderToString` gives the markup in `bun`.
  - pkgroll builds a `.tsx` entry and keeps `defuss` external.
  - Morphing does not run defuss's `onMount`, so components only produce markup, and behaviour binds through explicit
    `bind(root, host)` functions (the pattern `site/pads.ts` already follows).
- VERIFIED[hop latency] Three graph-wired hops (reverb, adaa_saturate, mixer) added 2.67, 2.67 and 5.33 ms, 10.7 ms
  in total, nothing lost; Chromium also reported a 5.8 ms base and 16 ms output latency. This is under the 30 ms
  bound, so P2 wires every node through the graph and does not chain rings.
- UNKNOWN[device labels in real browsers] Chromium's fake devices have labels before permission, so this was not
  observed. The select shows "Default input" first either way and refreshes after `getUserMedia`.

## Decisions

VERIFIED (the user, 2026-12-08): 1 yes, optional peers; 2 components first; 3 audio cables first; 4 devices plus
recordings.


1. **Library UI export.** Recommended: yes.
   - Components go under `defuss-audio-processors/ui/<group>/<name>` (TSX compiled to JS and .d.ts).
   - `defuss` and `defuss-shadcn` become optional peer dependencies, so the DSP entry points stay dependency-free.
2. **Order.** Recommended: P1, then P2, then P3 as below, because the windows need a module UI that is separate from a card's
   session (fact [cards]).
   - The alternative is the rig first, with a spec-generated knob panel in the windows. Its windows are not 1:1 until
     P3.
3. **Parametric inputs (R3).** Recommended: defer to a later plan; P2 cables are audio only.
   - A modulator feeding a parameter needs a control path: worklet parameters are control-ring events, not AudioParams.
   - P2 cables: a stereo `audio` type, plus a `key` port for the keyed modules (sidechain compressor and EQ, vocoder).
4. **Input select.** Recommended: input devices with the default one first (per R2), plus the site's recordings, so
   the rig plays without a microphone or guitar.
   - Starting the rig with the microphone into speakers can feed back. The rig starts only on a press, and the hint
     says to use headphones.
5. **Locked input and output.** The component's `locked` flag also stops them from moving. Recommended: accept, with
   input at the top and output at the bottom.
6. **Modules of R4:** Reverb = `effects/reverb`, Saturator = `effects/adaa_saturate`, Mixer = `utilities/mixer`.

## Design and owners

One owner per concern. Every other module asks the owner through its API.

- `src/ui/` (library, new) owns module views.
  - `ModuleView` is the contract: props `{ processor, host }`.
  - `host: ModuleHost` = `{ get(name), set(name, value), power: { get, set }, taps: { input, output } }`, with the taps
    being `AnalyserNode | null`.
  - Shared components: `Screen` (canvas and label), `Spectrum` and `Waveform` (moved from `site/draw.ts` and
    `site/bands.ts`), `Knob`, `Rack` (layouts from `site/layouts.ts`) and `Tacho`.
  - A module with no view of its own gets `SpecView`, knobs from its spec.
  - Check: types, plus `bun test` rendering through `defuss/server`.
- `site/routing.ts` keeps owning on/off and the match.
  - `routeLive` returns its output node instead of connecting to `g.master`.
  - The card connects that node to the master; the rig connects it to the node's outgoing cables.
  - Check: the existing e2e switch checks.
- `site/rig/model.ts` (pure) owns the rig document.
  - Node kinds: input, output and module.
  - Ports: `audio`, `key`, and `in1`..`in8` on the mixer.
  - `defaultRig()` builds R4. `validate()` requires exactly one input and one output node, both locked.
  - `diff(prev, next)` returns ops: `add`, `remove`, `connect`, `disconnect`, `power` and `slots` (mixer slot modes
    from its connected ports).
  - Check: unit tests.
- `site/rig/engine.ts` owns the audio of the rig.
  - It applies the ops to a session (`begin()`, so Panic, the master meter and SHARE follow it).
  - A module node is a `graphInput` (2 channels, 4 for keyed, 16 for the mixer through a merger), then `live`, then
    `graphOutput`, then `routeLive`'s on/off.
  - The input node is the device or recording, mono spread to L+R. The output node is a gain into `g.master`; mute
    glides it to 0.
  - Check: e2e.
- `site/rig/editor.ts` owns the workflow element.
  - It registers node types from the specs: ports, icon, and `mount()` with title, icon and details button. The input
    node's mount holds the device select; the output node's holds a mute toggle.
  - It sends `workflow-change` through `diff` to the engine.
- `site/rig/windows.ts` owns the windows.
  - The page gets one `.window-desktop` overlay; it lets clicks through except on its windows.
  - There is one window per node, and reopening focuses it. The window holds `ModuleView`, whose host is that node in
    the engine. Closing a window leaves the audio playing.

## Milestones

- [x] P0 Probes: recorded above. Device labels stay UNKNOWN for real browsers; the design covers both cases.
- [x] P1 Foundation and pilot (2026-12-08; the views of reverb, adaa_saturate, mixer and formant_filter in `src/ui/<group>/`, `tests/ui/views.test.ts`). In order:
  1. [x] (2026-12-08: 74 of 74 cards equal, `tmp/migration/compare.ts`) Move the card markup builders and their tables from `site/catalog.ts`, `site/layouts.ts`, `site/beats.ts` and
     `site/pads.ts` into `src/ui/` as TSX: `Knob`, `Controls` (rack and events), `Screens`, `RoutingRow`, `XYPad` and
     `ModuleView`. `renderCard` then renders the body from `ModuleView` through `defuss/server`.
     - Proof (migration): every card's markup, parsed and normalized, equals the markup before the move, for all 74
       cards.
  2. [x] (`tests/ui/pads.test.ts`) Make the XY pad a reusable component (requested 2026-12-08): `XYPad({ label, x, y, corners, caption })` and
     `bindXYPad(root, set, options)` with parameter names and corner labels as options. The formant filter uses it
     with its vowels.
     - Proof: a unit test renders it on the server; the e2e vowel check passes.
  3. [x] (e2e card checks) Extract `bindModuleView(root, host)` from `ProcessorCard`'s constructor: parameters to `host.set`, events to
     `host.send`, the pads, conditional controls. `ProcessorCard` uses it with itself as the host.
     - Proof: the existing e2e card checks.
  4. [x] Move `site/draw.ts` to `src/ui/draw.ts` for reuse.
  5. [x] (consumer e2e renders the formant view) Package it: `./ui` and the pilot views `./ui/effects/reverb`, `./ui/effects/adaa_saturate`, `./ui/utilities/mixer`
     and `./ui/filters/formant_filter`, each importing its processor. defuss, defuss-query, defuss-morph and
     defuss-shadcn become optional peer dependencies.
  - Add `defuss` (pinned) and the JSX settings, and the `ui` exports in `package.json`.
  - Build the shared components, `SpecView`, and the views of reverb, adaa_saturate and mixer.
  - Their site cards render from these components, so the cards are 1:1 with the windows by construction.
  - Proof:
    - `bun test` renders each view on the server: one knob per visible parameter, with the spec's range and default.
    - The existing `make e2e` card checks pass for the three cards.
    - The consumer e2e imports `defuss-audio-processors/ui/effects/reverb` from the packed tarball and renders it.
- [x] P2 Hero rig: model, engine, editor and windows as above (2026-12-09: `site/rig/`, `tests/site/rig-model.test.ts`, the rig checks in `e2e/docs.ts`; the rig's delay is 13.3 ms after the bridges moved last, `Live.close` and `Bridge.close` added).
  - Proof, unit: `defaultRig()` equals R4; the input and output are locked and their delete is refused; the diff ops
    for add, remove and connect; mixer slots follow their connected ports.
  - Proof, e2e, with a recording as input (no microphone in CI):
    - The hero has 5 nodes and 5 cables.
    - Play makes the master peak above 1e-3; mute brings it below 1e-4.
    - A double click on Reverb opens a window with its knobs and no input picker.
    - Reverb off still sounds, and its out tap matches its in tap within the crossfade.
    - A palette module added and cabled keeps the rig sounding; deleting a module keeps it playing.
  - Proof, latency: the rig's measured delay is reported in the footer, and the bound decided in P0 holds.
- [x] P3 The remaining 63 module cards and 8 tools as TSX views, in batches by group (2026-12-09, sequentially rather than the parallel units below: every unit touched the same two files; 74 of 74 cards equal, `tests/ui/views.test.ts`, the consumer loads all 74 views, the rig's equalizer window check in `e2e/docs.ts`).
  - Each batch keeps its e2e card checks green and deletes its `case`s from catalog.ts and processor-card.ts.
  - The batches can run in parallel (see below).

## Parallel units (P3 only, after P1 fixes the contract)

The units' target paths are disjoint. Each runs in a worktree `../defuss-audio-processors.wt/ui-<group>`.

| unit | targets | contract | eta |
|---|---|---|---|
| ui-effects | `src/ui/effects/*`, effects cases in `site/catalog.ts`, `site/processor-card.ts` | `ModuleView`, shared components unchanged | 1 day |
| ui-filters | `src/ui/filters/*` and its cases | same | 0.5 day |
| ui-mod-prod | `src/ui/modulators/*`, `src/ui/producers/*` and their cases | same | 1 day |
| ui-util-tools | `src/ui/utilities/*`, `src/ui/analysis/*`, `site/tool-card.ts` | same | 1 day |

The `case`s in catalog.ts and processor-card.ts are shared files. Each unit deletes only its own cases; the
orchestrator merges them in sequence.

## Risks

- Latency (P0) may make the rig unplayable for a live guitar, though it still works as a demo with recordings. The
  fallback is the ring chaining in the [hop latency] probe.
- P3 touches every card. Rollback is per batch: the old `case`s stay until their batch's e2e passes.
- `defuss` brings in happy-dom for server rendering. It is used at build time and in tests only; the page loads only
  `defuss/client`.
