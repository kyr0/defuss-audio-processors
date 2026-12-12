// VERIFIED: tests/runtime.test.ts checks this spec's params, defaults and channels against the Wasm module;
// tests/effects/defuss_reverb.test.ts its algorithms' decay, a program's recall and its MIDI map.
import { specs } from 'defuss-reverb/bank';
import { wasmURL } from 'defuss-reverb/graph';
import { midiEvent } from 'defuss-reverb/midi';
import { defineProcessor } from '../processor.ts';

/** Twelve algorithmic stereo reverbs from the defuss-reverb package (MIT): three plates after Dattorro, halls, a
 * chamber, a room, two spaces, a gated, a velvet and a shimmer hall, with 67 factory programs. `preset` recalls a
 * program's every setting but the tempo, bypass and Gain compensation; `mode` picks the algorithm; `decay` is the
 * decay time in seconds. MIDI: a program change recalls a preset, CC 91 sets the wet level, CC 74 the brightness,
 * CC 71 the decay, CC 1 the modulation depth, and CC 64 or note 60 hold the tail (freeze). */
export const defussReverb = defineProcessor({
  name: 'defuss_reverb',
  // the SIMD build: every module of this package needs Wasm SIMD
  wasm: wasmURL('simd'),
  inputs: 2,
  outputs: 2,
  params: specs,
  // defuss-reverb's own map (its docs/host-contract.md MIDI table), on every channel
  midi: (data) => {
    const e = midiEvent(data, 0);
    return e ? [{ param: e.param, value: e.value }] : [];
  },
});
export const { spec, load, render, live } = defussReverb;
