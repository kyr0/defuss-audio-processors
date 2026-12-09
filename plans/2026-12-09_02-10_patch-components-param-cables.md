# Patch components, parameter cables and saved patches

Follows `plans/2026-12-08_21-49_hero-rig-workflow.md`: the hero rig works with audio cables, and parameter cables were
deferred there.

## Requirements (the user, 2026-12-09)

- R1. The site loses its em dashes and middle dots (`—`, `·`) in what it shows.
- R2. Parameter cables: a modulator's output drives a module's parameter.
- R3. Start refreshes the input devices, whose names appear once the microphone is allowed. A selection made before is
  kept. The chosen device id persists through defuss-store's localStorage provider.
- R4. The cable routing and the workflow editor with its audio routing are reusable components, exported by the library,
  so that an app such as a DAW can use them all.
- R5. A patch has a defined, serializable format in defuss-dson. It is stored in OPFS through defuss-storage, and can be
  named (saved), opened, imported, and exported as a download.
- R6. Zoom in and zoom out buttons sit at the bottom right of the canvas.

## Facts

- VERIFIED: the worklet's `DspProcessor` is data-driven. It processes as many frames as every input ring holds.
  `Engine.set(id, value)` applies a parameter between samples, and the modules smooth their parameters themselves
  (`c/lib/smooth.h`).
- VERIFIED: a graphInput bridge pushes a quantum every render quantum from its creation, connected or not (the rig's
  latency fix, 2026-12-09).
- VERIFIED: the modulators output 0 to 1 (`random_lfo` and others; their spec comments). `parameter_producer` and
  `arp` output values in their own range.
- VERIFIED: defuss-storage 0.4.1's directory adapter runs on the main thread on an OPFS directory handle; its OPFS
  adapter needs a worker (its README, VERIFIED there in Chromium, Firefox and WebKit).
- VERIFIED: defuss-store 0.1.0 has `createWebStorage('local')` and `attachPersistence` with validation.
- VERIFIED: defuss-dson 1.5.1's `DSON.stringify` and `DSON.parse` round-trip `Map`, `Set`, `Date` and `undefined` as
  JSON text.

## Design

### Modulation in the worklet (library)

`Live.modulate(param, ring | null, base)` assigns a ring of modulation values to a parameter, or removes the
assignment. The message reaches the worklet through its port, between two quanta. For a modulated parameter, the DSP
sets `base + m × span` once per chunk of at most 64 frames, where `m` is the ring's latest value:

- `span` is the parameter's range, in its knob's scale: logarithmic for an exponential knob, linear otherwise. The
  result is clamped to the range.
- Control records for that parameter move `base` instead of the value.
- The ring is non-blocking. The DSP takes what the ring holds, keeps the last value while it is empty, and drops a
  backlog beyond the chunk.

Why non-blocking rather than an input that the DSP waits for: a cable plugged while the rig plays starts its bridge
late, and a blocking input would hold the audio back, which queues frames for good as delay.

Why a ring per parameter, fed through the audio graph, rather than modulator rings read directly: the graph sums
several cables into one parameter and copies one modulator to several parameters for free. A cable's gain is its
amount (-1 to 1).

### Patch components in the library (`src/ui/patch/`, exported as `defuss-audio-processors/ui/patch/*`)

Each concern has one owner:

- `model.ts`: pure. Node kinds (input, output, module, source), port types (`audio`, `param`), and a cable's data
  (`param`, `amount`). Also `validate`, `diff` (a cable whose data changed reconnects), `mixSlots` and `chainDelay`.
  Moved from `site/rig/model.ts`.
- `route.ts`: the on/off crossfade with the aligned dry path and the loudness match, played into any node. Moved from
  `site/routing.ts`; the card's screens and stereo field stay in the site wrapper.
- `engine.ts`: `PatchEngine` with a host interface (context, output, `load(path)`, `view(node)`, `source(node)`,
  `onLive`, `draw`). It contains no site code; the site's host adds the session, the meters and the recordings.
- `windows.tsx`: the module views in defuss-shadcn windows. Moved from `site/rig/views.tsx`.
- `editor.ts`: the workflow editor's node types, card bodies, double click, palette, zoom, and the parameter cable
  chooser (a cable's target parameter and amount, edited on the cable).
- `format.ts`: the patch format, `{ format: 'defuss-patch', version: 1, name, saved: Date, doc }`, as DSON text, with
  a validating `parsePatch`.
- `store.ts`: saved patches in OPFS through defuss-storage's directory adapter, one file per name: `list`, `save`,
  `load` and `remove`.
- `devices.ts`: the input choices, refreshed after the microphone is allowed, with the chosen id persisted through
  defuss-store.

defuss-dson, defuss-storage and defuss-store become optional peers, like defuss.

### Site (`site/rig/`)

- The default rig, the palette's module list, the site's patch host (session, SHARE meters, recordings as sources),
  and the Save, Open, Import and Export controls.
- The palette gains the modulators that run on their own: the LFO, the random LFO, the step gate and the envelope
  follower. The envelope and trigger_random need notes or triggers, and the arp and parameter producer output values
  in their own range rather than 0 to 1, so they stay out until a patch can send notes; the oscillators and noise as
  audio sources were not requested.

## Milestones

Tick `- [x]` when a milestone's proof passes, then run the gate on its scope.

- [x] M1 (R1, R3, R6), 2026-12-09: the workflow's own zoom controls, moved to the bottom right (its fit button hidden: the bar has one):
  - Remove `—` and `·` from the site's text and the views' captions. The e2e's expected strings follow.
  - Add zoom buttons at the bottom right of the canvas.
  - Start refreshes the devices and keeps the selection; the chosen device persists.
  - Proof: a `grep` finds no `—` or `·` in `site/` or `src/ui/`, and e2e/docs.ts clicks zoom in and out and reads the
    camera.
- [x] M2 (R4), 2026-12-09: move the model, route, engine and windows into `src/ui/patch/`, plus the editor with a module list from
  the host. `site/rig` becomes the host.
  - Proof: the rig's e2e checks pass unchanged; the consumer imports every `ui/patch` module.
- [x] M3 (R2), 2026-12-09. The e2e modulates a lowpass's cutoff rather than the saturator's drive, since a cutoff shows as brightness, which a recording's own dynamics do not mimic; on the keys the brightness barely moved (0.0098 against 0.0085: too little above 1 kHz), on the groove 0.73 against 0.0008: `Live.modulate` in the library, param ports and cables in the model, engine and editor, and modulators
  in the palette.
  - Proof, unit: the model's param cables and diff.
  - Proof, e2e consumer: an LFO's ring moves a filter's cutoff, read from its output.
  - Proof, e2e docs: an LFO cabled to the saturator's drive changes the rig's output level over time; removing the
    cable stops that.
- [x] M4 (R5), 2026-12-09: format, store, and the Save, Open, Import and Export controls.
  - Proof, unit: a format round trip, and the refusals of other formats and newer versions.
  - Proof, e2e docs: save under a name, change the rig, open the saved patch (the change is gone), export a download,
    and import it.

## Risks

- Modulation at the chunk rate (at most 64 frames, 1.3 ms) is not sample-accurate. The modules smooth their parameters,
  so it does not click; an audio-rate FM would need more.
- OPFS is unavailable in private browsing in some browsers. Save then reports the error, and Export still works.
