// VERIFIED: tests/producers/drums.test.ts renders this module through the defuss-drum-machine package's build.
import { dm909Spec } from 'defuss-drum-machine/dap';
import { defineProcessor } from '../processor.ts';

/** The DM-909 drum machine from the defuss-drum-machine package (AGPL-3.0-only; an optional peer, installed beside this
 * package): a circuit model of a TR-909's voice board, played by its triggers. A trigger's value is a MIDI velocity, 1
 * to 127 strikes the instrument on its frame and sets the accent; the knobs take 0 to 1. Its seven analog voices sound;
 * the hi-hats and cymbals need the original sample ROMs, which this build does not load, so they stay silent. MIDI:
 * General MIDI drum notes on any channel strike the instruments (36 kick, 38 snare, 39 clap, 41 to 50 the toms and hi-hats,
 * 49 crash, 51 ride). */
export const dm909 = defineProcessor(dm909Spec);
export const { spec, load, render, live } = dm909;
