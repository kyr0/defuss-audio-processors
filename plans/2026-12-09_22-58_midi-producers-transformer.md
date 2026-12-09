# MIDI inputs on producers, and a MIDI transformer

Requested 2026-12-09. The user answered four questions the same day (Decisions); implemented 2026-12-09 and 10. Tick a milestone `- [x]` when its proof passes, then verify its scope.

## Requirements (the user's, in substance)

- R1 Every producer gets a MIDI input.
- R2 A MIDI transformer, a modulator: MIDI in, MIDI out, a params input. It offers these algorithms:
  - "Can't Go Wrong": each note moves up or down to the nearest note of a key and scale chosen with selects (C, major or minor and so on, including advanced modes).
  - "Note Repeater": each note plays n more times (a choice), a delay apart. The delay is fixed (a) or moved by the params input (b).
  - "Microtuner": each note's pitch moves in cents, up or down.
  - "Humanizer": velocity, timing (a small delay) and pitch per note. Either (a) random within fixed ranges (delay in ms, velocity, pitch), or (b) moved by the params input (velocity, pitch in cents, delay in ms).
- R3 The params input takes cables from Trigger random, the random LFO, the envelope follower, the step gate and the LFO. For example, an LFO moves the repeater's delay up and down, or in time with the beat.

## Decisions (the user's answers, 2026-12-09)

- D1 A producer with a MIDI input is one voice: last-note priority. A new note takes over, and releasing it returns to the newest note still held. Chords sound as their last note.
- D2 The Microtuner has 12 cents knobs, one per pitch class (C to B), from -100 to 100: a tuning table that cables can move.
- D3 Cents travel as a pitch bend on the note's own channel, sent right before its note-on. The bend range is assumed to be the General MIDI default of ±2 semitones.
- D4 Trigger random and Envelope get a MIDI input too: a note-on draws a new value or opens the envelope. Arp and Parameter producer restart on each note-on. All of them, with the eight producers, join the rig's palette.

## Findings

- VERIFIED (`site/catalog.ts` rigCards): the rig offers no producers today, only effects, keyed effects, the mixer, four free-running modulators, the analyzers and the recorders. The patch engine already plays a module without an `in` port as a generator (`src/ui/patch/engine.ts` moduleChain).
- VERIFIED (`src/worklet.ts`): a module without input rings (every producer, Trigger random, Envelope) runs exactly one render quantum (128 frames) per callback, so its frame k is computed in the quantum at context frame first + k as long as its output rings have room. `Control.set(name, value, frame)` lands on frame `frame`, and `Engine.schedule` keeps the queue sorted, so events may arrive out of order.
- VERIFIED (`src/ui/patch/midi.ts`): a MIDI cable carries raw bytes and a time in ms on `performance.now()`'s clock (0 means now). `src/ui/recorders/midi.ts` maps that time to the context's clock through `getOutputTimestamp`.
- VERIFIED (the module headers): the oscillators take a `note` (fractional allowed, computed in double) and glide `level` in dB over 10 ms. Noise sets its `level` (dB) without a glide. Sample source takes `transpose` (±96 semitones), `level` (gain level², glided over its 64-sample block) and a `noteOn` event that restarts playback. Envelope takes `gate` (0.5 or more is a note-on, which retriggers; below 0.5 a note-off). Trigger random takes a `noteOn` event. Arp and Parameter producer take a `restart` event.
- VERIFIED (`src/ui/config.ts` WHEN): a control can be shown only while another parameter has one value. Each transformer parameter belongs to exactly one algorithm, so `[algorithm, k]` covers them.

## Design

- **The voice** (`src/midi/voice.ts`, pure): turns MIDI messages into parameter events for one module, using a table per module name:
  - pitch: the oscillators' `note`, or Sample source's `transpose` (note − 60). The channel's pitch bend adds 2 × bend / 8192 semitones;
  - level: in dB (oscillators, noise) at the knob's level plus 40·log10(velocity / 127), or linear (Sample source) at the knob times velocity / 127. That is one squared amplitude curve, the one Sample source's level² already uses. A note-off sets the floor (−120 dB or 0). Noise has no glide of its own, so its level moves in eight steps over 5 ms;
  - events: a note-on sends `noteOn` (Sample source, Trigger random), `gate` 1 and 0 (Envelope), or `restart` (Arp, Parameter producer);
  - the held notes form a stack, counted per (channel, note), so two note-ons of one pitch need two note-offs. CC 123 (all notes off) and CC 120 (all sound off) release everything. Velocity 0 counts as a note-off.
  Why a table rather than a MIDI port in each Wasm module: the modules already have the parameters, and the main thread already holds the MIDI. One pure function per module kind is testable without audio.
