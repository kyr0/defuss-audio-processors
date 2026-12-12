// VERIFIED: tests/producers/instruments.test.ts renders this module through the defuss-va-synth package's engine.
import { la303 as facade } from 'defuss-va-synth';
import { instrument } from '../instrument.ts';

/** The defuss LA-303 from the defuss-va-synth package ((GPL-3.0-only AND AGPL-3.0-only); an optional peer, installed
 * beside this package): a circuit model of a TB-303's voice driven by its emulated controller, which runs the
 * package's open firmware (or a 2,048-byte `firmware`). MIDI notes play it, a note that starts while another sounds
 * retriggers, and its sequencer follows MIDI clock. Its 8 parameters are the panel's knobs and the waveform switch,
 * whole numbers 0 to 127 (tune 64 is concert pitch). Not a Wasm module of this package (src/instrument.ts): no rack
 * holds it. */
export const la303 = instrument('la303', facade);
export const { spec, load, render, live } = la303;
