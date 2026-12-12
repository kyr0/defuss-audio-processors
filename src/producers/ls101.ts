// VERIFIED: tests/producers/instruments.test.ts renders this module through the defuss-va-synth package's engine.
import { ls101 as facade } from 'defuss-va-synth';
import { instrument } from '../instrument.ts';

/** The defuss LS-101 from the defuss-va-synth package ((GPL-3.0-only AND AGPL-3.0-only); an optional peer, installed
 * beside this package): a monophonic analog voice model driven by an emulated 80C49 controller running the package's
 * open firmware. MIDI notes play it and its arpeggiator and sequencer follow MIDI clock. Its 30 parameters are the
 * panel's controls, sent as CCs, whole numbers 0 to 127 or a switch's positions. Not a Wasm module of this package
 * (src/instrument.ts): no rack holds it. */
export const ls101 = instrument('ls101', facade);
export const { spec, load, render, live } = ls101;
