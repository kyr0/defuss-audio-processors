# Utilities

The utilities group holds the small processors that Vital keeps in `vendor/vital/src/synthesis/utilities/`: they serve a voice or a mix rather than make or shape a sound. peak_meter measures levels, legato_filter filters voice triggers, and portamento_slope glides a pitch. The group follows Vital's folder: this library's own measuring modules are in [analysis](../analysis/ARCH.md). Vital's `smooth_value` and `value_switch` belong here but were deferred by the human on 2026-12-04 (`plans/2026-12-04_14-54_vital-port.md`, Status).

## Modules

All three are Vital ports. Each header is the module's main documentation. Parameter names, ranges and defaults are in each spec, `src/utilities/<module>.ts`.

| Module | Job | Origin | Channels |
|---|---|---|---|
| [peak_meter](peak_meter.h) | Level meter: a decaying peak, an RMS over an 8,096-sample window and a remembered peak that holds for 50,000 samples | Vital `peak_meter.cpp` | 2 in; 6 out: peak, RMS and remembered peak, each left then right |
| [legato_filter](legato_filter.h) | Passes voice-event triggers, but drops a note-on that follows a note-on while legato is on | Vital `legato_filter.cpp` | generator, 1 out: the code of each trigger that passes, on its sample, else 0 |
| [portamento_slope](portamento_slope.h) | A pitch in MIDI notes that glides from a source to a target note after a note-on | Vital `portamento_slope.cpp` | generator, 1 out in MIDI notes |

VERIFIED by the test files named in the table; each port's tolerance against Vital's recordings is 0:

| Module | Against Vital's recordings | Job check | Test |
|---|---|---|---|
| peak_meter | 4 cases (a sine, noise, a burst followed by 1.3 s of silence, an impulse), every reading bit for bit, block for block | readings change only on a block's last sample; a steady 0.5 sine reads RMS 0.354 within 1e-3; the peak decays with a time constant of 8,096 samples; the remembered peak holds for 50,000 samples | `tests/utilities/peak_meter.test.ts` |
| legato_filter | 2 cases, retriggers sample for sample with legato off, on and switched within a run | with legato on, a note-on after a note-on is dropped until another event passes | `tests/utilities/legato_filter.test.ts` |
| portamento_slope | 5 cases, every block's value bit for bit: a linear glide, curved glides, the octave scaling, legato jumps and the bypass | a linear glide moves 64 / (time × rate) of the way per block and lands on the target; a positive slope starts fast, a negative one slow | `tests/utilities/portamento_slope.test.ts` |

## Shared decisions

### Control-rate outputs on the 64-sample grid

Vital computes a meter reading or a portamento value once per `process()` call. The ports do that every 64 samples counted from the stream start and hold the result:

- peak_meter's readings change on the last sample of each block, so they include every sample up to it, and hold until the next block ends.
- portamento_slope computes Vital's `process(64)` at a block's start and holds that value for the block.

A parameter change, including the legato switch, takes effect at the next 64-sample boundary.

### Triggers as parameter events

legato_filter and portamento_slope are generators: their inputs, the voice trigger included, are parameters. legato_filter's `trigger` takes a code of Vital's `VoiceEvent` (2 is a note-on, 5 a note-off, 1 to 6 in all; c/vital/utils.h) and acts on the event's own sample, like Vital's trigger offset; two triggers on one sample keep the last. portamento_slope's `noteOn` acts at the next 64-sample boundary, where its value is computed. VERIFIED (`tests/utilities/legato_filter.test.ts`): triggers land on their own sample while a legato change waits for the next boundary.

### Constants in samples

peak_meter keeps Vital's constants in samples, because Vital's meter runs at the host rate: the window and decay of 8,096 samples are 0.169 s at 48 kHz, and the hold of 50,000 samples, rounded up to whole blocks, is 1.04 s. At 96 kHz the same constants last half as long.

## Vital's behavior kept, and deviations

VERIFIED (the headers named in the table, with the tests they cite):

| Module | Kept from Vital | Deviation |
|---|---|---|
| [peak_meter](peak_meter.h) | a block's peak is its largest magnitude, compared after the decay | a reset clears the readings on its sample; the 64-sample grid stays |
| [legato_filter](legato_filter.h) | the initial last event is a note-off | Vital carries one trigger per call; the port filters triggers on different samples of a block one after the other |
| [portamento_slope](portamento_slope.h) | a time of 1 ms or less bypasses the glide; without `force`, a note-on with one key held jumps to the target | none |