- **Timing**: the DSP worklet stamps its first context frame as the graph input does (`FIRST_FRAME`), exposed as `Live.first`. A message at ms `t` becomes frame round(toContext(t) · rate) − first. A frame already computed becomes the next frame. Notes sound after the chain's own latency, as audio through any module does. UNKNOWN[compensation]: the output bridge's prefill and the route add a few ms (P0 of the hero-rig plan measured 10.7 ms over three hops). They are not subtracted, so a producer sounds that much after a MIDI output node would send the same note.
- **The transformer** (`src/midi/transform.ts`, pure): `MidiTransformer.process(data, time, settings)` returns the output messages with their times. Every output goes out at once, stamped with its time, and no delay is negative. So no timer is needed: Web MIDI's `send(data, timestamp)`, `Control.set` at a frame and the MIDI recorder all honour future times.
  - Can't Go Wrong: the pitch class relative to the key moves to the nearest scale degree. A tie (a note halfway between two degrees) goes down. A note-off and poly aftertouch use the mapping their note-on got, so a key change while a note is held cannot leave it hanging. The 20 scales are the seven diatonic modes, harmonic and melodic minor, Phrygian dominant, Lydian dominant, altered, Hungarian minor, double harmonic major, major and minor pentatonic, blues, whole tone, and both diminished scales.
  - Note Repeater: a note-on at t plays at t + k·D for k = 0 to n, and its note-off at t_off + k·D, with D taken when the note started. Overlapping copies of one pitch are counted by the voice (above).
  - Microtuner: before each note-on, a pitch bend of the channel's incoming bend plus the tuning knob of the note's pitch class. An incoming bend while a note is held passes on with that offset.
  - Humanizer: random mode draws the delay from U[0, timing], the velocity offset from U[−v, v] and the cents from U[−c, c]. Params mode uses the knob values as they stand, cables included. The velocity stays between 1 and 127. A note-off follows its note-on's delay, so the note keeps its length. A seeded PRNG (mulberry32) makes the draws testable.
  - Other messages (CC, program, SysEx, aftertouch) pass unchanged at their time.
- **Params on the main thread**: the transformer reads each cabled parameter as the recorder reads its position: per parameter, a sum of its cables, an AnalyserNode's newest sample, and `modulated(paramRange(spec), knob, sum)`. That code moves out of recorderChain into a helper that both chains use.
- **Patch model**: new module kinds:
  - `producer`: MIDI in, params, audio out;
  - `triggered`: MIDI in, params, control out (Arp, Parameter producer, Trigger random, Envelope);
  - `midi-transformer`: MIDI in, params, MIDI out.
  The engine's moduleChain gets `receive` for the first two. The default rig does not change, since its fit zoom must stay above 0.55.
- **Views and site**:
  - `src/ui/modulators/midi_transformer.tsx`: the spec, and a roll of the last 4 s that draws input notes grey and output notes in colour, through `rollChart`;
  - WHEN entries show each algorithm's controls;
  - the docs cards: every producer card, Trigger random and Envelope get a MIDI in select (pattern / Demo phrase / devices). While MIDI drives a card, its pattern stays off;
  - a transformer card with MIDI in and out selects, which plays its output on the triangle oscillator through the voice, so the transformation is heard without a device.

## Milestones

- [x] M1 `src/midi/voice.ts`, `src/midi/transform.ts`, the clock helper; exported from the package root. Proof: `tests/midi/voice.test.ts`, `tests/midi/transform.test.ts` (every algorithm and its error paths: a note-off without a note-on, ties, clamps at 0 and 127, bend clamps, the scales against their interval lists).
- [x] M2 `Live.first`, the DSP stamping its first frame. Proof: `make e2e`: for every generator run live in Chromium, `first` plus the frames it made lies within 256 frames of the context's clock.
- [x] M3 Patch model kinds, format, engine chains (producer, triggered, transformer), and the main-thread params helper (the recorder moves onto it). Proof: `tests/ui/patch-model.test.ts`, `tests/ui/patch-format.test.ts`.
- [x] M4 The views, the WHEN entries, the rig palette (a Producers group, Trigger random, Envelope, MIDI transformer). Proof: `tests/ui/views.test.ts`, `tests/site/catalog.test.ts`.
- [x] M5 The docs cards: MIDI in on the producers, Trigger random and Envelope; the transformer card. Proof: `e2e/docs.ts`.
- [x] M6 e2e:
  - the rig: the demo phrase played on a sine into the output sounds while notes are on and falls silent between them;
  - the demo phrase through a transformer into a MIDI output, per algorithm: the output's notes match the algorithm (in the scale; n + 1 copies; a bend before each note; velocities and delays within range);
  - a cable from an LFO moves the repeater's delay;
  - the consumer UI check.
  Then README and ARCH. Proof: `make verify`, then the gate.
