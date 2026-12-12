// VERIFIED: tests/producers/drums.test.ts renders this module through the defuss-drum-machine package's build.
import { dm808Spec } from 'defuss-drum-machine/dap';
import { defineProcessor } from '../processor.ts';

/** The DM-808 drum machine from the defuss-drum-machine package (AGPL-3.0-only; an optional peer, installed beside this
 * package): a circuit model of a TR-808's voice board, played by its triggers. A trigger's value is a MIDI velocity: 1
 * to 127 strikes the instrument on its frame, accented from 101 up; the selector switches turn the toms, rim shot and
 * clap into congas, claves and maracas; the knobs take 0 to 1. MIDI: General MIDI drum notes on any channel strike the
 * instruments (36 bass drum, 38 snare, 42 and 46 the hi-hats, 49 cymbal, 56 cowbell), and the conga, clave and maracas
 * notes (62 to 64, 75, 70) set their selector first. */
export const dm808 = defineProcessor(dm808Spec);
export const { spec, load, render, live } = dm808;
